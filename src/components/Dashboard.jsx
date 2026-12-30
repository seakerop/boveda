import { useEffect, useMemo, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { assetDailyEurPairs, portfolioSummary, SEGMENTS, seriesGaps, weeklyCandles, weeklyLine } from '../lib/portfolio.js';
import { periodRows, readPanelPrefs, rowAt, SORTS, sortPositions, writePanelPrefs } from '../lib/panel.js';
import { euriborMap, loanState } from '../lib/loan.js';
import { fmtEur, fmtPct, money, moneySigned } from '../lib/format.js';
import { addDays, fmtAgo, fmtDate, fmtMonthYear, todayStr } from '../lib/dates.js';
import CandleChart, { LINE, RangePicker, rangeCutoff, RANGES } from './ChartArea.jsx';
import Donut from './Donut.jsx';
import Sparkline from './Sparkline.jsx';
import Notices, { useNotices } from './Notices.jsx';
import Icon, { AssetAvatar } from './Icon.jsx';
import { TYPES } from './AddAsset.jsx';
import useMedia from './useMedia.js';
import { errorText, planSaveTx } from '../lib/ops.js';

const SEG_COLOR = Object.fromEntries(SEGMENTS.map((s) => [s.key, s.color]));
const LINE_KEY = { total: 'line', crypto: 'c_crypto', stock: 'c_stock', realestate: 'c_realestate' };
const VALUE_KEY = { total: 'net', crypto: 'crypto', stock: 'stock', realestate: 'realestate', cash: 'cash' };
const TABS = [{ key: 'total', label: 'Total' }, ...SEGMENTS];
const isMarket = (p) => p.asset.type === 'crypto' || p.asset.type === 'stock';

// Verde o rojo solo si se gana o se pierde; un cero no lleva color.
const tone = (v) => (v == null || Math.abs(v) < 0.005 ? '' : v > 0 ? 'up' : 'down');

function useNow(ms = 30000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function agoLabel(ts, now) {
  if (!ts) return null;
  const m = Math.floor((now - ts) / 60000);
  if (m < 1) return 'ahora mismo';
  if (m < 60) return `hace ${m} min`;
  return `hace ${Math.floor(m / 60)} h`;
}

function subtitle(p) {
  const a = p.asset;
  if (a.type === 'realestate') {
    return p.lastValuation ? `Valorado ${fmtAgo(p.lastValuation.date)}` : 'A precio de compra';
  }
  if (a.type === 'cash') return `Cuenta en ${a.currency || 'EUR'}`;
  return a.name;
}

const Skel = ({ w, h }) => <span className="skel" style={{ width: w, height: h }} />;

// Cifra del resumen: en euros con su porcentaje debajo o, en modo porcentaje, solo este.
function Kpi({ label, eur, pct, sub, privacy }) {
  const main = eur !== undefined && privacy === 'normal' ? moneySigned(eur, privacy) : fmtPct(pct);
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value ${tone(eur ?? pct)}`}>{main}</div>
      <div className="kpi-sub">{sub ?? (privacy === 'normal' && pct != null ? fmtPct(pct) : '')}</div>
    </div>
  );
}

function PositionRow({ p, total, privacy, spark, waiting, onOpen }) {
  const manual = !isMarket(p);
  const name = manual ? p.asset.name : p.asset.symbol || p.asset.name;
  const sub = subtitle(p);
  const show = privacy !== 'hidden';
  return (
    <button className="pos-row" onClick={onOpen}>
      <AssetAvatar asset={p.asset} color={SEG_COLOR[p.asset.type]} />
      <span className="pos-name">
        <span className="pos-symbol" title={name}>{name}</span>
        <span className="pos-sub" title={sub}>{sub}</span>
      </span>
      {!manual && (
        <span className="pos-market">
          <Sparkline pairs={spark} />
          {show && p.change24h != null && (
            <span className="pos-day">
              hoy <span className={tone(p.change24h)}>{fmtPct(p.change24h)}</span>
            </span>
          )}
        </span>
      )}
      <span className="pos-right">
        <span className="pos-value">
          {p.valueEur == null && waiting && privacy !== 'hidden' ? (
            <Skel w={62} h={16} />
          ) : p.valueEur == null && privacy === 'normal' ? (
            '—'
          ) : privacy === 'percent' ? (
            fmtPct(total > 0 ? ((p.valueEur ?? 0) / total) * 100 : 0, false)
          ) : (
            money(p.valueEur, privacy)
          )}
        </span>
        {show && p.pnlPct != null && (
          <span className={`pos-pnl ${tone(p.pnl)}`}>
            {privacy === 'normal' && <span className="pos-pnl-eur">{moneySigned(p.pnl, privacy)} · </span>}
            {fmtPct(p.pnlPct)}
          </span>
        )}
      </span>
    </button>
  );
}

// Cabecera y filas de un bloque de posiciones, en una sola tarjeta.
function Group({ color, title, weight, totalText, children }) {
  return (
    <section className="pos-group">
      <h3 className="pos-head">
        {color && <span className="dot" style={{ background: color }} />}
        <span>{title}</span>
        {weight && <span className="pos-head-weight">{weight}</span>}
        {totalText && <span className="pos-head-total">{totalText}</span>}
      </h3>
      <div className="pos-list">{children}</div>
    </section>
  );
}

function EmptyVault({ onAdd, onOpenImport }) {
  return (
    <section className="card total-card empty-vault">
      <div className="empty-icon">
        <Icon name="lock" size={28} />
      </div>
      <h1>Tu bóveda está vacía</h1>
      <p className="empty-sub">Empieza por lo que tengas más a mano. Lo demás se puede añadir cuando quieras.</p>
      <div className="type-grid">
        {TYPES.map((t) => (
          <button
            key={t.key}
            className="type-card"
            style={{ '--seg': t.key === 'debt' ? 'var(--debt)' : SEG_COLOR[t.key] }}
            onClick={() => onAdd(t.key)}
          >
            <span className="type-icon">
              <Icon name={t.icon} size={20} />
            </span>
            <span className="type-label">{t.label}</span>
            <span className="type-hint">{t.hint}</span>
          </button>
        ))}
      </div>
      <button className="btn-text" onClick={onOpenImport}>
        <Icon name="upload" size={15} /> Importar movimientos de un archivo
      </button>
    </section>
  );
}

// Tarjeta de la gráfica: qué vale, cuánto se ha ganado y cuánto se ha aportado en el
// periodo. Al recorrerla con el dedo, esas mismas cifras pasan a las de ese día.
function ChartCard({ series, privacy, tab, setTab, range, setRange, prefs, setPref, waiting, gaps, foreignCash, onRetry }) {
  const [day, setDay] = useState(null);
  const cut = rangeCutoff(range);
  const isCash = tab === 'cash';
  const percent = privacy === 'percent';
  const asCandles = prefs.chart === 'candles' && !percent;
  const showLine = prefs.line && !isCash && privacy === 'normal';
  const seg = SEGMENTS.find((s) => s.key === tab);
  const name = seg ? seg.label : 'Patrimonio neto';

  const rows = useMemo(() => periodRows(series, tab, cut), [series, tab, cut]);
  const candles = useMemo(() => {
    if (!asCandles) return [];
    const all = weeklyCandles(series, VALUE_KEY[tab]);
    return cut ? all.filter((c) => c.time >= cut) : all;
  }, [series, tab, cut, asCandles]);
  // En modo porcentaje se pinta lo ganado en %, no el valor: el valor sube al aportar.
  const area = useMemo(
    () => (asCandles ? null : rows.map((r) => ({ time: r.date, value: percent && !isCash ? r.pct ?? 0 : r.value }))),
    [rows, asCandles, percent, isCash]
  );
  const lineData = useMemo(() => {
    if (!showLine) return null;
    if (!asCandles) return rows.map((r) => ({ time: r.date, value: r.line }));
    return weeklyLine(series, LINE_KEY[tab]);
  }, [rows, series, tab, asCandles, showLine]);

  // Una vela es una semana entera: sus cifras son las del cierre.
  const row = day ? rowAt(rows, asCandles ? addDays(day, 6) : day) : rows[rows.length - 1];
  const when = day ? `${asCandles ? 'Semana del ' : ''}${fmtDate(day)}` : null;
  const period = RANGES.find((r) => r.key === range).text;
  const gainLabel = day ? 'Ganado hasta ahí' : `Ganado ${period}`;

  const items = [];
  if (row && privacy !== 'percent') items.push({ k: 'v', label: when || name, main: money(row.value, privacy) });
  if (row && privacy !== 'hidden' && !isCash) {
    items.push({
      k: 'g',
      label: percent && when ? `Ganado hasta el ${when}` : gainLabel,
      main: percent ? fmtPct(row.pct) : moneySigned(row.gain, privacy),
      cls: tone(row.gain),
      sub: percent ? null : fmtPct(row.pct),
    });
  }
  if (row && privacy === 'normal') {
    items.push({ k: 'a', label: isCash ? `Entradas menos salidas` : 'Aportado', main: moneySigned(row.added, privacy) });
  }
  if (percent && isCash) items.push({ k: 'c', label: when || name, main: 'Sin rentabilidad' });
  const spoken = items.map((x) => `${x.label}: ${x.main === '•••••' ? 'oculto' : x.main}${x.sub ? `, ${x.sub}` : ''}`).join('. ');

  return (
    <section className="card chart-card">
      <h2 className="sr-only">Evolución</h2>
      <div className="seg-group seg-tabs" role="group" aria-label="Qué ver en la gráfica">
        {TABS.map((s) => (
          <button key={s.key} aria-pressed={tab === s.key} className={tab === s.key ? 'seg seg-on' : 'seg'} onClick={() => setTab(s.key)}>
            {s.color && <span className="dot dot-sm" style={{ background: s.color }} />}
            {s.label}
          </button>
        ))}
      </div>

      {waiting ? (
        <div role="status" aria-label="Cargando precios">
          <div className="readout">
            <div className="ro-item"><Skel w={90} h={12} /><Skel w={120} h={20} /></div>
            <div className="ro-item"><Skel w={90} h={12} /><Skel w={90} h={20} /></div>
          </div>
          <Skel h={236} />
        </div>
      ) : (
        <>
          <div className={`readout ${day ? 'readout-day' : ''}`}>
            {items.map((x) => (
              <div key={x.k} className="ro-item">
                <div className="ro-label">{x.label}</div>
                <div className={`ro-value ${x.cls || ''}`}>
                  {x.main}
                  {x.sub && <span className="ro-sub"> {x.sub}</span>}
                </div>
              </div>
            ))}
          </div>
          <CandleChart
            candles={candles}
            area={area}
            color={seg?.color}
            percent={percent && !isCash}
            lineData={lineData}
            privacy={privacy}
            height={250}
            onScrub={setDay}
            scrubLabel={`Evolución de ${name}. Usa las flechas para recorrerla`}
            scrubText={spoken}
            emptyText={tab === 'total' ? 'Aún no hay histórico que mostrar' : `Nada en ${name.toLowerCase()} en este periodo`}
          />
        </>
      )}

      <div className="chart-foot">
        <RangePicker value={range} onChange={setRange} />
        {!percent && (
          <div className="chart-options">
            {privacy === 'normal' && !isCash && (
              <button className="chart-toggle" aria-pressed={prefs.line} onClick={() => setPref('line', !prefs.line)}>
                <span className="legend-line" style={{ borderColor: LINE }} aria-hidden="true" />
                Dinero aportado
              </button>
            )}
            <div className="seg-group" role="group" aria-label="Tipo de gráfica">
              {[
                ['area', 'chart', 'Línea'],
                ['candles', 'candles', 'Velas semanales'],
              ].map(([key, icon, label]) => (
                <button
                  key={key}
                  className={prefs.chart === key ? 'seg seg-on' : 'seg'}
                  aria-pressed={prefs.chart === key}
                  aria-label={label}
                  title={label}
                  onClick={() => setPref('chart', key)}
                >
                  <Icon name={icon} size={17} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      {privacy === 'normal' && !isCash && rows.length > 0 && !waiting && (
        <p className="chart-note">
          {showLine
            ? 'La distancia entre la gráfica y la línea discontinua es lo que llevas ganado desde el principio.'
            : tab === 'total'
              ? `Aportado incluye lo ahorrado en cuentas y la deuda devuelta${foreignCash ? ', y lo que cambian de valor tus cuentas en otra divisa' : ''}. No es ganancia.`
              : 'Aportado es lo que has puesto menos lo que has sacado. No es ganancia.'}
        </p>
      )}
      {gaps.length > 0 && !waiting && (
        <div className="chart-gap-warn">
          <Icon name="alert" size={14} />
          <span>La gráfica aún no incluye: {gaps.map((g) => `${g.symbol} (${g.motivo})`).join(', ')}.</span>
          <button className="btn-text" onClick={onRetry}>
            Reintentar
          </button>
        </div>
      )}
    </section>
  );
}

// memo: ref de App con lo que se estaba viendo (pestaña, periodo, cerradas), para que
// al volver de una ficha el panel esté como se dejó. Se vacía al bloquear.
export default function Dashboard({ memo, onOpenAsset, onOpenDebt, onOpenSettings, onOpenImport, onAdd }) {
  const { data, positions, series, privacy, refreshing, lastRefresh, marketErrors, doRefresh, exportBackup, notify, mutate } =
    useBoveda();
  const [tab, setTab] = useState(memo.current.tab || 'total');
  const [range, setRange] = useState(memo.current.range || '1y');
  const [showClosed, setShowClosed] = useState(!!memo.current.showClosed);
  const [prefs, setPrefs] = useState(readPanelPrefs);
  const twoColumns = useMedia('(min-width: 1080px)');
  const now = useNow();

  useEffect(() => {
    memo.current = { tab, range, showClosed };
  }, [memo, tab, range, showClosed]);
  const setPref = (key, value) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    writePanelPrefs(next);
  };

  const open = positions.filter((p) => !p.closed);
  const closed = positions.filter((p) => p.closed);
  const total = open.reduce((s, p) => s + (p.valueEur ?? 0), 0);
  const summary = useMemo(() => portfolioSummary(positions), [positions]);

  const debtStates = useMemo(() => {
    const ctx = { euribor: euriborMap(data?.euriborCache) };
    return (data?.debts || []).map((debt) => ({ debt, st: loanState(debt, data.debtEvents, null, ctx) }));
  }, [data]);
  const debtTotal = debtStates.reduce((s, x) => s + x.st.balance, 0);
  const net = total - debtTotal;
  const notices = useNotices(positions, debtStates);

  // Lo ganado hoy y en 7 días, sin contar el dinero que se haya metido o sacado.
  const recent = useMemo(() => {
    const since = (days) => {
      const from = addDays(todayStr(), -days);
      if (!series.length || series[0].date > from) return null;
      return periodRows(series, 'total', from).at(-1) || null;
    };
    return { d1: since(1), d7: since(7) };
  }, [series]);

  const gaps = useMemo(() => (data ? seriesGaps(data) : []), [data]);

  // Últimos 30 días de cada activo con cotización, para las sparklines de las filas.
  const sparkData = useMemo(() => {
    if (!data) return {};
    return Object.fromEntries(
      positions.filter((p) => !p.closed && isMarket(p)).map((p) => [p.asset.id, assetDailyEurPairs(data, p.asset.id).slice(-30)])
    );
  }, [data, positions]);

  const segTotals = SEGMENTS.map((s) => ({
    ...s,
    value: open.filter((p) => p.asset.type === s.key).reduce((a, p) => a + Math.max(p.valueEur ?? 0, 0), 0),
  }));

  // Por valor, agrupadas por tipo; por ganancia o por lo de hoy, una sola lista (la
  // gracia es ver cuál va primero). Con las cifras ocultas, el orden tampoco dice nada.
  const sort = privacy === 'hidden' ? null : prefs.sort;
  const flat = sort === 'gain' || sort === 'day';
  const blocks = flat
    ? [{ key: 'all', title: sort === 'gain' ? 'De más a menos ganancia' : 'De más a menos subida hoy', items: sortPositions(open, sort) }]
    : SEGMENTS.map((s) => {
        const items = open.filter((p) => p.asset.type === s.key);
        return { key: s.key, title: s.label, color: s.color, items: sort ? sortPositions(items, sort) : items };
      }).filter((g) => g.items.length);

  async function onNoticeAction(action) {
    if (action === 'backup') {
      try {
        const r = await exportBackup();
        if (r.ok) notify(r.shared ? 'Copia compartida' : 'Copia descargada', { kind: 'ok' });
      } catch (e) {
        notify(String(e.message || e), { kind: 'error' });
      }
    } else if (action.startsWith('debt:')) onOpenDebt(action.slice(5));
    else if (action.startsWith('asset:')) onOpenAsset(action.slice(6));
    else if (action.startsWith('split:')) {
      const [, assetId, date, from, to] = action.split(':');
      const t = { id: crypto.randomUUID(), assetId, kind: 'split', date, splitFrom: Number(from), splitTo: Number(to) };
      const plan = planSaveTx(data, t, null);
      if (plan.error) return notify(errorText(plan, privacy === 'normal'), { kind: 'error', ms: 7000 });
      mutate((d) => {
        d.transactions = plan.transactions;
        return d;
      });
      notify('Desdoblamiento apuntado', {
        kind: 'ok',
        undo: () =>
          mutate((d) => {
            d.transactions = d.transactions.filter((x) => x.id !== t.id);
            return d;
          }),
      });
    }
  }

  const stats = summary.stats;
  const hasInvest = positions.some((p) => p.asset.type !== 'cash' && p.flows.length);
  const ago = agoLabel(lastRefresh, now);
  // Primera apertura, sin precios todavía: mejor un hueco que un patrimonio a medias.
  const waiting = refreshing && !lastRefresh && open.some((p) => isMarket(p) && p.valueEur == null);

  if (!positions.length && !debtStates.length) {
    return (
      <div className="dashboard">
        <Notices notices={notices} onAction={onNoticeAction} />
        <EmptyVault onAdd={onAdd} onOpenImport={onOpenImport} />
        <p className="dash-foot">Datos cifrados solo en este dispositivo</p>
      </div>
    );
  }

  const hero = (
    <section className="card total-card" aria-busy={waiting}>
      <div className="total-top">
        <h1 className="total-label">Patrimonio neto</h1>
        <button
          className="total-updated"
          onClick={doRefresh}
          disabled={refreshing}
          title={ago ? `Precios actualizados ${ago}. Pulsa para actualizar` : 'Actualizar precios'}
        >
          <Icon name="refresh" size={13} className={refreshing ? 'spin' : ''} />
          {refreshing ? 'Actualizando…' : ago || 'Sin actualizar'}
        </button>
      </div>
      <div className="total-value">
        {waiting && privacy === 'normal' ? (
          <Skel w={210} h={40} />
        ) : privacy === 'hidden' ? (
          <span role="img" aria-label="Oculto">•••••</span>
        ) : privacy === 'percent' ? (
          '100%'
        ) : (
          money(net, privacy)
        )}
      </div>
      {privacy === 'normal' && debtTotal > 0 && !waiting && (
        <div className="net-breakdown">
          <span>Activos {fmtEur(total)}</span> <span>Deudas −{fmtEur(debtTotal)}</span>
        </div>
      )}
      {privacy !== 'hidden' && hasInvest && !waiting && (
        <div className="kpis" role="group" aria-label="Lo que ganan tus inversiones">
          <Kpi label="Hoy" eur={recent.d1?.gain ?? null} pct={recent.d1?.pct} privacy={privacy} />
          <Kpi label="En 7 días" eur={recent.d7?.gain ?? null} pct={recent.d7?.pct} privacy={privacy} />
          <Kpi
            label="Ganado en total"
            eur={summary.complete ? summary.gain : null}
            pct={summary.complete ? stats?.simplePct : null}
            privacy={privacy}
          />
          <Kpi
            label="Rentabilidad anual"
            pct={stats?.irrPct}
            sub={stats?.irrPct != null ? 'Media al año' : stats?.irrFailed ? 'No calculable' : stats ? 'Al cumplir un año' : ''}
            privacy={privacy}
          />
        </div>
      )}
      {marketErrors.length > 0 && (
        <details className="market-warn">
          <summary>
            <Icon name="alert" size={14} /> Algunos precios no se pudieron actualizar
          </summary>
          <ul className="market-warn-list">
            {marketErrors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <button className="btn-text" onClick={doRefresh}>
            Reintentar
          </button>
        </details>
      )}
    </section>
  );

  const alerts = <Notices notices={notices} onAction={onNoticeAction} />;

  const chart = (
    <ChartCard
      series={series}
      privacy={privacy}
      tab={tab}
      setTab={setTab}
      range={range}
      setRange={setRange}
      prefs={prefs}
      setPref={setPref}
      waiting={waiting}
      gaps={gaps}
      foreignCash={data.assets.some((a) => a.type === 'cash' && (a.currency || 'EUR') !== 'EUR')}
      onRetry={doRefresh}
    />
  );

  const distribution = total > 0 && !waiting && (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">Distribución</h2>
        {!data.settings.targets && (
          <button className="btn-text" onClick={onOpenSettings}>
            <Icon name="target" size={14} /> Fijar objetivo
          </button>
        )}
      </div>
      <Donut
        segments={segTotals}
        privacy={privacy}
        targets={data.settings.targets}
        active={tab === 'total' ? null : tab}
        onPick={(k) => setTab(k === tab ? 'total' : k)}
      />
    </section>
  );

  const weightOf = (v) => (privacy === 'normal' && total > 0 ? fmtPct(Math.round((v / total) * 1000) / 10, false) : null);
  const sumOf = (items) => items.reduce((a, p) => a + (p.valueEur ?? 0), 0);
  // Todas las cifras de la derecha miden lo mismo: así las columnas quedan alineadas.
  const widest = Math.max(
    0,
    ...open.map((p) => (privacy === 'normal' ? money(p.valueEur, privacy).length : 6)),
    ...debtStates.map(({ st }) => (privacy === 'normal' ? money(st.balance, privacy).length + 1 : 6))
  );

  const list = (
    <div className="positions" style={{ '--value-ch': widest }}>
      {open.length > 0 && (
        <div className="positions-head">
          <h2 className="card-title">Posiciones</h2>
          {open.length > 1 && privacy !== 'hidden' && (
            <div className="seg-group" role="group" aria-label="Ordenar posiciones por">
              {SORTS.map((o) => (
                <button key={o.key} className={sort === o.key ? 'seg seg-on' : 'seg'} aria-pressed={sort === o.key} onClick={() => setPref('sort', o.key)}>
                  {o.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {blocks.map((g) => (
        <Group
          key={g.key}
          color={g.color}
          title={g.title}
          weight={flat || waiting ? null : weightOf(sumOf(g.items))}
          totalText={
            flat || (waiting && g.items.some((p) => p.valueEur == null)) ? null : privacy === 'percent' ? fmtPct(total > 0 ? (sumOf(g.items) / total) * 100 : 0, false) : money(sumOf(g.items), privacy)
          }
        >
          {g.items.map((p) => (
            <PositionRow
              key={p.asset.id}
              p={p}
              total={total}
              privacy={privacy}
              spark={sparkData[p.asset.id]}
              waiting={waiting}
              onOpen={() => onOpenAsset(p.asset.id)}
            />
          ))}
        </Group>
      ))}

      {debtStates.length > 0 && (
        <Group color="var(--debt)" title="Deudas" totalText={privacy === 'percent' ? null : `−${money(debtTotal, privacy)}`}>
          {debtStates.map(({ debt, st }) => {
            const paid = Math.round(st.progress * 100);
            return (
              <button key={debt.id} className="pos-row" onClick={() => onOpenDebt(debt.id)}>
                <span className="avatar avatar-debt" aria-hidden="true">
                  <Icon name="bank" size={18} />
                </span>
                <span className="pos-name">
                  <span className="pos-symbol" title={debt.name}>{debt.name}</span>
                  <span className="pos-sub">
                    {st.currentPayment != null && privacy === 'normal'
                      ? `${fmtEur(st.currentPayment)}/mes · fin ${fmtMonthYear(st.endDate)}`
                      : `fin ${fmtMonthYear(st.endDate)}`}
                  </span>
                </span>
                {privacy !== 'hidden' && (
                  <span className="debt-progress" title={`${paid}% amortizado desde el alta`}>
                    <span style={{ width: `${Math.min(100, paid)}%` }} />
                  </span>
                )}
                <span className="pos-right">
                  <span className="pos-value">
                    {privacy === 'percent' ? fmtPct(total > 0 ? (st.balance / total) * 100 : 0, false) : `−${money(st.balance, privacy)}`}
                  </span>
                  {privacy !== 'hidden' && <span className="pos-pnl muted-num">{paid}% pagado</span>}
                </span>
              </button>
            );
          })}
        </Group>
      )}

      {closed.length > 0 && (
        <section className="pos-group">
          <button className="pos-head pos-head-btn" onClick={() => setShowClosed((v) => !v)} aria-expanded={showClosed}>
            <span className="dot" style={{ background: 'var(--muted)' }} />
            <span>Posiciones cerradas</span>
            <span className="pos-head-weight">{closed.length}</span>
            <Icon name="chevron" size={14} className={`chev ${showClosed ? 'chev-open' : ''}`} />
          </button>
          {showClosed && (
            <div className="pos-list">
              {closed.map((p) => (
                <button key={p.asset.id} className="pos-row pos-row-closed" onClick={() => onOpenAsset(p.asset.id)}>
                  <AssetAvatar asset={p.asset} color={SEG_COLOR[p.asset.type]} />
                  <span className="pos-name">
                    <span className="pos-symbol">{isMarket(p) ? p.asset.symbol || p.asset.name : p.asset.name}</span>
                    <span className="pos-sub">Ya vendida</span>
                  </span>
                  <span className="pos-right">
                    <span className={`pos-value ${privacy === 'hidden' ? '' : tone(p.totalGainEur)}`}>
                      {privacy === 'normal'
                        ? moneySigned(p.totalGainEur, privacy)
                        : privacy === 'percent' && p.stats
                          ? fmtPct(p.stats.simplePct)
                          : '•••'}
                    </span>
                    {privacy === 'normal' && p.stats && <span className={`pos-pnl ${tone(p.totalGainEur)}`}>{fmtPct(p.stats.simplePct)}</span>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );

  return (
    <div className="dashboard">
      {twoColumns ? (
        <div className="dash-cols">
          <div className="dash-col">
            {hero}
            {chart}
            {distribution}
          </div>
          <div className="dash-col">
            {alerts}
            {list}
          </div>
        </div>
      ) : (
        <>
          {hero}
          {alerts}
          {chart}
          {distribution}
          {list}
        </>
      )}
      <p className="dash-foot">
        Datos cifrados solo en este dispositivo · Precios de Yahoo Finance, CoinGecko y el BCE · Gráficas de{' '}
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView Lightweight Charts™
        </a>
      </p>
    </div>
  );
}
