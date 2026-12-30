// Casos que encontró la revisión de cálculos: que no vuelvan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { numToInput, parseNum } from '../src/lib/format.js';
import { buildDailySeries, computePositions, portfolioSummary } from '../src/lib/portfolio.js';
import { periodRows } from '../src/lib/panel.js';
import { upcomingCash } from '../src/lib/plan.js';
import { addDays, todayStr } from '../src/lib/dates.js';
import * as I from '../src/lib/importCsv.js';

const today = todayStr();
const d = (k) => addDays(today, -k);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);
const vault = (transactions, daily) => ({
  settings: {}, valuations: [], debts: [], debtEvents: [], fxCache: {},
  assets: [{ id: 'x', type: 'stock', symbol: 'X', name: 'X', currency: 'EUR' }],
  transactions: transactions.map((t, i) => ({ id: String(i), assetId: 'x', fee: 0, ...t })),
  priceCache: { x: { currency: 'EUR', daily } },
});

test('cantidades enormes: el campo no pierde ceros', () => {
  for (const v of [1e12, 1.5e12, 1.23e12, 1e15, 1200, 0.05, 1.2e-7]) near(parseNum(numToInput(v)), v);
  assert.equal(numToInput(1e12), '1000000000000');
});

test('lo ganado ayer no sale como ganado hoy', () => {
  const v = vault([{ kind: 'buy', date: d(1), qty: 10, price: 100 }], [[d(1), 110], [today, 110]]);
  near(periodRows(buildDailySeries(v), 'total', d(1)).at(-1).gain, 0);
  near(periodRows(buildDailySeries(v), 'total', null).at(-1).gain, 100);
});

test('el % de «Todo» es el mismo arriba y en la gráfica, también rotando el mismo día', () => {
  const v = vault(
    [
      { kind: 'buy', date: d(200), qty: 100, price: 100 },
      { kind: 'buy', date: d(50), qty: 100, price: 150 },
      { kind: 'sell', date: d(50), qty: 100, price: 150 },
    ],
    [[d(200), 100], [d(50), 150], [today, 150]]
  );
  const s = portfolioSummary(computePositions(v, {})).stats;
  near(s.simplePct, 50);
  near(periodRows(buildDailySeries(v), 'total').at(-1).pct, 50);
});

test('un dividendo que se adelanta unos días no se espera dos veces', () => {
  const v = vault(
    [
      { kind: 'buy', date: '2024-01-10', qty: 10, price: 100 },
      { kind: 'income', date: '2025-05-10', qty: 100, price: 1 },
      { kind: 'income', date: '2026-05-05', qty: 100, price: 1 },
    ],
    [['2024-01-10', 100]]
  );
  const months = upcomingCash({ data: v, positions: computePositions(v, {}), loans: [], today: '2026-05-08' });
  const list = JSON.stringify(months).match(/"kind":"income"/g) || [];
  assert.equal(list.length, 1);
});

const generic = (csv, extra = {}) => {
  const { rows } = I.analyze(I.decodeCsv(new TextEncoder().encode(csv)));
  const { header, map } = I.guessLayout(rows);
  return { map, ...I.parseGeneric(rows, header, map, { cls: 'stock', dec: ',', order: 'dmy', currency: 'EUR', ...extra }) };
};

test('CSV genérico: las anulaciones no suman', () => {
  const r = generic('Fecha;Tipo;ISIN;Cantidad;Precio;Importe\n10/01/2025;Compra;US0378331005;10;100;1000\n11/01/2025;Compra;US0378331005;-10;100;-1000\n10/02/2025;Dividendo;US0378331005;;;200\n11/02/2025;Dividendo;US0378331005;;;-200\n');
  assert.deepEqual(r.ops.map((o) => [o.kind, o.qty]), [['buy', 10], ['income', 200]]);
  assert.equal(r.skipped.filter((s) => /anulación/.test(s.reason)).length, 2);
});

test('CSV genérico: una columna «Moneda» con divisas es la divisa', () => {
  const r = generic('Fecha;Operación;ISIN;Títulos;Precio;Comisión;Moneda\n10/01/2025;Compra;US0378331005;10;200;1;USD\n');
  assert.equal(r.ops[0].cur, 'USD');
  assert.equal(r.ops[0].symbol, '');
});

test('fechas con año de dos cifras: se marca la duda', () => {
  assert.equal(I.inferDateOrder(['24-03-15', '24-04-20']).unsure, true);
  assert.equal(I.inferDateOrder(['24-03-2025']).unsure, false);
});

test('dividendo corregido otro día en Degiro', () => {
  const head = 'Fecha,Hora,Fecha valor,Producto,ISIN,Descripción,Tipo,Variación,,Saldo,,ID Orden\n';
  const row = (date, v) => `${date},08:00,${date},APPLE INC,US0378331005,Dividendo,,USD,"${v}",USD,"0,00",\n`;
  const r = I.analyze(I.decodeCsv(new TextEncoder().encode(head + row('21-02-2025', '90,00') + row('20-02-2025', '-100,00') + row('15-02-2025', '100,00'))));
  assert.deepEqual(r.ops.map((o) => [o.date, o.qty]), [['2025-02-21', 90]]);
  assert.match(r.skipped.map((s) => s.reason).join('\n'), /anuló después/);
});

test('una venta en corto no se confunde con historial incompleto', () => {
  const it = (key, kind, date) => ({ key, assetId: 'x', ref: key, op: {}, tx: { kind, date, qty: 100, price: 10, fee: 0 } });
  assert.equal(I.looksShort([], [it('a', 'sell', '2025-01-10'), it('b', 'buy', '2025-02-10')], 'x'), true);
  assert.equal(I.looksShort([], [it('b', 'buy', '2025-01-01'), it('a', 'sell', '2025-01-10')], 'x'), false);
});

test('una celda gigante no congela la importación', () => {
  const t0 = Date.now();
  const cell = 'retencion '.repeat(60000);
  const csv = `Fecha,Hora,Fecha valor,Producto,ISIN,Descripción,Tipo,Variación,,Saldo,,ID Orden\n10-01-2025,08:00,10-01-2025,X,US0378331005,${cell},,USD,"1,00",USD,"0,00",\n`;
  I.analyze(I.decodeCsv(new TextEncoder().encode(csv)));
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});
