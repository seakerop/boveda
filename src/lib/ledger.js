// Libro de operaciones: la única fuente de verdad de cantidades, costes y
// resultados. Todo se deriva de las transacciones; nada calculado se persiste.
//
// Tipos de operación (tx.kind):
//   buy     compra (en cash: ingreso)          qty, price, fee
//   sell    venta  (en cash: retirada)         qty, price, fee
//   cost    gasto que suma al coste sin cambiar la cantidad (reforma de un piso)
//   income  dividendo / renta cobrada          qty = importe bruto, price = 1, withholding
//           withholding es TODO lo retenido; withholdingEs, la parte española (el resto
//           es extranjera). Los cobros antiguos no traen withholdingEs: ver withholdingSplit.
//   split   desdoblamiento (o contrasplit)     splitFrom → splitTo: cada splitFrom acciones
//           pasan a ser splitTo. Multiplica la cantidad y deja igual el coste total.
//
// Permuta entre criptos: una venta y una compra del mismo día que se señalan la una a
// la otra con swapTx. Lo que sale de la primera es exactamente lo que entra en la segunda.
//
// Importes en la divisa de la operación (txCurrency). Cada operación en divisa
// guarda el tipo de cambio de SU día (tx.fxRate, EUR por unidad): el coste en
// euros es el que pagaste de verdad, no el de convertirlo al cambio de hoy.

import { addDays, addMonthsStr, daysBetween, todayStr } from './dates.js';
import { numToInput } from './format.js';

const EPS = 1e-9;
// Resto que ya no es posición sino redondeo. Con miles de millones de unidades (memecoins)
// el error de la coma flotante supera 1e-9: la tolerancia crece con la cantidad.
const dust = (ref) => Math.max(EPS, Math.abs(ref) * 1e-12);

// Divisas que Yahoo da en centésimas (peniques de Londres, etc.).
const SUB_UNITS = { GBp: ['GBP', 100], GBX: ['GBP', 100], ZAc: ['ZAR', 100], ILA: ['ILS', 100] };

export function fxBase(cur) {
  const s = SUB_UNITS[cur];
  return s ? { code: s[0], div: s[1] } : { code: cur, div: 1 };
}

// Último valor con fecha <= date en una serie [[date, value]] ordenada.
export function valueAtOrBefore(daily, date) {
  let lo = 0;
  let hi = daily.length - 1;
  let found = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (daily[mid][0] <= date) {
      found = daily[mid][1];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

// EUR por unidad de `cur` en `date`. Antes del primer dato del histórico se usa
// el primero disponible (mejor aproximación que nada); sin histórico, el último.
export function fxAt(fxCache, cur, date) {
  if (!cur || cur === 'EUR') return 1;
  const { code, div } = fxBase(cur);
  if (code === 'EUR') return 1 / div;
  const c = fxCache?.[code];
  if (!c) return null;
  let v = c.daily?.length ? valueAtOrBefore(c.daily, date) : null;
  if (v == null && c.daily?.length) v = c.daily[0][1];
  if (v == null) v = c.latest ?? null;
  return v == null ? null : v / div;
}

export function fxNow(fxCache, cur) {
  if (!cur || cur === 'EUR') return 1;
  const { code, div } = fxBase(cur);
  if (code === 'EUR') return 1 / div;
  const v = fxCache?.[code]?.latest;
  return v == null ? null : v / div;
}

// Divisa en la que se apuntan las operaciones de un activo. La cripto se apunta
// en EUR (el formulario la pre-rellena con el precio en euros de CoinGecko).
export function txCurrency(asset, priceCache) {
  if (asset.type === 'crypto' || asset.type === 'realestate') return 'EUR';
  if (asset.type === 'cash') return asset.currency || 'EUR';
  return asset.currency || priceCache?.[asset.id]?.currency || 'EUR';
}

export function txFx(tx, cur, fxCache) {
  if (!cur || cur === 'EUR') return 1;
  if (tx.fxRate > 0) return tx.fxRate;
  return fxAt(fxCache, cur, tx.date);
}

// Orden cronológico; dentro del mismo día, el orden en que se apuntaron. Así
// "vendo con pérdidas y recompro el mismo día" calcula la pérdida sobre lo viejo
// (y coincide con el FIFO del informe fiscal).
export function sortTxs(txs) {
  return txs
    .map((t, i) => [t, i])
    .sort(([a, ia], [b, ib]) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ia - ib))
    .map(([t]) => t);
}

export function newLedger() {
  return {
    qty: 0,
    costCur: 0, // coste de lo que sigue en cartera, en divisa de la operación
    costEur: 0, // ídem en euros, a los cambios históricos
    realizedEur: 0, // resultado de lo vendido (coste medio)
    incomeEur: 0, // dividendos/rentas netos de retención
    incomeGrossEur: 0,
    withholdingEur: 0,
    buysEur: 0, // todo lo que ha entrado (compras + gastos)
    sellsEur: 0, // todo lo cobrado por ventas, neto de comisión
    feesEur: 0,
  };
}

const n = (v) => (Number.isFinite(+v) ? +v : 0);
export const incomeGross = (t) => n(t.qty) * (n(t.price) || 1);

// Cuántas acciones nuevas hay por cada antigua (10 en un 10 por 1, 0,1 en un 1 por 10).
export function splitFactor(t) {
  const f = n(t.splitTo) / n(t.splitFrom);
  return Number.isFinite(f) && f > 0 ? f : 1;
}

// Las dos patas de una permuta, o null si no lo es o le falta la otra mitad.
export function swapLegs(txs, t) {
  if (!t?.swapTx) return null;
  const o = txs.find((x) => x.id === t.swapTx);
  if (!o || o.swapTx !== t.id) return null;
  if (t.kind === 'sell' && o.kind === 'buy') return { sell: t, buy: o };
  if (t.kind === 'buy' && o.kind === 'sell') return { sell: o, buy: t };
  return null;
}

// ---------- retenciones ----------

// Límite general de los convenios para dividendos (el de EE. UU. también). Hay países
// con otro: por eso se puede cambiar en cada cobro (tx.treatyPct).
export const TREATY_PCT = 15;

// País del pagador, si se puede saber: el ISIN manda; si no, el mercado de Madrid.
export function assetCountry(asset) {
  const isin = [asset?.isin, asset?.symbol, asset?.ySymbol].find((x) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(x || ''));
  if (isin) return isin.slice(0, 2);
  return /\.MC$/i.test(asset?.ySymbol || asset?.symbol || '') ? 'ES' : null;
}

// Reparte lo retenido entre España y el extranjero. Si el cobro no lo dice (dato
// antiguo, con una sola cifra), se supone por el país: española si la empresa es
// española y extranjera si no. Es lo prudente: la extranjera solo se deduce hasta el
// convenio, así que nunca se da por recuperable más de la cuenta. `assumed` lo delata.
export function withholdingSplit(t, asset) {
  const total = Math.max(0, n(t.withholding));
  if (!total) return { es: 0, foreign: 0, assumed: false };
  if (asset?.type === 'realestate') return { es: total, foreign: 0, assumed: false };
  if (t.withholdingEs != null) {
    const es = Math.min(total, Math.max(0, n(t.withholdingEs)));
    return { es, foreign: total - es, assumed: false };
  }
  return assetCountry(asset) === 'ES' ? { es: total, foreign: 0, assumed: true } : { es: 0, foreign: total, assumed: true };
}

export const treatyPct = (t) => (t.treatyPct != null && t.treatyPct >= 0 && t.treatyPct <= 100 ? n(t.treatyPct) : TREATY_PCT);

// Aplica una operación. `fx` = EUR por unidad de la divisa de la operación.
export function applyTx(L, t, fx) {
  const q = n(t.qty);
  const p = n(t.price);
  const fee = n(t.fee);
  if (t.kind === 'buy') {
    const g = q * p + fee;
    L.qty += q;
    L.costCur += g;
    L.costEur += g * fx;
    L.buysEur += g * fx;
    L.feesEur += fee * fx;
  } else if (t.kind === 'cost') {
    const g = q * p + fee;
    L.buysEur += g * fx;
    if (L.qty > EPS) {
      L.costCur += g;
      L.costEur += g * fx;
    } else {
      // Gasto tras haber vendido (notaría tardía, una derrama...): no hay
      // posición a la que sumarlo, así que resta del resultado ya realizado.
      L.realizedEur -= g * fx;
    }
  } else if (t.kind === 'sell') {
    const sq = Math.min(q, L.qty);
    if (sq <= EPS) return;
    const frac = sq / L.qty;
    const cCur = L.costCur * frac;
    const cEur = L.costEur * frac;
    const proceedsEur = (sq * p - fee) * fx;
    L.realizedEur += proceedsEur - cEur;
    L.sellsEur += proceedsEur;
    L.feesEur += fee * fx;
    const rest = dust(L.qty);
    L.qty -= sq;
    L.costCur -= cCur;
    L.costEur -= cEur;
    if (L.qty < rest) {
      L.qty = 0;
      L.costCur = 0;
      L.costEur = 0;
    }
  } else if (t.kind === 'split') {
    // Mismo dinero repartido en más (o menos) acciones: el coste no cambia, así
    // que el precio medio baja (o sube) en la misma proporción.
    L.qty *= splitFactor(t);
  } else if (t.kind === 'income') {
    const gross = incomeGross(t);
    const wh = n(t.withholding);
    L.incomeGrossEur += gross * fx;
    L.withholdingEur += wh * fx;
    L.incomeEur += (gross - wh) * fx;
  }
}

// Dinero neto que has puesto en el activo: lo metido menos lo sacado.
export const contribEur = (L) => L.buysEur - L.sellsEur - L.incomeEur;

// Flujo de caja de la operación desde tu bolsillo (negativo = sale dinero tuyo).
export function txFlowEur(t, fx) {
  const q = n(t.qty);
  const p = n(t.price);
  const fee = n(t.fee);
  if (t.kind === 'buy' || t.kind === 'cost') return -(q * p + fee) * fx;
  if (t.kind === 'sell') return (q * p - fee) * fx;
  if (t.kind === 'income') return (incomeGross(t) - n(t.withholding)) * fx;
  return 0;
}

// Comprueba que ninguna venta deja la posición en negativo en ningún momento.
export function validateSequence(txs) {
  let qty = 0;
  for (const t of sortTxs(txs)) {
    if (t.kind === 'buy') qty += n(t.qty);
    else if (t.kind === 'split') qty *= splitFactor(t);
    else if (t.kind === 'sell') {
      if (n(t.qty) > qty + EPS * Math.max(1, qty)) return { ok: false, tx: t, available: Math.max(0, qty) };
      qty -= n(t.qty);
    }
  }
  return { ok: true };
}

// Cantidad disponible justo antes de una fecha (para el formulario de venta).
export function qtyAvailableOn(txs, date, excludeId) {
  let qty = 0;
  for (const t of sortTxs(txs)) {
    if (t.id === excludeId) continue;
    if (t.date > date) break;
    if (t.kind === 'buy') qty += n(t.qty);
    else if (t.kind === 'split') qty *= splitFactor(t);
    else if (t.kind === 'sell') qty -= n(t.qty);
  }
  return Math.max(0, qty);
}

// Desdoblamientos que Yahoo conoce y no están apuntados, de acciones que tenías
// el día anterior. Uno apuntado a pocos días de distancia cuenta como el mismo
// (Yahoo y el bróker no siempre dan la misma fecha).
export function pendingSplits(data) {
  const out = [];
  for (const a of data.assets) {
    if (a.type !== 'stock') continue;
    const known = data.priceCache?.[a.id]?.splits;
    if (!known?.length) continue;
    const txs = data.transactions.filter((t) => t.assetId === a.id);
    for (const s of known) {
      if (qtyAvailableOn(txs, addDays(s.date, -1)) <= EPS) continue;
      const noted = txs.some((t) => t.kind === 'split' && Math.abs(daysBetween(t.date, s.date)) <= 7);
      if (!noted) out.push({ asset: a, ...s });
    }
  }
  return out;
}

// ---------- rentabilidad ----------

// TIR (XIRR): tasa anual que hace cero el valor actual de los flujos.
// Bisección robusta: no diverge como Newton con flujos raros.
export function xirr(flows) {
  if (flows.length < 2) return null;
  const hasNeg = flows.some((f) => f.amount < 0);
  const hasPos = flows.some((f) => f.amount > 0);
  if (!hasNeg || !hasPos) return null;
  const t0 = flows.reduce((m, f) => (f.date < m ? f.date : m), flows[0].date);
  const ys = flows.map((f) => daysBetween(t0, f.date) / 365.25);
  const npv = (r) => flows.reduce((s, f, i) => s + f.amount / Math.pow(1 + r, ys[i]), 0);
  let lo = -0.9999;
  let hi = 10;
  let flo = npv(lo);
  let fhi = npv(hi);
  // Rentabilidades enormes (x20 en un año): se amplía el techo hasta encerrar la raíz.
  while (Number.isFinite(fhi) && flo * fhi > 0 && hi < 1e6) {
    hi *= 4;
    fhi = npv(hi);
  }
  if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fm = npv(mid);
    if (Math.abs(fm) < 1e-7 || hi - lo < 1e-10) return mid;
    if (flo * fm < 0) {
      hi = mid;
      fhi = fm;
    } else {
      lo = mid;
      flo = fm;
    }
  }
  return (lo + hi) / 2;
}

// Resumen de rentabilidad de unos flujos (incluido el valor actual como último
// flujo positivo). `end` es hasta cuándo se mide: hoy para lo que sigue en
// cartera, el último movimiento para una posición ya cerrada. Con menos de un año
// no se anualiza: una TIR de 3 meses extrapolada a un año engaña más que informa.
//
// El % simple se calcula sobre el máximo de dinero propio que llegó a estar
// dentro a la vez: si vendes y reinviertes lo cobrado, no cuenta dos veces.
export function returnStats(flows, end = todayStr()) {
  const valid = flows
    .filter((f) => Number.isFinite(f.amount) && f.amount !== 0)
    .map((f, i) => [f, i])
    .sort(([a, ia], [b, ib]) => (a.date < b.date ? -1 : a.date > b.date ? 1 : ia - ib))
    .map(([f]) => f);
  if (!valid.length) return null;
  const putIn = -valid.filter((f) => f.amount < 0).reduce((s, f) => s + f.amount, 0);
  if (putIn <= 0) return null;
  const gain = valid.reduce((s, f) => s + f.amount, 0);
  // Se mira al acabar cada día, como la gráfica del panel (periodRows): vender uno y
  // comprar otro la misma tarde no es haber puesto el doble. Lo que vale hoy (value)
  // no es dinero que se haya sacado.
  let running = 0;
  let peak = 0;
  let intraday = 0;
  valid.forEach((f, i) => {
    if (!f.value) running -= f.amount;
    intraday = Math.max(intraday, running);
    if (valid[i + 1]?.date !== f.date) peak = Math.max(peak, running);
  });
  if (peak <= 0.005) peak = intraday; // todo comprado y vendido en el día
  const invested = peak > 0 ? peak : putIn;
  const days = daysBetween(valid[0].date, end);
  const irr = days >= 365 ? xirr(valid) : null;
  return {
    invested,
    gain,
    simplePct: (gain / invested) * 100,
    irrPct: irr == null ? null : irr * 100,
    irrFailed: days >= 365 && irr == null,
    days,
  };
}

// ---------- informe fiscal (IRPF, España) ----------

// Un cobro en euros con sus retenciones. De la extranjera se puede deducir como mucho lo
// que permite el convenio (un % del bruto); lo que sobra se reclama al país que lo retuvo.
// Hay un segundo tope, el tipo medio efectivo de la declaración, que la app no conoce.
function incomeRow(t, asset, fx) {
  const gross = incomeGross(t);
  const { es, foreign, assumed } = withholdingSplit(t, asset);
  const limitPct = treatyPct(t);
  const deductible = Math.min(foreign, (gross * limitPct) / 100);
  return {
    id: t.id,
    date: t.date,
    asset,
    gross: gross * fx,
    withholding: (es + foreign) * fx,
    whEs: es * fx,
    whForeign: foreign * fx,
    deductible: deductible * fx,
    excess: (foreign - deductible) * fx,
    limitPct,
    assumed,
  };
}

// Hacienda calcula las ganancias de valores homogéneos por FIFO (art. 37.2 LIRPF):
// se venden primero los títulos comprados primero. Esto NO coincide con el coste
// medio que usa el resto de la app, y por eso el informe va aparte.
export function taxReport(data, year) {
  const ys = String(year);
  const sales = [];
  const income = [];
  const missing = new Set();
  for (const a of data.assets) {
    const txs = sortTxs(data.transactions.filter((t) => t.assetId === a.id));
    const cur = txCurrency(a, data.priceCache);
    const fxOf = (t) => {
      const fx = txFx(t, cur, data.fxCache) ?? fxNow(data.fxCache, cur);
      if (fx == null) missing.add(a.symbol || a.name);
      return fx ?? 0;
    };
    if (a.type === 'crypto' || a.type === 'stock') {
      // Lotes FIFO. Cada lote lleva además la pérdida aplazada que tenga colgada
      // (regla de los dos meses) y cuántos de sus títulos aún pueden servir de
      // "recompra" para aplazar otra pérdida (cada título sirve una sola vez).
      const lots = [];
      const futureCap = {}; // capacidad de recompra ya usada de compras futuras
      const futureDeferred = {}; // pérdida aplazada ya asignada a compras futuras
      for (let i = 0; i < txs.length; i++) {
        const t = txs[i];
        const fx = fxOf(t);
        if (t.kind === 'buy' && n(t.qty) > 0) {
          lots.push({
            id: t.id,
            date: t.date,
            qty: n(t.qty),
            start: n(t.qty), // para saber cuándo lo que queda es solo redondeo
            unitEur: ((n(t.qty) * n(t.price) + n(t.fee)) * fx) / n(t.qty),
            cap: n(t.qty) - (futureCap[t.id] || 0),
            deferred: futureDeferred[t.id] || 0,
          });
        } else if (t.kind === 'split') {
          // Para Hacienda no es una venta: cada lote conserva su fecha y su coste
          // total, repartido entre más (o menos) títulos.
          const sf = splitFactor(t);
          for (const lot of lots) {
            lot.qty *= sf;
            lot.start *= sf;
            lot.cap *= sf;
            lot.unitEur /= sf;
          }
        } else if (t.kind === 'sell') {
          let rem = n(t.qty);
          const tiny = dust(rem);
          let acq = 0;
          let integrated = 0;
          while (rem > tiny && lots.length) {
            const lot = lots[0];
            const take = Math.min(rem, lot.qty);
            acq += take * lot.unitEur;
            // Al vender títulos que sirvieron de recompra, su pérdida aplazada se imputa ahora.
            if (lot.deferred > 0) {
              const part = (lot.deferred * take) / lot.qty;
              integrated += part;
              lot.deferred -= part;
            }
            lot.qty -= take;
            lot.cap = Math.min(lot.cap, lot.qty);
            rem -= take;
            if (lot.qty <= dust(lot.start)) lots.shift();
          }
          const transm = (n(t.qty) * n(t.price) - n(t.fee)) * fx;
          const base = transm - acq;
          // Regla de los dos meses (art. 33.5.f LIRPF): en acciones y ETF cotizados,
          // una pérdida no se computa en la parte correspondiente a títulos
          // homogéneos comprados dos meses antes o después que sigan en cartera:
          // se aplaza a cuando se vendan esos títulos.
          let deferred = 0;
          if (a.type === 'stock' && base < -0.005) {
            const loss = -base;
            const q = n(t.qty);
            const from = addMonthsStr(t.date, -2);
            const to = addMonthsStr(t.date, 2);
            let need = q;
            for (const lot of lots) {
              if (need <= EPS) break;
              if (lot.date < from || lot.cap <= EPS) continue;
              const u = Math.min(need, lot.cap);
              lot.cap -= u;
              lot.deferred += (loss * u) / q;
              need -= u;
            }
            // Las recompras de después de un desdoblamiento van en títulos nuevos:
            // `scale` convierte los títulos vendidos a esa unidad.
            let scale = 1;
            for (let j = i + 1; j < txs.length && need > EPS; j++) {
              const u0 = txs[j];
              if (u0.date > to) break;
              if (u0.kind === 'split') {
                const sf = splitFactor(u0);
                need *= sf;
                scale *= sf;
                continue;
              }
              if (u0.kind !== 'buy' || u0.date < t.date) continue;
              const capLeft = n(u0.qty) - (futureCap[u0.id] || 0);
              if (capLeft <= EPS) continue;
              const u = Math.min(need, capLeft);
              futureCap[u0.id] = (futureCap[u0.id] || 0) + u;
              futureDeferred[u0.id] = (futureDeferred[u0.id] || 0) + (loss * u) / (q * scale);
              need -= u;
            }
            need /= scale;
            deferred = (loss * (q - need)) / q;
          }
          if (!t.date.startsWith(ys)) continue;
          const swap = swapLegs(data.transactions, t);
          sales.push({
            id: t.id,
            date: t.date,
            asset: a,
            qty: n(t.qty),
            transmision: transm,
            adquisicion: acq,
            resultado: base + deferred - integrated,
            deferred,
            integrated,
            unmatched: rem > tiny,
            twoMonths: deferred > 0.005,
            // Permuta: qué cripto se recibió a cambio.
            swap: swap ? { asset: data.assets.find((x) => x.id === swap.buy.assetId) || null, qty: n(swap.buy.qty) } : null,
          });
        } else if (t.kind === 'income' && t.date.startsWith(ys)) {
          income.push(incomeRow(t, a, fx));
        }
      }
    } else if (a.type === 'realestate') {
      for (const t of txs) {
        if (t.kind === 'income' && t.date.startsWith(ys)) {
          const fx = fxOf(t);
          income.push({ ...incomeRow(t, a, fx), rent: true });
        }
      }
    }
  }
  const byDate = (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
  sales.sort(byDate);
  income.sort(byDate);
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const stockSales = sales.filter((s) => s.asset.type === 'stock');
  const cryptoSales = sales.filter((s) => s.asset.type === 'crypto');
  const block = (arr) => ({
    gains: sum(arr.filter((s) => s.resultado > 0), (s) => s.resultado),
    losses: sum(arr.filter((s) => s.resultado < 0), (s) => s.resultado),
    net: sum(arr, (s) => s.resultado),
  });
  const divs = income.filter((x) => !x.rent);
  const rents = income.filter((x) => x.rent);
  return {
    year,
    sales,
    income,
    stock: block(stockSales),
    crypto: block(cryptoSales),
    total: block(sales),
    dividends: {
      gross: sum(divs, (x) => x.gross),
      withholding: sum(divs, (x) => x.withholding),
      whEs: sum(divs, (x) => x.whEs),
      whForeign: sum(divs, (x) => x.whForeign),
      deductible: sum(divs, (x) => x.deductible),
      excess: sum(divs, (x) => x.excess),
      assumed: divs.filter((x) => x.assumed).length,
    },
    rents: { gross: sum(rents, (x) => x.gross), withholding: sum(rents, (x) => x.withholding) },
    missingFx: [...missing],
  };
}

// Años con algo que declarar (ventas o cobros), del más reciente al más antiguo.
export function taxYears(data) {
  const ys = new Set();
  for (const t of data.transactions) {
    if (t.kind === 'sell' || t.kind === 'income') {
      const a = data.assets.find((x) => x.id === t.assetId);
      // Las ventas de inmuebles no entran en el informe (tienen reglas propias).
      if (a && a.type !== 'cash' && !(a.type === 'realestate' && t.kind === 'sell')) ys.add(Number(t.date.slice(0, 4)));
    }
  }
  return [...ys].sort((a, b) => b - a);
}

// ---------- CSV del informe ----------

const csvNum = (v) => (Number.isFinite(v) ? v.toFixed(2).replace('.', ',') : '');
// Un texto que empiece como una fórmula (=, +, -, @) lleva un apóstrofo delante, para
// que la hoja de cálculo no lo ejecute. Los números pasan tal cual.
const csvCell = (s) => {
  let t = String(s ?? '');
  if (/^[=+\-@\t\r]/.test(t) && !/^-?[\d.,]+$/.test(t)) t = `'${t}`;
  return `"${t.replace(/"/g, '""')}"`;
};

export function taxCsv(r) {
  const nameOf = (a) => a?.symbol || a?.name || '';
  const rows = [
    ['Tipo', 'Fecha', 'Activo', 'Cantidad', 'Valor de transmisión (€)', 'Valor de adquisición (€)', 'Resultado (€)', 'Aviso'],
  ];
  for (const s of r.sales) {
    rows.push([
      s.swap ? 'Permuta cripto' : s.asset.type === 'crypto' ? 'Venta cripto' : 'Venta acciones/ETF',
      s.date,
      nameOf(s.asset),
      numToInput(s.qty),
      csvNum(s.transmision),
      csvNum(s.adquisicion),
      csvNum(s.resultado),
      [
        s.swap ? `Permutado por ${numToInput(s.swap.qty)} ${nameOf(s.swap.asset)}` : '',
        s.deferred > 0.005 ? `Regla 2 meses: ${csvNum(s.deferred)} € aplazados` : '',
        s.integrated > 0.005 ? `Incluye ${csvNum(s.integrated)} € de pérdida aplazada` : '',
        s.unmatched ? 'Faltan compras registradas' : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ]);
  }
  rows.push([]);
  rows.push([
    'Tipo',
    'Fecha',
    'Activo',
    'Bruto (€)',
    'Retención española (€)',
    'Retención extranjera (€)',
    'Extranjera deducible, máximo (€)',
    'Neto (€)',
    'Aviso',
  ]);
  for (const x of r.income) {
    rows.push([
      x.rent ? 'Alquiler' : 'Dividendo',
      x.date,
      nameOf(x.asset),
      csvNum(x.gross),
      csvNum(x.whEs),
      csvNum(x.whForeign),
      csvNum(x.deductible),
      csvNum(x.gross - x.withholding),
      [
        x.assumed ? 'Origen de la retención supuesto por el mercado: compruébalo' : '',
        x.excess > 0.005 ? `${csvNum(x.excess)} € por encima del ${String(x.limitPct).replace('.', ',')} % del convenio` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ]);
  }
  // BOM para que Excel en español abra bien los acentos; ; como separador.
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(';')).join('\r\n');
}
