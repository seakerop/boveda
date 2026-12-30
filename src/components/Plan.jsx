import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { SEGMENTS, todayStr } from '../lib/portfolio.js';
import { euriborMap, loanState } from '../lib/loan.js';
import { fmtCompactEur, fmtEurCents, fmtPct, HIDDEN, money, numToInput, parseNum } from '../lib/format.js';
import { fmtDate, fmtMonthYear } from '../lib/dates.js';
import {
  goalDates,
  HORIZONS,
  inLimits,
  MAX_YEARS,
  monthlyForGoal,
  monthlyWithdrawal,
  PLAN_DEFAULTS,
  PLAN_LIMITS,
  planSettings,
  projectPlan,
  roughly,
  SCENARIOS,
  SPREAD,
  splitContribution,
  startingPoint,
  upcomingCash,
} from '../lib/plan.js';
import Icon from './Icon.jsx';
import PageHead from './PageHead.jsx';
import useMedia from './useMedia.js';
import NumberInput from './NumberInput.jsx';

const SEG = Object.fromEntries(SEGMENTS.map((s) => [s.key, s]));
const MONEY_KEYS = new Set(['amount', 'monthly', 'goal']);
const NUM_KEYS = Object.keys(PLAN_LIMITS);
const QUICK = [100, 500, 1000, 5000];

const pct1 = (x) => fmtPct(Math.round(x * 1000) / 10, false);
// Importes de esta pantalla: casi siempre son redondos, y ahí los «,00» estorban.
const round0 = new Intl.NumberFormat('es-ES', { useGrouping: 'always', maximumFractionDigits: 2 });
const eur = (v) => (Number.isInteger(v) ? `${round0.format(v)} €` : fmtEurCents(v));
const toText = (k, v) => (v == null ? '' : MONEY_KEYS.has(k) ? round0.format(v) : numToInput(v));
const rel = (x) => minus(Math.round(x * 100), (v) => `${round0.format(v)}%`);
const minus = (v, f) => (v < 0 ? `−${f(-v)}` : f(v));
const list = (xs) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(', ')} y ${xs[xs.length - 1]}`);
const yearOf = (d) => d.slice(0, 4);
const monthName = (m) =>
  new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
const years = (n) => `${n} ${n === 1 ? 'año' : 'años'}`;

// Los supuestos se escriben aquí y se guardan en la bóveda al rato de dejar de
// teclear (o al salir de la pantalla): cada guardado vuelve a cifrar la bóveda entera.
function usePlan() {
  const { data, mutate } = useBoveda();
  const saved = useMemo(() => planSettings(data.settings.plan), [data.settings.plan]);
  const [text, setText] = useState(() => Object.fromEntries(NUM_KEYS.map((k) => [k, toText(k, saved[k])])));
  const [prefs, setPrefs] = useState(() => ({ withHomes: saved.withHomes, saveTo: saved.saveTo, years: saved.years }));

  const errors = {};
  const plan = { ...prefs };
  for (const k of NUM_KEYS) {
    const raw = text[k].trim();
    const v = parseNum(raw, { money: MONEY_KEYS.has(k) });
    if (!raw) plan[k] = k === 'goal' ? null : MONEY_KEYS.has(k) ? 0 : PLAN_DEFAULTS[k];
    else if (inLimits(k, v)) plan[k] = v;
    else {
      plan[k] = saved[k];
      errors[k] = Number.isFinite(v)
        ? `Entre ${numToInput(PLAN_LIMITS[k][0])} y ${PLAN_LIMITS[k][1].toLocaleString('es-ES')}.`
        : 'Escribe un número.';
    }
  }
  const key = JSON.stringify(plan, Object.keys(PLAN_DEFAULTS));
  const dirty = key !== JSON.stringify(saved, Object.keys(PLAN_DEFAULTS));
  const flush = useRef(null);
  flush.current = dirty
    ? () =>
        mutate((d) => {
          d.settings.plan = JSON.parse(key);
          return d;
        })
    : null;
  useEffect(() => {
    if (!dirty) return undefined;
    const t = setTimeout(() => flush.current?.(), 900);
    return () => clearTimeout(t);
  }, [key, dirty]);
  useEffect(() => () => flush.current?.(), []);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => plan, [key]);
  return {
    plan: stable,
    text,
    errors,
    // Al salir del campo, los importes se quedan con sus puntos de miles.
    tidy: (k) => !errors[k] && text[k].trim() && MONEY_KEYS.has(k) && setText((o) => ({ ...o, [k]: toText(k, plan[k]) })),
    set: (k, v) => (k in prefs ? setPrefs((o) => ({ ...o, [k]: v })) : setText((o) => ({ ...o, [k]: v }))),
    reset: () =>
      setText((o) => ({
        ...o,
        ...Object.fromEntries(['returnPct', 'housingPct', 'cashPct', 'inflationPct'].map((k) => [k, numToInput(PLAN_DEFAULTS[k])])),
      })),
  };
}

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setW(Math.floor(el.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

// Campo numérico con su etiqueta. Lo que no se puede enseñar en el modo de
// privacidad actual se cambia por puntos: el campo entero, no solo su valor.
function Field({ label, hint, k, form, privacy, suffix, placeholder }) {
  const secret = privacy === 'hidden' || (privacy === 'percent' && MONEY_KEYS.has(k));
  const err = form.errors[k];
  return (
    <label className="plan-field">
      <span>{label}</span>
      {secret ? (
        <span className="plan-secret" aria-label="Oculto">{HIDDEN}</span>
      ) : (
        <NumberInput
          value={form.text[k]}
          onChange={(v) => form.set(k, v)}
          onBlur={() => form.tidy(k)}
          suffix={suffix}
          placeholder={placeholder}
          aria-invalid={err ? true : undefined}
        />
      )}
      {err && !secret ? <small className="form-err">{err}</small> : hint && <small className="field-hint">{hint}</small>}
    </label>
  );
}

// Parte que en el móvil va plegada, con lo importante en la línea de debajo del título.
function FoldBox({ title, sub, className = '', children }) {
  const wide = useMedia('(min-width: 760px)');
  if (wide) {
    return (
      <div className={`plan-box ${className}`}>
        <div className="plan-box-title">{title}</div>
        {children}
      </div>
    );
  }
  return (
    <details className={`plan-box plan-fold ${className}`}>
      <summary>
        <span>
          <span className="plan-box-title">{title}</span>
          <small>{sub}</small>
        </span>
        <Icon name="chevron" size={15} />
      </summary>
      {children}
    </details>
  );
}

function PlanHead({ icon, title, children }) {
  return (
    <div className="plan-head">
      <span className="plan-head-icon" aria-hidden="true">
        <Icon name={icon} size={19} />
      </span>
      <div>
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
    </div>
  );
}

// ---------- 1. dónde poner el próximo dinero ----------

// Barra de un tipo: llena hasta su objetivo (la marca, igual para todos). Lo que
// se añade con el aporte va en claro; si pasa de la marca, hay de más.
const TARGET_AT = 70; // % del ancho donde cae el objetivo
function Meter({ row, color, hide }) {
  const w = (v) => (row.target > 0 ? Math.min(100, (v / row.target) * TARGET_AT) : v > 0 ? 100 : 0);
  const now = hide ? 0 : w(row.before);
  const after = hide ? 0 : w(row.after);
  // El aporte también agranda el total, así que lo que no recibe nada baja un poco.
  const base = Math.min(now, after);
  return (
    <span className="meter" style={{ '--seg': color }} aria-hidden="true">
      <span className="meter-now" style={{ width: `${base}%` }} />
      {row.cents > 0 && after - base > 0.2 && <span className="meter-add" style={{ left: `${base}%`, width: `${after - base}%` }} />}
      {row.target > 0 && !hide && <span className="meter-goal" style={{ left: `${TARGET_AT}%` }} />}
    </span>
  );
}

// Ancho del campo grande según lo escrito, para que el € vaya pegado al número.
const amountWidth = (t) => {
  const digits = t.replace(/\D/g, '').length;
  return `calc(${(digits || 1) * 0.95 + (t.length - digits) * 0.42}ch + 3px)`;
};

function NextMoney({ form, positions, privacy, targets, onOpenAsset, onOpenSettings }) {
  const { plan } = form;
  const [openType, setOpenType] = useState(null);
  const wide = useMedia('(min-width: 760px)');
  const open = useMemo(() => positions.filter((p) => !p.closed), [positions]);
  const values = useMemo(() => {
    const v = {};
    for (const p of open) v[p.asset.type] = (v[p.asset.type] || 0) + Math.max(p.valueEur ?? 0, 0);
    return v;
  }, [open]);
  const r = useMemo(
    () => splitContribution({ values, targets, amount: plan.amount, withHomes: plan.withHomes }),
    [values, targets, plan.amount, plan.withHomes]
  );
  const hide = privacy === 'hidden';
  const missing = open.filter((p) => p.valueEur == null).map((p) => p.asset.symbol || p.asset.name);

  if (r.status === 'no-targets') {
    return (
      <section className="card plan-card">
        <PlanHead icon="target" title="Dónde poner el próximo dinero">
          Cuando tengas dinero para invertir, aquí verás a qué parte de tu cartera le hace más falta.
        </PlanHead>
        <div className="plan-empty">
          <div className="plan-ghost" aria-hidden="true">
            {SEGMENTS.map((s, i) => (
              <span key={s.key} style={{ '--seg': s.color, width: `${[34, 86, 58, 46][i]}%` }} />
            ))}
          </div>
          <p>
            Falta el punto de partida: <strong>cuánto quieres tener de cada cosa</strong>. Por ejemplo, 60% en bolsa, 10% en
            cripto y 30% en cash.
          </p>
          <button className="btn btn-primary" onClick={onOpenSettings}>
            <Icon name="target" size={17} /> Fijar mi reparto objetivo
          </button>
        </div>
      </section>
    );
  }

  const homesMatter = (targets.realestate || 0) > 0 || (values.realestate || 0) > 0;
  const rows = r.rows.filter((x) => x.target > 0 || x.value > 0);
  const picks = r.rows.filter((x) => x.cents > 0).sort((a, b) => b.cents - a.cents);
  const part = (x) => (privacy === 'percent' ? pct1(x.add / r.amount) : eur(x.add));
  const biggest = r.rows.filter((x) => x.target > 0).sort((a, b) => b.target - a.target)[0];

  return (
    <section className="card plan-card">
      <PlanHead icon="target" title="Dónde poner el próximo dinero">
        Reparte un aporte para acercarte a tu objetivo sin vender nada.
      </PlanHead>
      <div className="plan-cols">
        <div className="plan-side">
          <label className="plan-amount">
            <span className="field-label">Tengo para invertir</span>
            {privacy === 'normal' ? (
              <span className="plan-amount-box">
                <span style={{ width: amountWidth(form.text.amount) }}>
                  <NumberInput
                    value={form.text.amount}
                    onChange={(v) => form.set('amount', v)}
                    onBlur={() => form.tidy('amount')}
                    placeholder="0"
                    maxLength={14}
                    aria-invalid={form.errors.amount ? true : undefined}
                  />
                </span>
                <span aria-hidden="true">€</span>
              </span>
            ) : (
              <span className="plan-amount-box plan-amount-secret">{HIDDEN}</span>
            )}
            {form.errors.amount && privacy === 'normal' && <small className="form-err">{form.errors.amount}</small>}
          </label>
          {privacy === 'normal' && (
            <div className="plan-quick" role="group" aria-label="Importes rápidos">
              {QUICK.map((q) => (
                <button key={q} className={plan.amount === q ? 'chip chip-on' : 'chip'} aria-pressed={plan.amount === q} onClick={() => form.set('amount', toText('amount', q))}>
                  {eur(q)}
                </button>
              ))}
            </div>
          )}
          {r.status === 'ok' && (
            <p className="plan-answer" aria-live="polite">
              {hide ? (
                <>El reparto está oculto. Muestra las cifras para verlo.</>
              ) : !picks.length ? (
                <>Escribe un importe para ver cómo repartirlo.</>
              ) : picks.length === 1 ? (
                <>
                  Todo a <strong>{SEG[picks[0].key].label}</strong>, que es lo que más lejos está de tu objetivo.
                </>
              ) : (
                <>
                  {list(picks.map((x) => `${part(x)} a ${SEG[x.key].label}`))}
                  {picks.length === r.rows.filter((x) => x.target > 0).length ? '.' : ', y nada al resto.'}
                </>
              )}
            </p>
          )}
          {homesMatter && (
            <div className="plan-switch">
              <label>
                <span>Contar también los inmuebles</span>
                <input type="checkbox" className="switch" checked={plan.withHomes} onChange={(e) => form.set('withHomes', e.target.checked)} />
              </label>
              <small>
                {plan.withHomes
                  ? 'Los porcentajes son sobre todos tus activos. Lo que caiga en Inmuebles es dinero que apartar: para una entrada, una reforma…'
                  : hide || !wide || !biggest || !(targets.realestate > 0)
                    ? 'Un piso no se compra con un aporte, así que el dinero se reparte solo entre lo demás.'
                    : `Un piso no se compra con un aporte, así que el dinero se reparte solo entre lo demás, con las proporciones de tu objetivo: ${SEG[biggest.key].label} es el ${fmtPct(targets[biggest.key], false)} del total y el ${pct1(biggest.target)} de esta parte.`}
              </small>
            </div>
          )}
        </div>

        {r.status === 'only-homes' ? (
          <div className="plan-empty">
            <p>Tu objetivo es tener solo inmuebles. Cuéntalos en el reparto o cambia el objetivo en Ajustes.</p>
            <button className="btn" onClick={onOpenSettings}>
              Cambiar el objetivo
            </button>
          </div>
        ) : (
          <div className="split">
            {rows.map((x) => {
              const s = SEG[x.key];
              const own = open.filter((p) => p.asset.type === x.key);
              // Con las cifras ocultas, ni siquiera el orden dice cuál pesa más.
              if (!hide) own.sort((a, b) => (b.valueEur ?? 0) - (a.valueEur ?? 0));
              const isOpen = openType === x.key;
              const same = pct1(x.before) === pct1(x.after);
              return (
                <div key={x.key} className={`split-item ${x.cents > 0 && !hide ? 'split-pick' : ''}`} style={{ '--seg': s.color }}>
                  <button className="split-btn" aria-expanded={isOpen} disabled={!own.length} onClick={() => setOpenType(isOpen ? null : x.key)}>
                    <span className="split-top">
                      <span className="dot" style={{ background: s.color }} aria-hidden="true" />
                      <span className="split-name">{s.label}</span>
                      {own.length > 0 && <Icon name="chevron" size={13} className={`split-chev ${isOpen ? 'chev-open' : ''}`} />}
                      <span className={`split-add ${x.cents > 0 && !hide ? '' : 'split-zero'}`}>
                        {hide ? HIDDEN : x.cents > 0 ? `+${part(x)}` : 'nada'}
                      </span>
                    </span>
                    <Meter row={x} color={s.color} hide={hide} />
                    <span className="split-sub">
                      <span>{hide ? '' : same ? `Tienes ${pct1(x.before)}` : `${pct1(x.before)} → ${pct1(x.after)}`}</span>
                      <span>{hide ? '' : `objetivo ${pct1(x.target)}`}</span>
                    </span>
                  </button>
                  {isOpen && own.length > 0 && (
                    <div className="split-own">
                      <span className="field-hint">Lo que ya tienes</span>
                      {own.map((p) => (
                        <button key={p.asset.id} onClick={() => onOpenAsset(p.asset.id)}>
                          <span>{p.asset.name || p.asset.symbol}</span>
                          <strong>
                            {privacy === 'percent' ? (x.value > 0 ? pct1((p.valueEur ?? 0) / x.value) : '—') : money(p.valueEur, privacy)}
                          </strong>
                          <Icon name="chevron" size={13} />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {missing.length > 0 && (
        <p className="plan-warn">
          <Icon name="alert" size={14} /> Sin precio de {list(missing)}: aquí cuenta como si no lo tuvieras.
        </p>
      )}
      {r.status === 'ok' && !hide && (
        <p className="plan-foot">
          {r.pool > 0 &&
            (r.toTarget === 0
              ? 'Ya estás en tu objetivo: el aporte se reparte para seguir en él. '
              : r.toTarget === Infinity
                ? 'Tienes algo cuyo objetivo es cero, así que solo con aportes no llegarías del todo. '
                : privacy === 'normal'
                  ? `Para clavar el objetivo sin vender harían falta ${eur(Math.ceil(r.toTarget))} en total. `
                  : `Para clavar el objetivo sin vender haría falta un ${pct1(r.toTarget / r.pool)} de lo que ya tienes ahí. `)}
          Es una cuenta con el objetivo que tú has fijado, no una recomendación de qué comprar.
        </p>
      )}
    </section>
  );
}

// ---------- 2. hacia dónde vas ----------

// Marcas redondas para el eje. `unit` es lo que vale "1" en ese eje: 1 en euros, la
// base en porcentaje. Tienen que salir redondas en lo que se enseña: una marca de
// 100.000 € rotulada como «61%» delataría cuánto es el 100 %.
function niceTicks(lo, hi, unit, count) {
  if (unit !== 1) return niceTicks(lo / unit, hi / unit, 1, count).map((v) => v * unit);
  const span = hi - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw) || raw;
  const out = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step * 0.999; v += step) out.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return out;
}

function FanChart({ points, axis, value, goal, label, freeAt, unit }) {
  const [ref, W] = useWidth();
  const [at, setAt] = useState(null);
  const n = points.length - 1;
  useEffect(() => setAt(null), [n]);
  const H = W > 560 ? 300 : 236;
  const m = { t: 14, r: 62, b: 24, l: 4 };
  const pw = Math.max(10, W - m.l - m.r);
  const ph = H - m.t - m.b;

  const top = Math.max(...points.map((p) => p.high.net), points[0].mid.net);
  const bottom = Math.min(0, ...points.map((p) => p.low.net));
  const showGoal = goal != null && goal <= (top > 0 ? top * 1.3 : 0);
  const ticks = niceTicks(bottom, Math.max(top, showGoal ? goal : 0, bottom + 1), unit, 5);
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const X = (i) => m.l + (i / n) * pw;
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * ph;
  const line = (k) => points.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(p[k].net).toFixed(1)}`).join('');
  const back = [...points].reverse().map((p, i) => `L${X(n - i).toFixed(1)} ${Y(p.low.net).toFixed(1)}`).join('');
  const total = n / 12;
  const step = total <= 5 ? 1 : total <= 10 ? 2 : total > 20 && pw < 260 ? 10 : 5;
  const xTicks = Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step * 12);

  const pick = (e) => {
    const box = ref.current.getBoundingClientRect();
    setAt(Math.max(0, Math.min(n, Math.round(((e.clientX - box.left - m.l) / pw) * n))));
  };
  const onKey = (e) => {
    const cur = at ?? n;
    const to = { ArrowLeft: cur - 12, ArrowRight: cur + 12, Home: 0, End: n }[e.key];
    if (e.key === 'Escape') return setAt(null);
    if (to == null) return undefined;
    e.preventDefault();
    return setAt(Math.max(0, Math.min(n, to)));
  };
  const p = at == null ? null : points[at];
  const tipW = 178;
  const tipX = p ? Math.max(0, Math.min(W - tipW, X(at) + (X(at) > W / 2 ? -tipW - 12 : 12))) : 0;

  return (
    <div
      ref={ref}
      className="fan"
      style={{ height: H }}
      tabIndex={0}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={n}
      aria-valuenow={at ?? n}
      aria-valuetext={(() => {
        const q = points[at ?? n];
        return `${fmtMonthYear(q.date)}: prudente ${value(q.low.net)}, medio ${value(q.mid.net)}, optimista ${value(q.high.net)}`;
      })()}
      onPointerDown={pick}
      onPointerMove={pick}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setAt(null)}
      onBlur={() => setAt(null)}
      onKeyDown={onKey}
    >
      {W > 0 && (
        <svg width={W} height={H} aria-hidden="true">
          <defs>
            <linearGradient id="fanFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#4c8dea" stopOpacity="0.34" />
              <stop offset="1" stopColor="#4c8dea" stopOpacity="0.08" />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.l} x2={m.l + pw} y1={Y(t)} y2={Y(t)} className={t === 0 ? 'fan-zero' : 'fan-grid'} />
              <text x={W} y={Y(t) + 4} textAnchor="end" className="plan-axis">
                {axis(t)}
              </text>
            </g>
          ))}
          {xTicks.map((i, j) => (
            <text key={i} x={X(i)} y={H - 5} textAnchor={j === 0 ? 'start' : 'middle'} className="plan-axis">
              {j === 0 ? 'hoy' : yearOf(points[i].date)}
            </text>
          ))}
          <path d={`${line('high')}${back}Z`} fill="url(#fanFill)" />
          <path d={line('high')} className="fan-edge" />
          <path d={line('low')} className="fan-edge" />
          {showGoal && (
            <g>
              <line x1={m.l} x2={m.l + pw} y1={Y(goal)} y2={Y(goal)} className="fan-goal" />
              <text x={m.l} y={Y(goal) - 6} className="plan-axis fan-goal-text">
                tu meta: {value(goal, true)}
              </text>
            </g>
          )}
          {freeAt > 0 && freeAt <= n && (
            <g>
              <line x1={X(freeAt)} x2={X(freeAt)} y1={Y(points[freeAt].mid.net)} y2={m.t + ph} className="fan-free" />
              <text
                x={X(freeAt) + (freeAt > n / 2 ? -7 : 7)}
                y={m.t + ph - 8}
                textAnchor={freeAt > n / 2 ? 'end' : 'start'}
                className="plan-axis fan-goal-text"
              >
                sin deudas desde {yearOf(points[freeAt].date)}
              </text>
            </g>
          )}
          <path d={line('mid')} className="fan-mid" />
          <circle cx={X(0)} cy={Y(points[0].mid.net)} r="4" className="fan-dot" />
          <circle cx={X(n)} cy={Y(points[n].mid.net)} r="4.5" className="fan-dot" />
          {p && (
            <g>
              <line x1={X(at)} x2={X(at)} y1={m.t} y2={m.t + ph} className="fan-cross" />
              {['high', 'mid', 'low'].map((k) => (
                <circle key={k} cx={X(at)} cy={Y(p[k].net)} r={k === 'mid' ? 5 : 3.5} className="fan-dot" />
              ))}
            </g>
          )}
        </svg>
      )}
      {p && (
        <div className="plan-tip" style={{ left: tipX, width: tipW }}>
          <div className="plan-tip-title">
            {at === 0 ? 'Hoy' : fmtMonthYear(p.date)}
            {at >= 12 && <span> · en {years(Math.floor(at / 12))}</span>}
          </div>
          {[...SCENARIOS].reverse().map((s) => (
            <div key={s.key} className="plan-tip-row">
              <i className={`key key-${s.key}`} /> <span>{s.label}</span> <strong>{value(p[s.key].net)}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Future({ form, positions, loans, privacy, today }) {
  const { plan } = form;
  const start = useMemo(() => startingPoint(positions), [positions]);
  const debts = useMemo(() => loans.map(({ debt, st }) => ({ principal: debt.principal, rows: st.rows })), [loans]);
  const points = useMemo(() => projectPlan({ start, debts, plan, today }), [start, debts, plan, today]);
  const months = plan.years * 12;
  const shown = useMemo(() => points.slice(0, months + 1), [points, months]);
  const now = points[0];
  const end = points[months];
  const hide = privacy === 'hidden';

  // En modo porcentaje todo va sobre el patrimonio neto de hoy (o sobre los activos,
  // si se debe más de lo que se tiene).
  const assets = start.invest + start.cash + start.homes;
  const base = now.mid.net > 0 ? now.mid.net : assets > 0 ? assets : 0;
  const value = (v, exact = false) => {
    if (privacy === 'normal') return minus(exact ? Math.round(v) : roughly(v), eur);
    if (hide || !base) return HIDDEN;
    return rel(v / base);
  };
  const axis = (v) => (privacy === 'normal' ? minus(v, fmtCompactEur) : base ? rel(v / base) : '');
  const empty = !assets && !debts.length && !plan.monthly;
  const drawable = !empty && !hide && (privacy === 'normal' || base > 0);
  const single = Math.abs(end.high.net - end.low.net) < 0.5;

  const goals = useMemo(() => (plan.goal ? goalDates(points, plan.goal) : null), [points, plan.goal]);
  const need = useMemo(
    () => (plan.goal && plan.goal > end.mid.net ? monthlyForGoal({ start, debts, plan, today, goal: plan.goal, months }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [start, debts, plan, today, months]
  );
  const wd = (p, k) => (privacy === 'normal' ? eur(Math.round(roughly(monthlyWithdrawal(p[k])))) : HIDDEN);
  const hasInvestable = monthlyWithdrawal(end.high) > 0;
  const lastPayment = loans.map((l) => l.st.endDate).filter((d) => d && d > today).sort().at(-1);
  const parts = [
    ['invest', 'Bolsa y cripto'],
    ['cash', 'Cash'],
    ['homes', 'Inmuebles'],
  ].filter(([k]) => Math.abs(now.mid[k]) > 0.5 || Math.abs(end.mid[k]) > 0.5);

  return (
    <section className="card plan-card plan-future">
      <PlanHead icon="compass" title="Hacia dónde vas">
        Tu patrimonio neto si se cumplen los supuestos que elijas. Es una suposición, no una previsión.
      </PlanHead>
      <div className="plan-cols plan-cols-wide">
        <div className="plan-main">
          <div className="seg-group seg-full" role="group" aria-label="Años vista">
            {HORIZONS.map((h) => (
              <button key={h} className={plan.years === h ? 'seg seg-on' : 'seg'} aria-pressed={plan.years === h} onClick={() => form.set('years', h)}>
                {h} años
              </button>
            ))}
          </div>
          {empty ? (
            <div className="plan-empty">
              <p>
                <strong>Todavía no hay nada que proyectar.</strong>
              </p>
              <p>Añade lo que tienes o escribe cuánto ahorras al mes, y verás cómo podría crecer.</p>
            </div>
          ) : (
            <>
              <div className="plan-hero">
                <div className="stat-label">En {yearOf(end.date)}, en dinero de hoy</div>
                <div className="plan-range">
                  {hide || (privacy === 'percent' && !base) ? (
                    HIDDEN
                  ) : single ? (
                    <>
                      <small>unos</small> {value(end.mid.net)}
                    </>
                  ) : (
                    <>
                      <small>entre</small> {value(end.low.net)} <small>y</small> {value(end.high.net)}
                    </>
                  )}
                </div>
                {!hide && (
                  <p>
                    {privacy === 'percent'
                      ? base
                        ? `100% es ${now.mid.net > 0 ? 'tu patrimonio neto' : 'lo que valen tus activos'} de hoy.`
                        : 'Hoy no hay una cantidad de la que sacar porcentajes.'
                      : `Hoy tienes ${value(now.mid.net, true)}.`}{' '}
                    {end.mid.net < 0 && 'Con estos supuestos seguirías debiendo más de lo que tienes.'}
                  </p>
                )}
              </div>
              {drawable ? (
                <FanChart
                  points={shown}
                  axis={axis}
                  value={value}
                  goal={plan.goal}
                  unit={privacy === 'percent' ? base : 1}
                  freeAt={now.debt > 0.5 ? points.findIndex((p) => p.debt < 0.5) : -1}
                  label={`Patrimonio neto estimado a ${plan.years} años, en euros de hoy`}
                />
              ) : (
                <div className="plan-blank">{hide ? 'Gráfica oculta' : 'Sin gráfica en este modo'}</div>
              )}
              {single ? (
                !hide && (
                  <p className="plan-foot">
                    Aquí no hay abanico: sin bolsa, cripto ni inmuebles, los tres escenarios dan lo mismo.
                  </p>
                )
              ) : (
                <div className="plan-scen">
                  {SCENARIOS.map((s) => (
                    <div key={s.key}>
                      <span className="plan-scen-name">
                        <i className={`key key-${s.key}`} aria-hidden="true" /> {s.label}
                      </span>
                      <strong>{value(end[s.key].net)}</strong>
                      <small>{hide ? '' : `bolsa al ${fmtPct(plan.returnPct + s.side * SPREAD.invest, false)}`}</small>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>

        <FoldBox
          title="Tus supuestos"
          className="plan-side"
          sub={hide ? 'Ocultos' : `${privacy === 'normal' ? `Ahorras ${eur(plan.monthly || 0)} al mes · ` : ''}bolsa ${fmtPct(plan.returnPct, false)} al año`}
        >
          <div className="plan-fields">
            <Field label="Ahorro al mes" k="monthly" suffix="€" placeholder="0" form={form} privacy={privacy} />
            <div className="plan-field">
              <span id="plan-saveto">Lo metes en</span>
              <div className="seg-group seg-full" role="group" aria-labelledby="plan-saveto">
                <button className={plan.saveTo === 'invest' ? 'seg seg-on' : 'seg'} aria-pressed={plan.saveTo === 'invest'} onClick={() => form.set('saveTo', 'invest')}>
                  Bolsa
                </button>
                <button className={plan.saveTo === 'cash' ? 'seg seg-on' : 'seg'} aria-pressed={plan.saveTo === 'cash'} onClick={() => form.set('saveTo', 'cash')}>
                  Cash
                </button>
              </div>
            </div>
          </div>
          <div className="plan-sub">Cuánto crece cada cosa al año</div>
          <div className="plan-fields">
            <Field label="Bolsa y cripto" k="returnPct" suffix="%" placeholder="5" form={form} privacy={privacy} />
            <Field label="Inmuebles" k="housingPct" suffix="%" placeholder="2" form={form} privacy={privacy} />
            <Field label="Cash" k="cashPct" suffix="%" placeholder="1" form={form} privacy={privacy} />
            <Field label="Precios (inflación)" k="inflationPct" suffix="%" placeholder="2" form={form} privacy={privacy} />
          </div>
          <button className="btn-text" onClick={form.reset}>
            <Icon name="undo" size={14} /> Volver a los porcentajes de partida
          </button>
        </FoldBox>
      </div>

      {!empty && (
        <div className="plan-pair">
          <FoldBox
            title="¿Tienes una meta?"
            sub={
              hide
                ? 'Oculta'
                : !plan.goal
                  ? 'Escribe una cifra y verás cuándo podrías llegar'
                  : !goals.mid
                    ? `No se llega en ${MAX_YEARS} años`
                    : goals.mid.m === 0
                      ? 'Ya has llegado'
                      : `Llegarías hacia ${yearOf(goals.mid.date)}`
            }
          >
            <Field label="Quiero llegar a" k="goal" suffix="€" placeholder="300.000" form={form} privacy={privacy} />
            {plan.goal && !hide ? (
              <GoalText goals={goals} plan={plan} need={need} privacy={privacy} endYear={yearOf(end.date)} />
            ) : (
              !hide && <p className="plan-note">De patrimonio neto, en dinero de hoy. Verás hacia qué año podrías llegar.</p>
            )}
          </FoldBox>
          <FoldBox
            title="Si vivieras de ello"
            sub={!hasInvestable ? 'De momento no hay nada invertible' : privacy === 'normal' ? `Hasta ${wd(end, 'high')} al mes en ${yearOf(end.date)}` : 'Oculto'}
          >
            {hasInvestable ? (
              <>
                <div className="plan-big">
                  {privacy === 'normal' ? (
                    <>
                      {wd(end, 'low') !== wd(end, 'high') && (
                        <>
                          {wd(end, 'low')} <small>a</small>{' '}
                        </>
                      )}
                      {wd(end, 'high')} <small>al mes en {yearOf(end.date)}</small>
                    </>
                  ) : (
                    HIDDEN
                  )}
                </div>
                <p className="plan-note">
                  {privacy === 'normal' && <>Hoy serían {wd(now, 'mid')} al mes. </>}
                  Es la <strong>regla del 4%</strong>: sacar cada año un 4% de lo invertible (bolsa, cripto y cash). La vivienda no
                  cuenta, porque no se puede ir vendiendo a trozos.
                </p>
                <p className="plan-note">
                  Sale de estudiar 30 años de jubilación en Estados Unidos con media cartera en bonos. No descuenta impuestos ni
                  comisiones{debts.length ? ', ni las cuotas que te queden por pagar' : ''}, y con mucha cripto o más años por delante es
                  demasiado optimista.
                </p>
              </>
            ) : (
              <p className="plan-note">
                Aquí verás cuánto podrías sacar al mes sin agotar tus inversiones. De momento no hay nada invertible: la vivienda no
                cuenta, porque no se puede ir vendiendo a trozos.
              </p>
            )}
          </FoldBox>
        </div>
      )}

      {!empty && !hide && (
        <details className="plan-more">
          <summary>
            <Icon name="chevron" size={14} /> Ver la tabla y de qué se compone
          </summary>
          <div className="table-scroll">
            <table className="schedule plan-table">
              <thead>
                <tr>
                  <th>Dentro de</th>
                  {SCENARIOS.map((s) => (
                    <th key={s.key}>{s.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {HORIZONS.map((h) => (
                  <tr key={h}>
                    <td>{h} años</td>
                    {SCENARIOS.map((s) => (
                      <td key={s.key}>{value(points[h * 12][s.key].net)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="table-scroll">
            <table className="schedule plan-table">
              <thead>
                <tr>
                  <th>Escenario medio</th>
                  <th>Hoy</th>
                  <th>{yearOf(end.date)}</th>
                </tr>
              </thead>
              <tbody>
                {parts.map(([k, l]) => (
                  <tr key={k}>
                    <td>{l}</td>
                    <td>{value(now.mid[k])}</td>
                    <td>{value(end.mid[k])}</td>
                  </tr>
                ))}
                {now.debt > 0.5 && (
                  <tr>
                    <td>Deudas</td>
                    <td>{value(-now.debt)}</td>
                    <td>{end.debt > 0.5 ? value(-end.debt) : 'pagadas'}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {!empty && (
        <details className="plan-more">
          <summary>
            <Icon name="chevron" size={14} /> Cómo está hecha la cuenta
          </summary>
          <ul className="tax-notes">
            <li>
              Todo está en <strong>dinero de hoy</strong>: se descuenta la inflación, así que 100 € en la gráfica compran lo que 100 €
              ahora.
            </li>
            <li>
              El abanico quita y pone {SPREAD.invest} puntos al año a la bolsa y la cripto, y {SPREAD.homes} a los inmuebles. No es un
              mínimo ni un máximo: una caída fuerte te puede dejar durante años por debajo del prudente, y la cripto es mucho más
              imprevisible que la bolsa.
            </li>
            <li>
              El ahorro es lo que apartas después de pagar tus gastos y las cuotas. Se supone que lo subes con los precios. Si te quedas
              los alquileres o dividendos, inclúyelos ahí.
            </li>
            {debts.length > 0 && (
              <li>
                Las deudas bajan según su cuadro de amortización
                {loans.some((l) => l.debt.rate.type === 'variable') && ', con el euríbor de ahora'}
                {lastPayment && `, hasta ${fmtMonthYear(lastPayment)}`}. Lo que dejes de pagar entonces no se suma al ahorro.
              </li>
            )}
            <li>No cuenta impuestos ni comisiones, y los porcentajes de partida son prudentes y fijos: no salen de cómo te ha ido.</li>
          </ul>
        </details>
      )}
      {start.missing.length > 0 && (
        <p className="plan-warn">
          <Icon name="alert" size={14} /> Sin precio de {list(start.missing)}: no entra en la cuenta.
        </p>
      )}
    </section>
  );
}

function GoalText({ goals, plan, need, privacy, endYear }) {
  const { low, mid, high } = goals;
  if (low?.m === 0) {
    return (
      <p className="plan-goal-ok">
        <Icon name="check" size={16} /> Ya has llegado.
      </p>
    );
  }
  const when = (p) => (p ? yearOf(p.date) : null);
  return (
    <>
      {mid ? (
        <>
          <div className="plan-big">
            <small>hacia</small> {when(mid)}
          </div>
          <p className="plan-note">
            {when(high) !== when(mid) && `Si va bien, en ${when(high)}. `}
            {low
              ? when(low) !== when(mid) && `Si va regular, en ${when(low)}.`
              : `Con el supuesto prudente no llegarías en ${MAX_YEARS} años.`}
          </p>
        </>
      ) : (
        <p className="plan-note">
          <strong>Con estos supuestos no se llega</strong> en {MAX_YEARS} años{high ? `, salvo que vaya bien (${when(high)})` : ''}. Haría falta
          ahorrar más o una meta más cercana.
        </p>
      )}
      {need != null && need > plan.monthly && privacy === 'normal' && (
        <p className="plan-note">
          Para llegar en {endYear} con el supuesto medio harían falta unos <strong>{eur(Math.ceil(roughly(need)))} al mes</strong>
          {plan.monthly > 0 && ` en vez de ${eur(plan.monthly)}`}.
        </p>
      )}
    </>
  );
}

// ---------- 3. lo que viene ----------

const SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// Barras: lo que entra hacia arriba, lo que sale hacia abajo y una raya con el neto.
function CashChart({ months, sel, onSel, axis, unit, hide, label, describe }) {
  const [ref, W] = useWidth();
  const H = 210;
  const m = { t: 16, r: hide ? 0 : 54, b: 24, l: 0 };
  const pw = Math.max(10, W - m.l - m.r);
  const ph = H - m.t - m.b;
  const n = months.length;
  const band = pw / n;
  const bw = Math.min(20, band * 0.56);
  const maxIn = Math.max(...months.map((x) => x.in));
  const maxOut = Math.max(...months.map((x) => x.out));
  const ticks = niceTicks(-maxOut, maxIn, unit, 3);
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * ph;
  const zero = Y(0);
  const bar = (x, len, up) => {
    const r = Math.min(4, len, bw / 2);
    const base = zero + (up ? -1 : 1);
    const tip = up ? base - len : base + len;
    const c = up ? r : -r;
    return `M${x} ${base}V${tip + c}Q${x} ${tip} ${x + r} ${tip}H${x + bw - r}Q${x + bw} ${tip} ${x + bw} ${tip + c}V${base}Z`;
  };
  const len = (v) => Math.max(v > 0 ? 2.5 : 0, Math.abs(Y(v) - zero) - 1);
  const pick = (e) => {
    const box = ref.current.getBoundingClientRect();
    onSel(Math.max(0, Math.min(n - 1, Math.floor((e.clientX - box.left - m.l) / band))));
  };
  const onKey = (e) => {
    const to = { ArrowLeft: sel - 1, ArrowRight: sel + 1, Home: 0, End: n - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    onSel(Math.max(0, Math.min(n - 1, to)));
  };
  return (
    <div
      ref={ref}
      className="fan cash-chart"
      style={{ height: H }}
      tabIndex={0}
      role="slider"
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={n}
      aria-valuenow={sel + 1}
      aria-valuetext={describe(months[sel])}
      onPointerDown={pick}
      onPointerMove={(e) => (e.pointerType === 'mouse' || e.buttons) && pick(e)}
      onKeyDown={onKey}
    >
      {W > 0 && (
        <svg width={W} height={H} aria-hidden="true">
          <rect x={m.l + sel * band} y={0} width={band} height={H} rx="10" className="cash-sel" />
          {!hide &&
            ticks.map((t) => (
              <g key={t}>
                <line x1={m.l} x2={m.l + pw} y1={Y(t)} y2={Y(t)} className={t === 0 ? 'fan-zero' : 'fan-grid'} />
                <text x={W} y={Y(t) + 4} textAnchor="end" className="plan-axis">
                  {axis(t)}
                </text>
              </g>
            ))}
          {months.map((x, i) => {
            const cx = m.l + (i + 0.5) * band;
            const bx = cx - bw / 2;
            const sure = !x.items.some((q) => q.kind === 'cuota' && q.estimated);
            return (
              <g key={x.month}>
                {hide ? (
                  <rect x={bx} y={H / 2 - 28} width={bw} height="40" rx="4" className="cash-blank" />
                ) : (
                  <>
                    {x.in > 0 && <path d={bar(bx, len(x.in), true)} className="cash-in cash-est" />}
                    {x.out > 0 && <path d={bar(bx, len(-x.out), false)} className={`cash-out ${sure ? '' : 'cash-est'}`} />}
                    {x.in > 0 && x.out > 0 && <line x1={bx - 3} x2={bx + bw + 3} y1={Y(x.net)} y2={Y(x.net)} className="cash-net" />}
                  </>
                )}
                {/* Los hitos (revisión, última cuota) también se marcan sobre el mes. */}
                {!hide && x.items.some((q) => q.kind === 'review' || q.kind === 'end') && <circle cx={cx} cy={6} r="3" className="cash-mark" />}
                <text x={cx} y={H - 7} textAnchor="middle" className={`plan-axis ${i === sel ? 'plan-axis-on' : ''}`}>
                  {SHORT[Number(x.month.slice(5)) - 1].slice(0, band < 22 ? 1 : 3)}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

function Upcoming({ data, positions, loans, privacy, today }) {
  const u = useMemo(() => upcomingCash({ data, positions, loans, today }), [data, positions, loans, today]);
  const [sel, setSel] = useState(0);
  const hide = privacy === 'hidden';
  // En porcentaje, todo sobre lo que más pesa en el año (las cuotas o los cobros).
  const base = Math.max(u.in, u.out);
  const value = (v, sign = false) => {
    const pre = v < -0.004 ? '−' : sign && v > 0.004 ? '+' : '';
    if (hide) return HIDDEN;
    return `${pre}${privacy === 'percent' ? pct1(base ? Math.abs(v) / base : 0) : money(Math.abs(v), privacy)}`;
  };
  const axis = (v) => (privacy === 'percent' ? pct1(base ? v / base : 0) : `${v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('es-ES', { maximumFractionDigits: 1, useGrouping: 'always' })} €`);
  const head = (
    <PlanHead icon="calendar" title="Lo que viene">
      Lo que entra y lo que sale en los próximos 12 meses, con lo que ya está apuntado en la app.
    </PlanHead>
  );

  if (!u.months.length) {
    return (
      <section className="card plan-card">
        {head}
        <div className="plan-empty">
          <p>
            <strong>No hay nada previsto.</strong>
          </p>
          <p>
            Aquí saldrán las cuotas de tus préstamos y, cuando apuntes dividendos o alquileres, lo que cabe esperar el año que viene.
          </p>
        </div>
      </section>
    );
  }
  const i = Math.min(sel, u.months.length - 1);
  const month = u.months[i];
  const variable = u.months.some((x) => x.items.some((q) => q.kind === 'cuota' && q.estimated));
  const describe = (x) => `${monthName(x.month)}: entran ${value(x.in)}, salen ${value(x.out)}, neto ${value(x.net)}`;

  return (
    <section className="card plan-card">
      {head}
      <div className="plan-cols plan-cols-wide">
        <div className="plan-main">
          <div className="plan-scen">
            <div>
              <span className="plan-scen-name">
                <i className="swatch cash-in" aria-hidden="true" /> Entra
              </span>
              <strong>{u.in > 0 ? value(u.in) : '—'}</strong>
              <small>{u.in > 0 ? 'estimado' : 'sin cobros apuntados'}</small>
            </div>
            <div>
              <span className="plan-scen-name">
                <i className="swatch cash-out" aria-hidden="true" /> Sale
              </span>
              <strong>{u.out > 0 ? value(u.out) : '—'}</strong>
              <small>{u.out > 0 ? 'cuotas de préstamos' : 'sin cuotas'}</small>
            </div>
            <div>
              <span className="plan-scen-name">
                <i className="key cash-net-key" aria-hidden="true" /> Neto
              </span>
              <strong>{value(u.net, true)}</strong>
              <small>en 12 meses</small>
            </div>
          </div>
          <CashChart months={u.months} sel={i} onSel={setSel} axis={axis} unit={privacy === 'percent' && base ? base : 1} hide={hide} describe={describe} label="Entradas y salidas de los próximos 12 meses" />
          {!hide && (
            <p className="plan-foot">
              {u.in > 0 || variable ? 'En tono apagado, lo estimado. ' : ''}
              {u.in > 0 && 'Los cobros repiten los de los últimos 12 meses con lo que tienes hoy: nadie los garantiza. '}
              {u.milestones.length > 0 && 'El punto azul marca una revisión o una última cuota. '}
              {privacy === 'percent' && `100% es ${u.out >= u.in ? 'todo lo que sale' : 'todo lo que entra'} en el año.`}
            </p>
          )}
        </div>
        <div className="plan-side plan-box" aria-live="polite">
          <div className="cash-month">
            <button className="btn-icon sm" aria-label="Mes anterior" disabled={i === 0} onClick={() => setSel(i - 1)}>
              <Icon name="back" size={17} />
            </button>
            <span>{monthName(month.month)}</span>
            <button className="btn-icon sm cash-next" aria-label="Mes siguiente" disabled={i === u.months.length - 1} onClick={() => setSel(i + 1)}>
              <Icon name="back" size={17} />
            </button>
          </div>
          {month.items.length === 0 && <p className="plan-note">Nada previsto este mes.</p>}
          {month.items.map((x, k) => (
            <div key={k} className={`cash-line cash-${x.kind}`}>
              <span className="cash-day">{Number(x.date.slice(8))}</span>
              <span className="cash-what">
                {x.kind === 'review' ? `Revisión de ${x.name}` : x.kind === 'end' ? `Última cuota de ${x.name}` : x.name}
                <small>
                  {x.kind === 'review'
                    ? hide
                      ? 'cambia el tipo de interés'
                      : `tipo al ${fmtPct(x.tin, false)} con el euríbor de ahora`
                    : x.kind === 'end'
                      ? 'desde aquí, sin esa cuota'
                      : x.kind === 'cuota'
                        ? x.estimated
                          ? 'cuota estimada'
                          : 'cuota'
                        : x.type === 'realestate'
                          ? 'alquiler estimado'
                          : 'dividendo estimado'}
                </small>
              </span>
              {x.amount != null && <strong className={x.amount > 0 && !hide ? 'up' : ''}>{value(x.amount, true)}</strong>}
            </div>
          ))}
          {month.items.some((x) => x.amount != null) && (
            <div className="cash-line cash-total">
              <span className="cash-what">Neto del mes</span>
              <strong>{value(month.net, true)}</strong>
            </div>
          )}
          {u.milestones.length > 0 && (
            <div className="cash-miles">
              <div className="plan-sub">Fechas que marcar</div>
              {u.milestones.map((x) => (
                <p key={`${x.kind}${x.date}${x.id}`}>
                  <strong>{fmtDate(x.date)}</strong>{' '}
                  {x.kind === 'end' ? (
                    <>última cuota de {x.name}.</>
                  ) : hide || x.before == null || privacy !== 'normal' ? (
                    <>revisión de {x.name}{!hide && x.before > 0 && Math.abs(x.after / x.before - 1) >= 0.005 && `: la cuota ${x.after > x.before ? 'subiría' : 'bajaría'} un ${pct1(Math.abs(x.after / x.before - 1))}`}.</>
                  ) : (
                    <>
                      revisión de {x.name}: la cuota pasaría de {money(x.before, privacy)} a {money(x.after, privacy)}.
                    </>
                  )}
                </p>
              ))}
            </div>
          )}
        </div>
      </div>
      {!hide && (
        <details className="plan-more">
          <summary>
            <Icon name="chevron" size={14} /> Ver los 12 meses en una tabla
          </summary>
          <div className="table-scroll">
            <table className="schedule plan-table">
              <thead>
                <tr>
                  <th>Mes</th>
                  <th>Entra</th>
                  <th>Sale</th>
                  <th>Neto</th>
                </tr>
              </thead>
              <tbody>
                {u.months.map((x) => (
                  <tr key={x.month}>
                    <td>{fmtMonthYear(x.month)}</td>
                    <td>{x.in > 0 ? value(x.in) : '—'}</td>
                    <td>{x.out > 0 ? value(x.out) : '—'}</td>
                    <td>{value(x.net, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {u.missing.length > 0 && (
        <p className="plan-warn">
          <Icon name="alert" size={14} /> Sin el cambio de divisa de {list(u.missing)}: sus cobros no salen aquí.
        </p>
      )}
    </section>
  );
}

export default function Plan({ onOpenAsset, onOpenSettings }) {
  const { data, positions, privacy } = useBoveda();
  const form = usePlan();
  const today = todayStr();
  const loans = useMemo(() => {
    const ctx = { euribor: euriborMap(data.euriborCache) };
    return (data.debts || []).map((debt) => ({ debt, st: loanState(debt, data.debtEvents, null, ctx, today) }));
  }, [data, today]);
  return (
    <div className="plan">
      <PageHead title="Plan" />
      <NextMoney
        form={form}
        positions={positions}
        privacy={privacy}
        targets={data.settings.targets}
        onOpenAsset={onOpenAsset}
        onOpenSettings={onOpenSettings}
      />
      <Future form={form} positions={positions} loans={loans} privacy={privacy} today={today} />
      <Upcoming data={data} positions={positions} loans={loans} privacy={privacy} today={today} />
    </div>
  );
}
