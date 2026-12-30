// Banco de pruebas del motor de cálculo de Bóveda (npm test).
const ROOT = '../src/lib/';
const L = await import(ROOT + 'ledger.js');
const P = await import(ROOT + 'portfolio.js');
const O = await import(ROOT + 'ops.js');
const F = await import(ROOT + 'format.js');
const D = await import(ROOT + 'dates.js');

let fails = 0;
let passes = 0;
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
function check(name, cond, info = '') {
  if (cond) passes++;
  else {
    fails++;
    console.log('FALLA:', name, info);
  }
}

const today = D.todayStr();
const empty = () => ({ assets: [], transactions: [], valuations: [], debts: [], debtEvents: [], priceCache: {}, fxCache: {}, settings: {} });
let n = 0;
const id = () => 'id' + ++n;

// 1. Venta con ganancia realizada (coste medio) y comisiones
{
  const d = empty();
  d.assets.push({ id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin' });
  d.transactions.push({ id: id(), assetId: 'btc', kind: 'buy', date: '2024-01-10', qty: 1, price: 30000, fee: 10 });
  d.transactions.push({ id: id(), assetId: 'btc', kind: 'sell', date: '2024-06-10', qty: 0.5, price: 60000, fee: 10 });
  d.priceCache.btc = { currency: 'EUR', daily: [['2024-01-10', 30000], ['2024-06-10', 60000], [today, 50000]] };
  const [p] = P.computePositions(d, {});
  check('1 qty', near(p.qty, 0.5), p.qty);
  check('1 coste restante', near(p.costEur, 15005), p.costEur);
  check('1 realizado', near(p.realizedEur, 14985), p.realizedEur);
  check('1 valor', near(p.valueEur, 25000), p.valueEur);
  check('1 ganancia total', near(p.totalGainEur, 25000 - 15005 + 14985), p.totalGainEur);
  check('1 precio medio', near(p.avgPrice, 30010), p.avgPrice);
}

// 2. Acción en USD: coste al cambio del día de compra, no al de hoy
{
  const d = empty();
  d.assets.push({ id: 'aapl', type: 'stock', symbol: 'AAPL', name: 'Apple', ySymbol: 'AAPL', currency: 'USD' });
  d.transactions.push({ id: id(), assetId: 'aapl', kind: 'buy', date: '2024-01-10', qty: 10, price: 150, fee: 0, fxRate: 0.95 });
  d.priceCache.aapl = { currency: 'USD', daily: [['2024-01-10', 150], [today, 160]] };
  d.fxCache.USD = { latest: 0.9, daily: [['2024-01-10', 0.95], [today, 0.9]] };
  const [p] = P.computePositions(d, {});
  check('2 coste EUR histórico', near(p.costEur, 1425), p.costEur);
  check('2 valor EUR actual', near(p.valueEur, 1440), p.valueEur);
  check('2 plusvalía', near(p.pnl, 15), p.pnl);
  // sin fxRate guardado, toma el del día del histórico
  d.transactions[0].fxRate = undefined;
  const [p2] = P.computePositions(d, {});
  check('2b coste con fx histórico', near(p2.costEur, 1425), p2.costEur);
}

// 3. Validación: no vender más de lo que hay
{
  const txs = [
    { id: 'a', assetId: 'x', kind: 'buy', date: '2024-01-01', qty: 1, price: 1 },
    { id: 'b', assetId: 'x', kind: 'sell', date: '2024-02-01', qty: 2, price: 1 },
  ];
  const v = L.validateSequence(txs);
  check('3 sobreventa detectada', !v.ok && near(v.available, 1));
  check('3 mismo día respeta el orden de entrada (compra y luego venta)', L.validateSequence([
    { id: 'd', kind: 'buy', date: '2024-01-01', qty: 1 },
    { id: 'c', kind: 'sell', date: '2024-01-01', qty: 1 },
  ]).ok);
  check('3 mismo día: vender antes de comprar sin tener nada se detecta', !L.validateSequence([
    { id: 'c', kind: 'sell', date: '2024-01-01', qty: 1 },
    { id: 'd', kind: 'buy', date: '2024-01-01', qty: 1 },
  ]).ok);
  check('3 disponible en fecha', near(L.qtyAvailableOn(txs, '2024-01-15'), 1));
}

// 4. FIFO frente a coste medio, y regla de los dos meses
{
  const d = empty();
  d.assets.push({ id: 's', type: 'stock', symbol: 'SAN', name: 'Santander', currency: 'EUR' });
  d.transactions.push({ id: id(), assetId: 's', kind: 'buy', date: '2024-01-05', qty: 1, price: 100, fee: 0 });
  d.transactions.push({ id: id(), assetId: 's', kind: 'buy', date: '2024-02-05', qty: 1, price: 200, fee: 0 });
  d.transactions.push({ id: id(), assetId: 's', kind: 'sell', date: '2024-03-05', qty: 1, price: 300, fee: 0 });
  const r = L.taxReport(d, 2024);
  check('4 FIFO resultado', near(r.sales[0].resultado, 200), r.sales[0].resultado);
  check('4 FIFO adquisición', near(r.sales[0].adquisicion, 100));
  const [p] = P.computePositions(d, {});
  check('4 coste medio realizado', near(p.realizedEur, 150), p.realizedEur);

  const d2 = empty();
  d2.assets.push({ id: 't', type: 'stock', symbol: 'TEF', name: 'Telefónica', currency: 'EUR' });
  d2.transactions.push({ id: id(), assetId: 't', kind: 'buy', date: '2024-01-01', qty: 1, price: 100 });
  d2.transactions.push({ id: id(), assetId: 't', kind: 'sell', date: '2024-02-01', qty: 1, price: 50 });
  d2.transactions.push({ id: id(), assetId: 't', kind: 'buy', date: '2024-02-20', qty: 1, price: 55 });
  check('4 regla 2 meses marcada', L.taxReport(d2, 2024).sales[0].twoMonths === true);
  const d3 = structuredClone(d2);
  d3.transactions[2].date = '2024-05-20';
  check('4 regla 2 meses no marcada fuera de plazo', L.taxReport(d3, 2024).sales[0].twoMonths === false);
  // cripto: no aplica
  const d4 = structuredClone(d2);
  d4.assets[0].type = 'crypto';
  check('4 regla 2 meses no aplica a cripto', L.taxReport(d4, 2024).sales[0].twoMonths === false);
}

// 5. Dividendos con retención
{
  const d = empty();
  d.assets.push({ id: 'k', type: 'stock', symbol: 'KO', name: 'Coca-Cola', currency: 'USD' });
  d.transactions.push({ id: id(), assetId: 'k', kind: 'buy', date: '2024-01-01', qty: 10, price: 60, fxRate: 0.9 });
  d.transactions.push({ id: id(), assetId: 'k', kind: 'income', date: '2024-04-01', qty: 20, price: 1, withholding: 3, fxRate: 0.9 });
  d.priceCache.k = { currency: 'USD', daily: [[today, 60]] };
  d.fxCache.USD = { latest: 0.9, daily: [['2024-01-01', 0.9]] };
  const [p] = P.computePositions(d, {});
  check('5 cobro neto', near(p.incomeEur, 17 * 0.9), p.incomeEur);
  const r = L.taxReport(d, 2024);
  check('5 informe bruto', near(r.dividends.gross, 18));
  check('5 informe retención', near(r.dividends.withholding, 2.7));
}

// 6. TIR
{
  const x = L.xirr([{ date: '2020-01-01', amount: -1000 }, { date: '2021-01-01', amount: 1100 }]);
  check('6 TIR 10%', Math.abs(x - 0.1) < 0.002, x);
  const s = L.returnStats([{ date: '2026-01-01', amount: -1000 }, { date: '2026-03-01', amount: 1100 }], '2026-03-01');
  check('6 menos de un año sin anualizar', s.irrPct === null && near(s.simplePct, 10));
}

// 7. Línea de aportado: neto − línea = ganancia de las inversiones
{
  const d = empty();
  d.assets.push({ id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin' });
  d.assets.push({ id: 'cc', type: 'cash', symbol: 'ING', name: 'ING', currency: 'EUR' });
  d.transactions.push({ id: 'b1', assetId: 'btc', kind: 'buy', date: '2025-01-01', qty: 1, price: 1000, fee: 0 });
  d.transactions.push({ id: 'c1', assetId: 'cc', kind: 'buy', date: '2025-01-01', qty: 500, price: 1, fee: 0 });
  d.transactions.push({ id: 's1', assetId: 'btc', kind: 'sell', date: '2025-01-03', qty: 0.5, price: 3000, fee: 0, cashTx: 'c2', cashTo: 'cc' });
  d.transactions.push({ id: 'c2', assetId: 'cc', kind: 'buy', date: '2025-01-03', qty: 1500, price: 1, fee: 0, linkedTo: 's1' });
  d.priceCache.btc = { currency: 'EUR', daily: [['2025-01-01', 1000], ['2025-01-02', 2000], ['2025-01-03', 3000], ['2025-01-04', 3000]] };
  const rows = P.buildDailySeries(d, '2025-01-04');
  const last = rows.at(-1);
  // valor: 0.5*3000 + cash 2000 = 3500 ; aportado: inversiones 1000-1500 = -500, + cash 2000 → 1500
  check('7 neto', near(last.net, 3500), last.net);
  check('7 línea', near(last.line, 1500), last.line);
  check('7 distancia = ganancia (1000 realizado + 1000 latente)', near(last.net - last.line, 2000));
  check('7 día 2 ganancia latente', near(rows[1].net - rows[1].line, 1000), rows[1].net - rows[1].line);
}

// 8. Operaciones enlazadas
{
  const d = empty();
  d.assets.push({ id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin' });
  d.assets.push({ id: 'cc', type: 'cash', symbol: 'ING', name: 'ING', currency: 'EUR' });
  d.transactions.push({ id: 'b1', assetId: 'btc', kind: 'buy', date: '2025-01-01', qty: 1, price: 1000 });
  const sell = { id: 's1', assetId: 'btc', kind: 'sell', date: '2025-02-01', qty: 0.4, price: 2000, fee: 0 };
  const plan = O.planSaveTx(d, sell, { assetId: 'cc', amount: 800 });
  check('8 guardar venta sin error', !plan.error, plan.error);
  d.transactions = plan.transactions;
  const dep = d.transactions.find((t) => t.linkedTo === 's1');
  check('8 ingreso enlazado creado', dep && dep.assetId === 'cc' && near(dep.qty, 800));
  check('8 venta apunta al ingreso', d.transactions.find((t) => t.id === 's1').cashTx === dep.id);
  // editar la venta cambia el ingreso, no lo duplica
  const plan2 = O.planSaveTx(d, { ...sell, price: 2500 }, { assetId: 'cc', amount: 1000 });
  check('8 edición sin duplicar', plan2.transactions.filter((t) => t.linkedTo === 's1').length === 1);
  check('8 edición actualiza importe', near(plan2.transactions.find((t) => t.linkedTo === 's1').qty, 1000));
  // quitar el destino borra el ingreso
  const plan3 = O.planSaveTx(d, sell, null);
  check('8 sin destino borra ingreso', !plan3.transactions.some((t) => t.linkedTo === 's1'));
  // no se puede borrar la compra que sostiene la venta
  check('8 borrar compra bloqueado', !!O.planDeleteTx(d, 'b1').error);
  // borrar la venta se lleva el ingreso
  const del = O.planDeleteTx(d, 's1');
  check('8 borrar venta borra ingreso', !del.error && del.removed.length === 2);
  // el ingreso enlazado no se borra suelto
  check('8 ingreso enlazado protegido', !!O.planDeleteTx(d, dep.id).error);
  // sobreventa al guardar
  check('8 sobreventa bloqueada', !!O.planSaveTx(d, { ...sell, id: 'x', qty: 5 }, null).error);
  // retirar más de lo que hay en la cuenta (quitando el ingreso) se bloquea
  const d2 = structuredClone(d);
  d2.transactions.push({ id: 'w1', assetId: 'cc', kind: 'sell', date: '2025-03-01', qty: 700, price: 1 });
  check('8 cuenta no puede quedar en negativo', !!O.planDeleteTx(d2, 's1').error);
  // borrar el activo deja el ingreso (dinero real) sin enlace y deshacer lo restaura
  const pa = O.planDeleteAsset(d, 'btc');
  const after = pa.apply(structuredClone(d));
  const kept = after.transactions.find((t) => t.id === dep.id);
  check('8 ingreso sobrevive al borrar activo', kept && !kept.linkedTo);
  const back = pa.undo(after);
  check('8 deshacer restaura enlace', back.transactions.find((t) => t.id === dep.id).linkedTo === 's1' && back.assets.length === 2);
}

// 9. Números escritos a la española
{
  check('9 coma decimal', near(F.parseNum('0,05'), 0.05));
  check('9 punto decimal en cantidades', near(F.parseNum('0.005'), 0.005));
  check('9 miles con punto en importes', near(F.parseNum('200.000', { money: true }), 200000));
  check('9 importe decimal con punto', near(F.parseNum('1.5', { money: true }), 1.5));
  check('9 formato completo', near(F.parseNum('1.234,56', { money: true }), 1234.56));
  check('9 basura', Number.isNaN(F.parseNum('abc')));
  check('9 cero inicial no es miles', near(F.parseNum('0.123', { money: true }), 0.123));
}

// 11. Fechas
{
  check('11 addMonths fin de mes', D.addMonthsStr('2024-01-31', 1) === '2024-02-29');
  check('11 addDays', D.addDays('2024-12-31', 1) === '2025-01-01');
  const now = new Date();
  check('11 hoy es local', D.todayStr() === `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
  check('11 GBp', near(L.fxAt({ GBP: { latest: 1.2, daily: [['2024-01-01', 1.2]] } }, 'GBp', '2024-06-01'), 0.012));
}

// 12. Inmueble: gastos y reformas al coste, venta completa
{
  const d = empty();
  d.assets.push({ id: 'h', type: 'realestate', symbol: 'Piso', name: 'Piso' });
  d.transactions.push({ id: id(), assetId: 'h', kind: 'buy', date: '2020-01-01', qty: 1, price: 200000, fee: 20000 });
  d.transactions.push({ id: id(), assetId: 'h', kind: 'cost', date: '2021-01-01', qty: 1, price: 30000, fee: 0 });
  d.transactions.push({ id: id(), assetId: 'h', kind: 'income', date: '2022-01-01', qty: 9000, price: 1 });
  d.valuations.push({ id: id(), assetId: 'h', date: '2023-01-01', value: 300000 });
  let [p] = P.computePositions(d, {});
  check('12 coste con gastos y reforma', near(p.costEur, 250000), p.costEur);
  check('12 valor por valoración', near(p.valueEur, 300000));
  check('12 rentas', near(p.incomeEur, 9000));
  d.transactions.push({ id: id(), assetId: 'h', kind: 'sell', date: '2024-01-01', qty: 1, price: 320000, fee: 10000 });
  [p] = P.computePositions(d, {});
  check('12 vendido', p.closed && near(p.realizedEur, 60000), p.realizedEur);
}

// 13. Migración de una bóveda v2 (cachés dentro, snapshots, acciones sin divisa)
{
  const M = await import(ROOT + 'migrate.js');
  const old = {
    version: 2,
    settings: { baseCurrency: 'EUR', autoLockMin: 10, lockOnHide: false },
    assets: [{ id: 'a', type: 'stock', symbol: 'ATAI', name: 'ATAI', ySymbol: 'ATAI' }],
    transactions: [{ id: 't', assetId: 'a', kind: 'buy', date: '2025-03-03', qty: 100, price: 1.7, fee: 0 }],
    valuations: [],
    snapshots: { '2026-01-01': { total: 1 } },
    priceCache: { a: { currency: 'USD', fetchedAt: 1, daily: [['2025-03-03', 1.7]] } },
    fxCache: { USD: { latest: 0.86, daily: [['2025-03-01', 0.95], ['2025-03-04', 0.94]] } },
    euriborCache: null,
    debts: [],
    debtEvents: [],
  };
  const { vault, legacy, migrated } = M.normalizeVault(old);
  check('13 migrada', migrated && vault.version === M.VAULT_VERSION);
  check('13 sin cachés ni snapshots dentro', !('priceCache' in vault) && !('fxCache' in vault) && !('snapshots' in vault));
  check('13 cachés rescatadas', legacy.priceCache?.a && legacy.fxCache?.USD);
  check('13 ajustes conservados', vault.settings.autoLockMin === 10 && vault.settings.lockOnHide === false);
  check('13 datos intactos', vault.assets.length === 1 && vault.transactions.length === 1);
  const patch = M.backfillPatch(vault, { priceCache: legacy.priceCache, fxCache: legacy.fxCache });
  check('13 divisa deducida', patch.assetCur.a === 'USD');
  check('13 cambio del día de compra', near(patch.txFx.t, 0.95), patch.txFx.t);
  const fixed = M.applyBackfill(structuredClone(vault), patch);
  check('13 segunda pasada no cambia nada', M.backfillPatch(fixed, { priceCache: legacy.priceCache, fxCache: legacy.fxCache }) === null);
  const again = M.normalizeVault(fixed);
  check('13 v3 no se re-migra', again.migrated === false);
}

// 14. Hallazgos del revisor de cálculos (mismos casos y números)
{
  const M = await import(ROOT + 'migrate.js');
  const LO = await import(ROOT + 'loan.js');
  // A1: inmueble v2 con la reforma apuntada como "compra"; tras migrar, la venta cierra la posición
  const v2 = {
    version: 2,
    assets: [{ id: 'h', type: 'realestate', name: 'Piso', symbol: 'Piso' }],
    transactions: [
      { id: 'b', assetId: 'h', kind: 'buy', date: '2020-01-01', qty: 1, price: 200000, fee: 20000 },
      { id: 'r', assetId: 'h', kind: 'buy', date: '2021-01-01', qty: 30000, price: 1, fee: 0 },
      { id: 's', assetId: 'h', kind: 'sell', date: '2024-01-01', qty: 320000, price: 1, fee: 10000 },
    ],
    valuations: [{ id: 'v', assetId: 'h', date: '2023-01-01', value: 300000 }],
  };
  const { vault } = M.normalizeVault(v2);
  check('A1 reforma pasa a gasto', vault.transactions.find((t) => t.id === 'r').kind === 'cost');
  check('A1 venta de cantidad 1', vault.transactions.find((t) => t.id === 's').qty === 1);
  check('A1 original intacto', v2.transactions[1].kind === 'buy');
  const [p] = P.computePositions({ ...empty(), ...vault }, {});
  check('A1 vendido y cerrado', p.closed && near(p.valueEur, 0), p.valueEur);
  check('A1 resultado realizado', near(p.realizedEur, 60000), p.realizedEur);
  const again = M.normalizeVault(structuredClone(vault));
  check('A1 idempotente', JSON.stringify(again.vault.transactions) === JSON.stringify(vault.transactions));

  // I: pérdida de 500 en 100 títulos y recompra de 1 → se aplaza 1/100
  const dI = empty();
  dI.assets.push({ id: 's', type: 'stock', symbol: 'X', name: 'X', currency: 'EUR' });
  dI.transactions.push({ id: 'i1', assetId: 's', kind: 'buy', date: '2024-01-01', qty: 100, price: 10 });
  dI.transactions.push({ id: 'i2', assetId: 's', kind: 'sell', date: '2024-03-01', qty: 100, price: 5 });
  dI.transactions.push({ id: 'i3', assetId: 's', kind: 'buy', date: '2024-03-10', qty: 1, price: 5 });
  const rI = L.taxReport(dI, 2024);
  check('I aplaza solo la parte recomprada', near(rI.sales[0].resultado, -495) && near(rI.sales[0].deferred, 5), rI.sales[0].resultado);
  check('I totales del año', near(rI.stock.net, -495), rI.stock.net);

  // I3: pérdida en 2024 aplazada por recompra en 2025; se imputa al vender en 2025
  const d3 = empty();
  d3.assets.push({ id: 's', type: 'stock', symbol: 'X', name: 'X', currency: 'EUR' });
  d3.transactions.push({ id: 'a', assetId: 's', kind: 'buy', date: '2024-06-01', qty: 1, price: 1000 });
  d3.transactions.push({ id: 'b', assetId: 's', kind: 'sell', date: '2024-12-20', qty: 1, price: 500 });
  d3.transactions.push({ id: 'c', assetId: 's', kind: 'buy', date: '2025-01-15', qty: 1, price: 500 });
  d3.transactions.push({ id: 'd', assetId: 's', kind: 'sell', date: '2025-06-01', qty: 1, price: 600 });
  check('I3 2024 sin la pérdida aplazada', near(L.taxReport(d3, 2024).stock.net, 0), L.taxReport(d3, 2024).stock.net);
  check('I3 2025 la integra', near(L.taxReport(d3, 2025).stock.net, -400), L.taxReport(d3, 2025).stock.net);

  // B: venta con pérdidas y recompra el mismo día (en ese orden)
  const dB = empty();
  dB.assets.push({ id: 's', type: 'stock', symbol: 'X', name: 'X', currency: 'EUR' });
  dB.transactions.push({ id: 'b1', assetId: 's', kind: 'buy', date: '2024-01-01', qty: 10, price: 100 });
  dB.transactions.push({ id: 'b2', assetId: 's', kind: 'sell', date: '2024-05-01', qty: 10, price: 80 });
  dB.transactions.push({ id: 'b3', assetId: 's', kind: 'buy', date: '2024-05-01', qty: 10, price: 50 });
  dB.priceCache.s = { currency: 'EUR', daily: [[today, 50]] };
  const [pB] = P.computePositions(dB, {});
  check('B pérdida realizada correcta', near(pB.realizedEur, -200), pB.realizedEur);
  check('B precio medio de lo recomprado', near(pB.avgPrice, 50), pB.avgPrice);

  // Y: posición cerrada, no se anualiza hasta hoy
  const dY = empty();
  dY.assets.push({ id: 's', type: 'stock', symbol: 'X', name: 'X', currency: 'EUR' });
  dY.transactions.push({ id: 'y1', assetId: 's', kind: 'buy', date: '2024-01-01', qty: 1, price: 100 });
  dY.transactions.push({ id: 'y2', assetId: 's', kind: 'sell', date: '2024-03-01', qty: 1, price: 110 });
  const [pY] = P.computePositions(dY, {});
  check('Y cerrada sin anualizar (2 meses)', pY.stats.irrPct === null && near(pY.stats.simplePct, 10), JSON.stringify(pY.stats));

  // C: x20 en 425 días → TIR calculable
  const c = L.xirr([{ date: '2024-01-01', amount: -100 }, { date: '2025-03-01', amount: 2000 }]);
  check('C TIR muy alta calculable', c != null && c > 10, c);

  // D: reinvertir lo cobrado no diluye el %
  const sD = L.returnStats([
    { date: '2024-01-01', amount: -1000 },
    { date: '2024-06-01', amount: 2000 },
    { date: '2024-06-02', amount: -2000 },
    { date: '2024-12-01', amount: 2000 },
  ], '2024-12-01');
  check('D % sobre el dinero propio', near(sD.simplePct, 100), sD.simplePct);


  // Q: números
  check('Q formato inglés', near(F.parseNum('1,234.56', { money: true }), 1234.56));
  check('Q formato inglés en cantidad', near(F.parseNum('12,345.6'), 12345.6));
  check('Q sin notación científica', F.numToInput(1.2e-7) === '0,00000012', F.numToInput(1.2e-7));
  check('Q ida y vuelta', near(F.parseNum(F.numToInput(0.00000912)), 0.00000912));
  check('Q números normales', F.numToInput(410.5) === '410,5' && F.numToInput(0.05) === '0,05', F.numToInput(410.5));

  // P: gasto tras vender el inmueble
  const dP = empty();
  dP.assets.push({ id: 'h', type: 'realestate', name: 'Piso', symbol: 'Piso' });
  dP.transactions.push({ id: id(), assetId: 'h', kind: 'buy', date: '2020-01-01', qty: 1, price: 100000 });
  dP.transactions.push({ id: id(), assetId: 'h', kind: 'sell', date: '2023-01-01', qty: 1, price: 150000 });
  dP.transactions.push({ id: id(), assetId: 'h', kind: 'cost', date: '2023-02-01', qty: 1, price: 3000 });
  const [pP] = P.computePositions(dP, {});
  check('P sin coste fantasma', pP.closed && (pP.pnl === null || near(pP.pnl, 0)) && near(pP.realizedEur, 47000), JSON.stringify([pP.pnl, pP.realizedEur]));

  // Z: la bajada por amortizar no se atribuye a la revisión
  const debt = { id: 'd', principal: 100000, startDate: '2025-01-01', termMonths: 240, paymentDay: 5,
    rate: { type: 'variable', spread: 1, reviewMonths: 12, nextReview: '2027-01-05', currentRate: 3 } };
  const ctx = { euribor: new Map([['2026-12', 2]]) };
  const st = LO.loanState(debt, [{ debtId: 'd', date: '2026-06-01', amount: 30000, mode: 'cuota' }], null, ctx, '2026-10-20');
  const beforeR = LO.paymentBeforeReview(st);
  check('Z diferencia solo por el tipo', Math.abs(st.nextReview.payment - beforeR) < 0.5, [beforeR, st.nextReview.payment]);

  // Z2: amortización entre la última cuota y la revisión
  const debt2 = { ...debt, rate: { ...debt.rate, nextReview: '2026-10-25' } };
  const ctx2 = { euribor: new Map([['2026-09', 2]]) };
  const st2 = LO.loanState(debt2, [{ debtId: 'd', date: '2026-10-10', amount: 30000, mode: 'cuota' }], null, ctx2, '2026-10-12');
  check('Z2 amortización justo antes de revisar', Math.abs(st2.nextReview.payment - LO.paymentBeforeReview(st2)) < 0.5,
    [LO.paymentBeforeReview(st2), st2.nextReview.payment]);

  // O: reforma posterior a la última valoración no se ve como pérdida
  const dO = empty();
  dO.assets.push({ id: 'h', type: 'realestate', name: 'Piso', symbol: 'Piso' });
  dO.transactions.push({ id: id(), assetId: 'h', kind: 'buy', date: '2020-01-01', qty: 1, price: 200000, fee: 20000 });
  dO.valuations.push({ id: id(), assetId: 'h', date: '2022-01-01', value: 220000 });
  dO.transactions.push({ id: id(), assetId: 'h', kind: 'cost', date: '2023-01-01', qty: 1, price: 30000 });
  const [pO] = P.computePositions(dO, {});
  check('O valoración + reforma posterior', near(pO.valueEur, 250000) && near(pO.pnl, 0), [pO.valueEur, pO.pnl]);
  const rowsO = P.buildDailySeries(dO, '2023-01-02');
  check('O serie coherente', near(rowsO.at(-1).realestate, 250000), rowsO.at(-1).realestate);

  // Interpolación entre la compra y la primera valoración (sin escalón)
  const dV = empty();
  dV.assets.push({ id: 'h', type: 'realestate', name: 'Piso', symbol: 'Piso' });
  dV.transactions.push({ id: id(), assetId: 'h', kind: 'buy', date: '2024-01-01', qty: 1, price: 200000 });
  dV.valuations.push({ id: id(), assetId: 'h', date: '2025-01-01', value: 236600 });
  const rowsV = P.buildDailySeries(dV, '2025-01-02');
  const mid = rowsV.find((r) => r.date === '2024-07-02');
  check('V compra a coste', near(rowsV[0].realestate, 200000), rowsV[0].realestate);
  check('V a mitad de camino, a mitad de la revalorización', Math.abs(mid.realestate - 218300) < 300, mid.realestate);
  check('V en la valoración', near(rowsV.find((r) => r.date === '2025-01-01').realestate, 236600));
}

console.log(`\n${passes} pruebas OK, ${fails} fallos`);
process.exit(fails ? 1 : 0);
