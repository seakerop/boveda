// Pruebas de la pantalla Plan (npm test).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  goalDates,
  monthlyForGoal,
  monthlyWithdrawal,
  PLAN_DEFAULTS,
  planSettings,
  projectPlan,
  roughly,
  splitContribution,
  startingPoint,
  upcomingCash,
} from '../src/lib/plan.js';
import { buildSchedule, frenchPayment, loanState } from '../src/lib/loan.js';
import { computePositions } from '../src/lib/portfolio.js';
import { addMonthsStr } from '../src/lib/dates.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
const adds = (r) => Object.fromEntries(r.rows.map((x) => [x.key, x.add]));
const totalCents = (r) => r.rows.reduce((s, x) => s + x.cents, 0);
const T = { crypto: 10, stock: 60, realestate: 0, cash: 30 };
const TODAY = '2026-12-30';

// ---------- reparto del aporte ----------

test('reparto: todo a lo que más lejos está', () => {
  // Con 1.000 € más: bolsa 6.600 − 4.000 = 2.600 de falta; cash y cripto pasados.
  const r = splitContribution({ values: { crypto: 2000, stock: 4000, cash: 4000 }, targets: T, amount: 1000 });
  assert.deepEqual(adds(r), { crypto: 0, stock: 1000, cash: 0 });
});

test('reparto: a mano con dos tipos por debajo', () => {
  // Total 10.000 + 2.000. Faltan: bolsa 7.200−6.000 = 1.200; cash 3.600−2.000 = 1.600;
  // cripto 1.200−2.000 < 0. λ = (2.800 − 2.000)/2 = 400 → 800 y 1.200.
  const r = splitContribution({ values: { crypto: 2000, stock: 6000, cash: 2000 }, targets: T, amount: 2000 });
  assert.deepEqual(adds(r), { crypto: 0, stock: 800, cash: 1200 });
});

test('reparto: ya en el objetivo se reparte según el objetivo', () => {
  const r = splitContribution({ values: { crypto: 1000, stock: 6000, cash: 3000 }, targets: T, amount: 500 });
  assert.deepEqual(adds(r), { crypto: 50, stock: 300, cash: 150 });
  assert.equal(r.toTarget, 0);
});

test('reparto: suma exacta al céntimo y nunca negativo, con importes raros', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 3000; i++) {
    const values = { crypto: rnd() * 1e5, stock: rnd() * 1e5, realestate: rnd() * 4e5, cash: rnd() < 0.2 ? 0 : rnd() * 1e5 };
    const targets = { crypto: Math.floor(rnd() * 30), stock: 33.3, realestate: Math.floor(rnd() * 60), cash: rnd() < 0.3 ? 0 : 7.77 };
    const amount = Math.round(rnd() * 10 ** (1 + (i % 8))) / 100;
    const r = splitContribution({ values, targets, amount, withHomes: i % 2 === 0 });
    assert.equal(totalCents(r), Math.round(amount * 100));
    assert.ok(r.rows.every((x) => x.cents >= 0 && Number.isInteger(x.cents)));
    // Un tipo sin objetivo no recibe nada, y nadie se pasa de su objetivo por el aporte.
    const pool = r.pool + r.amount;
    for (const x of r.rows) if (x.add > 0) assert.ok(x.value + x.add <= x.target * pool + 0.02, `${x.key} se pasa`);
  }
});

test('reparto: ningún otro reparto deja menos déficit', () => {
  const values = { crypto: 900, stock: 5200, cash: 2100 };
  const amount = 1300;
  const miss = (a) => ['crypto', 'stock', 'cash'].reduce((s, k) => {
    const f = Math.max(0, (T[k] / 100) * (8200 + amount) - values[k] - a[k]);
    return s + f * f;
  }, 0);
  const best = miss(adds(splitContribution({ values, targets: T, amount })));
  for (let c = 0; c <= amount; c += 10) {
    for (let s = 0; s + c <= amount; s += 10) assert.ok(miss({ crypto: c, stock: s, cash: amount - c - s }) >= best - 1e-6);
  }
});

test('reparto: importe 0, un céntimo y aporte enorme', () => {
  const values = { crypto: 2000, stock: 4000, cash: 4000 };
  const zero = splitContribution({ values, targets: T, amount: 0 });
  assert.equal(totalCents(zero), 0);
  near(zero.rows[1].after, 0.4, 1e-12);
  assert.equal(totalCents(splitContribution({ values, targets: T, amount: 0.01 })), 1);
  const huge = splitContribution({ values, targets: T, amount: 1e9 });
  assert.equal(totalCents(huge), 1e11);
  for (const x of huge.rows) near(x.after, x.target, 1e-9);
});

test('reparto: cuánto falta para clavar el objetivo sin vender', () => {
  // Cripto 2.000 es el 10 % de 20.000: hacen falta 10.000 más.
  const values = { crypto: 2000, stock: 4000, cash: 4000 };
  const r = splitContribution({ values, targets: T, amount: 500 });
  assert.equal(r.toTarget, 10000);
  const done = splitContribution({ values, targets: T, amount: 10000 });
  for (const x of done.rows) near(x.after, x.target, 1e-6);
  // Algo que no debería existir en la cartera: sin vender no se llega nunca.
  assert.equal(splitContribution({ values, targets: { stock: 100 }, amount: 500 }).toTarget, Infinity);
});

test('reparto: inmuebles fuera por defecto, dentro con el interruptor', () => {
  const values = { crypto: 1000, stock: 1000, realestate: 100000, cash: 1000 };
  const targets = { crypto: 5, stock: 10, realestate: 80, cash: 5 };
  const out = splitContribution({ values, targets, amount: 1000 });
  assert.deepEqual(out.rows.map((x) => x.key), ['crypto', 'stock', 'cash']);
  near(out.rows[1].target, 0.5, 1e-12); // 10 de los 20 puntos que no son inmuebles
  assert.deepEqual(adds(out), { crypto: 0, stock: 1000, cash: 0 });
  const low = splitContribution({ values: { ...values, realestate: 0 }, targets, amount: 1000, withHomes: true });
  assert.equal(adds(low).realestate, 1000);
});

test('reparto: sin objetivo, solo inmuebles, bóveda vacía y datos rotos', () => {
  assert.equal(splitContribution({ values: {}, targets: null, amount: 500 }).status, 'no-targets');
  assert.equal(splitContribution({ values: {}, targets: { realestate: 100 }, amount: 500 }).status, 'only-homes');
  assert.deepEqual(adds(splitContribution({ values: {}, targets: T, amount: 100 })), { crypto: 10, stock: 60, cash: 30 });
  const bad = splitContribution({ values: { stock: null, cash: -50, crypto: NaN }, targets: T, amount: NaN });
  assert.equal(totalCents(bad), 0);
  assert.ok(bad.rows.every((x) => Number.isFinite(x.after)));
});

// ---------- supuestos ----------

test('supuestos: valores por defecto y basura guardada', () => {
  assert.deepEqual(planSettings(undefined), PLAN_DEFAULTS);
  const s = planSettings({ monthly: 300, returnPct: 900, inflationPct: 'x', years: 7, saveTo: 'cash', goal: 200000 });
  assert.equal(s.monthly, 300);
  assert.equal(s.returnPct, PLAN_DEFAULTS.returnPct);
  assert.equal(s.inflationPct, PLAN_DEFAULTS.inflationPct);
  assert.equal(s.years, PLAN_DEFAULTS.years);
  assert.equal(s.saveTo, 'cash');
  assert.equal(s.goal, 200000);
});

// ---------- proyección ----------

const plan = (o) => ({ ...PLAN_DEFAULTS, ...o });
const only = (o) => ({ invest: 0, cash: 0, homes: 0, ...o });

test('proyección: interés compuesto contrastado a mano', () => {
  // 10.000 € al 5 % durante 10 años, sin inflación: 10.000 × 1,05^10 = 16.288,95
  const p = projectPlan({ start: only({ invest: 10000 }), plan: plan({ inflationPct: 0 }), today: TODAY, months: 120 });
  near(p[120].mid.net, 16288.95);
  near(p[120].low.net, 10000 * 1.02 ** 10);
  near(p[120].high.net, 10000 * 1.08 ** 10);
  assert.equal(p[120].date, '2036-12-30');
});

test('proyección: ahorro mensual (renta a fin de mes)', () => {
  // 200 €/mes un año al 0 %: 2.400. Al 5 % anual: 200 × 0,05 / (1,05^(1/12) − 1).
  const flat = projectPlan({ start: only(), plan: plan({ monthly: 200, returnPct: 0, inflationPct: 0 }), today: TODAY, months: 12 });
  near(flat[12].mid.net, 2400);
  const p = projectPlan({ start: only(), plan: plan({ monthly: 200, inflationPct: 0 }), today: TODAY, months: 12 });
  near(p[12].mid.net, (200 * 0.05) / (1.05 ** (1 / 12) - 1));
});

test('proyección: inflación, en euros de hoy', () => {
  const start = only({ cash: 10000, homes: 100000 });
  const p = projectPlan({ start, plan: plan({ cashPct: 0, housingPct: 3, inflationPct: 3 }), today: TODAY, months: 120 });
  near(p[120].mid.cash, 10000 / 1.03 ** 10); // el efectivo parado pierde poder de compra
  near(p[120].mid.homes, 100000); // lo que sube como los precios se queda igual
  near(p[120].low.homes, 100000 * (1.02 / 1.03) ** 10);
  // El ahorro sube con la inflación: 12 meses de 100 € de hoy son 1.200 € de hoy.
  const s = projectPlan({ start: only(), plan: plan({ monthly: 100, returnPct: 3, inflationPct: 3 }), today: TODAY, months: 12 });
  near(s[12].mid.net, 1200);
});

test('proyección: el ahorro al efectivo no crece como la bolsa', () => {
  const p = projectPlan({ start: only(), plan: plan({ monthly: 100, saveTo: 'cash', cashPct: 0, inflationPct: 0 }), today: TODAY, months: 24 });
  near(p[24].high.net, 2400);
  assert.equal(p[24].high.invest, 0);
});

test('proyección: la deuda sigue su cuadro y se acaba a mitad', () => {
  const debt = { id: 'd', principal: 12000, startDate: '2026-12-30', termMonths: 24, paymentDay: 5, rate: { type: 'fijo', tin: 0 } };
  const rows = buildSchedule(debt);
  const start = only({ homes: 100000 });
  const p = projectPlan({ start, debts: [{ principal: debt.principal, rows }], plan: plan({ housingPct: 0, inflationPct: 0 }), today: TODAY, months: 60 });
  near(p[0].debt, 12000);
  near(p[0].mid.net, 88000);
  near(p[12].debt, 6000); // doce cuotas de 500
  near(p[24].debt, 0);
  near(p[60].mid.net, 100000);
  // Con inflación, lo que se deberá pesa menos en euros de hoy.
  const q = projectPlan({ start, debts: [{ principal: debt.principal, rows }], plan: plan({ inflationPct: 2 }), today: TODAY, months: 12 });
  near(q[12].debt, 6000 / 1.02);
});

test('proyección: patrimonio negativo y bóveda vacía', () => {
  const rows = buildSchedule({ id: 'd', principal: 5000, startDate: '2026-12-30', termMonths: 10, paymentDay: 1, rate: { type: 'fijo', tin: 5 } });
  const p = projectPlan({ start: only({ cash: 1000 }), debts: [{ principal: 5000, rows }], plan: plan({}), today: TODAY, months: 12 });
  near(p[0].mid.net, -4000);
  assert.ok(p[12].mid.net > 0);
  const e = projectPlan({ start: only(), plan: plan({}), today: TODAY, months: 12 });
  assert.equal(e[12].mid.net, 0);
});

test('meta: fecha, ya conseguida e inalcanzable', () => {
  const pts = projectPlan({ start: only({ invest: 1000 }), plan: plan({ monthly: 100, returnPct: 0, inflationPct: 0 }), today: TODAY });
  const g = goalDates(pts, 3000);
  assert.equal(g.mid.m, 20);
  assert.equal(g.mid.date, '2028-08-30');
  assert.ok(g.high.m <= 20 && g.low.m > 20);
  assert.equal(goalDates(pts, 500).low.m, 0);
  const never = projectPlan({ start: only({ cash: 1000 }), plan: plan({}), today: TODAY });
  assert.deepEqual(goalDates(never, 1e6), { low: null, mid: null, high: null });
});

test('meta: el ahorro necesario llega justo a tiempo', () => {
  const o = { start: only({ invest: 20000, homes: 90000 }), debts: [], today: TODAY };
  const need = monthlyForGoal({ ...o, plan: plan({}), goal: 300000, months: 240 });
  const p = projectPlan({ ...o, plan: plan({ monthly: need }), months: 240 });
  near(p[240].mid.net, 300000, 0.5);
  assert.equal(monthlyForGoal({ ...o, plan: plan({}), goal: 50000, months: 240 }), 0);
});

test('regla del 4 %: solo sobre lo invertible', () => {
  near(monthlyWithdrawal({ invest: 200000, cash: 100000, homes: 500000 }), 1000);
  assert.equal(monthlyWithdrawal({ invest: 0, cash: -10, homes: 500000 }), 0);
  assert.equal(roughly(312345.67), 312000);
  assert.equal(roughly(0), 0);
  assert.equal(roughly(-1234.5), -1230);
});

// ---------- lo que viene ----------

const vault = (o = {}) => ({ assets: [], transactions: [], valuations: [], debts: [], debtEvents: [], priceCache: {}, fxCache: {}, ...o });
const upcoming = (d, today = TODAY) =>
  upcomingCash({
    data: d,
    positions: computePositions(d, {}, today),
    loans: d.debts.map((debt) => ({ debt, st: loanState(debt, d.debtEvents, null, { euribor: new Map([['2026-11', 3]]) }, today) })),
    today,
  });
const income = (assetId, date, qty, extra = {}) => ({ id: assetId + date, assetId, kind: 'income', date, qty, price: 1, ...extra });
const home = { id: 'piso', type: 'realestate', name: 'Piso' };
const buyHome = { id: 'b', assetId: 'piso', kind: 'buy', date: '2020-01-01', qty: 1, price: 100000 };
const share = { id: 'san', type: 'stock', symbol: 'SAN', name: 'Santander', currency: 'EUR' };

test('calendario: doce cuotas, revisión con la cuota nueva y neto', () => {
  const debt = {
    id: 'h', name: 'Hipoteca', principal: 100000, startDate: '2026-12-30', termMonths: 240, paymentDay: 5,
    rate: { type: 'variable', spread: 1, reviewMonths: 12, nextReview: '2027-06-05', currentRate: 2 },
  };
  const u = upcoming(vault({ debts: [debt] }));
  assert.equal(u.months.length, 12);
  assert.equal(u.months[0].month, '2027-01');
  near(u.months[0].out, frenchPayment(100000, 2, 240));
  const [rev] = u.milestones;
  assert.equal(rev.date, '2027-06-05');
  assert.equal(rev.tin, 4);
  assert.ok(rev.after > rev.before);
  near(u.months[5].out, rev.after);
  assert.equal(u.months[0].items[0].estimated, false);
  assert.equal(u.months.at(-1).items[0].estimated, true);
  near(u.net, -u.out);
});

test('calendario: la última cuota y meses vacíos después', () => {
  const debt = { id: 'c', name: 'Coche', principal: 1000, startDate: '2026-06-30', termMonths: 10, paymentDay: 1, rate: { type: 'fijo', tin: 0 } };
  const u = upcoming(vault({ debts: [debt] }));
  assert.equal(u.months.length, 12);
  assert.deepEqual(u.months.filter((m) => m.out).map((m) => m.month), ['2027-01', '2027-02', '2027-03', '2027-04']);
  assert.equal(u.milestones[0].kind, 'end');
  assert.equal(u.milestones[0].date, '2027-04-01');
  near(u.out, 400);
});

test('calendario: dividendos de hace un año, netos y ajustados a lo que tienes', () => {
  const d = vault({
    assets: [share],
    transactions: [
      { id: 'b1', assetId: 'san', kind: 'buy', date: '2024-01-01', qty: 100, price: 4 },
      income('san', '2025-12-29', 99), // hace más de un año: fuera
      income('san', '2026-05-04', 10, { withholding: 1.9 }),
      { id: 'b2', assetId: 'san', kind: 'buy', date: '2026-06-01', qty: 100, price: 4 },
      { id: 's', assetId: 'san', kind: 'split', date: '2026-07-01', splitFrom: 1, splitTo: 10 },
      income('san', '2026-11-04', 20),
    ],
  });
  const u = upcoming(d);
  const inc = u.months.flatMap((m) => m.items);
  assert.deepEqual(inc.map((x) => [x.date, Math.round(x.amount * 100) / 100]), [['2027-05-04', 16.2], ['2027-11-04', 20]]);
  assert.ok(inc.every((x) => x.estimated));
});

test('calendario: lo ya vendido no paga', () => {
  const d = vault({
    assets: [share],
    transactions: [
      { id: 'b1', assetId: 'san', kind: 'buy', date: '2024-01-01', qty: 100, price: 4 },
      income('san', '2026-05-04', 10),
      { id: 's1', assetId: 'san', kind: 'sell', date: '2026-08-01', qty: 100, price: 5 },
    ],
  });
  assert.deepEqual(upcoming(d).months, []);
});

test('calendario: un alquiler de pocos meses sigue todos los meses', () => {
  const rents = ['2026-09-03', '2026-10-03', '2026-11-03', '2026-12-03'].map((x, i) => income('piso', x, i ? 900 : 400));
  const u = upcoming(vault({ assets: [home], transactions: [buyHome, ...rents] }));
  assert.equal(u.months.length, 12);
  assert.ok(u.months.every((m) => m.in === 900));
  near(u.in, 10800);
});

test('calendario: dividendo trimestral con un trimestre sin apuntar', () => {
  const pays = ['2026-05-15', '2026-08-15', '2026-11-15'].map((x) => income('san', x, 30));
  const d = vault({ assets: [share], transactions: [{ id: 'b', assetId: 'san', kind: 'buy', date: '2026-04-01', qty: 10, price: 4 }, ...pays] });
  assert.deepEqual(upcoming(d).months.filter((m) => m.in).map((m) => m.month), ['2027-02', '2027-05', '2027-08', '2027-11']);
});

test('calendario: bóveda vacía', () => {
  const u = upcoming(vault());
  assert.deepEqual(u.months, []);
  assert.equal(u.net, 0);
});

test('punto de partida: cuadra con el panel y avisa de lo que no tiene precio', () => {
  const d = vault({
    assets: [home, share, { id: 'c', type: 'cash', name: 'Cuenta', currency: 'EUR' }],
    transactions: [buyHome, { id: 'x', assetId: 'san', kind: 'buy', date: '2026-01-01', qty: 10, price: 4 }, { id: 'y', assetId: 'c', kind: 'buy', date: '2026-01-01', qty: 500, price: 1 }],
  });
  assert.deepEqual(startingPoint(computePositions(d, {}, TODAY)), { invest: 0, cash: 500, homes: 100000, missing: ['SAN'] });
  assert.equal(addMonthsStr('2027-01-31', 1), '2027-02-28');
});
