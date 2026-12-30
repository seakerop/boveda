import { useMemo, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { euriborMap, loanState, paymentBeforeReview, simulateExtra, todayStr } from '../lib/loan.js';
import { fmtEur, fmtPct, money, moneySigned, parseNum } from '../lib/format.js';
import { fmtDate, fmtMonthYear } from '../lib/dates.js';
import Icon from './Icon.jsx';
import Modal from './Modal.jsx';
import NumberInput from './NumberInput.jsx';
import PageHead from './PageHead.jsx';

const fmtMonths = (m) => {
  if (m <= 0) return '0 meses';
  const y = Math.floor(m / 12);
  const r = m % 12;
  if (!y) return `${r} ${r === 1 ? 'mes' : 'meses'}`;
  const years = `${y} ${y === 1 ? 'año' : 'años'}`;
  return r ? `${years} y ${r} ${r === 1 ? 'mes' : 'meses'}` : years;
};

function RegisterModal({ debt, onClose }) {
  const { data, mutate, notify, privacy } = useBoveda();
  const [date, setDate] = useState(todayStr());
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('plazo');
  const [err, setErr] = useState('');
  function save() {
    const n = parseNum(amount, { money: true });
    if (!(n > 0)) return setErr('Importe no válido.');
    if (!date || date > todayStr()) return setErr('Fecha no válida.');
    if (date < debt.startDate) return setErr(`La fecha es anterior al alta del préstamo (${fmtDate(debt.startDate)}).`);
    const pending = loanState(debt, data.debtEvents, null, { euribor: euriborMap(data.euriborCache) }, date).balance;
    if (n > pending + 0.01) {
      return setErr(privacy === 'normal' ? `En esa fecha solo quedaban ${fmtEur(pending)} por pagar.` : 'Es más de lo que quedaba por pagar en esa fecha.');
    }
    mutate((d) => {
      d.debtEvents.push({ id: crypto.randomUUID(), debtId: debt.id, date, amount: n, mode });
      return d;
    });
    notify('Amortización registrada', { kind: 'ok' });
    onClose();
  }
  return (
    <Modal title="Registrar amortización" onClose={onClose}>
      <div className="form-block">
        <label>
          Fecha
          <input type="date" value={date} min={debt.startDate} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Importe (€)
          <NumberInput value={amount} onChange={setAmount} autoFocus placeholder="5.000" />
        </label>
        <div className="field-group">
          <span className="field-label">Qué elegiste en el banco</span>
          <div className="seg-group seg-full">
            <button className={mode === 'plazo' ? 'seg seg-on' : 'seg'} aria-pressed={mode === 'plazo'} onClick={() => setMode('plazo')}>
              Reducir plazo
            </button>
            <button className={mode === 'cuota' ? 'seg seg-on' : 'seg'} aria-pressed={mode === 'cuota'} onClick={() => setMode('cuota')}>
              Reducir cuota
            </button>
          </div>
        </div>
        {err && <div className="form-err" role="alert">{err}</div>}
        <button className="btn btn-primary" onClick={save}>Guardar</button>
      </div>
    </Modal>
  );
}

function ScenarioCard({ title, sc, best, privacy }) {
  return (
    <div className={`sim-card ${best ? 'sim-best' : ''}`}>
      <div className="sim-title">
        {title} {best && <span className="sim-badge">mayor ahorro</span>}
      </div>
      <div className="sim-line">
        <span>Cuota</span>
        <strong>{sc.payment != null ? `${money(sc.payment, privacy)}/mes` : '—'}</strong>
      </div>
      <div className="sim-line">
        <span>Te quitas</span>
        <strong>{fmtMonths(sc.monthsSaved)}</strong>
      </div>
      <div className="sim-line">
        <span>Pagarás en intereses</span>
        <strong>{money(sc.interestToPay, privacy)}</strong>
      </div>
      <div className="sim-line">
        <span>Ahorras</span>
        <strong className="up">{money(sc.interestSaved, privacy)}</strong>
      </div>
      <div className="sim-line">
        <span>Terminas en</span>
        <strong>{fmtMonthYear(sc.endDate)}</strong>
      </div>
    </div>
  );
}

// De qué se compone el préstamo: lo devuelto, lo que falta y los intereses que quedan.
function LoanBar({ debt, st, privacy }) {
  const parts = [
    { key: 'paid', label: 'Pagado desde el alta', v: Math.max(0, debt.principal - st.balance) },
    { key: 'left', label: 'Capital pendiente', v: st.balance },
    { key: 'interest', label: 'Intereses por pagar', v: st.interestRemaining },
  ];
  const total = parts.reduce((s, p) => s + p.v, 0);
  const pct = (v) => (total > 0 ? (v / total) * 100 : 0);
  const hide = privacy === 'hidden';
  return (
    <>
      <div className="loan-bar" aria-hidden="true">
        {!hide && parts.map((p) => p.v > 0 && <span key={p.key} className={`loan-${p.key}`} style={{ width: `${pct(p.v)}%` }} />)}
      </div>
      <ul className="loan-legend">
        {parts.map((p) => (
          <li key={p.key}>
            <span>
              <i className={`loan-${p.key}`} aria-hidden="true" /> {p.label}
            </span>
            <strong>{privacy === 'percent' ? fmtPct(Math.round(pct(p.v) * 10) / 10, false) : money(p.v, privacy)}</strong>
          </li>
        ))}
      </ul>
    </>
  );
}

// Sin el símbolo del euro, que en una tabla estrecha no cabe en cada celda.
const cell = (v) => fmtEur(v).replace(/\s?€/, '');
const count = (k) => `${k} ${k === 1 ? 'cuota' : 'cuotas'}`;
const paidRows = (rows) => rows.filter((r) => r.kind === 'cuota').length;

function byYear(rows) {
  const years = [];
  for (const r of rows) {
    const y = r.date.slice(0, 4);
    if (years.at(-1)?.year !== y) years.push({ year: y, rows: [] });
    years.at(-1).rows.push(r);
  }
  return years;
}

function ScheduleYear({ year, rows, open }) {
  const cuotas = rows.filter((r) => r.kind === 'cuota');
  const interest = cuotas.reduce((s, r) => s + r.interest, 0);
  return (
    <details className="sch-year" open={open}>
      <summary>
        <Icon name="chevron" size={14} />
        <strong>{year}</strong>
        <span className="sch-sum">
          <span>{count(cuotas.length)}</span>
          <span>intereses {fmtEur(interest)}</span>
        </span>
      </summary>
      <table className="schedule sch-table">
        <thead>
          <tr><th>Día</th><th>Cuota</th><th>Interés</th><th>Capital</th><th>Queda</th></tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const day = fmtDate(r.date).replace(/ \d{4}$/, '');
            if (r.kind === 'cuota') {
              return (
                <tr key={i}>
                  <td>{day}</td>
                  <td>{cell(r.payment)}</td>
                  <td>{cell(r.interest)}</td>
                  <td>{cell(r.principal + r.extra)}</td>
                  <td>{cell(r.balance)}</td>
                </tr>
              );
            }
            return (
              <tr key={i} className={r.kind === 'extra' ? 'schedule-extra' : 'schedule-review'}>
                <td>{day}</td>
                <td colSpan={3}>
                  {r.kind === 'extra'
                    ? `Amortizas ${fmtEur(r.extra)}`
                    : `Revisión al ${fmtPct(r.tin, false)}: ${fmtEur(r.payment)}/mes`}
                </td>
                <td>{cell(r.balance)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </details>
  );
}

// Cuadro de amortización: desde la próxima cuota y por años. Lo ya pagado, plegado.
function Schedule({ rows, show }) {
  const today = todayStr();
  const past = rows.filter((r) => r.date <= today);
  const next = rows.filter((r) => r.date > today);
  const years = byYear(next);
  return (
    <section className="card">
      <details>
        <summary className="sch-head">
          <h2 className="card-title">
            Cuadro de amortización
            <Icon name="chevron" size={15} className="summary-chev" />
          </h2>
          <span className="summary-note">
            Quedan {count(paidRows(next))}
            {paidRows(past) > 0 && ` · ${paidRows(past)} ${paidRows(past) === 1 ? 'pagada' : 'pagadas'}`}
          </span>
        </summary>
        {show ? (
          <div className="sch">
            {past.length > 0 && (
              <details className="sch-past">
                <summary>
                  <Icon name="chevron" size={14} /> Ver lo ya pagado
                </summary>
                {byYear(past).map((y) => (
                  <ScheduleYear key={y.year} {...y} />
                ))}
              </details>
            )}
            {years.map((y, i) => (
              <ScheduleYear key={y.year} {...y} open={i === 0} />
            ))}
            <p className="chart-note">Importes en euros. Los de 1.000 o más van sin céntimos.</p>
          </div>
        ) : (
          <p className="chart-note">Muestra las cifras para ver las cuotas.</p>
        )}
      </details>
    </section>
  );
}

export default function DebtDetail({ debtId, onBack }) {
  const { data, privacy, mutate, notify } = useBoveda();
  const [amount, setAmount] = useState('');
  const [recurring, setRecurring] = useState(false);
  const [modal, setModal] = useState(false);

  const debt = data.debts.find((d) => d.id === debtId);
  const ctx = useMemo(() => ({ euribor: euriborMap(data.euriborCache) }), [data]);
  const events = useMemo(
    () => (data.debtEvents || []).filter((e) => e.debtId === debtId).sort((a, b) => (a.date < b.date ? 1 : -1)),
    [data, debtId]
  );
  const st = useMemo(() => (debt ? loanState(debt, data.debtEvents, null, ctx) : null), [data, debt, ctx]);

  // Ahorro real acumulado: cuadro actual vs cuadro sin amortizaciones.
  const realSavings = useMemo(() => {
    if (!debt || !events.length) return null;
    const sin = loanState(debt, [], null, ctx);
    return {
      interest: sin.totalInterest - st.totalInterest,
      months: sin.rows.filter((r) => r.kind === 'cuota').length - st.rows.filter((r) => r.kind === 'cuota').length,
    };
  }, [debt, events, st, ctx]);

  const nAmount = parseNum(amount, { money: true });
  const sim = useMemo(
    () => (debt && nAmount > 0 ? simulateExtra(debt, data.debtEvents, { amount: nAmount, recurring }, ctx) : null),
    [debt, data, nAmount, recurring, ctx]
  );
  const bestKey = sim ? (sim.plazo.interestSaved >= sim.cuota.interestSaved ? 'plazo' : 'cuota') : null;

  if (!debt || !st) return null;
  const linked = debt.linkedAssetId ? data.assets.find((a) => a.id === debt.linkedAssetId) : null;
  const before = st.nextReview ? paymentBeforeReview(st) : null;
  const reviewDiff = before != null ? st.nextReview.payment - before : null;

  function delEvent(ev) {
    mutate((d) => {
      d.debtEvents = d.debtEvents.filter((e) => e.id !== ev.id);
      return d;
    });
    notify('Amortización borrada', {
      undo: () =>
        mutate((d) => {
          if (!d.debtEvents.some((e) => e.id === ev.id)) d.debtEvents.push(ev);
          return d;
        }),
    });
  }
  function delDebt() {
    if (!window.confirm(`¿Eliminar ${debt.name} y su historial?`)) return;
    const removedEvents = data.debtEvents.filter((e) => e.debtId === debtId);
    mutate((d) => {
      d.debts = d.debts.filter((x) => x.id !== debtId);
      d.debtEvents = d.debtEvents.filter((e) => e.debtId !== debtId);
      return d;
    });
    notify(`Eliminado: ${debt.name}`, {
      undo: () =>
        mutate((d) => {
          if (d.debts.some((x) => x.id === debtId)) return d;
          d.debts.push(debt);
          d.debtEvents.push(...removedEvents);
          return d;
        }),
    });
    onBack();
  }

  return (
    <div className="detail">
      <PageHead
        title={debt.name}
        sub={[debt.rate.type === 'variable' ? `Euríbor + ${fmtPct(debt.rate.spread, false)}` : 'Tipo fijo', linked?.name].filter(Boolean).join(' · ')}
        onBack={onBack}
        avatar={
          <span className="avatar avatar-debt avatar-lg" aria-hidden="true">
            <Icon name="bank" size={19} />
          </span>
        }
      />
      <div className="detail-cols debt-cols">
        <section className="card">
          <div className="stat-hero">
            <div className="stat-label">Capital pendiente</div>
            <div className="stat-hero-value">−{money(st.balance, privacy)}</div>
          </div>
          <div className="stats-grid">
            <div className="stat">
              <div className="stat-label">Cuota</div>
              <div className="stat-value">{st.currentPayment != null ? `${money(st.currentPayment, privacy)}/mes` : '—'}</div>
              <div className="stat-sub">El día {debt.paymentDay} de cada mes</div>
            </div>
            <div className="stat">
              <div className="stat-label">Te queda</div>
              <div className="stat-value">{fmtMonths(st.remainingMonths)}</div>
              <div className="stat-sub">Fin en {fmtMonthYear(st.endDate)}</div>
            </div>
            <div className="stat">
              <div className="stat-label">{debt.rate.type === 'variable' ? 'Tipo actual' : 'TIN'}</div>
              <div className="stat-value">{fmtPct(debt.rate.type === 'variable' ? st.currentTin : debt.rate.tin, false)}</div>
              {debt.rate.type === 'variable' && <div className="stat-sub">Se revisa cada {debt.rate.reviewMonths} meses</div>}
            </div>
            {st.nextPaymentDate && (
              <div className="stat">
                <div className="stat-label">Próxima cuota</div>
                <div className="stat-value">{fmtDate(st.nextPaymentDate)}</div>
              </div>
            )}
          </div>
          <LoanBar debt={debt} st={st} privacy={privacy} />
          {debt.rate.type === 'variable' && st.nextReview && (
            <div className="op-total" style={{ marginTop: 12 }}>
              Próxima revisión el <strong>{fmtDate(st.nextReview.date)}</strong>: con el euríbor de hoy el tipo pasaría
              al <strong>{fmtPct(st.nextReview.tin, false)}</strong> y la cuota a{' '}
              <strong>{money(st.nextReview.payment, privacy)}/mes</strong>
              {reviewDiff != null && Math.abs(reviewDiff) >= 0.5 && privacy === 'normal' && (
                <span className={reviewDiff > 0 ? 'down' : 'up'}> ({moneySigned(reviewDiff, privacy)} al mes)</span>
              )}
              .
            </div>
          )}
        </section>

        <div className="detail-side">
          <section className="card sim-section">
            <h2 className="card-title">Simulador de amortización anticipada</h2>
            <div className="sim-inputs">
              <NumberInput
                placeholder="¿Cuánto quieres amortizar?"
                value={amount}
                onChange={setAmount}
                suffix="€"
                aria-label="Importe a amortizar"
              />
              <div className="seg-group seg-full">
                <button className={!recurring ? 'seg seg-on' : 'seg'} aria-pressed={!recurring} onClick={() => setRecurring(false)}>Aportación única</button>
                <button className={recurring ? 'seg seg-on' : 'seg'} aria-pressed={recurring} onClick={() => setRecurring(true)}>Todos los meses</button>
              </div>
            </div>
            {sim ? (
              <>
                <div className="sim-grid">
                  <ScenarioCard title="Reducir cuota" sc={sim.cuota} best={bestKey === 'cuota'} privacy={privacy} />
                  <ScenarioCard title="Reducir plazo" sc={sim.plazo} best={bestKey === 'plazo'} privacy={privacy} />
                </div>
                <div className="sim-note">
                  {recurring ? (
                    <>Aportando <strong>{money(nAmount, privacy)}</strong> extra cada mes desde ahora.</>
                  ) : (
                    <>Aportación única de <strong>{money(nAmount, privacy)}</strong> hoy.</>
                  )}{' '}
                  Para comparar: sin tocar nada pagarías{' '}
                  <strong>{money(st.interestRemaining, privacy)}</strong> de intereses y acabarías en{' '}
                  <strong>{fmtMonthYear(st.endDate)}</strong>.
                </div>
              </>
            ) : (
              <div className="muted">Escribe un importe y compara qué te conviene más.</div>
            )}
          </section>

          <div className="detail-actions">
            <button className="btn btn-primary" onClick={() => setModal(true)}>
              <Icon name="plus" size={18} /> Registrar amortización real
            </button>
          </div>

          {events.length > 0 && (
            <section className="card">
              <h2 className="card-title">Amortizaciones hechas</h2>
              {realSavings && (
                <div className="op-total" style={{ marginBottom: 10 }}>
                  Con estas aportaciones ya has ahorrado{' '}
                  <strong className="up">{money(realSavings.interest, privacy)}</strong> en intereses
                  {realSavings.months > 0 && <> y te has quitado <strong>{fmtMonths(realSavings.months)}</strong></>}.
                </div>
              )}
              {events.map((e) => (
                <div key={e.id} className="tx-row">
                  <span className="tx-date">{fmtDate(e.date)}</span>
                  <span className="tx-main">
                    <span className="tx-desc">{e.mode === 'plazo' ? 'Reducir plazo' : 'Reducir cuota'}</span>
                  </span>
                  <span className="tx-amount">{money(e.amount, privacy)}</span>
                  <span className="tx-actions">
                    <button className="btn-icon sm danger" aria-label="Borrar amortización" onClick={() => delEvent(e)}>
                      <Icon name="trash" size={16} />
                    </button>
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>

        <div className="detail-rest">
          <Schedule rows={st.rows} show={privacy === 'normal'} />

          <button className="btn btn-danger btn-block" onClick={delDebt}>
            <Icon name="trash" size={18} /> Eliminar préstamo
          </button>
        </div>
      </div>

      {modal && <RegisterModal debt={debt} onClose={() => setModal(false)} />}
    </div>
  );
}
