import test from 'node:test';
import assert from 'node:assert/strict';
import { createNav } from '../src/lib/nav.js';
import { errorText, planDeleteTx, planSaveTx } from '../src/lib/ops.js';

// Historial de mentira, como el del navegador: avisa a la navegación al moverse.
function browser(opts) {
  const entries = [{ state: null }];
  let at = 0;
  let nav;
  const queue = [];
  const run = () => {
    while (queue.length) {
      const to = at + queue.shift();
      if (to < 0 || to >= entries.length || to === at) continue;
      at = to;
      nav.onPop(entries[at].state);
    }
  };
  const history = {
    get state() {
      return entries[at].state;
    },
    pushState(state) {
      entries.splice(at + 1, Infinity, { state });
      at += 1;
    },
    replaceState(state) {
      entries[at] = { state };
    },
    go: (k) => queue.push(k),
    back: () => queue.push(-1),
  };
  nav = createNav({ history, onChange() {}, ...opts });
  nav.start();
  nav.unlock();
  return { nav, entries, press: () => (queue.push(-1), run()), arrow: () => (nav.back(), run()) };
}

test('Atrás retrocede los pasos de la importación antes de salir', () => {
  let steps = 2;
  const b = browser({ stepBack: () => steps > 0 && steps-- > 0 });
  b.nav.push({ name: 'settings' });
  b.nav.push({ name: 'import' });
  b.press();
  b.press();
  assert.equal(b.nav.entry.view.name, 'import');
  assert.equal(steps, 0);
  b.press();
  assert.equal(b.nav.entry.view.name, 'settings');
  assert.ok(!JSON.stringify(b.entries).includes('import'));
});

test('la flecha de salir no se confunde con el botón Atrás', () => {
  const b = browser({ stepBack: () => true });
  b.nav.push({ name: 'import' });
  b.arrow();
  assert.equal(b.nav.entry.view.name, 'dashboard');
});

test('con un modal abierto, Atrás cierra el modal y no gasta un paso', () => {
  let closed = 0;
  let stepped = 0;
  const b = browser({ modalOpen: () => closed === 0, closeModal: () => (closed += 1), stepBack: () => (stepped += 1) > 0 });
  b.nav.push({ name: 'import' });
  b.press();
  assert.deepEqual([closed, stepped], [1, 0]);
  assert.equal(b.nav.entry.view.name, 'import');
});

test('con las cifras ocultas, los errores no dicen cantidades', () => {
  const data = {
    assets: [
      { id: 'btc', type: 'crypto', symbol: 'BTC', name: 'Bitcoin' },
      { id: 'c', type: 'cash', name: 'Cuenta', currency: 'EUR' },
    ],
    transactions: [
      { id: 'b', assetId: 'btc', kind: 'buy', date: '2025-01-10', qty: 0.4321, price: 100, fee: 0 },
      { id: 's', assetId: 'btc', kind: 'sell', date: '2025-02-10', qty: 0.4321, price: 100, fee: 0 },
      { id: 'i', assetId: 'c', kind: 'buy', date: '2025-01-10', qty: 777, price: 1, fee: 0 },
    ],
  };
  const plans = [
    planDeleteTx(data, 'b'),
    planSaveTx(data, { id: 'x', assetId: 'btc', kind: 'sell', date: '2025-03-10', qty: 9.87, price: 1, fee: 0 }, null),
    planSaveTx(data, { id: 'y', assetId: 'c', kind: 'sell', date: '2025-03-10', qty: 888, price: 1, fee: 0 }, null),
  ];
  for (const p of plans) {
    assert.ok(p.error);
    const hidden = errorText(p, false);
    assert.ok(hidden && hidden !== errorText(p, true));
    assert.doesNotMatch(hidden.replace(/\d+ \w+ \d{4}/g, ''), /\d/); // solo fechas
  }
  assert.equal(errorText({ error: 'Falta la fecha.' }, false), 'Falta la fecha.');
});
