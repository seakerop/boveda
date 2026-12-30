import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailySeries, computePositions, portfolioSummary } from '../src/lib/portfolio.js';
import { periodRows, readPanelPrefs, rowAt, sortPositions, writePanelPrefs } from '../src/lib/panel.js';
import { createNav } from '../src/lib/nav.js';
import { addDays, todayStr } from '../src/lib/dates.js';

const today = todayStr();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${a} ≠ ${b}`);

function vault() {
  const d = (k) => addDays(today, -k);
  return {
    settings: {},
    assets: [
      { id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin', cgId: 'bitcoin' },
      { id: 'c', type: 'cash', name: 'Cuenta', symbol: 'Cuenta', currency: 'EUR' },
    ],
    transactions: [
      { id: '1', assetId: 'btc', kind: 'buy', date: d(400), qty: 1, price: 100, fee: 0 },
      { id: '2', assetId: 'btc', kind: 'buy', date: d(10), qty: 4, price: 200, fee: 0 },
      { id: '3', assetId: 'c', kind: 'buy', date: d(5), qty: 5000, price: 1, fee: 0 },
    ],
    valuations: [],
    debts: [],
    debtEvents: [],
    fxCache: {},
    priceCache: { btc: { currency: 'EUR', daily: [[d(400), 100], [d(30), 180], [d(10), 200], [today, 210]] } },
  };
}

test('aportar dinero no cuenta como ganancia del periodo', () => {
  const rows = periodRows(buildDailySeries(vault()), 'total', addDays(today, -30));
  const last = rows.at(-1);
  near(last.gain, 20 + 50); // 180→200 con 1 BTC y 200→210 con 5
  near(last.added, 800 + 5000);
  near(rows[0].value + last.gain + last.added, last.value);
  near(last.pct, (70 / 980) * 100);
  near(rows[0].gain, 0);
});

test('en "Todo" la ganancia y el porcentaje son los del resumen de la cartera', () => {
  const d = vault();
  const s = portfolioSummary(computePositions(d, {}));
  const last = periodRows(buildDailySeries(d), 'total').at(-1);
  near(last.gain, s.gain);
  near(last.pct, s.stats.simplePct);
});

test('un segmento empieza el día que se tuvo y las cuentas no ganan', () => {
  const series = buildDailySeries(vault());
  const cash = periodRows(series, 'cash');
  assert.equal(cash[0].date, addDays(today, -5));
  assert.equal(cash.at(-1).gain, null);
  assert.equal(cash.at(-1).pct, null);
  near(cash.at(-1).added, 5000);
  assert.deepEqual(periodRows(series, 'stock'), []);
  assert.deepEqual(periodRows([], 'total'), []);
});

test('rowAt da la fila de ese día o la anterior', () => {
  const rows = [{ date: '2026-01-01' }, { date: '2026-01-03' }];
  assert.equal(rowAt(rows, '2025-12-31'), null);
  assert.equal(rowAt(rows, '2026-01-02').date, '2026-01-01');
  assert.equal(rowAt(rows, '2026-02-01').date, '2026-01-03');
});

test('orden de posiciones: mayor primero y sin dato al final', () => {
  const l = [
    { id: 'a', valueEur: 1, pnlPct: null, change24h: 2 },
    { id: 'b', valueEur: 3, pnlPct: -5, change24h: null },
    { id: 'c', valueEur: 2, pnlPct: 9, change24h: -1 },
  ];
  const ids = (s) => sortPositions(l, s).map((p) => p.id).join('');
  assert.equal(ids('value'), 'bca');
  assert.equal(ids('gain'), 'cba');
  assert.equal(ids('day'), 'acb');
});

test('preferencias: se recuerdan y lo ilegible vuelve a los valores por defecto', () => {
  const box = {};
  const st = { getItem: (k) => box[k] ?? null, setItem: (k, v) => (box[k] = v) };
  assert.deepEqual(readPanelPrefs(st), { chart: 'area', line: false, sort: 'value' });
  writePanelPrefs({ chart: 'candles', line: true, sort: 'day' }, st);
  assert.deepEqual(readPanelPrefs(st), { chart: 'candles', line: true, sort: 'day' });
  box['boveda:panel'] = '{"chart":"x","sort":3';
  assert.deepEqual(readPanelPrefs(st), { chart: 'area', line: false, sort: 'value' });
  assert.deepEqual(readPanelPrefs(undefined), { chart: 'area', line: false, sort: 'value' });
});

// Historial de mentira: go() avisa con popstate, como el navegador.
function browser(opts = {}) {
  const entries = [null];
  let at = 0;
  let nav;
  const queue = [];
  const history = {
    get state() { return entries[at]; },
    replaceState(s) { entries[at] = s; },
    pushState(s) { entries.length = at + 1; entries.push(s); at++; },
    go(k) { queue.push(k); },
  };
  const seen = [];
  const flush = () => {
    while (queue.length) {
      const to = at + queue.shift();
      if (to < 0) return 'fuera';
      if (to >= entries.length) continue;
      at = to;
      nav.onPop(entries[at]);
    }
    return 'dentro';
  };
  nav = createNav({ history, onChange: (e, i) => seen.push([e, i]), ...opts });
  nav.start();
  nav.unlock();
  return { nav, seen, flush, press: (k = -1) => (queue.push(k), flush()), entries, at: () => at };
}

test('Atrás vuelve a la pantalla anterior y, desde el panel, sale', () => {
  const b = browser();
  b.nav.push({ name: 'plan' });
  b.nav.push({ name: 'asset', id: 'secreto' });
  assert.ok(!JSON.stringify(b.entries).includes('secreto'));
  b.press();
  assert.equal(b.nav.entry.view.name, 'plan');
  b.press();
  assert.equal(b.nav.entry.view.name, 'dashboard');
  assert.equal(b.press(), 'fuera');
});

test('volver conserva el scroll', () => {
  let y = 740;
  const b = browser({ getScroll: () => y });
  b.nav.push({ name: 'asset', id: 'a' });
  y = 0;
  b.nav.back();
  b.flush();
  assert.equal(b.nav.entry.scroll, 740);
});

test('bloqueada, ni Atrás ni Adelante enseñan nada', () => {
  const b = browser();
  b.nav.push({ name: 'asset', id: 'a' });
  b.nav.push({ name: 'plan' });
  b.nav.lock();
  b.flush();
  assert.equal(b.at(), 0);
  const n = b.seen.length;
  b.press(1);
  assert.equal(b.at(), 0);
  b.nav.unlock(); // otra sesión: las entradas viejas tampoco valen
  b.press(2);
  assert.equal(b.at(), 0);
  assert.equal(b.seen.length, n);
  assert.equal(b.nav.entry.view.name, 'dashboard');
});

test('Atrás cierra el modal de una pantalla sin salir de ella', () => {
  let modal = true;
  const b = browser({ modalOpen: () => modal, closeModal: () => (modal = false) });
  b.nav.push({ name: 'asset', id: 'a' });
  b.press();
  assert.equal(modal, false);
  assert.equal(b.nav.entry.view.name, 'asset');
  assert.equal(b.at(), 1);
  b.press();
  assert.equal(b.nav.entry.view.name, 'dashboard');
});

test('modal propio de la app: Atrás lo cierra y Adelante no lo reabre', () => {
  const b = browser();
  b.nav.push(b.nav.entry.view, true);
  b.press();
  assert.equal(b.seen.at(-1)[1].closedOverlay, true);
  b.press(1);
  assert.equal(b.at(), 0);
  assert.equal(b.nav.depth, 0);
});

test('inicio desde cualquier sitio deja el historial como al principio', () => {
  const b = browser();
  for (const name of ['plan', 'tax', 'settings', 'import']) b.nav.push({ name });
  b.nav.home();
  b.flush();
  assert.equal(b.at(), 0);
  assert.equal(b.nav.depth, 0);
});
