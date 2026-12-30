// Importar operaciones desde CSV. Todos los archivos de tests/fixtures son inventados.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as I from '../src/lib/importCsv.js';
import { applyTx, newLedger, sortTxs, taxReport, txFx, validateSequence } from '../src/lib/ledger.js';
import { demoVault } from '../src/lib/demo.js';

const bytes = (s) => new TextEncoder().encode(s);
const load = (f) => I.analyze(I.decodeCsv(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))));
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);
const daily = (v) => [['2020-01-01', v]];
const fxCache = { USD: { daily: daily(0.8), latest: 0.8 }, GBP: { daily: daily(1.2), latest: 1.2 } };
const empty = () => ({ assets: [], transactions: [], valuations: [], debts: [], debtEvents: [], priceCache: {}, fxCache });
const reasons = (r) => r.skipped.map((s) => s.reason).join('\n');

// Crea (o reutiliza) un activo por valor y prepara los items, como hace la pantalla.
function match(r, data, currency = 'EUR') {
  const made = new Map();
  const assetOf = (op) => {
    const key = I.valueKey(op);
    if (!made.has(key)) {
      const v = I.listValues(r.ops).find((x) => x.key === key);
      const found = I.matchExisting(v, data.assets)?.asset;
      made.set(key, found || { id: `n:${key}`, type: v.cls, name: v.name, symbol: v.symbol || v.isin, ...(v.cls === 'stock' ? { isin: v.isin, currency } : { cgId: v.symbol }) });
    }
    return made.get(key);
  };
  const items = I.prepare(r.ops, assetOf, data, data.fxCache || fxCache);
  const created = [...made.values()].filter((a) => !data.assets.includes(a));
  return { items, created };
}
function importInto(data, r, currency) {
  const { items, created } = match(r, data, currency);
  const plan = I.buildPlan(data, items.filter((i) => !i.dup), created);
  assert.equal(plan.error, undefined, JSON.stringify(plan.problems));
  return { plan, items, data: I.applyImport(structuredClone(data), plan) };
}
const ledger = (data, assetId, cur) => {
  const L = newLedger();
  for (const t of sortTxs(data.transactions.filter((x) => x.assetId === assetId))) applyTx(L, t, txFx(t, cur, fxCache));
  return L;
};

test('Degiro, transacciones: signos, comisiones en euros, peniques, desdoblamiento y orden', () => {
  const r = load('degiro-transacciones.csv');
  assert.equal(r.label, 'Degiro · Transacciones');
  assert.deepEqual(r.ops.map((o) => o.kind), ['buy', 'buy', 'buy', 'split', 'sell']);
  assert.deepEqual(r.ops.map((o) => o.date), ['2026-01-05', '2026-01-12', '2026-01-13', '2026-02-02', '2026-03-10']);
  assert.equal(r.skipped.length, 0);
  const buy = r.ops[0];
  assert.deepEqual([buy.qty, buy.price, buy.cur, buy.fee, buy.feeCur], [10, 120, 'USD', 4.5, 'EUR']);
  near(buy.fx, 1000 / 1200);
  assert.deepEqual([r.ops[2].price, r.ops[2].cur], [1000, 'GBp']);
  assert.deepEqual([r.ops[3].splitFrom, r.ops[3].splitTo], [2, 8]);

  const d = importInto(empty(), r, 'USD').data;
  const us = d.assets.find((a) => a.isin === 'US0000000002');
  // Lo pagado en euros es exactamente el «Total EUR» del archivo.
  near(ledger({ ...d, transactions: d.transactions.filter((t) => t.kind === 'buy') }, us.id, 'USD').buysEur, 1004.5);
  near(ledger(d, us.id, 'USD').sellsEur, 496.75);
  assert.equal(ledger(d, d.assets.find((a) => a.isin === 'US0000000010').id, 'USD').qty, 8);
});

test('Degiro, transacciones: también con las cabeceras en inglés y las antiguas en español', () => {
  const en = I.analyze(
    'Date,Time,Product,ISIN,Reference exchange,Venue,Quantity,Price,,Local value,,Value EUR,Exchange rate,AutoFX Fee,Transaction and/or third party fees EUR,Total EUR,Order ID,\n' +
      '05-12-2025,10:15,EXAMPLE WORLD ETF,IE0000000006,XET,XETA,5,"130,00",EUR,"-650,00",EUR,"-650,00",,"0,00","-3,00","-653,00",abc-1\n'
  );
  assert.deepEqual([en.format, en.ops[0].qty, en.ops[0].price, en.ops[0].fee], ['degiro', 5, 130, 3]);
  const old = I.analyze(
    'Fecha;Hora;Producto;ISIN;Bolsa de;Centro de ejecución;Número;Precio;;Valor local;;Valor;;Tipo de cambio;Costes de transacción;;Total;;ID Orden\n' +
      '05-12-2024;10:15;EXAMPLE WORLD ETF;IE0000000006;XET;XETA;-1.500;130,00;EUR;195.000,00;EUR;195.000,00;EUR;;-3,00;EUR;194.997,00;EUR;abc-2\n'
  );
  assert.deepEqual([old.format, old.ops[0].kind, old.ops[0].qty, old.ops[0].fee], ['degiro', 'sell', 1500, 3]);
});

test('Degiro, cuenta: dividendo con su retención y lo demás con motivo', () => {
  const r = load('degiro-cuenta.csv');
  assert.equal(r.label, 'Degiro · Cuenta');
  assert.equal(r.ops.length, 1);
  const [o] = r.ops;
  assert.deepEqual([o.kind, o.qty, o.price, o.cur, o.withholding, o.date], ['income', 6, 1, 'USD', 0.9, '2026-03-16']);
  assert.equal(r.skipped.length, 3);
  assert.match(reasons(r), /Transacciones/);
  assert.match(reasons(r), /Comisión suelta/);
  assert.match(reasons(r), /efectivo/);
});

test('Trade Republic: compras, ventas, cripto, dividendos y correcciones', () => {
  const r = load('trade-republic.csv');
  assert.equal(r.format, 'traderepublic');
  assert.deepEqual(r.ops.map((o) => o.kind), ['buy', 'buy', 'sell', 'income']);
  assert.deepEqual([r.ops[1].cls, r.ops[1].symbol, r.ops[1].isin], ['crypto', 'BTC', '']);
  assert.deepEqual([r.ops[2].qty, r.ops[2].price, r.ops[2].fee], [0.5, 110, 1]);
  assert.deepEqual([r.ops[3].qty, r.ops[3].withholding, r.ops[3].withholdingEs], [1.5, 0.23, undefined]);
  assert.equal(r.skipped.length, 4); // ingreso, intereses y el dividendo anulado con su corrección
  assert.match(reasons(r), /anuló/);
  // En euros sobre un activo que cotiza en dólares: el coste en euros no cambia.
  const d = importInto(empty(), r, 'USD').data;
  const a = d.assets.find((x) => x.isin === 'US0000000002');
  const L = ledger(d, a.id, 'USD');
  near(L.buysEur, 202);
  near(L.sellsEur, 54);
  near(L.incomeEur, 1.27);
});

for (const f of ['ibkr-actividad.csv', 'ibkr-actividad-es.csv']) {
  test(`Interactive Brokers: ${f}`, () => {
    const r = load(f);
    assert.equal(r.format, 'ibkr');
    const buy = r.ops[0];
    assert.deepEqual([buy.kind, buy.qty, buy.price, buy.fee, buy.isin, buy.name], ['buy', 1200, 10.5, 1, 'US0000000002', 'EXAMPLE INDUSTRIES CORP']);
    const div = r.ops.find((o) => o.kind === 'income');
    // La descripción dice que retiene EE. UU.: nada es español.
    assert.deepEqual([div.qty, div.withholding, div.withholdingEs, div.isin], [120, 18, 0, 'US0000000002']);
    assert.equal(I.listValues(r.ops).length, 1);
  });
}
test('Interactive Brokers: ni subtotales ni ejecuciones repetidas, y las divisas con motivo', () => {
  const r = load('ibkr-actividad.csv');
  assert.equal(r.ops.length, 3);
  assert.deepEqual(r.skipped.map((s) => s.what), ['EUR.USD']);
});

test('Binance: junta las filas de cada operación', () => {
  const r = load('binance.csv');
  assert.equal(r.format, 'binance');
  const by = (sym, kind) => r.ops.filter((o) => o.symbol === sym && o.kind === kind);
  near(by('BTC', 'buy')[0].qty, 0.00999);
  near(by('BTC', 'buy')[0].qty * by('BTC', 'buy')[0].price, 800);
  assert.equal(by('BTC', 'buy')[0].date, '2026-01-05');
  assert.deepEqual([by('BTC', 'sell')[0].qty, by('BTC', 'sell')[0].price, by('BTC', 'sell')[0].fee], [0.005, 90000, 0.45]);
  // El par de un «Convert» puede ir con un segundo de diferencia.
  assert.equal(by('USDT', 'buy')[0].qty, 115);
  near(by('USDT', 'buy')[0].price, 100 / 115);
  // Pagar con USDT: sale USDT y entra ETH, en dólares.
  assert.deepEqual([by('USDT', 'sell')[0].qty, by('USDT', 'sell')[0].cur], [50, 'USD']);
  near(by('ETH', 'buy')[0].price, 2500);
  assert.match(reasons(r), /entre dos criptos/);
  assert.match(reasons(r), /Recompensa/);
  assert.match(reasons(r), /Futuros/);
  assert.match(reasons(r), /pagada en BNB/);
  assert.match(reasons(r), /Ingreso o retirada/);
  const d = importInto(empty(), r).data;
  const usdt = d.assets.find((a) => a.symbol === 'USDT');
  near(d.transactions.find((t) => t.assetId === usdt.id && t.kind === 'sell').price, 0.8); // en euros
});

test('Binance: formato antiguo, con «Buy» en las dos patas y hora UTC', () => {
  const r = I.analyze(
    'User_ID,UTC_Time,Account,Operation,Coin,Change,Remark\n1,2020-10-30 12:21:20,Spot,Fee,ETH,-3.605E-05,\n1,2020-10-30 12:21:20,Spot,Buy,EUR,-134.4719075,\n1,2020-10-30 12:21:20,Spot,Buy,ETH,0.03605,\n'
  );
  assert.equal(r.ops.length, 1);
  near(r.ops[0].qty, 0.03605 - 3.605e-5);
  near(r.ops[0].qty * r.ops[0].price, 134.4719075);
});

test('Coinbase: preámbulo, símbolos de euro, ventas en negativo y cambios', () => {
  const r = load('coinbase.csv');
  assert.equal(r.format, 'coinbase');
  assert.deepEqual(r.ops.slice(0, 2).map((o) => `${o.kind} ${o.symbol}`), ['buy BTC', 'sell BTC']);
  assert.deepEqual(r.ops.slice(2).map((o) => `${o.kind} ${o.symbol}`).sort(), ['buy XRP', 'sell BTC']);
  assert.deepEqual([r.ops[0].qty, r.ops[0].fee], [0.002, 2.99]);
  near(r.ops[0].price, 80000);
  near(r.ops.find((o) => o.symbol === 'XRP').price * 40, 80);
  assert.equal(r.skipped.length, 2);
});

test('Otros formatos: se adivinan columnas, tipos, decimales y fechas', () => {
  const r = load('generico.csv');
  assert.equal(r.format, null);
  const { header, map } = I.guessLayout(r.rows);
  assert.equal(r.rows[header].cells[0], 'Fecha operación');
  assert.deepEqual(Object.keys(map).sort(), ['amount', 'currency', 'date', 'fee', 'isin', 'name', 'price', 'qty', 'type', 'withholding']);
  assert.equal(I.mappingGap(map), '');
  const o = I.inferOptions(r.rows, header, map, r.delimiter);
  assert.deepEqual([o.dec, o.order], [',', 'dmy']);
  const types = new Map(I.typeValues(r.rows, header, map.type).map((t) => [t.value, t.guess]));
  assert.equal(types.get('CUSTODIA'), 'fee');
  const g = I.parseGeneric(r.rows, header, map, { cls: 'stock', dec: o.dec, order: o.order, currency: 'EUR', types });
  assert.deepEqual(g.ops.map((x) => x.kind), ['buy', 'buy', 'income', 'sell']);
  assert.deepEqual([g.ops[0].qty, g.ops[0].price, g.ops[0].fee], [1000, 4.25, 8.5]);
  assert.deepEqual([g.ops[2].qty, g.ops[2].withholding], [200, 38]);
  assert.equal(g.skipped.length, 2); // la custodia y el 31 de febrero
  assert.match(reasons(g), /Comisión suelta/);
  assert.match(reasons(g), /fecha no se entiende/);
  // Las dos compras iguales entran las dos.
  const d = importInto(empty(), g).data;
  assert.equal(ledger(d, d.assets[0].id, 'EUR').qty, 1500);
});

test('Otros formatos: sin columna de tipo, sin títulos, y comisión en su propia línea', () => {
  const rows = I.parseCsv('2026-01-02,AAA,10,5.5\n2026-01-03,AAA,-4,6\n', ',');
  assert.equal(I.guessLayout(rows).header, -1);
  const map = { date: 0, symbol: 1, qty: 2, price: 3 };
  const g = I.parseGeneric(rows, -1, map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  assert.deepEqual(g.ops.map((o) => [o.kind, o.qty]), [['buy', 10], ['sell', 4]]);

  const r2 = I.parseCsv('Fecha,Tipo,Ticker,Cantidad,Precio,Importe\n2026-01-02,Compra,AAA,10,5,50\n2026-01-02,Comisión,AAA,,,1.25\n', ',');
  const l = I.guessLayout(r2);
  const f = I.parseGeneric(r2, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  assert.deepEqual([f.ops.length, f.ops[0].fee, f.skipped.length], [1, 1.25, 0]);
});

test('Números y fechas', () => {
  assert.equal(I.parseNumber('1.234,56 €', ','), 1234.56);
  assert.equal(I.parseNumber('€1,234.56', '.'), 1234.56);
  assert.equal(I.parseNumber('−12,5', ','), -12.5);
  assert.equal(I.parseNumber('(12.50)', '.'), -12.5);
  assert.equal(I.parseNumber('-3.605E-05', '.'), -3.605e-5);
  assert.equal(I.parseNumber('', '.'), null);
  for (const bad of ['12,34', 'abc', '1.2.3', '1e999', 'NaN', 'Infinity', '0x10']) assert.ok(Number.isNaN(I.parseNumber(bad, '.')), bad);
  assert.equal(I.inferDecimal(['1.000', '4,25']).dec, ',');
  assert.equal(I.inferDecimal(['1,000', '4.25']).dec, '.');
  assert.deepEqual(I.inferDecimal(['1.000', '2.500']), { dec: null, unsure: true });

  assert.equal(I.parseDate('15/03/2024').date, '2024-03-15');
  assert.equal(I.parseDate('03/15/2024', 'mdy').date, '2024-03-15');
  assert.equal(I.parseDate('2024-03-15T10:00:00').date, '2024-03-15');
  assert.equal(I.parseDate('20240315').date, '2024-03-15');
  assert.equal(I.parseDate('24-03-15 10:00:00', 'ymd').date, '2024-03-15');
  assert.equal(I.parseDate('15 mar 2024').date, '2024-03-15');
  assert.deepEqual(I.parseDate('15/03/2024 1:05 PM'), { date: '2024-03-15', time: '13:05:00' });
  for (const bad of ['31/02/2024', '15/13/2024', '', 'ayer', '2024-00-10']) assert.equal(I.parseDate(bad), null, bad);
  assert.deepEqual(I.inferDateOrder(['01/02/2024', '01/25/2024']), { order: 'mdy', unsure: false });
  assert.deepEqual(I.inferDateOrder(['01/02/2024']), { order: 'dmy', unsure: true });
  // Una hora UTC se lee como el día que era aquí.
  const l = new Date('2024-12-31T23:30:00Z');
  assert.equal(Number(I.parseDate('2024-12-31 23:30:00 UTC').date.slice(8)), l.getDate());
});

test('CSV: comillas, BOM, finales de línea, separadores y codificación', () => {
  assert.deepEqual(I.parseCsv('a,"b,1","c ""x"" y"\r\n\r\n,,\r\nd,"e\nf",g', ',').map((r) => [r.line, r.cells]), [
    [1, ['a', 'b,1', 'c "x" y']],
    [4, ['d', 'e f', 'g']],
  ]);
  assert.equal(I.guessDelimiter('a;b;c\n1,5;2,5;3\n'), ';');
  assert.equal(I.guessDelimiter('a\tb\tc\n1,5\t2,5\t3\n'), '\t');
  const csv = readFileSync(new URL('./fixtures/coinbase.csv', import.meta.url), 'utf8');
  assert.equal(I.analyze(I.decodeCsv(bytes('\uFEFF' + csv.replace(/\r?\n/g, '\r\n')))).ops.length, 4);
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csv, 'utf16le')]);
  assert.equal(I.analyze(I.decodeCsv(u16)).ops.length, 4);
  assert.equal(I.decodeCsv(Buffer.from('Número;Año', 'latin1')), 'Número;Año');
});

test('Archivos rotos o que no son un CSV: mensaje claro, nunca un cuelgue', () => {
  const fail = (b, re) => assert.throws(() => I.analyze(I.decodeCsv(b)), (e) => e instanceof I.ImportError && re.test(e.message));
  fail(bytes(''), /vacío/);
  fail(bytes(' \n \n'), /vacío/);
  fail(new Uint8Array([0x50, 0x4b, 3, 4]), /Excel/);
  fail(bytes('%PDF-1.7'), /PDF/);
  fail(new Uint8Array([65, 0, 66, 0]), /no es de texto/);
  fail(new Uint8Array(I.MAX_BYTES + 1), /5 MB/);
  fail(bytes('hola\nmundo\n'), /No encuentro una tabla/);
  fail(bytes('a,b,c\n1,"sin cerrar,3\n4,5,6\n'), /comillas sin cerrar en la línea 2/);
  fail(bytes('a,b,c\n'.repeat(I.MAX_ROWS + 1)), /20\.000 líneas/);
  fail(bytes(','.repeat(5000)), /columnas/);
  const t0 = Date.now();
  I.parseNumber('1'.repeat(200000), '.');
  I.parseDate('1/'.repeat(100000));
  I.analyze(`a,b,c\n${'"x""",y,z\n'.repeat(19000)}`);
  assert.ok(Date.now() - t0 < 3000);
});

test('Contenido malicioso: ni contamina objetos ni cuela caracteres invisibles', () => {
  const rows = I.parseCsv('Fecha,Tipo,Ticker,Nombre,Cantidad,Precio\n2026-01-02,compra,__proto__,<img src=x onerror=alert(1)>,1,2\n2026-01-02,constructor,=cmd|calc,\u202Eevil\u0007,1,2\n', ',');
  const l = I.guessLayout(rows);
  const r = I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  assert.equal(r.ops.length, 1);
  assert.equal(r.skipped.length, 1);
  assert.ok(!/[\u202E\u0007]/.test(JSON.stringify(r)));
  assert.equal(I.listValues(r.ops)[0].symbol, '__PROTO__');
  assert.equal({}.polluted, undefined);
  const long = I.parseCsv(`Fecha,Ticker,Nombre,Cantidad,Precio\n2026-01-02,A,${'x'.repeat(5000)},1,2\n`, ',');
  const ll = I.guessLayout(long);
  assert.ok(I.parseGeneric(long, ll.header, ll.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' }).ops[0].name.length <= 80);
});

test('Filas imposibles: fecha futura, cantidad cero, precio cero, retención mayor que el dividendo', () => {
  const rows = I.parseCsv('Fecha,Tipo,Ticker,Cantidad,Precio,Importe,Retención\n2199-01-01,compra,A,1,2,,\n2026-01-02,compra,A,0,2,,\n2026-01-02,compra,A,1,0,,\n2026-01-02,dividendo,A,,,5,9\n2026-01-02,compra,A,1;5,2,,\n2026-01-02,compra,,1,2,,\n', ',');
  const l = I.guessLayout(rows);
  const r = I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  assert.equal(r.ops.length, 0);
  assert.equal(r.skipped.length, 6);
  for (const re of [/futura/, /cantidad no es válida/, /precio es cero/, /retención no cuadra/, /número que no se entiende/, /de qué valor/]) assert.match(reasons(r), re);
});

test('Duplicados: el mismo archivo dos veces no añade nada', () => {
  for (const f of ['degiro-transacciones.csv', 'degiro-cuenta.csv', 'trade-republic.csv', 'ibkr-actividad.csv', 'binance.csv', 'coinbase.csv']) {
    const r = load(f);
    const { data } = importInto(empty(), r, 'USD');
    const again = match(load(f), data, 'USD').items;
    assert.ok(again.every((i) => i.dup === 'ref'), f);
  }
});

test('Duplicados: archivo solapado y dos compras iguales el mismo día', () => {
  const head = 'Fecha,Tipo,Ticker,Cantidad,Precio\n';
  const line = '2026-01-02,compra,AAA,10,5\n';
  const read = (csv) => {
    const rows = I.parseCsv(csv, ',');
    const l = I.guessLayout(rows);
    return I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  };
  const first = importInto(empty(), read(head + line)).data;
  const more = match(read(head + line + line + '2026-01-05,venta,AAA,20,6\n'), first).items;
  assert.deepEqual(more.map((i) => i.dup), ['ref', null, null]);
  const both = match(read(head + line + line), empty()).items;
  assert.deepEqual(both.map((i) => [i.dup, i.twin]), [[null, true], [null, true]]);
});

test('Duplicados: reconoce lo apuntado a mano, una sola vez', () => {
  const data = empty();
  data.assets.push({ id: 'x', type: 'stock', symbol: 'EXMP', ySymbol: 'EXMP', name: 'Example', currency: 'USD' });
  data.transactions.push({ id: 'm', assetId: 'x', kind: 'buy', date: '2026-01-15', qty: 1200, price: 10.51, fee: 0 });
  const { items } = match(load('ibkr-actividad.csv'), data);
  assert.deepEqual(items.map((i) => i.dup), ['igual', null, null]);
  // Otra referencia del mismo broker es otra operación aunque sea idéntica.
  const tr = load('trade-republic.csv');
  const d1 = importInto(empty(), tr).data;
  const op = { ...tr.ops[0], ref: 'traderepublic:otra#1', key: 'z' };
  assert.equal(match({ ops: [op] }, d1).items[0].dup, null);
});

test('Posiciones negativas: dice dónde falla, propone qué quitar y no deja guardar', () => {
  const data = empty();
  const rows = I.parseCsv('Fecha,Tipo,Ticker,Cantidad,Precio\n2026-01-02,compra,AAA,10,5\n2026-02-02,venta,AAA,25,6\n2026-03-02,venta,AAA,5,6\n', ',');
  const l = I.guessLayout(rows);
  const r = I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  const { items, created } = match(r, data);
  const { problems } = I.checkPositions([], items);
  assert.equal(problems.length, 1);
  assert.deepEqual([problems[0].tx.date, problems[0].available, problems[0].fromFile], ['2026-02-02', 10, true]);
  const plan = I.buildPlan(data, items, created);
  assert.ok(plan.error);
  const drop = I.sellsToDrop([], items, items[0].assetId);
  assert.deepEqual(drop, [items[1].key]);
  assert.equal(I.buildPlan(data, items.filter((i) => !drop.includes(i.key)), created).error, undefined);
});

test('Una venta ya apuntada y la compra del mismo día importada: cuadran', () => {
  const data = empty();
  data.assets.push({ id: 'x', type: 'stock', symbol: 'AAA', ySymbol: 'AAA', name: 'A', currency: 'EUR' });
  data.transactions.push(
    { id: '1', assetId: 'x', kind: 'buy', date: '2026-01-02', qty: 10, price: 5, fee: 0 },
    { id: '2', assetId: 'x', kind: 'sell', date: '2026-01-02', qty: 10, price: 6, fee: 0 }
  );
  data.transactions.shift(); // alguien solo apuntó la venta
  const rows = I.parseCsv('Fecha,Ticker,Cantidad,Precio\n2026-01-02,AAA,10,5\n', ',');
  const l = I.guessLayout(rows);
  const r = I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  const { data: d } = importInto(data, r);
  assert.ok(validateSequence(d.transactions).ok);
});

test('Falta el cambio de una divisa: se pide y mientras tanto no se convierte', () => {
  const r = load('trade-republic.csv');
  assert.deepEqual(I.missingFx(r.ops, () => 'USD', {}), ['USD']);
  assert.deepEqual(I.missingFx(r.ops, () => 'EUR', {}), []);
  assert.match(I.toTx(r.ops[0], 'USD', {}).error, /cambio de USD/);
  // Misma divisa: se guarda sin cambio y la app lo completa después.
  const usd = { kind: 'buy', date: '2026-01-02', qty: 1, price: 10, cur: 'USD', fee: 0, feeCur: 'USD' };
  assert.deepEqual(I.toTx(usd, 'USD', {}).tx, { kind: 'buy', date: '2026-01-02', qty: 1, price: 10, fee: 0 });
});

test('Cartera de ejemplo: guardar no toca el efectivo y deshacer la deja como estaba', () => {
  const data = { ...demoVault(), priceCache: {}, fxCache };
  const before = JSON.stringify([data.assets, data.transactions]);
  const r = load('ibkr-actividad.csv');
  const { plan, data: d } = importInto(data, r, 'USD');
  assert.equal(d.transactions.length, data.transactions.length + 3);
  assert.equal(JSON.stringify(d.transactions.filter((t) => t.assetId === 'ahorro')), JSON.stringify(data.transactions.filter((t) => t.assetId === 'ahorro')));
  assert.equal(taxReport(d, 2026).dividends.withholding > 0, true);
  const u = structuredClone(d);
  for (const t of u.transactions) if (t.importRef && !t.fxRate) t.fxRate = 0.9; // relleno automático
  assert.deepEqual(I.undoImport(u, plan), { kept: 0, gone: plan.assets.map((a) => a.id) });
  assert.equal(JSON.stringify([u.assets, u.transactions]), before);
});

test('Deshacer no pisa lo que se hizo después', () => {
  const r = load('ibkr-actividad.csv');
  const { plan, data } = importInto(empty(), r, 'USD');
  const id = plan.assets[0].id;
  // Una operación editada se queda, con su activo.
  const a = structuredClone(data);
  a.transactions.find((t) => t.kind === 'income').withholding = 5;
  assert.equal(I.undoImport(a, plan).kept, 1);
  assert.deepEqual([a.transactions.length, a.assets.length], [1, 1]);
  // Una venta posterior que depende de lo importado: ese valor no se deshace.
  const b = structuredClone(data);
  b.transactions.push({ id: 'mia', assetId: id, kind: 'sell', date: '2026-07-01', qty: 900, price: 11, fee: 0 });
  assert.equal(I.undoImport(b, plan).kept, 3);
  assert.equal(b.transactions.length, 4);
  // Y otra operación ajena sobrevive.
  const c = structuredClone(data);
  c.assets.push({ id: 'otro', type: 'crypto', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin' });
  c.transactions.push({ id: 'otra', assetId: 'otro', kind: 'buy', date: '2026-07-01', qty: 1, price: 1, fee: 0 });
  assert.equal(I.undoImport(c, plan).kept, 0);
  assert.deepEqual([c.transactions.map((t) => t.id), c.assets.map((x) => x.id)], [['otra'], ['otro']]);
});

test('Emparejar: ISIN antes que símbolo, y al buscar solo sale el identificador', () => {
  const assets = [
    { id: 'a', type: 'stock', symbol: 'EXMP', ySymbol: 'EXMP', name: 'Otra', isin: 'US9999999999' },
    { id: 'b', type: 'stock', symbol: 'EX1.DE', ySymbol: 'EX1.DE', name: 'Example', isin: 'US0000000002' },
    { id: 'c', type: 'crypto', symbol: 'EXMP', name: 'Cripto', cgId: 'exmp' },
  ];
  const v = I.listValues(load('ibkr-actividad.csv').ops)[0];
  assert.equal(I.matchExisting(v, assets).asset.id, 'b');
  assert.equal(I.matchExisting({ ...v, isin: '' }, assets).asset.id, 'a');
  assert.equal(I.matchExisting(v, assets.slice(0, 1)), null); // mismo símbolo, otro ISIN
  assert.deepEqual(I.searchTerms(v), ['US0000000002', 'EXMP', 'EXAMPLE INDUSTRIES CORP']);
});

test('Permutas: venta y compra enlazadas, y lo que sale es lo que entra', () => {
  for (const f of ['binance.csv', 'coinbase.csv']) {
    const { data: d } = importInto(empty(), load(f));
    const legs = d.transactions.filter((t) => t.swapTx);
    assert.ok(legs.length >= 2 && legs.length % 2 === 0, f);
    for (const t of legs) {
      const o = d.transactions.find((x) => x.id === t.swapTx);
      assert.equal(o.swapTx, t.id);
      assert.deepEqual([o.date, [o.kind, t.kind].sort().join()], [t.date, 'buy,sell']);
      const [s, b] = t.kind === 'sell' ? [t, o] : [o, t];
      near(s.qty * s.price - s.fee, b.qty * b.price + b.fee);
    }
  }
});

test('Permutas: con media permuta fuera no queda ningún enlace suelto', () => {
  const data = empty();
  const { items, created } = match(load('coinbase.csv'), data);
  assert.equal(I.swapPairs(items).size, 2);
  const plan = I.buildPlan(data, items.filter((i) => i.op.symbol !== 'XRP'), created);
  assert.ok(plan.after.length > 0 && plan.after.every((t) => !('swapTx' in t)));
});

test('Deshacer: una permuta se queda entera, con lo que la sostiene', () => {
  const { plan, data } = importInto(empty(), load('coinbase.csv'));
  const xrp = data.assets.find((a) => a.symbol === 'XRP').id;
  data.transactions.push({ id: 'mia', assetId: xrp, kind: 'sell', date: '2026-07-01', qty: 40, price: 3, fee: 0 });
  const { kept } = I.undoImport(data, plan);
  assert.equal(kept, 4); // XRP depende de la permuta, y la permuta de la compra de BTC
  assert.ok(validateSequence(data.transactions.filter((t) => t.assetId !== xrp)).ok);
  for (const t of data.transactions) if (t.swapTx) assert.ok(data.transactions.some((x) => x.id === t.swapTx));
});

test('Retención: la parte española solo se guarda si el archivo la distingue', () => {
  const read = (csv) => {
    const rows = I.parseCsv(csv, ';');
    const l = I.guessLayout(rows);
    return I.parseGeneric(rows, l.header, l.map, { cls: 'stock', dec: ',', order: 'dmy', currency: 'USD' }).ops[0];
  };
  const both = read('Fecha;Tipo;Ticker;Cantidad;Importe;Retención;Retención destino\n02/01/2026;Dividendo;AAA;10;100;15;16,15\n');
  assert.deepEqual([both.withholding, both.withholdingEs], [31.15, 16.15]);
  assert.deepEqual(I.toTx(both, 'EUR', fxCache).tx, { kind: 'income', date: '2026-01-02', qty: 80, price: 1, fee: 0, withholding: 24.92, withholdingEs: 12.92 });
  const one = read('Fecha;Tipo;Ticker;Cantidad;Importe;Retención\n02/01/2026;Dividendo;AAA;10;100;15\n');
  assert.equal('withholdingEs' in I.toTx(one, 'USD', fxCache).tx, false);

  const ib = readFileSync(new URL('./fixtures/ibkr-actividad.csv', import.meta.url), 'utf8');
  const div = (s) => I.analyze(s).ops.find((o) => o.kind === 'income');
  assert.equal(div(ib.replace('US Tax', 'ES Tax')).withholdingEs, 18);
  assert.equal('withholdingEs' in div(ib.replace(' - US Tax', '')), false);
});

test('Ventas que no cuadran: si falla una que ya estaba, sobra la importada anterior', () => {
  const old = [
    { id: '1', assetId: 'x', kind: 'buy', date: '2026-01-02', qty: 10, price: 5, fee: 0 },
    { id: '2', assetId: 'x', kind: 'sell', date: '2026-03-02', qty: 10, price: 5, fee: 0 },
  ];
  const it = (key, date, qty) => ({ key, assetId: 'x', ref: key, op: {}, tx: { kind: 'sell', date, qty, price: 5, fee: 0 } });
  const chosen = [it('a', '2026-01-10', 4), it('b', '2026-02-10', 20), it('c', '2026-04-10', 1)];
  const drop = I.sellsToDrop(old, chosen, 'x');
  assert.deepEqual(drop.sort(), ['a', 'b', 'c']);
  assert.deepEqual(I.checkPositions(old, chosen.filter((c) => !drop.includes(c.key))).problems, []);
});

test('Un archivo grande no bloquea la pantalla', () => {
  let csv = 'Fecha,Tipo,Ticker,Cantidad,Precio\n';
  for (let i = 0; i < 15000; i++) csv += `${new Date(Date.UTC(2020, 0, 1 + Math.floor(i / 10))).toISOString().slice(0, 10)},${i % 2 ? 'venta' : 'compra'},AAA,${i % 2 ? 3 : 1},5\n`;
  const t0 = Date.now();
  const r = I.analyze(csv);
  const l = I.guessLayout(r.rows);
  const g = I.parseGeneric(r.rows, l.header, l.map, { cls: 'stock', dec: '.', order: 'dmy', currency: 'EUR' });
  const { items } = match(g, empty());
  const drop = new Set(I.sellsToDrop([], items, items[0].assetId));
  assert.ok(I.checkPositions([], items.filter((i) => !drop.has(i.key))).problems.length === 0);
  assert.ok(Date.now() - t0 < 5000);
});
