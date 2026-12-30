// Lógica del panel principal: qué has ganado y qué has aportado en un periodo,
// orden de las posiciones y preferencias de cómo verlo.
import { INVEST_TYPES } from './portfolio.js';

// Recorrido de un periodo, día a día, a partir de la serie de buildDailySeries:
//   { date, value, line, gain, added, pct }
// value = lo que vale; gain = lo ganado desde el principio del periodo; added = el
// dinero puesto (o sacado) en él. Siempre value = valor inicial + gain + added, así
// que meter dinero nunca cuenta como ganancia. pct va sobre el máximo de dinero que
// ha estado invertido, igual que returnStats: en "Todo" sale lo mismo que arriba.
// key: 'total' (patrimonio neto) | 'crypto' | 'stock' | 'realestate' | 'cash'.
// En las cuentas no hay ganancia: gain y pct son null y todo el cambio es dinero movido.
export function periodRows(series, key, from = null) {
  const isCash = key === 'cash';
  const value = (r) => (key === 'total' ? r.net : r[key]);
  const line = (r) => (isCash ? r.cash : key === 'total' ? r.line : r[`c_${key}`]);
  const invested = (r) => (key === 'total' ? INVEST_TYPES : [key]).reduce((s, k) => s + r[k], 0);
  const put = (r) => (key === 'total' ? INVEST_TYPES : [key]).reduce((s, k) => s + (r[`c_${k}`] ?? 0), 0);

  let start = 0;
  if (from) while (start < series.length && series[start].date < from) start++;
  // Los días anteriores a tener algo no se pintan: serían una línea a cero.
  const used = (r) => Math.abs(value(r)) > 0.005 || Math.abs(line(r)) > 0.005;
  let first = 0;
  while (first < series.length && !used(series[first])) first++;
  // Si el periodo empieza antes que los datos se parte de cero; si empieza justo el
  // primer día, lo ganado ese día ya pasó y no es de este periodo.
  const whole = !from || (first < series.length && series[first].date > from);
  start = Math.max(start, first);
  const base = whole ? null : series[start];
  if (start >= series.length) return [];

  const v0 = base ? value(base) : 0;
  const l0 = base ? line(base) : 0;
  const cap0 = base && !isCash ? invested(base) : 0;
  const put0 = base && !isCash ? put(base) : 0;
  let peak = cap0;
  const out = [];
  for (let i = start; i < series.length; i++) {
    const r = series[i];
    const added = line(r) - l0;
    const row = { date: r.date, value: value(r), line: line(r), gain: null, added, pct: null };
    if (!isCash) {
      row.gain = value(r) - v0 - added;
      peak = Math.max(peak, cap0 + put(r) - put0);
      row.pct = peak > 0.005 ? (row.gain / peak) * 100 : null;
    }
    out.push(row);
  }
  return out;
}

// Fila de una fecha (o la última anterior a ella). rows va ordenado por fecha.
export function rowAt(rows, date) {
  let lo = 0;
  let hi = rows.length - 1;
  let hit = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].date <= date) {
      hit = rows[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return hit;
}

export const SORTS = [
  { key: 'value', label: 'Valor' },
  { key: 'gain', label: 'Ganancia' },
  { key: 'day', label: 'Hoy' },
];

const SORT_VALUE = { value: (p) => p.valueEur, gain: (p) => p.pnlPct, day: (p) => p.change24h };

// Mayor primero; lo que no tiene ese dato (cuentas, pisos sin cotización), al final.
export function sortPositions(list, sort) {
  const f = SORT_VALUE[sort] || SORT_VALUE.value;
  const v = (p) => (Number.isFinite(f(p)) ? f(p) : -Infinity);
  return [...list].sort((a, b) => (v(a) === v(b) ? 0 : v(b) - v(a)));
}

// Preferencias de vista. No dicen nada de lo que hay dentro, así que van fuera de la
// bóveda (localStorage) y valen también para la cartera de ejemplo.
const PREF_KEY = 'boveda:panel';
const DEFAULTS = { chart: 'area', line: false, sort: 'value' };
const VALID = { chart: ['area', 'candles'], line: [true, false], sort: SORTS.map((s) => s.key) };

export function readPanelPrefs(storage = globalThis.localStorage) {
  let saved = {};
  try {
    saved = JSON.parse(storage.getItem(PREF_KEY)) || {};
  } catch {
    // sin almacenamiento o con algo ilegible: valores por defecto
  }
  return Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, VALID[k].includes(saved[k]) ? saved[k] : d]));
}

export function writePanelPrefs(prefs, storage = globalThis.localStorage) {
  try {
    storage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    // sin almacenamiento local: dura lo que dure la sesión
  }
}
