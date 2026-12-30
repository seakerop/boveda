import { lazy, Suspense } from 'react';
import { addDays, todayStr } from '../lib/dates.js';

// La librería de gráficas pesa más que el resto de la app: se baja aparte, en cuanto la
// pantalla de la contraseña está puesta, y al entrar ya suele estar lista.
const load = () => import('./CandleChart.jsx');
const CandleChart = lazy(load);
const whenIdle = globalThis.requestIdleCallback || ((fn) => setTimeout(fn, 600));
whenIdle(() => load().catch(() => {})); // si falla, se reintenta al pintar la gráfica

export default function Chart(props) {
  return (
    <Suspense fallback={<div className="chart-wrap" style={{ height: props.height ?? 280 }} />}>
      <CandleChart {...props} />
    </Suspense>
  );
}

export const LINE = '#aab6cc';

// text: cómo se dice el periodo en una frase ("Ganado en 3 meses").
export const RANGES = [
  { key: '1m', label: '1M', days: 31, text: 'en 1 mes' },
  { key: '3m', label: '3M', days: 92, text: 'en 3 meses' },
  { key: '6m', label: '6M', days: 183, text: 'en 6 meses' },
  { key: '1y', label: '1A', days: 366, text: 'en 1 año' },
  { key: '2y', label: '2A', days: 731, text: 'en 2 años' },
  { key: '5y', label: '5A', days: 1827, text: 'en 5 años' },
  { key: 'all', label: 'Todo', days: null, text: 'en total' },
];

export function rangeCutoff(rangeKey) {
  const r = RANGES.find((x) => x.key === rangeKey);
  if (!r || !r.days) return null;
  return addDays(todayStr(), -r.days);
}

export function RangePicker({ value, onChange }) {
  return (
    <div className="range-picker" role="group" aria-label="Periodo de la gráfica">
      {RANGES.map((r) => (
        <button
          key={r.key}
          aria-pressed={value === r.key}
          aria-label={r.days ? r.text.replace('en ', '') : 'Todo el histórico'}
          className={value === r.key ? 'seg seg-on' : 'seg'}
          onClick={() => onChange(r.key)}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}
