import { useMemo, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { addDays, AEAT_720, AEAT_721, daysBetween, fmtAgo, fmtDate, foreignReport, todayStr } from '../lib/dates.js';
import { fmtPct, fmtQty, money, moneySigned } from '../lib/format.js';
import { paymentBeforeReview } from '../lib/loan.js';
import { pendingSplits } from '../lib/ledger.js';
import Icon from './Icon.jsx';

const BACKUP_EVERY_DAYS = 30;
const VALUATION_EVERY_DAYS = 180;
const REVIEW_WARN_DAYS = 45;

const BLOCK_NAMES = {
  accounts: 'cuentas',
  securities: 'acciones o fondos',
  realestate: 'inmuebles',
};
const joinO = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} o ${l[l.length - 1]}` : l[0]);

// Recordatorio de los modelos 720 y 721. En condicional: la app no sabe dónde está
// guardado cada activo ni sustituye a mirar las reglas.
function foreignNotice(data, series, today) {
  const row = series?.find((r) => r.date === `${Number(today.slice(0, 4)) - 1}-12-31`);
  // Los inmuebles se miran por lo que costaron o por lo que valen, lo que sea más: para
  // este modelo suele contar el valor de adquisición, y aquí solo se decide si recordarlo.
  const f = foreignReport(today, data.settings.abroad, row && { ...row, realestate: Math.max(row.realestate, row.c_realestate || 0) });
  if (!f) return null;
  const what = [
    f.m720.length && `más de 50.000 € en ${joinO(f.m720.map((k) => BLOCK_NAMES[k]))} fuera de España (modelo 720)`,
    f.m721 && 'más de 50.000 € en criptomonedas en una plataforma extranjera (modelo 721)',
  ].filter(Boolean);
  return {
    key: `extranjero:${f.year}`,
    normalOnly: true, // que salga ya dice que se pasa de 50.000 €
    kind: 'info',
    icon: 'report',
    title: `¿Tenías algo fuera de España a final de ${f.year}?`,
    text:
      `Si el 31 de diciembre tenías ${joinO(what)}, puede que haya que informar a Hacienda, con plazo hasta el 31 de marzo. ` +
      'Solo es informar, no se paga. Si ya lo presentaste otro año, solo se repite en algunos casos.',
    links: [
      f.m720.length && { label: 'Reglas del 720', href: AEAT_720 },
      f.m721 && { label: 'Reglas del 721', href: AEAT_721 },
    ].filter(Boolean),
    answer: !f.asked,
    snoozeDays: 14,
    dismissUntil: `${f.year + 1}-04-01`,
  };
}

// Avisos con fecha: cada uno se puede posponer ("Más tarde") y vuelve solo.
export function useNotices(positions, debtStates) {
  const { data, series, copyState } = useBoveda();
  return useMemo(() => {
    if (!data) return [];
    const today = todayStr();
    const snoozed = data.settings.snoozed || {};
    const out = [];
    const live = (key) => !snoozed[key] || snoozed[key] <= today;

    const hasData = data.assets.length > 0 || data.debts.length > 0;
    const copy = data.settings.autoCopy;
    const last = [data.settings.lastBackupAt, copy?.at].filter(Boolean).sort().pop();
    // La copia automática lleva unos días sin poder guardarse y hay cambios.
    if (copy?.pending && ['paused', 'lost', 'error'].includes(copyState) && live('carpeta') && daysBetween(copy.at || '2000-01-01', today) >= 3) {
      out.push({
        key: 'carpeta',
        kind: 'warn',
        icon: 'folder',
        title: 'La copia automática está en pausa',
        text:
          copyState === 'paused'
            ? 'El navegador pide permiso otra vez para guardar en tu carpeta. Si eliges "Permitir en cada visita", no volverá a preguntar.'
            : 'No se encuentra la carpeta o no se puede escribir en ella. Puedes elegir otra en Ajustes.',
        action: 'copy',
        actionLabel: copyState === 'paused' ? 'Reanudar' : 'Volver a probar',
        snoozeDays: 7,
      });
    } else if (hasData && live('backup') && (!last || daysBetween(last, today) >= BACKUP_EVERY_DAYS)) {
      out.push({
        key: 'backup',
        kind: 'warn',
        icon: 'shield',
        title: last ? `Última copia de seguridad ${fmtAgo(last, today)}` : 'Aún no has hecho ninguna copia de seguridad',
        text: 'Tus datos solo existen en este dispositivo. Si lo pierdes sin una copia, no hay forma de recuperarlos.',
        action: 'backup',
        actionLabel: 'Hacer copia',
        snoozeDays: 7,
      });
    }

    for (const { debt, st } of debtStates) {
      const r = st.nextReview;
      if (debt.rate.type !== 'variable' || !r) continue;
      const days = daysBetween(today, r.date);
      const key = `review:${debt.id}:${r.date}`;
      if (days < 0 || days > REVIEW_WARN_DAYS || !live(key)) continue;
      const before = paymentBeforeReview(st);
      const diff = before != null ? r.payment - before : null;
      out.push({
        key,
        kind: diff != null && diff > 0 ? 'warn' : 'info',
        icon: 'calendar',
        title: `${debt.name}: revisión el ${fmtDate(r.date)}`,
        text:
          `Con el euríbor de hoy, el tipo pasaría al ${fmtPct(r.tin, false)} y la cuota a ` +
          `${money(r.payment, 'normal')}/mes` +
          (diff != null && Math.abs(diff) >= 0.5 ? ` (${moneySigned(diff, 'normal')} al mes).` : '.'),
        privateText: true,
        action: `debt:${debt.id}`,
        actionLabel: 'Ver simulador',
        snoozeUntil: r.date,
      });
    }

    for (const s of pendingSplits(data)) {
      const key = `split:${s.asset.id}:${s.date}`;
      if (!live(key)) continue;
      const name = s.asset.symbol || s.asset.name;
      const ratio = `${fmtQty(s.to)} por ${fmtQty(s.from)}`;
      out.push({
        key,
        kind: 'info',
        icon: 'info',
        title: `${name}: desdoblamiento de ${ratio} el ${fmtDate(s.date)}`,
        text:
          (s.to > s.from
            ? `La empresa dividió cada ${s.from === 1 ? 'acción' : `${fmtQty(s.from)} acciones`} en ${fmtQty(s.to)}: tienes más acciones y cada una vale menos, con el mismo dinero en total.`
            : `La empresa juntó cada ${fmtQty(s.from)} acciones en ${s.to === 1 ? 'una' : fmtQty(s.to)}: tienes menos acciones y cada una vale más, con el mismo dinero en total.`) +
          ' Apúntalo para que tu cantidad y tu precio medio cuadren. No paga impuestos.',
        action: `split:${s.asset.id}:${s.date}:${s.from}:${s.to}`,
        actionLabel: 'Apuntarlo',
        snoozeDays: 30,
      });
    }

    for (const p of positions) {
      if (p.asset.type !== 'realestate' || p.qty <= 0) continue;
      const key = `valuation:${p.asset.id}`;
      if (!live(key)) continue;
      const firstBuy = data.transactions
        .filter((t) => t.assetId === p.asset.id && t.kind === 'buy')
        .reduce((m, t) => (!m || t.date < m ? t.date : m), null);
      const ref = p.lastValuation?.date || firstBuy;
      if (!ref || daysBetween(ref, today) < VALUATION_EVERY_DAYS) continue;
      out.push({
        key,
        kind: 'info',
        icon: 'home',
        title: `${p.asset.name}: valoración ${p.lastValuation ? fmtAgo(p.lastValuation.date, today) : 'sin actualizar'}`,
        text: 'El precio de la vivienda cambia: actualízalo para que tu patrimonio no se quede viejo.',
        action: `asset:${p.asset.id}`,
        actionLabel: 'Actualizar',
        snoozeDays: 30,
      });
    }

    const foreign = foreignNotice(data, series, today);
    if (foreign && live(foreign.key)) out.push(foreign);
    return out;
  }, [data, series, copyState, positions, debtStates]);
}

const VISIBLE = 2;

export default function Notices({ notices: all, onAction }) {
  const { mutate, privacy, copyNow, notify } = useBoveda();
  const [open, setOpen] = useState(false);
  const notices = all.filter((n) => !n.normalOnly || privacy === 'normal');
  if (!notices.length) return null;
  const shown = open ? notices : notices.slice(0, VISIBLE);
  const hidden = notices.length - shown.length;

  // Lo que se resuelve aquí mismo; el resto lo lleva el panel.
  async function act(n) {
    if (n.action !== 'copy') return onAction(n.action);
    const r = await copyNow({ ask: true });
    if (r.ok) notify('Copia guardada en tu carpeta', { kind: 'ok' });
  }

  function notMyCase() {
    mutate((d) => {
      d.settings.abroad = { accounts: false, securities: false, realestate: false, crypto: false };
      return d;
    });
    notify('No volverá a salir. Puedes cambiarlo en Ajustes.', { kind: 'ok' });
  }

  function snooze(n, to) {
    const until = to || (n.snoozeUntil ? addDays(n.snoozeUntil, 1) : addDays(todayStr(), n.snoozeDays || 7));
    mutate((d) => {
      d.settings.snoozed = { ...(d.settings.snoozed || {}), [n.key]: until };
      // limpieza: fuera aplazamientos ya vencidos
      for (const [k, v] of Object.entries(d.settings.snoozed)) if (v <= todayStr()) delete d.settings.snoozed[k];
      return d;
    });
  }

  return (
    <div className="notices">
      {shown.map((n) => (
        <div key={n.key} className={`notice notice-${n.kind}`}>
          <span className="notice-icon">
            <Icon name={n.icon} size={18} />
          </span>
          <div className="notice-body">
            <div className="notice-title">{n.title}</div>
            <div className="notice-text">
              {n.privateText && privacy !== 'normal' ? 'Toca "Ver simulador" para ver los detalles.' : n.text}
            </div>
            <div className="notice-actions">
              {n.action && (
                <button className="btn-text" onClick={() => act(n)}>
                  {n.actionLabel}
                </button>
              )}
              {n.links?.map((l) => (
                <a key={l.href} className="btn-text" href={l.href} target="_blank" rel="noopener noreferrer">
                  {l.label}
                </a>
              ))}
              {n.answer && (
                <button className="btn-text" onClick={notMyCase}>
                  No es mi caso
                </button>
              )}
              <button className="btn-text muted-btn" onClick={() => snooze(n)}>
                Más tarde
              </button>
              {n.dismissUntil && (
                <button className="btn-text muted-btn" onClick={() => snooze(n, n.dismissUntil)}>
                  Descartar
                </button>
              )}
            </div>
          </div>
        </div>
      ))}
      {hidden > 0 && (
        <button className="notices-more" onClick={() => setOpen(true)}>
          {hidden === 1 ? 'Ver 1 aviso más' : `Ver ${hidden} avisos más`}
        </button>
      )}
    </div>
  );
}
