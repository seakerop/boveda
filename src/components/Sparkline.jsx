// Mini-gráfica de tendencia (últimos 30 días) para las filas de posiciones.
// Solo enseña la forma — ningún valor absoluto — así que es compatible con
// todos los modos de privacidad. El ancho lo pone el CSS (.spark).
const W = 68;
const H = 24;

export default function Sparkline({ pairs }) {
  const vals = (pairs || []).map((p) => p[1]).filter((v) => v != null);
  if (vals.length < 2) return <span className="spark" />;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const x = (i) => (i / (vals.length - 1)) * (W - 2) + 1;
  const y = (v) => H - 3 - ((v - min) / span) * (H - 6);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const color = vals[vals.length - 1] >= vals[0] ? 'var(--good)' : 'var(--bad)';
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <polygon points={`1,${H} ${pts} ${W - 1},${H}`} fill={color} opacity="0.1" />
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
