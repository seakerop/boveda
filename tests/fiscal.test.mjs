// Permutas entre criptos, retenciones de dividendos, desdoblamientos y los fallos de
// cálculo encontrados al repasar ledger.js, ops.js y portfolio.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/lib/ledger.js';
import * as O from '../src/lib/ops.js';
import * as P from '../src/lib/portfolio.js';
import { normalizeVault } from '../src/lib/migrate.js';
import { demoVault } from '../src/lib/demo.js';
import { numToInput, parseNum } from '../src/lib/format.js';
import { todayStr } from '../src/lib/dates.js';

const near = (a, b, msg, eps = 1e-6) =>
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= eps * Math.max(1, Math.abs(b)), `${msg || ''} esperaba ${b}, sale ${a}`);
const vault = (assets, transactions, extra = {}) => ({
  assets, transactions, valuations: [], debts: [], debtEvents: [], priceCache: {}, fxCache: {}, settings: {}, ...extra,
});
const ETH = { id: 'eth', type: 'crypto', symbol: 'ETH', name: 'Ethereum', cgId: 'ethereum' };
const SOL = { id: 'sol', type: 'crypto', symbol: 'SOL', name: 'Solana', cgId: 'solana' };
const BTC = { id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin' };
const buy = (id, assetId, date, qty, price, fee = 0) => ({ id, assetId, kind: 'buy', date, qty, price, fee });
const sell = (id, assetId, date, qty, price, fee = 0) => ({ id, assetId, kind: 'sell', date, qty, price, fee });
const SWAP = { from: 'eth', to: 'sol', date: '2025-03-10', qtyFrom: 1, qtyTo: 20, value: 3000, fee: 30 };

// 2 ETH a 2.000 € y una permuta de 1 ETH (3.000 €, 30 € de comisión) por 20 SOL.
const priced = (d) => {
  d.priceCache = {
    eth: { currency: 'EUR', daily: [['2025-01-10', 2000], ['2025-03-10', 3000], [todayStr(), 3500]] },
    sol: { currency: 'EUR', daily: [['2025-01-10', 100], ['2025-03-10', 148.5], [todayStr(), 200]] },
  };
  return d;
};
function swapped(assets = [ETH, SOL]) {
  const d = priced(vault(structuredClone(assets), [buy('b1', 'eth', '2025-01-10', 2, 2000)]));
  const plan = O.planSaveSwap(d, SWAP);
  assert.equal(plan.error, undefined);
  d.transactions = plan.transactions;
  return { d, sellId: plan.sellId, buyId: plan.buyId };
}
const byId = (d, id) => d.transactions.find((t) => t.id === id);

// ---------- permutas ----------

test('permuta: alta con dos patas enlazadas y la comisión una sola vez', () => {
  const { d, sellId, buyId } = swapped();
  const s = byId(d, sellId);
  const b = byId(d, buyId);
  assert.deepEqual([s.kind, s.assetId, s.swapTx], ['sell', 'eth', buyId]);
  assert.deepEqual([b.kind, b.assetId, b.swapTx], ['buy', 'sol', sellId]);
  assert.equal(s.date, b.date);
  near(s.qty * s.price - s.fee, 2970, 'sale de ETH');
  near(b.qty * b.price + b.fee, 2970, 'entra en SOL');
  const [eth, sol] = P.computePositions(d, {});
  near(eth.qty, 1);
  near(eth.realizedEur, 970, 'ganancia de lo entregado');
  near(sol.costEur, 2970, 'coste de lo recibido');
  near(sol.qty, 20);
});

test('permuta: no mueve el dinero aportado ni la TIR total', () => {
  for (const assets of [[ETH, SOL], [SOL, ETH]]) {
    const { d } = swapped(assets);
    const sum = P.portfolioSummary(P.computePositions(d, {}));
    near(sum.gain, 1 * 3500 + 20 * 200 - 4000, 'ganancia');
    near(sum.stats.invested, 4000, 'dinero puesto (también si SOL va antes en la lista)');
    near(sum.stats.simplePct, (3500 / 4000) * 100);
    const tir = L.xirr([{ date: '2025-01-10', amount: -4000 }, { date: todayStr(), amount: 7500 }]) * 100;
    near(sum.stats.irrPct, tir, 'TIR', 1e-5);
    const rows = P.buildDailySeries(d, '2025-03-12');
    for (const r of rows) near(r.line, 4000, `aportado el ${r.date}`);
  }
});

test('permuta: editar desde cualquiera de las dos patas mueve las dos', () => {
  const { d, sellId, buyId } = swapped();
  for (const id of [sellId, buyId]) {
    const plan = O.planSaveSwap(d, { ...SWAP, id, date: '2025-04-01', qtyFrom: 1.5, qtyTo: 30, value: 4500, fee: 0 });
    assert.equal(plan.error, undefined);
    assert.equal(plan.transactions.length, 3, 'no duplica');
    const s = plan.transactions.find((t) => t.id === sellId);
    const b = plan.transactions.find((t) => t.id === buyId);
    assert.deepEqual([s.date, b.date, s.qty, b.qty], ['2025-04-01', '2025-04-01', 1.5, 30]);
    near(s.qty * s.price, 4500);
    near(b.qty * b.price, 4500);
  }
  // Cambiar la cripto recibida mueve la compra de ficha.
  d.assets.push({ ...BTC });
  const plan = O.planSaveSwap(d, { ...SWAP, id: sellId, to: 'btc', qtyTo: 0.03 });
  assert.deepEqual(plan.transactions.map((t) => t.assetId), ['eth', 'eth', 'btc']);
  // Y media permuta no se puede guardar como una venta suelta.
  assert.match(O.planSaveTx(d, { ...byId(d, sellId), qty: 0.1 }, null).error, /permuta/);
});

test('permuta: ninguna de las dos posiciones puede quedar en negativo', () => {
  const { d, sellId, buyId } = swapped();
  const base = vault([ETH, SOL], [buy('b1', 'eth', '2025-01-10', 2, 2000)]);
  assert.match(O.planSaveSwap(base, { ...SWAP, qtyFrom: 3 }).error, /solo tendrías 2/);
  assert.ok(O.planSaveSwap(base, { ...SWAP, date: '2025-01-09' }).error, 'antes de tener ETH');
  // Ya vendiste 15 de los 20 SOL: ni recibir solo 10, ni moverla más tarde, ni borrarla.
  d.transactions.push(sell('s1', 'sol', '2025-05-01', 15, 160));
  assert.match(O.planSaveSwap(d, { ...SWAP, id: sellId, qtyTo: 10 }).error, /solo tendrías 10/);
  assert.ok(O.planSaveSwap(d, { ...SWAP, id: buyId, date: '2025-06-01' }).error);
  assert.equal(O.planSaveSwap(d, { ...SWAP, id: sellId, qtyTo: 15 }).error, undefined);
  for (const id of [sellId, buyId]) assert.match(O.planDeleteTx(d, id).error, /No se puede borrar/);
  // Cambiar el destino deja sin SOL una venta ya hecha.
  d.assets.push({ ...BTC });
  assert.ok(O.planSaveSwap(d, { ...SWAP, id: sellId, to: 'btc' }).error);
});

test('permuta: datos que no valen', () => {
  const d = vault([ETH, SOL, { id: 'c', type: 'cash', name: 'Cuenta' }], [buy('b1', 'eth', '2025-01-10', 2, 2000)]);
  for (const bad of [{ to: 'eth' }, { to: 'c' }, { to: 'nada' }, { qtyFrom: 0 }, { qtyTo: NaN }, { value: 0 }, { fee: -1 }, { fee: 3000 }, { date: '' }, { id: 'zzz' }]) {
    assert.ok(O.planSaveSwap(d, { ...SWAP, ...bad }).error, JSON.stringify(bad));
  }
  // Con una cripto nueva, en el mismo paso.
  const plan = O.planSaveSwap(d, { ...SWAP, to: 'btc' }, BTC);
  assert.equal(plan.error, undefined);
  assert.equal(plan.asset.id, 'btc');
});

test('permuta: borrar y deshacer desde cualquiera de las dos fichas', () => {
  for (const leg of ['sellId', 'buyId']) {
    const w = swapped();
    // Otra operación del mismo día, detrás: al deshacer, cada una vuelve a su sitio.
    w.d.transactions.push(buy('b2', 'eth', '2025-03-10', 1, 2900));
    const before = structuredClone(w.d.transactions);
    const plan = O.planDeleteTx(w.d, w[leg]);
    assert.equal(plan.removed.length, 2);
    assert.deepEqual(plan.transactions.map((t) => t.id), ['b1', 'b2']);
    const back = plan.undo({ ...w.d, transactions: structuredClone(plan.transactions) });
    assert.deepEqual(back.transactions, before);
  }
});

test('permuta: borrar un activo deja la otra pata como operación normal y se puede deshacer', () => {
  for (const [gone, other, kind] of [['eth', 'sol', 'buy'], ['sol', 'eth', 'sell']]) {
    const { d } = swapped();
    const before = structuredClone(d);
    const plan = O.planDeleteAsset(d, gone);
    assert.equal(plan.keptSwaps.length, 1);
    assert.deepEqual([plan.keptSwaps[0].asset.id, plan.keptSwaps[0].kind], [other, kind]);
    const after = plan.apply(structuredClone(d));
    const leg = after.transactions.find((t) => t.kind === kind && t.date === SWAP.date);
    assert.equal('swapTx' in leg, false, 'sin enlace a la nada');
    assert.ok(L.validateSequence(after.transactions.filter((t) => t.assetId === other)).ok);
    assert.equal(O.planSaveTx(after, { ...leg, fee: 1 }, null).error, undefined, 'ya se edita como una normal');
    assert.deepEqual(plan.undo(after), before);
  }
});

test('deshacer el borrado de una permuta cuando ya no existe uno de los activos', () => {
  const { d, sellId, buyId } = swapped();
  const del = O.planDeleteTx(d, sellId);
  let now = { ...structuredClone(d), transactions: structuredClone(del.transactions) };
  now = O.planDeleteAsset(now, 'sol').apply(now);
  now = del.undo(now);
  assert.equal(byId(now, buyId), undefined, 'no vuelve una operación de un activo borrado');
  assert.equal('swapTx' in byId(now, sellId), false);
});

test('permuta: sale en el informe FIFO como transmisión, marcada', () => {
  const { d, buyId } = swapped();
  d.transactions.unshift(buy('b0', 'eth', '2024-06-01', 0.5, 1000));
  d.transactions.push(sell('s2', 'sol', '2025-08-01', 20, 200, 10));
  const r = L.taxReport(d, 2025);
  const [s, later] = r.sales;
  near(s.transmision, 2970);
  near(s.adquisicion, 0.5 * 1000 + 0.5 * 2000, 'primero el lote más antiguo');
  near(s.resultado, 1470);
  assert.equal(s.swap.asset.id, 'sol');
  near(s.swap.qty, 20);
  assert.equal(later.swap, null);
  near(later.adquisicion, 2970, 'lo recibido se compró por lo que valía');
  near(later.resultado, 3990 - 2970);
  near(r.crypto.net, 1470 + 1020);
  assert.ok(L.taxYears(d).includes(2025));
  const csv = L.taxCsv(r);
  assert.match(csv, /"Permuta cripto";"2025-03-10";"ETH";"1";"2970,00";"1500,00";"1470,00";"Permutado por 20 SOL"/);
  assert.equal(P.txMarkers(d, 'sol').find((m) => m.shape === 'arrowUp').text, 'P');
  // Si a una pata le falta la otra, es una venta normal.
  d.transactions = d.transactions.filter((t) => t.id !== buyId);
  assert.equal(L.taxReport(d, 2025).sales[0].swap, null);
});

test('permuta: valor sugerido con los precios de ese día', () => {
  const { d } = swapped();
  const v = P.swapValue(d, SWAP);
  near(v.given, 3000);
  near(v.received, 2970);
  near(v.value, 3000, 'el mayor de los dos');
  assert.equal(P.swapValue(d, { ...SWAP, date: '2025-06-01' }).value, null, 'sin precio cercano no inventa');
  d.priceCache.eth = { currency: 'USD', daily: [['2025-03-10', 3000]] };
  d.fxCache.USD = { latest: 0.9, daily: [['2025-03-10', 0.9]] };
  near(P.priceEurOn(d, 'eth', '2025-03-12'), 2700);
});

// ---------- retenciones ----------

const AAPL = { id: 'aapl', type: 'stock', symbol: 'AAPL', ySymbol: 'AAPL', name: 'Apple', currency: 'USD' };
const TEF = { id: 'tef', type: 'stock', symbol: 'TEF.MC', ySymbol: 'TEF.MC', name: 'Telefónica', currency: 'EUR' };
const div = (assetId, extra) => ({ id: 'd' + Math.random(), assetId, kind: 'income', date: '2025-05-15', qty: 100, price: 1, fee: 0, fxRate: 0.9, ...extra });

test('retención antigua (una sola cifra): se reparte por el país y se avisa', () => {
  assert.deepEqual(L.withholdingSplit({ withholding: 19 }, TEF), { es: 19, foreign: 0, assumed: true });
  assert.deepEqual(L.withholdingSplit({ withholding: 15 }, AAPL), { es: 0, foreign: 15, assumed: true });
  // El ISIN manda sobre la bolsa donde cotiza.
  assert.equal(L.withholdingSplit({ withholding: 5 }, { ...TEF, isin: 'LU1598757687' }).foreign, 5);
  assert.equal(L.withholdingSplit({ withholding: 5 }, { type: 'stock', symbol: 'ITX.DE', isin: 'ES0148396007' }).es, 5);
  // Sin retención no hay nada que suponer; un alquiler siempre es español.
  assert.equal(L.withholdingSplit({}, AAPL).assumed, false);
  assert.deepEqual(L.withholdingSplit({ withholding: 19 }, { type: 'realestate' }), { es: 19, foreign: 0, assumed: false });
  // Abrir la bóveda no toca el dato, y el total sigue siendo el que era.
  const old = { version: 4, assets: [AAPL], transactions: [div('aapl', { withholding: 15 })] };
  const { vault: v, migrated } = normalizeVault(old);
  assert.equal(migrated, false);
  assert.deepEqual(v.transactions, old.transactions);
  const r = L.taxReport(vault([AAPL], [div('aapl', { withholding: 15 })]), 2025);
  near(r.dividends.withholding, 13.5);
  near(r.dividends.whForeign, 13.5);
  assert.equal(r.dividends.assumed, 1);
});

test('retención nueva: española y extranjera por separado, con el límite del convenio', () => {
  // 100 $ brutos: 30 $ en EE. UU. (sin el formulario del convenio) y 13,30 $ en España.
  const d = vault([AAPL, TEF], [div('aapl', { withholding: 43.3, withholdingEs: 13.3 }), div('tef', { withholding: 19, withholdingEs: 19, fxRate: undefined })]);
  const r = L.taxReport(d, 2025);
  near(r.dividends.whForeign, 27);
  near(r.dividends.whEs, 13.3 * 0.9 + 19);
  near(r.dividends.deductible, 13.5, 'como mucho el 15 % del bruto');
  near(r.dividends.excess, 13.5);
  near(r.dividends.whEs + r.dividends.whForeign, r.dividends.withholding);
  assert.equal(r.dividends.assumed, 0);
  // El neto cobrado no cambia por repartir la retención.
  near(P.computePositions(d, {})[0].incomeEur, (100 - 43.3) * 0.9);
});

test('retención: el límite va cobro a cobro y se puede cambiar', () => {
  const one = (t) => L.taxReport(vault([AAPL], [div('aapl', { withholdingEs: 0, ...t })]), 2025).dividends;
  near(one({ withholding: 10 }).deductible, 9, 'por debajo del límite, todo');
  near(one({ withholding: 10 }).excess, 0);
  near(one({ withholding: 25, treatyPct: 10 }).deductible, 9);
  near(one({ withholding: 25, treatyPct: 0 }).deductible, 0);
  // Lo que sobra en uno no se compensa con lo que falta en otro.
  const two = L.taxReport(vault([AAPL], [div('aapl', { withholding: 30, withholdingEs: 0 }), div('aapl', { withholding: 0 })]), 2025).dividends;
  near(two.deductible, 13.5);
});

test('retención: el CSV las separa y avisa de lo supuesto', () => {
  const r = L.taxReport(vault([AAPL], [div('aapl', { withholding: 30 })]), 2025);
  const csv = L.taxCsv(r);
  assert.ok(csv.startsWith('\uFEFF"Tipo"'));
  assert.match(csv, /"Retención española \(€\)";"Retención extranjera \(€\)";"Extranjera deducible, máximo \(€\)"/);
  assert.match(csv, /"Dividendo";"2025-05-15";"AAPL";"90,00";"0,00";"27,00";"13,50";"63,00";"Origen de la retención supuesto[^"]*13,50 € por encima del 15 % del convenio"/);
});

// ---------- desdoblamientos ----------

const NVDA = { id: 'n', type: 'stock', symbol: 'NVDA', name: 'Nvidia', currency: 'EUR' };
const split = (id, date, splitFrom, splitTo, assetId = 'n') => ({ id, assetId, kind: 'split', date, splitFrom, splitTo });

test('desdoblamiento: multiplica la cantidad y no toca el coste', () => {
  const d = vault([NVDA], [buy('b', 'n', '2024-01-10', 2, 1200, 10), split('s', '2024-06-10', 1, 10)]);
  d.priceCache.n = { currency: 'EUR', daily: [[todayStr(), 130]] };
  const [p] = P.computePositions(d, {});
  near(p.qty, 20);
  near(p.costEur, 2410);
  near(p.avgPrice, 120.5);
  near(p.valueEur, 2600);
  assert.equal(p.flows.length, 2, 'no es un movimiento de dinero');
  // Contrasplit 1 por 10 y vuelta al principio.
  d.transactions.push(split('s2', '2024-07-10', 10, 1));
  near(P.computePositions(d, {})[0].qty, 2);
  assert.equal(L.splitFactor({ splitFrom: 0, splitTo: 5 }), 1, 'una proporción rota no destroza nada');
});

test('desdoblamiento: lo que se puede vender y la validación', () => {
  const txs = [buy('b', 'n', '2024-01-10', 2, 1200), split('s', '2024-06-10', 1, 10), sell('v', 'n', '2024-06-11', 20, 121)];
  assert.ok(L.validateSequence(txs).ok);
  near(L.qtyAvailableOn(txs, '2024-06-09'), 2);
  near(L.qtyAvailableOn(txs, '2024-06-10'), 20);
  const d = vault([NVDA], txs);
  assert.match(O.planDeleteTx(d, 's').error, /solo tendrías 2/, 'sin el desdoblamiento sobraría venta');
});

test('desdoblamiento: FIFO conserva la fecha y el coste de cada lote', () => {
  const d = vault([NVDA], [
    buy('a', 'n', '2024-01-10', 1, 1000),
    buy('b', 'n', '2024-02-10', 1, 1100),
    split('s', '2024-06-10', 1, 10),
    sell('v', 'n', '2025-02-01', 15, 130, 5),
  ]);
  const [s] = L.taxReport(d, 2025).sales;
  near(s.adquisicion, 1000 + 550);
  near(s.resultado, 15 * 130 - 5 - 1550);
  assert.equal(s.unmatched, false);
  assert.equal(L.taxReport(d, 2024).sales.length, 0, 'el desdoblamiento no tributa');
});

test('desdoblamiento: regla de los dos meses entre títulos viejos y nuevos', () => {
  // Pierdes 400 € con 2 acciones; tras un 10 por 1 recompras 10 nuevas (= 1 vieja).
  const d = vault([NVDA], [
    buy('a', 'n', '2024-01-10', 2, 1000),
    sell('v', 'n', '2024-06-01', 2, 800),
    split('s', '2024-06-10', 1, 10),
    buy('r', 'n', '2024-06-20', 10, 80),
    sell('w', 'n', '2025-03-01', 10, 90),
  ]);
  const [v] = L.taxReport(d, 2024).sales;
  near(v.deferred, 200, 'la mitad de la pérdida se aplaza');
  near(v.resultado, -200);
  const [w] = L.taxReport(d, 2025).sales;
  near(w.integrated, 200);
  near(w.resultado, 100 - 200);
  // Recompra ANTES del desdoblamiento: la pérdida aplazada viaja con el lote.
  const e = vault([NVDA], [
    buy('a', 'n', '2024-01-10', 2, 1000),
    buy('r', 'n', '2024-05-20', 1, 800),
    sell('v', 'n', '2024-06-01', 2, 800),
    split('s', '2024-06-10', 1, 10),
    sell('w', 'n', '2025-03-01', 5, 90),
  ]);
  near(L.taxReport(e, 2024).sales[0].deferred, 200);
  near(L.taxReport(e, 2025).sales[0].integrated, 100, 'vendes la mitad, integras la mitad');
});

test('desdoblamiento: la serie histórica no da un salto', () => {
  // Yahoo da los precios antiguos ya divididos: 1.200 € de entonces son 120 € de ahora.
  const d = vault([NVDA], [buy('b', 'n', '2024-06-06', 2, 1200), split('s', '2024-06-10', 1, 10), sell('v', 'n', '2024-06-12', 10, 120)]);
  d.priceCache.n = { currency: 'EUR', daily: [['2024-06-06', 120], ['2024-06-13', 120]] };
  const rows = P.buildDailySeries(d, '2024-06-13');
  for (const r of rows) near(r.stock, r.date < '2024-06-12' ? 2400 : 1200, r.date);
  for (const r of rows) near(r.net - r.line, 0, `sin ganancia fantasma el ${r.date}`);
});

test('desdoblamiento: aviso de los que Yahoo conoce y faltan', () => {
  const d = vault([NVDA], [buy('b', 'n', '2024-01-10', 2, 1200)]);
  d.priceCache.n = { currency: 'EUR', daily: [], splits: [{ date: '2023-01-01', from: 1, to: 4 }, { date: '2024-06-10', from: 1, to: 10 }] };
  assert.deepEqual(L.pendingSplits(d).map((s) => s.date), ['2024-06-10'], 'no los de antes de comprar');
  d.transactions.push(split('s', '2024-06-07', 1, 10));
  assert.equal(L.pendingSplits(d).length, 0, 'apuntado con unos días de diferencia');
});

// ---------- fallos encontrados en el repaso ----------

test('vender uno y comprar otro el mismo día no infla el dinero puesto', () => {
  // SOL está antes en la lista, pero la compra se apuntó después de la venta de ETH.
  const d = priced(vault([SOL, ETH], [
    buy('b', 'eth', '2025-01-10', 1, 2000),
    sell('v', 'eth', '2025-03-10', 1, 2000),
    buy('c', 'sol', '2025-03-10', 20, 100),
  ]));
  near(P.portfolioSummary(P.computePositions(d, {})).stats.invested, 2000);
});

test('dos valoraciones del mismo día: vale la corrección', () => {
  const d = vault([{ id: 'h', type: 'realestate', name: 'Piso' }], [{ ...buy('b', 'h', '2024-01-01', 1, 200000) }]);
  d.valuations = [{ id: 'v1', assetId: 'h', date: todayStr(), value: 25000 }, { id: 'v2', assetId: 'h', date: todayStr(), value: 250000 }];
  near(P.computePositions(d, {})[0].valueEur, 250000);
  near(P.buildDailySeries(d).at(-1).realestate, 250000);
});

test('la hipoteca de un piso no resta antes de comprarlo', () => {
  const d = vault([{ id: 'c', type: 'cash', name: 'Cuenta' }, { id: 'h', type: 'realestate', name: 'Piso' }], [buy('a', 'c', '2024-01-01', 9000, 1), buy('b', 'h', '2024-03-01', 1, 200000)]);
  d.debts = [{ id: 'm', linkedAssetId: 'h', principal: 150000, startDate: '2024-03-01', termMonths: 300, paymentDay: 5, rate: { type: 'fixed', tin: 3 } }];
  const rows = P.buildDailySeries(d, '2024-03-02');
  near(rows[0].net, 9000);
  near(rows.find((r) => r.date === '2024-02-29').net, 9000);
  near(rows.at(-1).net, 59000);
  // Un préstamo sin activo ligado sigue contando desde el principio.
  d.debts[0].linkedAssetId = null;
  near(P.buildDailySeries(d, '2024-03-02')[0].net, 9000 - 150000);
});

test('cantidades enormes: vender todo cierra la posición', () => {
  const PEPE = { id: 'p', type: 'crypto', symbol: 'PEPE', name: 'Pepe' };
  const qs = [1234567890.1, 987654321.7, 55555555555.3];
  const total = 57777777767.1;
  const d = vault([PEPE], [...qs.map((q, i) => buy('b' + i, 'p', `2024-0${i + 1}-01`, q, 1e-6)), sell('v', 'p', '2024-06-01', total, 2e-6)]);
  const [p] = P.computePositions(d, {});
  assert.equal(p.qty, 0);
  assert.ok(p.closed);
  assert.equal(L.taxReport(d, 2024).sales[0].unmatched, false);
});

test('«Vender todo»: el redondeo del campo no bloquea la venta ni deja restos', () => {
  for (const have of [1234.567890126, 0.123456789012345, 123456789.99999, 3]) {
    const typed = parseNum(numToInput(have));
    assert.equal(O.snapQty(typed, have), have);
  }
  assert.equal(O.snapQty(1.9, 2), 1.9);
  assert.equal(O.snapQty(2.1, 2), 2.1);
});

test('deshacer un borrado respeta el orden del mismo día', () => {
  const d = vault([NVDA], [buy('a', 'n', '2024-01-01', 10, 100), sell('v', 'n', '2024-05-01', 10, 80), buy('r', 'n', '2024-05-01', 10, 50)]);
  const del = O.planDeleteTx(d, 'v');
  const back = del.undo({ ...d, transactions: structuredClone(del.transactions) });
  near(P.computePositions(back, {})[0].realizedEur, -200, 'como antes de borrar');
});

test('la cartera de ejemplo cuadra', () => {
  const { vault: v } = normalizeVault(demoVault());
  const d = { ...v, priceCache: {}, fxCache: {} };
  for (const a of d.assets) assert.ok(L.validateSequence(d.transactions.filter((t) => t.assetId === a.id)).ok, a.name);
  const r = L.taxReport(d, 2025);
  const sw = r.sales.find((s) => s.swap);
  near(sw.transmision, 1921);
  assert.equal(sw.swap.asset.symbol, 'BTC');
  const b = d.transactions.find((t) => t.id === 't15');
  near(b.qty * b.price, 1921, 'lo que sale de ETH entra en BTC');
  assert.ok(r.dividends.whEs > 0 && r.dividends.whForeign > 0 && r.dividends.assumed === 0);
});
