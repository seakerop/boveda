// Importar operaciones desde el CSV de un bróker. Todo ocurre en el dispositivo:
// aquí no se hace ninguna petición y lo que no se entiende sale con su motivo.
//
// Recorrido: bytes → texto → filas → operaciones sueltas (`op`) → emparejar cada
// valor con un activo → `items` (con la forma de una operación de la bóveda, su
// duplicado y su error si los hay) → plan → mutate.
//
// op: { line, kind, cls, isin, symbol, name, date, time, qty, price, cur, fee,
//       feeCur, withholding, withholdingEs, swap, fx, ref, notes }
//   cur/feeCur  divisa del precio y de la comisión (no siempre coinciden)
//   fx          EUR por unidad de `cur` que aplicó el bróker, si lo dice
//   withholdingEs  la parte española de lo retenido, solo si el archivo la distingue
//   swap        el mismo texto en las dos mitades de una permuta entre criptos
//   ref         identifica la fila del archivo; se guarda en la operación
//               (tx.importRef) para reconocerla si se vuelve a importar

import { daysBetween, todayStr } from './dates.js';
import { fxAt, fxBase, sortTxs, splitFactor, txCurrency, validateSequence } from './ledger.js';

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 20000;
const MAX_COLS = 100;
const MAX_CELL = 300; // de sobra para una descripción; evita que una celda gigante congele la app
const EPS = 1e-9;

// Error con un mensaje pensado para enseñarlo tal cual.
export class ImportError extends Error {}

// ---------- texto y CSV ----------

export function decodeCsv(bytes) {
  if (!bytes.length) throw new ImportError('El archivo está vacío.');
  if (bytes.length > MAX_BYTES) {
    throw new ImportError('El archivo pasa de 5 MB. Expórtalo por años e impórtalos de uno en uno.');
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    throw new ImportError('Es un archivo de Excel, no un CSV. Ábrelo y usa «Guardar como» → CSV.');
  }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    throw new ImportError('Es un archivo de Excel antiguo, no un CSV. Ábrelo y usa «Guardar como» → CSV.');
  }
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    throw new ImportError('Es un PDF. Descarga el historial de tu bróker en formato CSV.');
  }
  let text;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes); // Excel en Windows
    }
  }
  text = text.replace(/^\uFEFF/, '');
  if (text.includes('\u0000')) throw new ImportError('El archivo no es de texto: no parece un CSV.');
  if (!text.trim()) throw new ImportError('El archivo está vacío.');
  return text;
}

// Fuera caracteres de control y los que cambian el sentido de la escritura: un
// nombre no debe poder disfrazarse de otro.
const clean = (s) =>
  s.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Devuelve [{ line, cells }] sin las filas vacías. Admite comillas con comas,
// saltos de línea y comillas dobladas dentro.
export function parseCsv(text, delimiter = ',') {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let quoteLine = 0;
  let started = false; // ya hay algo en la celda: una comilla ahí es texto normal
  let line = 1;
  let rowLine = 1;
  const endCell = () => {
    cells.push(clean(cell.slice(0, MAX_CELL)));
    cell = '';
    started = false;
    if (cells.length > MAX_COLS) throw new ImportError(`La línea ${rowLine} tiene más de ${MAX_COLS} columnas: no parece un historial de operaciones.`);
  };
  const endRow = () => {
    endCell();
    if (cells.some((c) => c !== '')) {
      rows.push({ line: rowLine, cells });
      if (rows.length > MAX_ROWS) {
        throw new ImportError(`El archivo pasa de ${MAX_ROWS.toLocaleString('es-ES')} líneas. Expórtalo por años e impórtalos de uno en uno.`);
      }
    }
    cells = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && !started) {
      quoted = true;
      started = true;
      quoteLine = line;
    } else if (ch === delimiter) endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      if (ch !== ' ') started = true;
      cell += ch;
    }
  }
  if (quoted) throw new ImportError(`Hay unas comillas sin cerrar en la línea ${quoteLine}. El archivo puede estar cortado: descárgalo otra vez.`);
  if (cell !== '' || cells.length) endRow();
  return rows;
}

const DELIMITERS = [',', ';', '\t', '|'];

// El separador que da más columnas y más filas del mismo ancho.
export function guessDelimiter(text) {
  // Una muestra cortada por una línea entera, para no partir una celda.
  const cut = text.length > 60000 ? text.lastIndexOf('\n', 60000) : text.length;
  const sample = text.slice(0, cut > 0 ? cut : text.length);
  let best = ',';
  let bestScore = 0;
  for (const d of DELIMITERS) {
    let rows;
    try {
      rows = parseCsv(sample, d);
    } catch {
      continue;
    }
    const widths = new Map();
    for (const r of rows) if (r.cells.length > 1) widths.set(r.cells.length, (widths.get(r.cells.length) || 0) + 1);
    for (const [w, count] of widths) {
      const score = count * Math.min(w, 12);
      if (score > bestScore) {
        bestScore = score;
        best = d;
      }
    }
  }
  return best;
}

// ---------- números y fechas ----------

const bareNumber = (s) =>
  String(s ?? '')
    .replace(/[\s\u00A0\u202F']/g, '')
    .replace(/[\u2212\u2013]/g, '-')
    .replace(/^([-+(]*)[€$£]/, '$1')
    .replace(/[€$£]$/, '')
    .replace(/^([-+(]*)(?:EUR|USD|GBP|CHF)/i, '$1')
    .replace(/(?:EUR|USD|GBP|CHF)(\)?)$/i, '$1');

// ¿Coma o punto decimal? Se decide mirando todos los números a la vez, porque
// "1.234" solo no dice si son mil doscientos o uno con algo.
export function inferDecimal(values) {
  let comma = 0;
  let dot = 0;
  let unsure = 0;
  for (const raw of values) {
    const s = bareNumber(raw).replace(/[-+()]/g, '');
    if (!/^[\d.,]+$/.test(s) || !/[.,]/.test(s)) continue;
    const lastC = s.lastIndexOf(',');
    const lastD = s.lastIndexOf('.');
    if (lastC >= 0 && lastD >= 0) {
      if (lastC > lastD) comma++;
      else dot++;
      continue;
    }
    const sep = lastC >= 0 ? ',' : '.';
    const parts = s.split(sep);
    let isDecimal;
    if (parts.length > 2) isDecimal = false; // 1.234.567
    else if (parts[1].length !== 3 || parts[0].length > 3 || /^0*$/.test(parts[0])) isDecimal = true;
    else {
      unsure++;
      continue;
    }
    if ((sep === ',') === isDecimal) comma++;
    else dot++;
  }
  if (comma === dot) return { dec: null, unsure: unsure > 0 || comma > 0 };
  return { dec: comma > dot ? ',' : '.', unsure: false };
}

// Número con el separador decimal ya sabido. '' → null; ilegible → NaN.
export function parseNumber(raw, dec = '.') {
  let s = bareNumber(raw);
  if (!s || s === '-' || s === '--') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) {
    sign = -1;
    s = s.slice(1, -1);
  }
  if (/^[\d.,]+-$/.test(s)) s = `-${s.slice(0, -1)}`;
  const thousands = dec === ',' ? '.' : ',';
  // El separador de miles solo vale agrupando de tres en tres: con el decimal
  // mal elegido es preferible un error a un importe cien veces mayor.
  const body = s.replace(/^[-+]/, '').split(dec)[0];
  if (body.includes(thousands) && !/^\d{1,3}(?:[.,]\d{3})+$/.test(body)) return NaN;
  s = s.split(thousands).join('');
  if (dec === ',') s = s.replace(',', '.');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d{1,3})?$/i.test(s)) return NaN;
  const v = Number(s) * sign;
  return Number.isFinite(v) && Math.abs(v) < 1e15 ? v : NaN;
}

const pad = (n) => String(n).padStart(2, '0');
const MONTHS = { ene: 1, jan: 1, feb: 2, mar: 3, abr: 4, apr: 4, may: 5, jun: 6, jul: 7, ago: 8, aug: 8, sep: 9, oct: 10, nov: 11, dic: 12, dec: 12 };

function makeDate(y, m, d) {
  y = Number(y);
  m = Number(m);
  d = Number(d);
  if (y < 100) y += 2000;
  if (y < 1970 || y > 2200 || m < 1 || m > 12 || d < 1) return null;
  if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Fecha y hora de una celda: { date, time } o null. `order` solo importa en las
// fechas ambiguas: 'dmy' (15/03/2024), 'mdy' (03/15/2024) o 'ymd' (24-03-15).
// Una hora marcada como UTC se pasa al día de este dispositivo.
export function parseDate(raw, order = 'dmy', { utc = false } = {}) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 60) return null;
  let date = null;
  let rest = '';
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)(.*)$/))) [date, rest] = [makeDate(m[1], m[2], m[3]), m[4]];
  else if ((m = s.match(/^(\d{4})(\d{2})(\d{2})(?!\d)(.*)$/))) [date, rest] = [makeDate(m[1], m[2], m[3]), m[4]];
  else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)(.*)$/))) {
    const [a, b, c] = [m[1], m[2], m[3]];
    if (order === 'ymd') {
      if (c.length === 4) return null;
      date = makeDate(a, b, c);
    } else date = order === 'mdy' ? makeDate(c, a, b) : makeDate(c, b, a);
    rest = m[4];
  } else if ((m = s.match(/^(\d{1,2})[\s-]+(?:de\s+)?([a-záéíóú]{3})[a-z]*\.?[\s-]+(?:de\s+)?(\d{4})(.*)$/i))) {
    [date, rest] = [makeDate(m[3], MONTHS[m[2].toLowerCase()] || 0, m[1]), m[4]];
  } else if ((m = s.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})(.*)$/i))) {
    [date, rest] = [makeDate(m[3], MONTHS[m[1].toLowerCase()] || 0, m[2]), m[4]];
  }
  if (!date) return null;
  const t = rest.match(/^[T,;\s]*(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,]\d+)?\s*([ap])?\.?m?\.?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?/i);
  if (!t) return { date, time: '' };
  let h = Number(t[1]);
  if (t[4]) h = (h % 12) + (/p/i.test(t[4]) ? 12 : 0);
  if (h > 23 || Number(t[2]) > 59) return { date, time: '' };
  const time = `${pad(h)}:${t[2]}:${t[3] || '00'}`;
  const zone = t[5] || (utc ? 'Z' : '');
  if (!zone) return { date, time };
  const iso = /^[+-]/.test(zone) ? zone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') : 'Z';
  const local = new Date(`${date}T${time}${iso}`);
  if (Number.isNaN(local.getTime())) return { date, time };
  return {
    date: `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`,
    time: `${pad(local.getHours())}:${pad(local.getMinutes())}:${pad(local.getSeconds())}`,
  };
}

// Orden de día y mes de una columna: solo se sabe si algún día pasa de 12.
export function inferDateOrder(values) {
  let dmy = 0;
  let mdy = 0;
  let unsure = 0;
  let short = false; // año de dos cifras: 24-03-15 puede empezar por el año
  for (const v of values) {
    const m = String(v ?? '').trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/);
    if (!m) continue;
    if (m[3].length === 2) short = true;
    if (Number(m[1]) > 12) dmy++;
    else if (Number(m[2]) > 12) mdy++;
    else unsure++;
  }
  if (!dmy && !mdy) return { order: 'dmy', unsure: unsure > 0 };
  return { order: mdy > dmy ? 'mdy' : 'dmy', unsure: short };
}

// ---------- piezas comunes de los formatos ----------

const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

const ISIN = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const upper = (s) => String(s ?? '').trim().toUpperCase();
const asIsin = (s) => (ISIN.test(upper(s)) ? upper(s) : '');
const asCur = (s) => {
  const t = String(s ?? '').trim();
  if (t === 'GBp' || t === 'GBX') return 'GBp';
  return /^[A-Za-z]{3}$/.test(t) ? t.toUpperCase() : '';
};

const FIAT = new Set('EUR USD GBP CHF AUD BRL CAD CZK DKK HUF JPY MXN NOK PLN RON SEK TRY ZAR'.split(' '));
// Monedas pensadas para valer siempre un dólar o un euro.
const STABLE = { USDT: 'USD', USDC: 'USD', BUSD: 'USD', FDUSD: 'USD', TUSD: 'USD', USDP: 'USD', DAI: 'USD', EURI: 'EUR', EURC: 'EUR' };

// Recoge operaciones y descartes de un formato.
function collector() {
  const ops = [];
  const skipped = [];
  const seen = new Map();
  return {
    ops,
    skipped,
    skip(line, what, reason, date = '') {
      skipped.push({ line, what: clip(what || 'Sin descripción'), reason, date });
    },
    // `ref` se numera: dos filas idénticas de verdad son dos operaciones.
    add(op, ref) {
      const k = (seen.get(ref) || 0) + 1;
      seen.set(ref, k);
      ops.push({
        cls: 'stock', isin: '', symbol: '', time: '', fee: 0, feeCur: op.cur, notes: [],
        ...op,
        name: clip(op.name || op.symbol || op.isin || ''),
        ref: `${ref}#${k}`,
      });
    },
  };
}

const whatOf = (op) => `${KIND_NAME[op.kind]} de ${op.name || op.symbol || op.isin || 'un valor sin nombre'}`;
export const KIND_NAME = { buy: 'Compra', sell: 'Venta', income: 'Dividendo', split: 'Desdoblamiento' };

// Última criba, igual para todos los formatos, y orden cronológico: dentro del
// mismo día la bóveda respeta el orden en que se apuntan las operaciones.
function finish(c) {
  const today = todayStr();
  let ops = [];
  for (const op of c.ops) {
    let bad = null;
    if (!op.date) bad = 'La fecha no se entiende.';
    else if (op.date > today) bad = 'La fecha es futura.';
    else if (!op.isin && !op.symbol && !op.name) bad = 'No dice de qué valor es.';
    else if (op.kind === 'split') {
      if (!(op.splitFrom > 0 && op.splitTo > 0)) bad = 'La proporción del desdoblamiento no se entiende.';
    } else if (!(op.qty > 0)) bad = op.kind === 'income' ? 'El importe no es válido.' : 'La cantidad no es válida.';
    else if (op.kind !== 'income' && !(op.price > 0)) bad = op.price === 0 ? 'El precio es cero (derechos, canjes o regalos).' : 'El precio no es válido.';
    else if (!op.cur) bad = 'No dice en qué divisa está.';
    else if (!Number.isFinite(op.fee)) bad = 'La comisión no se entiende.';
    else if (op.withholding != null && !(op.withholding >= 0 && op.withholding <= op.qty + EPS)) bad = 'La retención no cuadra con el importe del dividendo.';
    if (bad) c.skip(op.line, whatOf(op), bad, op.date || '');
    else ops.push(op);
  }
  // Un abono de comisión rebaja lo pagado (o sube lo cobrado): va en el precio.
  ops = ops.map((op) => {
    if (op.kind === 'income' || op.kind === 'split' || !(op.fee < 0)) return op;
    if (op.feeCur !== op.cur) return { ...op, fee: 0, notes: [...op.notes, 'El abono de comisión viene en otra divisa y no se ha contado.'] };
    const total = op.qty * op.price + (op.kind === 'buy' ? op.fee : -op.fee);
    return total > 0 ? { ...op, price: total / op.qty, fee: 0, notes: [...op.notes, 'El abono de comisión va incluido en el precio.'] } : { ...op, fee: 0 };
  });
  const at = (o) => `${o.date} ${o.time}`;
  if (ops.length > 1 && at(ops[0]) > at(ops[ops.length - 1])) ops.reverse();
  ops = ops
    .map((o, i) => [o, i])
    .sort(([a, i], [b, j]) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : i - j))
    .map(([o], i) => ({ ...o, key: `op${i}` }));
  c.skipped.sort((a, b) => a.line - b.line);
  return { ops, skipped: c.skipped };
}

// Busca una columna por su nombre ya normalizado (cadena exacta o expresión).
const col = (head, ...tests) => {
  for (const t of tests) {
    const i = head.findIndex((h) => (typeof t === 'string' ? h === t : t.test(h)));
    if (i >= 0) return i;
  }
  return -1;
};

// ---------- Degiro ----------

function degiroTradeCols(head) {
  const k = {
    date: col(head, 'fecha', 'date', 'datum'),
    time: col(head, 'hora', 'time', 'tijd', 'uhrzeit'),
    product: col(head, 'producto', 'product', 'produkt'),
    isin: col(head, 'isin'),
    qty: col(head, 'numero', 'cantidad', 'quantity', 'number', 'aantal', 'anzahl'),
    price: col(head, 'precio', 'price', 'koers', 'kurs'),
    local: col(head, 'valor local', 'local value', 'lokale waarde'),
    fee: col(head, /^(costes de transaccion|transaction and\/or third|transaction costs|transactiekosten)/),
    autofx: col(head, /autofx/),
    order: col(head, 'id orden', 'order id', 'order-id'),
  };
  k.eur = head.findIndex((h, i) => i > k.local && /^(valor|value|waarde)( eur)?$/.test(h));
  if ([k.date, k.product, k.isin, k.qty, k.price].some((i) => i < 0)) return null;
  // El precio lleva su divisa en la columna de al lado, sin título.
  return (k.local >= 0 || k.order >= 0) && head[k.price + 1] === '' ? k : null;
}

function parseDegiroTrades(rows, h, k) {
  const c = collector();
  const body = rows.slice(h + 1);
  const numeric = [k.qty, k.price, k.local, k.eur, k.fee, k.autofx].filter((i) => i >= 0);
  const dec = inferDecimal(body.flatMap((r) => numeric.map((i) => r.cells[i]))).dec || ',';
  const loose = new Map(); // filas sin número de orden: canjes y desdoblamientos
  const list = [];
  for (const { line, cells } of body) {
    const g = (i) => (i >= 0 ? cells[i] || '' : '');
    const num = (i) => parseNumber(g(i), dec);
    const when = parseDate(`${g(k.date)} ${g(k.time)}`);
    const name = g(k.product);
    const isin = asIsin(g(k.isin));
    const qty = num(k.qty);
    if (!when) {
      c.skip(line, name, 'La fecha no se entiende.');
      continue;
    }
    if (!qty) {
      c.skip(line, name, 'No tiene cantidad: no es una compra ni una venta.', when.date);
      continue;
    }
    const cur = asCur(g(k.price + 1)) || asCur(g(k.local + 1));
    const local = k.local >= 0 ? num(k.local) : null;
    const eur = num(k.eur);
    const eurIsEur = k.eur >= 0 && (asCur(g(k.eur + 1)) || 'EUR') === 'EUR';
    let price = num(k.price);
    const notes = [];
    // En los bonos el precio es un porcentaje: manda el importe.
    if (local && price > 0 && Math.abs(Math.abs(local / qty) / price - 1) > 0.05) {
      price = Math.abs(local / qty);
      notes.push('Precio calculado a partir del importe.');
    }
    const costs = k.fee >= 0 ? num(k.fee) : 0;
    const auto = k.autofx >= 0 ? num(k.autofx) : 0;
    const op = {
      line, name, isin, notes, cur, price,
      kind: qty > 0 ? 'buy' : 'sell',
      date: when.date,
      time: when.time,
      qty: Math.abs(qty),
      fee: -((costs || 0) + (auto || 0)) || 0,
      feeCur: (k.fee >= 0 && asCur(g(k.fee + 1))) || 'EUR',
      ...(cur !== 'EUR' && eurIsEur && local && eur ? { fx: Math.abs(eur / local) } : {}),
    };
    if (Number.isNaN(costs) || Number.isNaN(auto)) op.fee = NaN;
    // A veces Degiro corre el número de orden una columna a la derecha.
    const order = k.order >= 0 ? g(k.order) || g(k.order + 1) : '';
    const ref = `degiro:${order || `${op.date} ${op.time}`}:${isin || name}:${qty}:${price}`;
    if (!order && !op.fee) {
      const slot = `${op.date} ${op.time}`;
      if (!loose.has(slot)) loose.set(slot, []);
      loose.get(slot).push({ op, ref, value: Math.abs(local || qty * price) });
    }
    list.push({ op, ref });
  }
  // Un desdoblamiento sale como venta y compra a la vez, por el mismo importe y
  // sin número de orden. Tomarlo por una venta inventaría una ganancia.
  const drop = new Set();
  const splits = new Map();
  for (const group of loose.values()) {
    for (const out of group.filter((x) => x.op.kind === 'sell')) {
      const same = (x) => x.op.kind === 'buy' && !drop.has(x.op) && Math.abs(x.value - out.value) <= 0.02 * Math.max(x.value, out.value);
      const back = group.find((x) => same(x) && x.op.isin === out.op.isin) || group.find(same);
      if (!back) continue;
      drop.add(out.op);
      drop.add(back.op);
      if (back.op.isin !== out.op.isin) {
        const why = 'Canje o cambio de ISIN: el valor pasó a llamarse de otra forma. Apúntalo a mano si te afecta.';
        c.skip(out.op.line, `Salida de ${out.op.name}`, why, out.op.date);
        c.skip(back.op.line, `Entrada de ${back.op.name}`, why, back.op.date);
      } else if (Math.abs(back.op.qty - out.op.qty) < EPS) {
        c.skip(out.op.line, out.op.name, 'Salida y entrada de lo mismo: no cambia nada.', out.op.date);
      } else {
        const { line, name, isin, date, time, cur } = out.op;
        splits.set(out.op, { op: { line, name, isin, date, time, cur, kind: 'split', splitFrom: out.op.qty, splitTo: back.op.qty }, ref: `${out.ref}:split` });
      }
    }
  }
  for (const { op, ref } of list) {
    if (splits.has(op)) c.add(splits.get(op).op, splits.get(op).ref);
    else if (/non tradeable/i.test(op.name)) c.skip(op.line, op.name, 'Derechos no negociables: no son una compra.', op.date);
    else if (!drop.has(op)) c.add(op, ref);
  }
  return finish(c);
}

function degiroAccountCols(head) {
  const k = {
    date: col(head, 'fecha', 'date', 'datum'),
    product: col(head, 'producto', 'product', 'produkt'),
    isin: col(head, 'isin'),
    desc: col(head, 'descripcion', 'description', 'omschrijving'),
    change: col(head, 'variacion', 'change', 'mutatie'),
    balance: col(head, 'saldo', 'balance'),
  };
  return Object.values(k).every((i) => i >= 0) && head[k.change + 1] === '' ? k : null;
}

// Un dividendo que el bróker anula o corrige otro día viene en negativo: se descuenta
// del cobro que corrige (el del mismo importe o, si no, el último anterior que lo cubra).
function netReversals(c, pays, same) {
  const list = [...pays.entries()].sort(([, a], [, b]) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const [id, r] of list) {
    if (!(round(r.gross) < 0)) continue;
    const prior = list.filter(([, p]) => p !== r && p.cur === r.cur && same(p, r) && p.date <= r.date && round(p.gross + r.gross) >= 0 && p.gross > 0).map(([, p]) => p);
    const hit = prior.findLast((p) => Math.abs(p.gross + r.gross) < 0.005) || prior.at(-1);
    if (!hit) continue;
    hit.gross += r.gross;
    hit.tax += r.tax;
    if (r.taxEs) hit.taxEs = (hit.taxEs || 0) + r.taxEs;
    hit.fixed = true;
    pays.delete(id);
    c.skip(r.line, `Corrección de ${r.name || r.symbol || r.isin}`, `Descontada del dividendo del ${hit.date.split('-').reverse().join('/')}.`, r.date);
  }
}
const VOIDED = 'El bróker lo anuló después con una corrección.';
const ORPHAN = 'Anula un dividendo que no está en este archivo: bórralo a mano si lo tienes apuntado.';

// El extracto de la cuenta de Degiro: de aquí salen los dividendos, que no están
// en el de transacciones. Las compras y ventas se leen de aquel.
function parseDegiroAccount(rows, h, k) {
  const c = collector();
  const body = rows.slice(h + 1);
  const dec = inferDecimal(body.map((r) => r.cells[k.change + 1])).dec || ',';
  const pays = new Map();
  for (const { line, cells } of body) {
    const desc = cells[k.desc] || '';
    const d = norm(desc);
    const when = parseDate(cells[k.date]);
    const date = when?.date || '';
    const isin = asIsin(cells[k.isin]);
    const name = cells[k.product] || '';
    const cur = asCur(cells[k.change]);
    const amount = parseNumber(cells[k.change + 1], dec);
    const tax = /retencion.*dividendo|impuesto sobre (los )?dividendo|dividendbelasting|dividend tax|withholding tax/.test(d);
    const pay = !tax && /^dividendo?\b/.test(d);
    if (tax || pay) {
      if (!when || !cur || !amount || (!isin && !name)) {
        c.skip(line, `${desc} ${name}`, 'Falta la fecha, el valor o el importe.', date);
        continue;
      }
      const id = `${isin || name}:${cur}:${date}`;
      if (!pays.has(id)) pays.set(id, { line, isin, name, cur, date, gross: 0, tax: 0 });
      const p = pays.get(id);
      if (tax) p.tax -= amount;
      else p.gross += amount;
    } else if (/^(compra|venta|buy|sell|koop|verkoop)\b/.test(d)) {
      c.skip(line, desc, 'Las compras y ventas se leen del archivo «Transacciones» de Degiro: importa también ese.', date);
    } else if (/coste|transactiekosten|transaction|comision|fee|kosten/.test(d)) {
      c.skip(line, desc, FEE_ALONE, date);
    } else c.skip(line, desc || name, CASH_MOVE, date);
  }
  netReversals(c, pays, (a, b) => (a.isin || a.name) === (b.isin || b.name));
  for (const [id, p] of pays) {
    const gross = round(p.gross);
    const wh = round(p.tax);
    if (gross <= 0) c.skip(p.line, `Dividendo de ${p.name}`, p.fixed ? VOIDED : gross < 0 ? ORPHAN : 'Falta el cobro en este archivo.', p.date);
    else c.add({ line: p.line, kind: 'income', isin: p.isin, name: p.name, date: p.date, qty: gross, price: 1, cur: p.cur, withholding: Math.max(0, wh) }, `degiro-dividendo:${id}`);
  }
  return finish(c);
}

const FEE_ALONE = 'Comisión suelta: la app solo guarda las comisiones de cada compra o venta.';
const CASH_MOVE = 'Movimiento de efectivo: no es una operación con un valor.';
const round = (v, d = 8) => Math.round(v * 10 ** d) / 10 ** d;

// ---------- Trade Republic ----------

const TR_WHY = [
  [/INTEREST|INTERES/, 'Intereses: la app no los guarda como operación.'],
  [/CARD|KINDERGELD|SAVEBACK/, 'Movimiento de la tarjeta: no es una operación con un valor.'],
  [/TRANSFER|INBOUND|OUTBOUND|INPAYMENT|PAYMENT/, CASH_MOVE],
  [/TAX|TILG|SEC_ACCOUNT/, 'Ajuste de impuestos del bróker, sin una operación detrás.'],
  [/^FEE$/, FEE_ALONE],
  [/SPLIT/, 'Desdoblamiento: apúntalo en la ficha del valor («Desdoblamiento»).'],
  [/MERGER|EXCHANGE|SPIN|WARRANT|MATURITY|REDEMPTION|LIQUIDATION/, 'Operación de la empresa (fusión, canje, vencimiento…): apúntala a mano si te afecta.'],
  [/GIFT|BONUS|STOCKPERK|REFERRAL|RECEIPT/, 'Regalo o entrega sin compra: no dice cuánto pagaste.'],
];

function parseTradeRepublic(rows, h, head) {
  const c = collector();
  const at = Object.fromEntries(
    ['datetime', 'date', 'category', 'type', 'asset_class', 'name', 'symbol', 'shares', 'price', 'amount', 'fee', 'tax', 'currency', 'description', 'transaction_id'].map((n) => [n, head.indexOf(n)])
  );
  const divs = [];
  for (const { line, cells } of rows.slice(h + 1)) {
    const g = (n) => (at[n] >= 0 ? cells[at[n]] || '' : '');
    const type = upper(g('type'));
    const clock = parseDate(g('datetime'));
    const date = parseDate(g('date'))?.date || clock?.date || '';
    const what = g('name') || g('description') || type;
    const cls = upper(g('asset_class'));
    let symbol = upper(g('symbol'));
    const isin = cls === 'CRYPTO' ? '' : asIsin(symbol);
    // Las criptos llevan un código propio con el símbolo dentro: XF000BTC0017.
    const xf = symbol.match(/^XF000([A-Z]{3})\d{4}$/);
    if (xf) symbol = xf[1];
    const shares = parseNumber(g('shares'));
    const amount = parseNumber(g('amount'));
    const fee = parseNumber(g('fee')) || 0;
    const tax = parseNumber(g('tax')) || 0;
    const base = {
      line, date, isin,
      symbol: isin ? '' : symbol,
      name: g('name'),
      cls: cls === 'CRYPTO' ? 'crypto' : 'stock',
      time: clock?.date === date ? clock.time : '',
      cur: asCur(g('currency')),
    };
    const ref = `traderepublic:${g('transaction_id') || [g('datetime'), type, symbol, g('shares'), g('amount')].join(':')}`;
    const trade = /^(PRIVATE_MARKET_)?(BUY|SELL)$/.exec(type);
    const isDiv = /^(DIVIDEND|DISTRIBUTION|DIVIDEND_EQUIVALENT_PAYMENT)$/.test(type);
    if ((trade || isDiv) && /BOND|DERIVATIVE|WARRANT/.test(cls)) {
      c.skip(line, what, 'Bono o derivado: la app lleva acciones, ETF, fondos y cripto.', date);
    } else if (trade) {
      const kind = trade[2] === 'BUY' ? 'buy' : 'sell';
      const notes = [];
      if (tax < 0) notes.push(kind === 'buy' ? 'La comisión incluye el impuesto de la compra.' : 'El impuesto que retuvo el bróker en la venta no se guarda.');
      c.add({
        ...base, kind, notes,
        qty: Math.abs(shares ?? NaN),
        price: parseNumber(g('price')) ?? Math.abs(amount / shares),
        fee: -fee - (kind === 'buy' ? tax : 0) || 0,
      }, ref);
    } else if (isDiv) divs.push({ base, amount, tax, shares, what, ref });
    else c.skip(line, what, TR_WHY.find(([re]) => re.test(type))?.[1] || `Tipo de movimiento que no conozco (${clip(type || 'vacío', 40)}).`, date);
  }
  // Una corrección repite el dividendo en negativo: se anulan entre sí.
  for (const d of divs) {
    if (!(d.amount < 0)) continue;
    const twin = divs.find((x) => !x.off && x.amount > 0 && Math.abs(x.amount + d.amount) < 0.005 && x.base.isin === d.base.isin && x.shares === d.shares);
    d.off = true;
    if (twin) {
      twin.off = true;
      c.skip(twin.base.line, `Dividendo de ${twin.what}`, 'El bróker lo anuló después con una corrección.', twin.base.date);
    }
    c.skip(d.base.line, `Corrección de ${d.what}`, twin ? 'Anula un dividendo anterior.' : 'Anula un dividendo que no está en este archivo: bórralo a mano si lo tienes apuntado.', d.base.date);
  }
  for (const d of divs) if (!d.off) c.add({ ...d.base, kind: 'income', qty: d.amount, price: 1, withholding: Math.max(0, -d.tax) }, d.ref);
  return finish(c);
}

// ---------- Interactive Brokers (extracto de actividad) ----------

const IB = {
  trades: ['trades', 'operaciones'],
  dividends: ['dividends', 'dividendos'],
  tax: ['withholding tax', 'retencion de impuestos'],
  info: ['financial instrument information', 'informacion de instrumento financiero'],
};
const ibSection = (cells) => Object.keys(IB).find((k) => IB[k].includes(norm(cells[0])));

function parseIbkr(rows) {
  const c = collector();
  const trades = [];
  const instruments = new Map();
  const pays = new Map();
  let head = [];
  for (const { line, cells } of rows) {
    const section = ibSection(cells);
    if (!section) continue;
    if (cells[1] === 'Header') head = cells.map(norm);
    if (cells[1] !== 'Data') continue;
    const g = (...names) => {
      const i = col(head, ...names);
      return i >= 0 ? cells[i] || '' : '';
    };
    const cur = asCur(g('currency', 'divisa'));
    if (section === 'info') {
      const isin = asIsin(g('security id', 'id. de seguridad'));
      // Un valor puede traer varios símbolos: "BRK B, BRKB".
      for (const s of g('symbol', 'simbolo').split(',')) {
        if (s.trim()) instruments.set(upper(s), { isin, name: g('description', 'descripcion') });
      }
    } else if (section === 'trades') {
      trades.push({
        line, cur,
        level: norm(g('datadiscriminator')),
        category: norm(g('asset category', 'categoria de activo')),
        symbol: upper(g('symbol', 'simbolo')),
        when: parseDate(g('date/time', 'fecha/hora')),
        qty: parseNumber(g('quantity', 'cantidad')),
        price: parseNumber(g('t. price', 'precio trans.')),
        fee: parseNumber(g('comm/fee', 'tarifa/com.', 'comm in eur', 'com. en eur')) ?? 0,
        code: g('code', 'codigo'),
      });
    } else {
      const desc = g('description', 'descripcion');
      const when = parseDate(g('date', 'fecha'));
      if (!cur || !when) continue; // totales de la sección
      const amount = parseNumber(g('amount', 'cantidad'));
      const m = desc.match(/^([^()]{1,30}?)\s*\(([A-Z0-9]+)\)/i);
      if (!m || !amount) {
        c.skip(line, desc, 'No dice de qué valor es o le falta el importe.', when.date);
        continue;
      }
      const symbol = upper(m[1]);
      const id = `${symbol}:${cur}:${when.date}`;
      if (!pays.has(id)) pays.set(id, { line, symbol, isin: asIsin(m[2]), cur, date: when.date, gross: 0, tax: 0, taxEs: 0, known: true });
      const p = pays.get(id);
      if (section === 'tax') {
        // La descripción acaba en el país que retiene: «… - US Tax».
        const country = desc.match(/- ([A-Z]{2}) (?:tax|impuesto)\b/i)?.[1].toUpperCase();
        p.tax -= amount;
        if (country === 'ES') p.taxEs -= amount;
        if (!country) p.known = false;
      } else p.gross += amount;
    }
  }
  // Cada orden puede venir además partida en ejecuciones y lotes: se cuenta una vez.
  const levels = new Set(trades.map((t) => t.level));
  const level = ['order', 'trade', 'execution'].find((l) => levels.has(l));
  for (const t of trades) {
    if (t.level !== level) continue;
    const date = t.when?.date || '';
    if (!['stocks', 'acciones'].includes(t.category)) {
      const why = /^for|^f.rex/.test(t.category) ? 'Cambio de divisas: no es una operación con un valor.' : 'Opciones, bonos y otros productos no se importan: la app lleva acciones, ETF y fondos.';
      c.skip(t.line, t.symbol, why, date);
      continue;
    }
    if (t.code.split(/[;,\s]+/).includes('Ca')) {
      c.skip(t.line, t.symbol, 'Operación cancelada por el bróker.', date);
      continue;
    }
    const info = instruments.get(t.symbol) || {};
    c.add({
      line: t.line,
      kind: t.qty < 0 ? 'sell' : 'buy',
      symbol: t.symbol,
      isin: info.isin || '',
      name: info.name || t.symbol,
      date,
      time: t.when?.time || '',
      qty: Math.abs(t.qty ?? NaN),
      price: t.price ?? NaN,
      cur: t.cur,
      fee: -t.fee || 0,
    }, `ibkr:${date} ${t.when?.time}:${t.symbol}:${t.qty}:${t.price}`);
  }
  netReversals(c, pays, (a, b) => a.symbol === b.symbol);
  for (const [id, p] of pays) {
    const info = instruments.get(p.symbol) || {};
    const gross = round(p.gross);
    const name = info.name || p.symbol;
    if (gross <= 0) c.skip(p.line, `Dividendo de ${name}`, p.fixed ? VOIDED : gross < 0 ? ORPHAN : 'Retención sin su dividendo en este archivo.', p.date);
    else c.add({ line: p.line, kind: 'income', symbol: p.symbol, isin: info.isin || p.isin, name, date: p.date, qty: gross, price: 1, cur: p.cur, withholding: Math.max(0, round(p.tax)), ...(p.known ? { withholdingEs: Math.max(0, round(p.taxEs)) } : {}) }, `ibkr-dividendo:${id}`);
  }
  return finish(c);
}

// ---------- Binance (historial de transacciones) ----------

const BN_TRADE = /^(buy|sell|fee|transaction (related|buy|fee|spend|sold|revenue))$/;
const BN_CONVERT = /^(binance convert|large otc trading)$/;
const BN_WHY = [
  [/reward|interest|airdrop|distribution|mining|staking|cashback|rebate|referral|commission|voucher|crypto box/, 'Recompensa o regalo: el archivo no dice cuánto valía ese día. Apúntala a mano si quieres contarla.'],
  [/transfer|subscription|redemption|savings p|purchase|launchpool/, 'Movimiento entre tus propias cuentas: no cambia lo que tienes.'],
  [/deposit|withdraw|send|add fiat/, 'Ingreso o retirada: el archivo no dice a qué precio se compró.'],
  [/buy crypto|p2p|c2c/, 'Compra con tarjeta o entre particulares: el archivo no dice cuánto pagaste. Apúntala a mano.'],
  [/small assets|dust/, 'Cambio de restos por BNB: el archivo no dice cuánto valían.'],
];

function binanceCols(head) {
  const k = { time: col(head, 'utc_time', 'time'), account: col(head, 'account'), op: col(head, 'operation'), coin: col(head, 'coin'), change: col(head, 'change') };
  return Object.values(k).every((i) => i >= 0) ? k : null;
}

// No hay una fila por operación sino una por moneda que entra o sale: se juntan
// las del mismo segundo (o de los dos siguientes, si a la primera le falta pareja).
function parseBinance(rows, h, k, head) {
  const c = collector();
  const utc = head[k.time] === 'utc_time';
  const moves = [];
  for (const { line, cells } of rows.slice(h + 1)) {
    const operation = cells[k.op] || '';
    const o = norm(operation);
    const when = parseDate(cells[k.time], 'ymd', { utc });
    const coin = upper(cells[k.coin]);
    const change = parseNumber(cells[k.change]);
    const what = `${operation || 'Movimiento'} ${coin}`;
    const kind = BN_TRADE.test(o) ? 'trade' : BN_CONVERT.test(o) ? 'convert' : null;
    if (/futures|margin/i.test(cells[k.account])) c.skip(line, what, 'Futuros o margen: la app no los lleva.', when?.date);
    else if (!kind) c.skip(line, what, BN_WHY.find(([re]) => re.test(o))?.[1] || 'Tipo de movimiento que no conozco.', when?.date);
    else if (!when || !coin || !change) c.skip(line, what, 'Falta la fecha, la moneda o la cantidad.', when?.date);
    else moves.push({ line, kind, coin, change, fee: /fee$/.test(o), when, raw: cells[k.time], sec: Date.parse(`${when.date}T${when.time || '00:00:00'}Z`) / 1000, account: norm(cells[k.account]) });
  }
  const groups = [];
  const lanes = new Map();
  for (const m of [...moves].sort((a, b) => a.sec - b.sec)) {
    const lane = `${m.kind}:${m.account}`;
    const g = lanes.get(lane);
    const legs = g?.filter((x) => !x.fee);
    const paired = g && legs.some((x) => x.change > 0) && legs.some((x) => x.change < 0);
    if (g && (m.sec === g[0].sec || (!paired && m.sec - g[0].sec <= 2))) g.push(m);
    else {
      const ng = [m];
      lanes.set(lane, ng);
      groups.push(ng);
    }
  }
  for (const g of groups) binanceTrade(c, g);
  return finish(c);
}

function binanceTrade(c, g) {
  const net = new Map();
  const fees = new Map();
  for (const m of g) (m.fee ? fees : net).set(m.coin, ((m.fee ? fees : net).get(m.coin) || 0) + (m.fee ? -m.change : m.change));
  const ins = [...net].filter(([, v]) => v > EPS / 1000);
  const outs = [...net].filter(([, v]) => v < -EPS / 1000);
  const { line, when, raw } = g[0];
  const coins = [...new Set(g.map((m) => m.coin))].join(' y ');
  if (ins.length !== 1 || outs.length !== 1) {
    const why = !ins.length || !outs.length ? 'Le falta la otra mitad: qué diste o qué recibiste a cambio.' : 'Varias monedas en el mismo segundo: no se sabe cuál se cambió por cuál.';
    for (const m of g) c.skip(m.line, `${m.fee ? 'Comisión' : 'Cambio'} ${m.coin}`, why, when.date);
    return;
  }
  const [inCoin, got] = ins[0];
  const [outCoin, neg] = outs[0];
  const gave = -neg;
  const feeOf = (coin) => fees.get(coin) || 0;
  const base = { line, cls: 'crypto', date: when.date, time: when.time };
  const swap = `binance:${raw}:${outCoin}:${inCoin}:${round(gave, 12)}`;
  const leg = (kind, coin, qty, price, cur, fee, notes) =>
    c.add({ ...base, kind, ...(notes ? { swap } : {}), symbol: coin, name: coin, qty: round(qty, 12), price, cur, fee, notes: feeOf(coin) > 0 ? [...(notes || []), `La comisión se cobró en ${coin} y ya va descontada.`] : notes || [] }, `binance:${raw}:${coin}:${round(kind === 'buy' ? got : -gave, 12)}`);
  const other = [...fees].filter(([coin, v]) => coin !== inCoin && coin !== outCoin && v > 0);

  if (FIAT.has(inCoin) && FIAT.has(outCoin)) c.skip(line, coins, 'Cambio de divisas: no es una operación con un valor.', when.date);
  else if (FIAT.has(outCoin)) leg('buy', inCoin, got - feeOf(inCoin), gave / (got - feeOf(inCoin)), outCoin, feeOf(outCoin));
  else if (FIAT.has(inCoin)) leg('sell', outCoin, gave + feeOf(outCoin), got / (gave + feeOf(outCoin)), inCoin, feeOf(inCoin));
  else if (STABLE[outCoin]) {
    // Pagar con USDT es vender USDT y comprar lo otro por el mismo valor: lo que
    // sale de una mitad es exactamente lo que entra en la otra.
    const note = [`Permuta de ${outCoin} por ${inCoin}, contando 1 ${outCoin} = 1 ${STABLE[outCoin]}.`];
    leg('sell', outCoin, gave + feeOf(outCoin), 1, STABLE[outCoin], feeOf(outCoin), note);
    leg('buy', inCoin, got - feeOf(inCoin), gave / (got - feeOf(inCoin)), STABLE[outCoin], 0, note);
  } else if (STABLE[inCoin]) {
    const note = [`Permuta de ${outCoin} por ${inCoin}, contando 1 ${inCoin} = 1 ${STABLE[inCoin]}.`];
    leg('sell', outCoin, gave + feeOf(outCoin), got / (gave + feeOf(outCoin)), STABLE[inCoin], feeOf(inCoin), note);
    leg('buy', inCoin, got - feeOf(inCoin), 1, STABLE[inCoin], 0, note);
  } else {
    c.skip(line, `Permuta de ${outCoin} por ${inCoin}`, 'Permuta entre dos criptos: el archivo no dice cuánto valían en euros. Apúntala a mano.', when.date);
    return;
  }
  for (const [coin] of other) c.skip(g.find((m) => m.fee && m.coin === coin).line, `Comisión en ${coin}`, `Comisión pagada en ${coin}: no se resta de tu saldo de ${coin}.`, when.date);
}

// ---------- Coinbase ----------

function coinbaseCols(head) {
  const k = {
    id: col(head, 'id'),
    time: col(head, 'timestamp'),
    type: col(head, 'transaction type'),
    asset: col(head, 'asset'),
    qty: col(head, 'quantity transacted'),
    cur: col(head, 'price currency', 'spot price currency'),
    price: col(head, /^([a-z]{3} )?(spot )?price at transaction$/),
    sub: col(head, /^([a-z]{3} )?subtotal$/),
    fee: col(head, /^([a-z]{3} )?fees( and\/or spread)?$/),
    notes: col(head, 'notes'),
  };
  if ([k.time, k.type, k.asset, k.qty, k.price].some((i) => i < 0)) return null;
  k.fixedCur = k.cur < 0 ? asCur(head[k.price].slice(0, 3)) : '';
  return k;
}

const CB_WHY = [
  [/reward|earn|income|interest|inflation|rebate|learning/, 'Recompensa o regalo: no es una compra. Apúntala a mano si quieres contarla.'],
  [/send|receive|deposit|withdrawal|transfer/, 'Envío o recepción: no dice a qué precio se compró.'],
  [/subscription|debit|card|fee/, 'Pago o cargo de Coinbase: no es una operación con un valor.'],
];

function parseCoinbase(rows, h, k) {
  const c = collector();
  for (const { line, cells } of rows.slice(h + 1)) {
    const g = (i) => (i >= 0 ? cells[i] || '' : '');
    const type = g(k.type);
    const t = norm(type);
    const asset = upper(g(k.asset));
    const when = parseDate(g(k.time), 'mdy');
    const date = when?.date || '';
    const qty = Math.abs(parseNumber(g(k.qty)) ?? NaN);
    const cur = k.fixedCur || asCur(g(k.cur));
    const sub = Math.abs(parseNumber(g(k.sub)) || 0);
    const price = sub > 0 ? sub / qty : Math.abs(parseNumber(g(k.price)) ?? NaN);
    const fee = Math.abs(parseNumber(g(k.fee)) ?? 0);
    const base = { line, cls: 'crypto', symbol: asset, name: asset, date, time: when?.time || '', qty, price, cur, fee, notes: [] };
    const ref = `coinbase:${g(k.id) || [g(k.time), asset, g(k.qty)].join(':')}`;
    const trade = t.match(/^(?:advanced? trade )?(buy|sell)$/);
    if (FIAT.has(asset)) c.skip(line, `${type} ${asset}`, CASH_MOVE, date);
    else if (trade) {
      const paid = g(k.notes).match(/ (?:for|to) [\d.,]+ ([A-Z0-9]{2,10})\b/)?.[1];
      if (paid && paid !== cur && !FIAT.has(paid)) base.notes.push(`Se cambió por ${paid}, pero el saldo de ${paid} no se toca.`);
      c.add({ ...base, kind: trade[1] }, ref);
    } else if (t === 'convert') {
      const m = g(k.notes).match(/^Converted [\d.,]+ \S+ to ([\d.,]+) ([A-Z0-9]{2,10})\b/i);
      const got = m ? parseNumber(m[1]) : null;
      if (!got || !(sub > 0)) {
        c.skip(line, `Cambio de ${asset}`, 'No dice por qué cripto se cambió o cuánto valía.', date);
        continue;
      }
      const to = upper(m[2]);
      const notes = [`Permuta de ${asset} por ${to}, con el valor que da Coinbase.`];
      c.add({ ...base, kind: 'sell', fee: 0, notes, swap: ref }, `${ref}:sale`);
      c.add({ ...base, kind: 'buy', symbol: to, name: to, qty: got, price: sub / got, fee: 0, notes, swap: ref }, `${ref}:entra`);
    } else c.skip(line, `${type} ${asset}`, CB_WHY.find(([re]) => re.test(t))?.[1] || 'Tipo de movimiento que no conozco.', date);
  }
  return finish(c);
}

// ---------- detección ----------

export const FORMATS = [
  { id: 'degiro', name: 'Degiro', file: 'Transacciones, y Cuenta para los dividendos' },
  { id: 'traderepublic', name: 'Trade Republic', file: 'Exportación de transacciones' },
  { id: 'ibkr', name: 'Interactive Brokers', file: 'Extracto de actividad' },
  { id: 'binance', name: 'Binance', file: 'Historial de transacciones' },
  { id: 'coinbase', name: 'Coinbase', file: 'Historial de transacciones' },
];

function detect(rows) {
  if (rows.some((r) => r.cells[1] === 'Header' && ibSection(r.cells) === 'trades')) {
    return { id: 'ibkr', label: 'Interactive Brokers · Extracto de actividad', run: () => parseIbkr(rows) };
  }
  for (let h = 0; h < Math.min(rows.length, 30); h++) {
    const head = rows[h].cells.map(norm);
    if (head.length < 5) continue;
    let k;
    if (['datetime', 'category', 'type', 'shares', 'amount', 'currency'].every((n) => head.includes(n))) {
      return { id: 'traderepublic', label: 'Trade Republic · Transacciones', run: () => parseTradeRepublic(rows, h, head) };
    }
    if ((k = degiroTradeCols(head))) return { id: 'degiro', label: 'Degiro · Transacciones', run: () => parseDegiroTrades(rows, h, k) };
    if ((k = degiroAccountCols(head))) return { id: 'degiro', label: 'Degiro · Cuenta', run: () => parseDegiroAccount(rows, h, k) };
    if ((k = binanceCols(head))) return { id: 'binance', label: 'Binance · Historial de transacciones', run: () => parseBinance(rows, h, k, head) };
    if ((k = coinbaseCols(head))) return { id: 'coinbase', label: 'Coinbase · Historial de transacciones', run: () => parseCoinbase(rows, h, k) };
  }
  return null;
}

// Lee el texto y, si las cabeceras son de un formato conocido, lo interpreta.
// format === null: hay que asignar las columnas a mano.
export function analyze(text) {
  const delimiter = guessDelimiter(text);
  let firstError = null;
  for (const d of [delimiter, ...DELIMITERS.filter((x) => x !== delimiter)]) {
    let rows;
    try {
      rows = parseCsv(text, d);
    } catch (e) {
      if (d === delimiter) firstError = e;
      continue;
    }
    const f = detect(rows);
    if (f) return { format: f.id, label: f.label, rows, delimiter: d, ...f.run() };
  }
  if (firstError) throw firstError;
  const rows = parseCsv(text, delimiter);
  const wide = Math.max(...rows.map((r) => r.cells.length));
  if (rows.length < 2 || wide < 3) {
    throw new ImportError('No encuentro una tabla con operaciones en este archivo. Tiene que ser un CSV con una fila por operación.');
  }
  return { format: null, label: '', rows, delimiter };
}

// ---------- asignación manual de columnas ----------

export const FIELDS = [
  { key: 'date', label: 'Fecha', need: true },
  { key: 'type', label: 'Tipo de operación' },
  { key: 'isin', label: 'ISIN' },
  { key: 'symbol', label: 'Símbolo' },
  { key: 'name', label: 'Nombre' },
  { key: 'qty', label: 'Cantidad' },
  { key: 'price', label: 'Precio por unidad' },
  { key: 'amount', label: 'Importe sin comisión' },
  { key: 'fee', label: 'Comisión' },
  { key: 'withholding', label: 'Retención' },
  { key: 'withholdingEs', label: 'Retención española', hint: 'Solo si va en su propia columna: se suma a la otra.' },
  { key: 'currency', label: 'Divisa' },
];
const NUMERIC = ['qty', 'price', 'amount', 'fee', 'withholding', 'withholdingEs'];

const GUESS = {
  date: /^(fecha( (de )?(operacion|ejecucion|valor))?|date|datum|dia|(trade|transaction|execution) ?date|datetime|timestamp|time|date ?\(utc\)|fecha\/hora|date\/time)$/,
  type: /^(tipo( de)? ?(operacion|movimiento|transaccion)?|operacion|movimiento|type|transaction type|action|accion|side|buy\/sell|sentido|kind)$/,
  isin: /isin/,
  symbol: /^(simbolo|symbol|ticker|activo|asset|coin|moneda|par|pair|codigo)$/,
  name: /^(nombre|name|producto|product|valor|titulo|instrument(o)?|security|empresa|fondo|descripcion|description|concepto)$/,
  qty: /^(cantidad|quantity|qty|unidades|units|titulos|acciones|participaciones|shares|numero|number|no\. of shares|n. (de )?titulos|executed|volume|volumen|size)$/,
  price: /^(precio( (por |de )?(unidad|unitario|titulo|accion|compra|ejecucion))?|price( ?\/ ?share| per (share|unit))?|unit ?price|tradeprice|cambio|cotizacion|kurs|koers|valor liquidativo)$/,
  amount: /^(importe( (bruto|total|efectivo))?|efectivo|amount|total|gross( amount)?|subtotal|value|trademoney|bruto)$/,
  fee: /^(comision(es)?|gastos|fees?|commissions?|costes?|corretaje|ibcommission|comm\/fee)$/,
  withholding: /^(retencion(es)?|withholding( tax)?|impuestos?|tax(es)?)$/,
  withholdingEs: /^(irpf|retencion(es)? (en )?(destino|irpf|espan\w*|espana)|retencion (de |del )?irpf)$/,
  currency: /^(divisa|currency|moneda (de )?(cotizacion|operacion)|currencyprimary|cur|ccy|waehrung|wahrung)$/,
};

const guessMap = (cells) => {
  const head = cells.map(norm);
  const map = {};
  const used = new Set();
  for (const { key } of FIELDS) {
    const i = head.findIndex((x, j) => !used.has(j) && GUESS[key].test(x));
    if (i >= 0) {
      map[key] = i;
      used.add(i);
    }
  }
  return map;
};

// Fila de títulos más probable (suele haber líneas sueltas por encima) y qué
// columna es cada cosa. header -1 = el archivo no tiene títulos.
export function guessLayout(rows) {
  let best = { header: 0, map: {}, score: 0 };
  for (let h = 0; h < Math.min(rows.length, 30); h++) {
    const map = guessMap(rows[h].cells);
    const score = Object.keys(map).length;
    if (score > best.score) best = { header: h, map, score };
  }
  if (!best.score) {
    const wide = Math.max(...rows.map((r) => r.cells.length));
    const h = rows.findIndex((r) => r.cells.length === wide);
    // Si la primera fila ancha ya trae una fecha, son datos y no títulos.
    best.header = rows[h].cells.some((x) => parseDate(x)) && h === 0 ? -1 : h;
  }
  // «Moneda» puede ser la cripto o la divisa: lo dice lo que hay debajo.
  const s = best.map.symbol;
  if (best.header >= 0 && s != null && best.map.currency == null && /^moneda$/.test(norm(rows[best.header].cells[s]))) {
    const seen = rows.slice(best.header + 1).map((r) => r.cells[s]).filter(Boolean);
    if (seen.length && seen.every((x) => asCur(x) === 'GBp' || FIAT.has(upper(x)))) {
      best.map = { ...best.map, currency: s };
      delete best.map.symbol;
    }
  }
  return { header: best.header, map: best.map };
}
export { guessMap };

const TYPE_WORDS = [
  ['income', /divid|cupon|coupon|distribu/],
  ['sell', /^(v|s|vta)$|vent|sell|sold|verkauf|verkoop|reembolso|reemb/],
  ['buy', /^(c|b|cpa)$|compra|buy|bought|kauf|koop|suscrip|aportac/],
  ['fee', /comisi|fee|commission|gasto|custodia/],
];
export const guessType = (v) => TYPE_WORDS.find(([, re]) => re.test(norm(v)))?.[0] || 'skip';

// Valores distintos de la columna «tipo», para que la persona diga qué es cada uno.
export function typeValues(rows, header, index) {
  const count = new Map();
  if (index == null) return [];
  for (const r of rows.slice(header + 1)) {
    const v = r.cells[index] || '';
    count.set(v, (count.get(v) || 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]).map(([value, n]) => ({ value, n, guess: guessType(value) }));
}

// Lo que se deduce de los datos con esa asignación: decimales y orden de fecha.
export function inferOptions(rows, header, map, delimiter) {
  const body = rows.slice(header + 1);
  const nums = NUMERIC.filter((f) => map[f] != null).flatMap((f) => body.map((r) => r.cells[map[f]]));
  const d = inferDecimal(nums);
  const o = map.date != null ? inferDateOrder(body.map((r) => r.cells[map.date])) : { order: 'dmy', unsure: false };
  return { dec: d.dec || (delimiter === ',' ? '.' : ','), decUnsure: !d.dec && d.unsure, order: o.order, orderUnsure: o.unsure };
}

// Qué falta por asignar para poder leer el archivo ('' = nada).
export function mappingGap(map) {
  if (map.date == null) return 'Elige la columna de la fecha.';
  if (map.isin == null && map.symbol == null && map.name == null) return 'Elige al menos una columna que diga de qué valor es: ISIN, símbolo o nombre.';
  if (map.qty == null && map.amount == null) return 'Elige la columna de la cantidad.';
  if (map.price == null && map.amount == null) return 'Elige la columna del precio o la del importe.';
  return '';
}

// opts: { cls, dec, order, currency, types: Map(valor → buy|sell|income|fee|skip) }
export function parseGeneric(rows, header, map, opts) {
  const c = collector();
  const fees = [];
  for (const { line, cells } of rows.slice(header + 1)) {
    const g = (f) => (map[f] != null ? cells[map[f]] || '' : '');
    const num = (f) => parseNumber(g(f), opts.dec);
    const when = parseDate(g('date'), opts.order);
    const date = when?.date || '';
    const name = g('name');
    const isin = asIsin(g('isin')) || asIsin(g('symbol'));
    const symbol = asIsin(g('symbol')) ? '' : upper(g('symbol')).slice(0, 24);
    const what = `${g('type')} ${name || symbol || isin}`.trim() || cells.filter((x) => x && Number.isNaN(parseNumber(x, opts.dec))).slice(0, 3).join(' · ') || 'Fila sin nombre';
    const qty = num('qty');
    const amount = num('amount');
    let kind;
    if (map.type != null) {
      kind = opts.types?.get(g('type')) ?? guessType(g('type'));
      if (kind === 'skip') {
        c.skip(line, what, g('type') ? `Tipo «${clip(g('type'), 40)}» marcado como «no importar».` : 'No dice qué tipo de operación es.', date);
        continue;
      }
    } else kind = qty < 0 ? 'sell' : 'buy'; // sin columna de tipo manda el signo
    if (!when) {
      c.skip(line, what, g('date') ? 'La fecha no se entiende.' : 'No tiene fecha.');
      continue;
    }
    const cur = asCur(g('currency')) || (g('currency') ? '' : opts.currency);
    const ref = `csv:${date} ${when.time}:${isin || symbol || norm(name)}:${kind}:${qty ?? ''}:${num('price') ?? amount ?? ''}`;
    const base = { line, kind, isin, symbol, name: name || symbol || isin, cls: opts.cls, date, time: when.time, cur };
    if (NUMERIC.some((f) => Number.isNaN(num(f)))) {
      c.skip(line, what, 'Hay un número que no se entiende. Revisa si los decimales van con coma o con punto.', date);
    } else if (kind === 'fee') fees.push({ ...base, what, amount: Math.abs(amount ?? num('fee') ?? num('price') ?? 0) });
    else if (kind === 'income') {
      const price = num('price');
      const gross = amount ?? (price != null && qty ? price * qty : price);
      if (opts.cls === 'crypto') c.skip(line, what, 'La app no guarda dividendos ni recompensas de cripto.', date);
      else if (gross < 0) c.skip(line, what, 'Importe negativo: parece la anulación de un dividendo. Desmarca el cobro que corrige.', date);
      else {
        const es = Math.abs(num('withholdingEs') ?? 0);
        const wh = round(Math.abs(num('withholding') ?? 0) + es);
        c.add({ ...base, qty: Math.abs(gross ?? NaN), price: 1, withholding: wh, ...(map.withholdingEs != null ? { withholdingEs: es } : {}) }, ref);
      }
    } else if (kind === 'buy' && qty < 0) {
      c.skip(line, what, 'Compra con cantidad negativa: parece una anulación. Desmarca la compra que corrige.', date);
    } else {
      const q = Math.abs(qty ?? NaN);
      c.add({ ...base, qty: q, price: num('price') ?? Math.abs(amount ?? NaN) / q, fee: Math.abs(num('fee') ?? 0) }, ref);
    }
  }
  // Comisiones en su propia fila: se suman a la operación del mismo valor y día.
  for (const f of fees) {
    const mine = c.ops.filter((o) => (o.kind === 'buy' || o.kind === 'sell') && o.date === f.date && o.cur === f.cur && ((f.isin && o.isin === f.isin) || (f.symbol && o.symbol === f.symbol) || (f.name && o.name === clip(f.name))));
    if (mine.length === 1 && f.amount > 0) {
      mine[0].fee += f.amount;
      mine[0].notes = [...mine[0].notes, 'Con la comisión que venía en otra línea.'];
    } else c.skip(f.line, f.what, mine.length > 1 ? 'Comisión que podría ser de varias operaciones de ese día.' : FEE_ALONE, f.date);
  }
  return finish(c);
}

// ---------- emparejar valores con activos ----------

// Un valor por ISIN; si no lo hay, por símbolo; si no, por nombre.
export const valueKey = (op) => `${op.cls}|${op.isin || op.symbol || norm(op.name)}`;

export function listValues(ops) {
  const out = new Map();
  for (const op of ops) {
    const key = valueKey(op);
    const v = out.get(key);
    if (v) {
      v.n++;
      if (!v.symbol && op.symbol) v.symbol = op.symbol;
    } else out.set(key, { key, cls: op.cls, isin: op.isin, symbol: op.symbol, name: op.name, n: 1 });
  }
  return [...out.values()].sort((a, b) => b.n - a.n);
}

// Lo único que sale del dispositivo al buscar un valor: su ISIN, símbolo o nombre.
export const searchTerms = (v) => [...new Set([v.isin, v.symbol, v.cls === 'stock' ? v.name.slice(0, 60) : ''].filter(Boolean))];

export function matchExisting(value, assets) {
  const pool = assets.filter((a) => a.type === value.cls);
  const by = (how, test) => {
    const hits = pool.filter(test);
    return hits.length === 1 ? { asset: hits[0], by: how } : null;
  };
  return (
    (value.isin && by('isin', (a) => a.isin === value.isin)) ||
    (value.symbol &&
      by('symbol', (a) => (!a.isin || !value.isin) && [upper(a.symbol), upper(a.ySymbol), upper(a.ySymbol).split('.')[0]].includes(value.symbol))) ||
    (value.name && by('name', (a) => norm(a.name) === norm(value.name))) ||
    null
  );
}

// ---------- de `op` a operación de la bóveda ----------

const sameCur = (a, b) => a === b || (['GBp', 'GBX'].includes(a) && ['GBp', 'GBX'].includes(b));
const sig = (v) => (v ? Number(v.toPrecision(12)) : v);

export const assetCurrency = (asset, priceCache) => txCurrency(asset, priceCache);

// Divisas cuyo cambio histórico hace falta y todavía no está en la caché.
export function missingFx(ops, targetOf, fxCache) {
  const need = new Set();
  const want = (cur) => {
    const { code } = fxBase(cur);
    if (code && code !== 'EUR' && !fxCache?.[code]?.daily?.length) need.add(code);
  };
  for (const op of ops) {
    const target = targetOf(op);
    if (!target || op.kind === 'split') continue;
    want(target);
    want(op.cur);
    if (op.fee) want(op.feeCur);
  }
  return [...need];
}

// La operación en la divisa del activo, con el cambio de su día. Si el bróker da
// su propio cambio, manda ese: es lo que se pagó de verdad en euros.
export function toTx(op, target, fxCache) {
  if (op.kind === 'split') return { tx: { kind: 'split', date: op.date, splitFrom: op.splitFrom, splitTo: op.splitTo } };
  const rate = (cur) => (cur === 'EUR' ? 1 : sameCur(cur, op.cur) && op.fx > 0 ? op.fx : fxAt(fxCache, cur, op.date));
  const into = (v, cur) => {
    if (!v || sameCur(cur, target)) return v;
    const a = rate(cur);
    const b = rate(target);
    return a > 0 && b > 0 ? sig((v * a) / b) : NaN;
  };
  const income = op.kind === 'income';
  const tx = {
    kind: op.kind,
    date: op.date,
    qty: income ? into(op.qty, op.cur) : op.qty,
    price: income ? 1 : into(op.price, op.cur),
    fee: income ? 0 : into(op.fee, op.feeCur || op.cur),
  };
  if (income && op.withholding > 0) {
    tx.withholding = into(op.withholding, op.cur);
    // Sin este dato la app reparte ella y lo marca como sin confirmar.
    if (op.withholdingEs != null) tx.withholdingEs = into(op.withholdingEs, op.cur);
  }
  if ([tx.qty, tx.price, tx.fee, tx.withholding ?? 0].some((v) => Number.isNaN(v))) {
    const cur = [op.cur, op.feeCur, target].find((x) => x && !(rate(x) > 0));
    return { error: `Falta el cambio de ${fxBase(cur || op.cur).code} a euros de ese día.` };
  }
  if (target !== 'EUR') {
    const fx = rate(target);
    if (fx > 0) tx.fxRate = fx;
  }
  return { tx };
}

// ---------- duplicados ----------

const close = (a, b, tol) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), EPS);

function sameTx(a, b) {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'split') return Math.abs(daysBetween(a.date, b.date)) <= 7 && close(splitFactor(a), splitFactor(b), 1e-6);
  if (a.date !== b.date) return false;
  // En una compra o venta el precio puede ir redondeado o convertido; en un
  // dividendo lo que se compara es el importe.
  if (a.kind === 'income') return close(a.qty * (a.price || 1), b.qty * (b.price || 1), 0.01);
  return close(a.qty, b.qty, 1e-6) && close(a.price, b.price, 0.02);
}

const refSource = (ref) => ref.slice(0, ref.indexOf(':'));

// Marca en cada item si ya está apuntado: 'ref' (la misma fila de una importación
// anterior) o 'igual' (misma fecha, cantidad y precio). Cada operación guardada
// tapa solo una del archivo: si hay dos iguales y tenías una, la otra es nueva.
export function markDuplicates(items, transactions) {
  const byRef = new Map(transactions.filter((t) => t.importRef).map((t) => [t.importRef, t]));
  const used = new Set();
  const dup = new Map();
  for (const it of items) {
    const t = byRef.get(it.ref);
    if (t) {
      used.add(t.id);
      dup.set(it.key, 'ref');
    }
  }
  const byAsset = new Map();
  // Un desdoblamiento puede llevar otra fecha; lo demás se busca solo en su día.
  const slot = (assetId, t) => `${assetId}|${t.kind}|${t.kind === 'split' ? '' : t.date}`;
  for (const t of transactions) {
    const k = slot(t.assetId, t);
    if (!byAsset.has(k)) byAsset.set(k, []);
    byAsset.get(k).push(t);
  }
  for (const it of items) {
    if (dup.has(it.key) || !it.tx) continue;
    const t = (byAsset.get(slot(it.assetId, it.tx)) || []).find(
      // Otra fila del mismo bróker con distinta referencia es otra operación.
      (x) => !used.has(x.id) && !(x.importRef && refSource(x.importRef) === refSource(it.ref)) && sameTx(it.tx, x)
    );
    if (t) {
      used.add(t.id);
      dup.set(it.key, 'igual');
    }
  }
  const twins = new Map();
  const twinKey = (it) => JSON.stringify([it.assetId, it.tx]);
  for (const it of items) if (it.tx) twins.set(twinKey(it), (twins.get(twinKey(it)) || 0) + 1);
  return items.map((it) => ({ ...it, dup: dup.get(it.key) || null, twin: !!it.tx && twins.get(twinKey(it)) > 1 }));
}

// Junta todo: una lista de items listos para revisar. `assetOf(op)` devuelve el
// activo elegido (existente o por crear) o null si ese valor no se importa.
export function prepare(ops, assetOf, data, fxCache) {
  const items = [];
  for (const op of ops) {
    const asset = assetOf(op);
    if (!asset) continue;
    const r = toTx(op, txCurrency(asset, data.priceCache), fxCache);
    items.push({ key: op.key, ref: op.ref, line: op.line, notes: op.notes, assetId: asset.id, op, tx: r.tx || null, error: r.error || null });
  }
  return markDuplicates(items, data.transactions);
}

// ---------- comprobar y guardar ----------

const newTx = (it) => ({ ...it.tx, id: it.key, assetId: it.assetId, importRef: it.ref });

// La otra mitad de cada permuta, si también está en la lista: clave → item.
export function swapPairs(items) {
  const by = new Map();
  for (const it of items) if (it.op.swap) by.set(it.op.swap, [...(by.get(it.op.swap) || []), it]);
  const pairs = new Map();
  for (const [a, b] of by.values()) {
    if (!b || a.assetId === b.assetId || a.op.kind === b.op.kind) continue;
    pairs.set(a.key, b);
    pairs.set(b.key, a);
  }
  return pairs;
}

// Ninguna posición puede quedar en negativo. Devuelve los fallos y qué activos
// necesitan sus operaciones nuevas delante de las que ya había el mismo día (si
// ya tenías apuntada la venta e importas la compra de esa mañana).
export function checkPositions(transactions, chosen) {
  const groups = new Map();
  for (const it of chosen) {
    if (!groups.has(it.assetId)) groups.set(it.assetId, []);
    groups.get(it.assetId).push(newTx(it));
  }
  const problems = [];
  const first = new Set();
  for (const [assetId, fresh] of groups) {
    const old = transactions.filter((t) => t.assetId === assetId);
    const v = validateSequence([...old, ...fresh]);
    if (v.ok) continue;
    if (validateSequence([...fresh, ...old]).ok) {
      first.add(assetId);
      continue;
    }
    problems.push({ assetId, tx: v.tx, available: v.available, already: !validateSequence(old).ok, fromFile: fresh.some((t) => t.id === v.tx.id) });
  }
  return { problems, first };
}

// Vender antes de comprar y acabar justo a cero huele a venta en corto, no a que falte
// historial: quitar solo la venta dejaría unas acciones que nunca se han tenido.
export function looksShort(transactions, chosen, assetId) {
  const all = sortTxs([...transactions.filter((t) => t.assetId === assetId), ...chosen.filter((it) => it.assetId === assetId).map(newTx)]);
  let qty = 0;
  let below = false;
  for (const t of all) {
    if (t.kind === 'buy') qty += t.qty;
    else if (t.kind === 'sell') qty -= t.qty;
    else if (t.kind === 'split') qty *= splitFactor(t);
    if (qty < -EPS) below = true;
    else if (below && Math.abs(qty) <= EPS) return true;
  }
  return false;
}

// Ventas que habría que dejar fuera para que cuadre un activo (claves de item).
export function sellsToDrop(transactions, chosen, assetId) {
  const old = transactions.filter((t) => t.assetId === assetId);
  const fresh = chosen.filter((it) => it.assetId === assetId).map(newTx);
  const mine = new Set(fresh.map((t) => t.id));
  const all = sortTxs([...old, ...fresh]);
  const drop = new Set();
  for (let again = true; again; ) {
    again = false;
    let qty = 0;
    const sold = []; // ventas del archivo que van saliendo bien
    for (const t of all) {
      if (drop.has(t.id)) continue;
      if (t.kind === 'buy') qty += t.qty;
      else if (t.kind === 'split') qty *= splitFactor(t);
      else if (t.kind === 'sell') {
        if (t.qty <= qty + EPS * Math.max(1, qty)) {
          qty -= t.qty;
          if (mine.has(t.id)) sold.push(t.id);
        } else if (mine.has(t.id)) drop.add(t.id);
        else {
          // Falla una venta que ya estaba: sobra la última importada antes de ella.
          if (!sold.length) return [...drop];
          drop.add(sold.pop());
          again = true;
          break;
        }
      }
    }
  }
  return [...drop];
}

// chosen: items marcados. created: activos por crear. isins: Map(assetId → ISIN)
// que se anota en activos que ya existían, para reconocerlos la próxima vez.
export function buildPlan(data, chosen, created, isins = new Map()) {
  const { problems, first } = checkPositions(data.transactions, chosen);
  if (problems.length) return { error: 'Alguna posición quedaría en negativo.', problems };
  if (chosen.some((it) => !it.tx)) return { error: 'Hay operaciones sin convertir.' };
  const used = new Set(chosen.map((it) => it.assetId));
  const before = [];
  const after = [];
  const pairs = swapPairs(chosen);
  const ids = new Map(chosen.map((it) => [it.key, crypto.randomUUID()]));
  for (const it of chosen) {
    const t = { id: ids.get(it.key), assetId: it.assetId, ...it.tx, importRef: it.ref };
    // Enlazadas entre sí, como las permutas apuntadas a mano.
    if (pairs.has(it.key)) t.swapTx = ids.get(pairs.get(it.key).key);
    (first.has(it.assetId) ? before : after).push(t);
  }
  return {
    before,
    after,
    assets: created.filter((a) => used.has(a.id)),
    isins: [...isins].filter(([id, isin]) => isin && used.has(id) && data.assets.some((a) => a.id === id && a.type === 'stock' && !a.isin)),
  };
}

export function applyImport(d, plan) {
  d.assets.push(...plan.assets.map((a) => ({ ...a })));
  for (const [id, isin] of plan.isins) {
    const a = d.assets.find((x) => x.id === id);
    if (a && !a.isin) a.isin = isin;
  }
  d.transactions = [...plan.before.map((t) => ({ ...t })), ...d.transactions, ...plan.after.map((t) => ({ ...t }))];
  return d;
}

// Lo que cambia sola la app después de guardar (el cambio del día) no cuenta
// como una edición de la persona.
const essence = (t) => {
  const { fxRate, ...rest } = t;
  return JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)));
};

// Deshace una importación sin pisar lo que se haya hecho después: se quedan las
// operaciones editadas, las que sostienen una venta posterior y los activos que
// sigan teniendo algo dentro. Devuelve cuántas operaciones se han quedado.
export function undoImport(d, plan) {
  const mine = new Map([...plan.before, ...plan.after].map((t) => [t.id, t]));
  const remove = new Set(d.transactions.filter((t) => mine.has(t.id) && essence(t) === essence(mine.get(t.id))).map((t) => t.id));
  // Quedarse con algo puede obligar a quedarse con más: se repite hasta que cuadre.
  for (let before = -1; before !== remove.size; ) {
    before = remove.size;
    // Una permuta se quita entera o no se quita.
    for (const t of d.transactions) if (t.swapTx && !remove.has(t.id)) remove.delete(t.swapTx);
    for (const assetId of new Set([...mine.values()].map((t) => t.assetId))) {
      const now = d.transactions.filter((t) => t.assetId === assetId);
      const next = now.filter((t) => !remove.has(t.id));
      if (validateSequence(now).ok && !validateSequence(next).ok) for (const t of now) remove.delete(t.id);
    }
  }
  const kept = d.transactions.filter((t) => mine.has(t.id) && !remove.has(t.id)).length;
  d.transactions = d.transactions.filter((t) => !remove.has(t.id));
  const busy = new Set([
    ...d.transactions.map((t) => t.assetId),
    ...(d.valuations || []).map((v) => v.assetId),
    ...(d.debts || []).map((x) => x.linkedAssetId),
  ]);
  const gone = new Set(plan.assets.map((a) => a.id).filter((id) => !busy.has(id)));
  d.assets = d.assets.filter((a) => !gone.has(a.id));
  for (const [id, isin] of plan.isins) {
    const a = d.assets.find((x) => x.id === id);
    if (a && a.isin === isin && !d.transactions.some((t) => mine.has(t.id) && t.assetId === id)) delete a.isin;
  }
  return { kept, gone: [...gone] };
}
