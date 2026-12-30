// La pantalla Plan: tres cuentas que miran hacia delante.
//  1. splitContribution: a qué tipo de activo mandar el próximo dinero.
//  2. projectPlan: adónde llega el patrimonio neto con unos supuestos.
//  3. upcomingCash: cuotas y cobros de los próximos 12 meses.
// Todo es aritmética sobre los datos de la bóveda: nada predice el mercado.

import { addMonthsStr, daysBetween } from './dates.js';
import { fxNow, incomeGross, sortTxs, splitFactor, txCurrency, txFx } from './ledger.js';

export const PLAN_TYPES = ['crypto', 'stock', 'realestate', 'cash'];

const num = (v) => (Number.isFinite(+v) ? +v : 0);

// ---------- supuestos ----------

// Valores fijos y prudentes. A propósito no salen de la rentabilidad pasada de la
// cartera: unos años buenos (o malos) no dicen nada de los siguientes.
export const PLAN_DEFAULTS = {
  amount: 500, // € a repartir
  withHomes: false, // ¿los inmuebles entran en el reparto del aporte?
  monthly: 0, // ahorro al mes, en euros de hoy
  saveTo: 'invest', // adónde va ese ahorro: 'invest' | 'cash'
  returnPct: 5, // bolsa y cripto, % anual sin descontar la inflación
  housingPct: 2, // inmuebles
  cashPct: 1, // efectivo
  inflationPct: 2,
  goal: null, // meta de patrimonio neto, en euros de hoy
  years: 20,
};

export const PLAN_LIMITS = {
  amount: [0, 1e9],
  monthly: [0, 1e6],
  returnPct: [-10, 15],
  housingPct: [-10, 10],
  cashPct: [-2, 10],
  inflationPct: [-2, 15],
  goal: [1, 1e10],
};

export const HORIZONS = [5, 10, 20, 30];

export const inLimits = (key, v) => Number.isFinite(v) && v >= PLAN_LIMITS[key][0] && v <= PLAN_LIMITS[key][1];

// Lo guardado en la bóveda, con los valores por defecto donde falte algo o no valga.
export function planSettings(raw) {
  const s = { ...PLAN_DEFAULTS };
  if (!raw || typeof raw !== 'object') return s;
  for (const k of Object.keys(PLAN_LIMITS)) if (typeof raw[k] === 'number' && inLimits(k, raw[k])) s[k] = raw[k];
  if (typeof raw.withHomes === 'boolean') s.withHomes = raw.withHomes;
  if (raw.saveTo === 'cash') s.saveTo = 'cash';
  if (HORIZONS.includes(raw.years)) s.years = raw.years;
  return s;
}

// ---------- 1. dónde poner el próximo dinero ----------

export const hasTargets = (targets) => !!targets && PLAN_TYPES.some((k) => num(targets[k]) > 0);

// Reparte `amount` euros entre los tipos de activo para acercarse al objetivo sin
// vender nada. Lo que le falta a cada tipo se mide con el aporte ya dentro:
//    falta = objetivo × (total + aporte) − lo que hay
// y de todos los repartos posibles se elige el que deja menor la suma de los
// cuadrados de lo que falta: x = max(0, falta − λ), con λ tal que todo sume el
// aporte. En la práctica, el dinero va primero a lo que está más lejos y lo
// siguiente solo recibe algo cuando el primero ya se ha puesto a su altura.
//
// Sin inmuebles (withHomes = false) se hace la misma cuenta solo con el resto,
// guardando entre ellos las proporciones del objetivo.
export function splitContribution({ values, targets, amount, withHomes = false }) {
  const keys = PLAN_TYPES.filter((k) => withHomes || k !== 'realestate');
  const tSum = keys.reduce((s, k) => s + Math.max(0, num(targets?.[k])), 0);
  if (!(tSum > 0)) return { status: hasTargets(targets) ? 'only-homes' : 'no-targets', rows: [] };

  const cents = Math.max(0, Math.round(num(amount) * 100));
  const val = Object.fromEntries(keys.map((k) => [k, Math.max(0, num(values?.[k])) * 100]));
  const pool = keys.reduce((s, k) => s + val[k], 0);
  const goal = Object.fromEntries(keys.map((k) => [k, Math.max(0, num(targets[k])) / tSum]));

  // λ por el método de siempre: de mayor a menor falta, se van sumando tipos
  // mientras el nivel resultante siga por debajo de lo que le falta al siguiente.
  const gap = keys.map((k) => ({ k, g: goal[k] * (pool + cents) - val[k] })).sort((a, b) => b.g - a.g);
  let acc = 0;
  let level = 0;
  gap.forEach(({ g }, i) => {
    acc += g;
    const l = (acc - cents) / (i + 1);
    if (g > l) level = l;
  });

  // A céntimos enteros: hacia abajo, y los que sobran a los restos mayores.
  const give = Object.fromEntries(keys.map((k) => [k, 0]));
  if (cents > 0) {
    const exact = gap.filter((x) => x.g > level).map((x) => ({ k: x.k, x: x.g - level }));
    for (const e of exact) give[e.k] = Math.floor(e.x + 1e-6);
    let left = cents - exact.reduce((s, e) => s + give[e.k], 0);
    exact.sort((a, b) => b.x - Math.floor(b.x + 1e-6) - (a.x - Math.floor(a.x + 1e-6)));
    for (let i = 0; left > 0; i = (i + 1) % exact.length, left--) give[exact[i].k]++;
    for (let i = 0; left < 0; i = (i + 1) % exact.length) {
      if (give[exact[i].k] > 0) {
        give[exact[i].k]--;
        left++;
      }
    }
  }

  // Cuánto habría que aportar en total para clavar el objetivo sin vender: manda
  // el tipo que más pasado está. Infinito si hay algo cuyo objetivo es cero.
  let full = 0;
  for (const k of keys) if (val[k] > 0) full = Math.max(full, goal[k] > 0 ? val[k] / goal[k] - pool : Infinity);
  if (full < 1) full = 0;

  return {
    status: 'ok',
    amount: cents / 100,
    pool: pool / 100,
    toTarget: full > 0 && Number.isFinite(full) ? Math.ceil(full - 1e-6) / 100 : full,
    rows: keys.map((k) => ({
      key: k,
      value: val[k] / 100,
      cents: give[k],
      add: give[k] / 100,
      target: goal[k], // objetivo como fracción de lo que se está repartiendo
      before: pool > 0 ? val[k] / pool : 0,
      after: pool + cents > 0 ? (val[k] + give[k]) / (pool + cents) : 0,
    })),
  };
}

// ---------- 2. hacia dónde vas ----------

// Puntos de rentabilidad anual que se quitan y se ponen al supuesto del medio.
export const SPREAD = { invest: 3, homes: 1 };
export const SCENARIOS = [
  { key: 'low', label: 'Prudente', side: -1 },
  { key: 'mid', label: 'Medio', side: 0 },
  { key: 'high', label: 'Optimista', side: 1 },
];
export const MAX_YEARS = 60;

// De dónde se parte: lo mismo que enseña el panel, separado por cómo se comporta.
export function startingPoint(positions) {
  const s = { invest: 0, cash: 0, homes: 0, missing: [] };
  for (const p of positions) {
    if (p.closed) continue;
    if (p.valueEur == null) s.missing.push(p.asset.symbol || p.asset.name);
    const v = p.valueEur ?? 0;
    if (p.asset.type === 'cash') s.cash += v;
    else if (p.asset.type === 'realestate') s.homes += v;
    else s.invest += v;
  }
  return s;
}

// Proyección mes a mes, en euros de hoy. debts: [{ principal, rows }] con el cuadro
// de buildSchedule; de él sale lo que se debe cada mes (en euros de entonces, así
// que también se descuenta la inflación).
// El ahorro entra a fin de mes y sube con la inflación: en euros de hoy, constante.
export function projectPlan({ start, debts = [], plan, today, months = MAX_YEARS * 12 }) {
  const real = (pct) => Math.pow((1 + pct / 100) / (1 + plan.inflationPct / 100), 1 / 12);
  const lines = SCENARIOS.map(({ key, side }) => ({
    key,
    gi: real(plan.returnPct + side * SPREAD.invest),
    gh: real(plan.housingPct + side * SPREAD.homes),
    gc: real(plan.cashPct),
    invest: start.invest,
    homes: start.homes,
    cash: start.cash,
  }));
  const loans = debts.map((d) => ({ rows: d.rows, i: 0, balance: d.principal }));
  const deflate = Math.pow(1 + plan.inflationPct / 100, -1 / 12);
  const save = Math.max(0, num(plan.monthly));
  const out = [];
  for (let m = 0; m <= months; m++) {
    const date = addMonthsStr(today, m);
    let debt = 0;
    for (const l of loans) {
      while (l.i < l.rows.length && l.rows[l.i].date <= date) l.balance = l.rows[l.i++].balance;
      debt += l.balance;
    }
    debt *= Math.pow(deflate, m);
    const point = { m, date, debt };
    for (const l of lines) {
      if (m > 0) {
        l.invest = l.invest * l.gi + (plan.saveTo === 'cash' ? 0 : save);
        l.cash = l.cash * l.gc + (plan.saveTo === 'cash' ? save : 0);
        l.homes *= l.gh;
      }
      point[l.key] = { invest: l.invest, cash: l.cash, homes: l.homes, net: l.invest + l.cash + l.homes - debt };
    }
    out.push(point);
  }
  return out;
}

// Primer mes en que cada escenario llega a la meta (null si no llega en la serie).
export function goalDates(points, goal) {
  return Object.fromEntries(SCENARIOS.map(({ key }) => [key, points.find((p) => p[key].net >= goal - 0.005) ?? null]));
}

// Ahorro mensual (euros de hoy) con el que el escenario medio llegaría a la meta
// justo en `months` meses. El neto crece en línea recta con el ahorro, así que
// basta con mirar cuánto aporta cada euro mensual.
export function monthlyForGoal({ start, debts, plan, today, goal, months }) {
  const at = (monthly) => projectPlan({ start, debts, plan: { ...plan, monthly }, today, months })[months].mid.net;
  const base = at(0);
  const perEuro = at(1) - base;
  return perEuro > 0 ? Math.max(0, (goal - base) / perEuro) : null;
}

// Regla del 4 %: un 4 % al año de lo invertible (la vivienda no se puede ir
// gastando a trocitos), repartido en 12 meses.
export const monthlyWithdrawal = (s) => (Math.max(0, s.invest + s.cash) * 0.04) / 12;

// Tres cifras significativas: 312.345,67 → 312.000. Dar los euros sueltos de una
// suposición a 20 años sería fingir precisión.
export const roughly = (v) => (v ? Number(v.toPrecision(3)) : 0);

// ---------- 3. lo que viene ----------

const monthOf = (d) => d.slice(0, 7);
const monthDiff = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// Cuántas acciones hay hoy por cada una que había al cobrar, contando los
// desdoblamientos (no cambian lo que se cobra en total).
function holdingRatio(txs, date) {
  let then = 0;
  let now = 0;
  for (const t of txs) {
    const q = num(t.qty);
    const before = t.date <= date;
    if (t.kind === 'buy') now += q;
    else if (t.kind === 'sell') now -= q;
    else if (t.kind === 'split') {
      now *= splitFactor(t);
      if (!before) then *= splitFactor(t);
    }
    if (before) then = now;
  }
  return then > 1e-9 ? Math.max(0, now) / then : 1;
}

// Cobros estimados de un activo: los de los últimos 12 meses, un año después. Si
// se cobra todos los meses (un alquiler) o cada trimestre y aún no hay un año
// entero apuntado, se rellenan los huecos siguiendo ese ritmo.
function estimateIncome(incomes, today, end) {
  const from = addMonthsStr(today, -12);
  const byMonth = new Map();
  for (const x of incomes) {
    if (x.date <= from || x.date > today) continue;
    const k = monthOf(x.date);
    const e = byMonth.get(k);
    if (e) {
      e.amount += x.amount;
      e.date = x.date;
    } else byMonth.set(k, { ...x });
  }
  const list = [...byMonth.values()];
  if (!list.length) return [];
  const last = list[list.length - 1];
  const gaps = list.slice(1).map((x, i) => monthDiff(list[i].date, x.date));
  const inWindow = (x) => x.date > today && x.date <= end;
  const slots = (step) => {
    const out = [];
    for (let k = step; ; k += step) {
      const date = addMonthsStr(last.date, k);
      if (date > end) return out;
      out.push(date);
    }
  };
  if (gaps.length >= 2 && gaps.slice(-2).every((g) => g === 1) && monthDiff(last.date, today) <= 2) {
    const amount = median(list.slice(-3).map((x) => x.amount));
    return slots(1).map((date) => ({ date, amount })).filter(inWindow);
  }
  // Si este año ya se ha cobrado por esas fechas (se adelantó unos días), no se repite.
  const paid = (date) => list.some((x) => Math.abs(daysBetween(x.date, date)) <= 31);
  const repeated = list
    .map((x) => ({ date: addMonthsStr(x.date, 12), amount: x.amount }))
    .filter((x) => inWindow(x) && !paid(x.date));
  if (gaps.length >= 2 && gaps.every((g) => g === 3) && monthDiff(last.date, today) <= 4) {
    const amount = mean(list.map((x) => x.amount));
    for (const date of slots(3)) {
      if (date > today && !repeated.some((x) => Math.abs(monthDiff(x.date, date)) <= 1)) repeated.push({ date, amount });
    }
  }
  return repeated;
}

// Los próximos 12 meses a partir de mañana, agrupados por mes natural.
// loans: [{ debt, st }] con st = loanState(...). Cada mes trae sus líneas:
//   kind 'cuota' (resta) · 'income' (suma, siempre estimado) ·
//   'review' y 'end' (avisos, sin importe que sumar)
export function upcomingCash({ data, positions, loans, today }) {
  const end = addMonthsStr(today, 12);
  const items = [];
  const missing = [];

  for (const { debt, st } of loans) {
    const variable = debt.rate.type === 'variable';
    let prev = null;
    let reviewed = false;
    for (const r of st.rows) {
      if (r.date > end) break;
      if (r.date > today) {
        if (r.kind === 'review') {
          reviewed = true;
          items.push({ kind: 'review', date: r.date, id: debt.id, name: debt.name, before: prev, after: r.payment, tin: r.tin });
        } else if (r.kind === 'cuota') {
          items.push({ kind: 'cuota', date: r.date, id: debt.id, name: debt.name, amount: -r.payment, estimated: variable && reviewed });
        }
      }
      if (r.payment != null) prev = r.payment;
    }
    if (st.endDate && st.endDate > today && st.endDate <= end) items.push({ kind: 'end', date: st.endDate, id: debt.id, name: debt.name });
  }

  const closed = new Set(positions.filter((p) => p.closed).map((p) => p.asset.id));
  for (const a of data.assets) {
    if (closed.has(a.id)) continue;
    const txs = sortTxs(data.transactions.filter((t) => t.assetId === a.id));
    const cur = txCurrency(a, data.priceCache);
    const incomes = [];
    for (const t of txs) {
      if (t.kind !== 'income') continue;
      const fx = fxNow(data.fxCache, cur) ?? txFx(t, cur, data.fxCache);
      if (fx == null) {
        if (!missing.includes(a.symbol || a.name)) missing.push(a.symbol || a.name);
        continue;
      }
      const ratio = a.type === 'stock' || a.type === 'crypto' ? holdingRatio(txs, t.date) : 1;
      incomes.push({ date: t.date, amount: (incomeGross(t) - num(t.withholding)) * fx * ratio });
    }
    const name = a.type === 'stock' || a.type === 'crypto' ? a.symbol || a.name : a.name;
    for (const x of estimateIncome(incomes, today, end)) {
      items.push({ kind: 'income', date: x.date, id: a.id, name, type: a.type, amount: x.amount, estimated: true });
    }
  }

  const rank = { review: 0, cuota: 1, income: 2, end: 3 };
  items.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : rank[x.kind] - rank[y.kind]));

  const months = [];
  for (let k = 0; monthOf(addMonthsStr(`${monthOf(today)}-01`, k)) <= monthOf(end); k++) {
    const month = monthOf(addMonthsStr(`${monthOf(today)}-01`, k));
    const own = items.filter((x) => monthOf(x.date) === month);
    const inc = own.reduce((s, x) => s + (x.kind === 'income' ? x.amount : 0), 0);
    const out = own.reduce((s, x) => s + (x.kind === 'cuota' ? -x.amount : 0), 0);
    months.push({ month, items: own, in: inc, out, net: inc - out });
  }
  // Doce meses justos suelen tocar trece meses naturales, con el primero y el
  // último a trozos: sobra el que no traiga nada.
  if (months.length > 12 && !months[0].items.length) months.shift();
  if (months.length > 12 && !months[months.length - 1].items.length) months.pop();

  const sum = (k) => months.reduce((s, x) => s + x[k], 0);
  return {
    months: items.length ? months : [],
    in: sum('in'),
    out: sum('out'),
    net: sum('net'),
    milestones: items.filter((x) => x.kind === 'review' || x.kind === 'end'),
    missing,
    end,
  };
}
