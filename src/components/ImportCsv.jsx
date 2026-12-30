import { useEffect, useMemo, useRef, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { currentPrice, fetchFx, searchCrypto, searchStock } from '../lib/prices.js';
import { fmtDate } from '../lib/dates.js';
import { fmtPrice, fmtQty, HIDDEN } from '../lib/format.js';
import {
  analyze,
  applyImport,
  assetCurrency,
  buildPlan,
  checkPositions,
  decodeCsv,
  FIELDS,
  FORMATS,
  guessLayout,
  guessMap,
  ImportError,
  inferOptions,
  KIND_NAME,
  listValues,
  looksShort,
  mappingGap,
  matchExisting,
  MAX_BYTES,
  missingFx,
  parseDate,
  parseGeneric,
  parseNumber,
  prepare,
  searchTerms,
  sellsToDrop,
  swapPairs,
  typeValues,
  undoImport,
  valueKey,
} from '../lib/importCsv.js';
import Icon, { AssetAvatar } from './Icon.jsx';
import PageHead from './PageHead.jsx';
import SearchRow from './SearchRow.jsx';

const STEPS = [
  { key: 'file', label: 'Archivo' },
  { key: 'match', label: 'Emparejar' },
  { key: 'review', label: 'Revisar' },
];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'GBp', 'CHF', 'CAD', 'JPY', 'SEK', 'NOK', 'DKK', 'AUD'];
const TYPE_OPTIONS = [
  ['buy', 'Compra'],
  ['sell', 'Venta'],
  ['income', 'Dividendo'],
  ['fee', 'Comisión'],
  ['skip', 'No importar'],
];
const ROWS_SHOWN = 6;

const n = (k, one, many) => `${k.toLocaleString('es-ES')} ${k === 1 ? one : many}`;
const nOps = (k) => n(k, 'operación', 'operaciones');
const nLines = (k) => n(k, 'línea', 'líneas');
const currencyLabel = (c) => (c === 'GBp' ? 'GBp (peniques, Londres)' : c);

// ---------- piezas ----------

function Steps({ step }) {
  const at = step === 'done' ? STEPS.length : STEPS.findIndex((s) => s.key === step);
  return (
    <ol className="imp-steps" aria-label="Pasos">
      {STEPS.map((s, i) => (
        <li key={s.key} className={i < at ? 'done' : i === at ? 'on' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="imp-step-n">{i < at ? <Icon name="check" size={13} strokeWidth={2.6} /> : i + 1}</span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

// Lo que no entra, agrupado por motivo y con sus líneas.
function Skipped({ skipped }) {
  const groups = useMemo(() => {
    const m = new Map();
    for (const s of skipped) {
      if (!m.has(s.reason)) m.set(s.reason, []);
      m.get(s.reason).push(s);
    }
    return [...m].sort((a, b) => b[1].length - a[1].length);
  }, [skipped]);
  if (!skipped.length) return null;
  return (
    <section className="card">
      <h2 className="card-title">
        <Icon name="info" size={16} /> No se importa · {skipped.length.toLocaleString('es-ES')}
      </h2>
      <div className="imp-skips">
        {groups.map(([reason, list]) => (
          <details key={reason} className="imp-skip">
            <summary>
              <span className="imp-skip-n">{list.length}</span>
              <span className="imp-skip-why">{reason}</span>
              <Icon name="chevron" size={14} />
            </summary>
            <ul>
              {list.slice(0, 40).map((s, i) => (
                <li key={i}>
                  <span className="imp-skip-line">Línea {s.line}</span>
                  <span className="imp-skip-what">{s.what}</span>
                  {s.date && <span className="imp-skip-date">{fmtDate(s.date)}</span>}
                </li>
              ))}
              {list.length > 40 && <li className="muted">y {list.length - 40} más</li>}
            </ul>
          </details>
        ))}
      </div>
    </section>
  );
}

function DropZone({ onFile, busy }) {
  const { holdHideLock } = useBoveda();
  const [over, setOver] = useState(false);
  // Si el archivo cae fuera de la zona, el navegador lo abriría y cerraría la app.
  useEffect(() => {
    const stop = (e) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);
  return (
    <label
      className={`imp-drop ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget) && setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const f = e.dataTransfer.files?.[0];
        if (f) onFile(f);
      }}
    >
      <input
        type="file"
        accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
        disabled={busy}
        // Elegir el archivo manda la app a segundo plano: que no se bloquee mientras.
        onClick={() => holdHideLock()}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = ''; // que se pueda volver a elegir el mismo
          if (f) onFile(f);
        }}
      />
      <span className="imp-drop-icon">
        <Icon name="upload" size={26} />
      </span>
      <strong className="imp-drop-mouse">{over ? 'Suéltalo aquí' : 'Arrastra aquí el archivo CSV'}</strong>
      <strong className="imp-drop-touch">Elige el archivo CSV</strong>
      <span className="imp-drop-sub imp-drop-mouse">o pulsa para buscarlo en tu ordenador</span>
      <span className="imp-drop-sub imp-drop-touch">Descárgalo antes de tu bróker</span>
    </label>
  );
}

const typesOf = (rows, header, map) => new Map(typeValues(rows, header, map.type).map((t) => [t.value, t.guess]));

// Asignación manual: qué es cada columna, con las primeras filas a la vista.
function Mapping({ res, gen, setGen, parsed, gap }) {
  const { privacy } = useBoveda();
  const width = useMemo(() => res.rows.reduce((m, r) => Math.max(m, r.cells.length), 0), [res]);
  const head = gen.header >= 0 ? res.rows[gen.header].cells : [];
  const cols = Array.from({ length: width }, (_, i) => head[i] || `Columna ${i + 1}`);
  const fieldOf = Object.fromEntries(Object.entries(gen.map).map(([f, i]) => [i, FIELDS.find((x) => x.key === f).label]));
  const sample = res.rows.slice(gen.header + 1, gen.header + 6);
  const auto = useMemo(() => inferOptions(res.rows, gen.header, gen.map, res.delimiter), [res, gen.header, gen.map]);
  const values = useMemo(() => typeValues(res.rows, gen.header, gen.map.type), [res, gen.header, gen.map.type]);
  const show = privacy === 'normal';
  // Con las cifras ocultas, tampoco se enseñan las del archivo.
  const cell = (v) => (show || !v || parseDate(v) || parseNumber(v, ',') === null || (Number.isNaN(parseNumber(v, ',')) && Number.isNaN(parseNumber(v, '.'))) ? v : HIDDEN);

  const update = (header, map, types) => setGen({ ...gen, header, map, types, ...inferOptions(res.rows, header, map, res.delimiter) });
  const setField = (key, value) => {
    const map = { ...gen.map };
    // Una columna solo puede ser una cosa.
    for (const k of Object.keys(map)) if (map[k] === value) delete map[k];
    if (value == null) delete map[key];
    else map[key] = value;
    update(gen.header, map, map.type === gen.map.type ? gen.types : typesOf(res.rows, gen.header, map));
  };
  const setHeader = (h) => {
    const map = h >= 0 ? guessMap(res.rows[h].cells) : {};
    update(h, map, typesOf(res.rows, h, map));
  };

  return (
    <section className="card">
      <h2 className="card-title">
        <Icon name="swap" size={16} /> Qué es cada columna
      </h2>
      <p className="muted imp-lead">
        No conozco este formato, así que dime qué contiene cada columna. He rellenado lo que he podido: repásalo con las
        primeras filas del archivo.
      </p>

      <div className="imp-preview" tabIndex={0} role="region" aria-label="Primeras filas del archivo">
        <table>
          <thead>
            <tr>
              {cols.map((c, i) => (
                <th key={i} className={fieldOf[i] ? 'on' : ''}>
                  <span className="imp-col-field">{fieldOf[i] || 'Sin usar'}</span>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sample.map((r) => (
              <tr key={r.line}>
                {cols.map((_, i) => (
                  <td key={i} className={fieldOf[i] ? 'on' : ''}>
                    {cell(r.cells[i] || '')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="imp-fields">
        <label>
          Contenido
          <select value={gen.cls} onChange={(e) => setGen({ ...gen, cls: e.target.value })}>
            <option value="stock">Bolsa</option>
            <option value="crypto">Cripto</option>
          </select>
        </label>
        <label>
          Fila de los títulos
          <select value={gen.header} onChange={(e) => setHeader(Number(e.target.value))}>
            <option value={-1}>No tiene títulos</option>
            {res.rows.slice(0, 30).map((r, i) => (
              <option key={r.line} value={i}>
                Línea {r.line}: {r.cells.filter(Boolean).slice(0, 3).join(', ').slice(0, 40)}
              </option>
            ))}
          </select>
        </label>
        {FIELDS.map((f) => (
          <label key={f.key}>
            {f.label}
            <select value={gen.map[f.key] ?? ''} onChange={(e) => setField(f.key, e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">{f.need ? 'Elige…' : 'No está'}</option>
              {cols.map((c, i) => (
                <option key={i} value={i}>
                  {c}
                </option>
              ))}
            </select>
            {f.hint && gen.map[f.key] != null && <span className="imp-hint">{f.hint}</span>}
          </label>
        ))}
        {gen.map.currency == null && (
          <label>
            Divisa de los importes
            <select value={gen.currency} onChange={(e) => setGen({ ...gen, currency: e.target.value })}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {currencyLabel(c)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Decimales
          <select value={gen.dec} onChange={(e) => setGen({ ...gen, dec: e.target.value })}>
            <option value=",">1.234,56</option>
            <option value=".">1,234.56</option>
          </select>
          {auto.decUnsure && <span className="imp-warn">El archivo no lo deja claro: compruébalo.</span>}
        </label>
        <label>
          Orden de la fecha
          <select value={gen.order} onChange={(e) => setGen({ ...gen, order: e.target.value })}>
            <option value="dmy">Día/mes/año</option>
            <option value="mdy">Mes/día/año</option>
            <option value="ymd">Año/mes/día</option>
          </select>
          {auto.orderUnsure && <span className="imp-warn">Ningún día pasa de 12: compruébalo.</span>}
        </label>
      </div>

      {values.length > 0 && (
        <div className="imp-types">
          <div className="field-label">Qué significa cada tipo</div>
          {values.length > 30 ? (
            <p className="imp-warn">Esa columna tiene {values.length} valores distintos: no parece la del tipo.</p>
          ) : (
            values.map((v) => (
              <label key={v.value} className="imp-type">
                <span>
                  {v.value || '(vacío)'} <small>{nLines(v.n)}</small>
                </span>
                <select
                  value={gen.types.get(v.value) || 'skip'}
                  onChange={(e) => setGen({ ...gen, types: new Map(gen.types).set(v.value, e.target.value) })}
                >
                  {TYPE_OPTIONS.map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            ))
          )}
        </div>
      )}
      {gen.map.type == null && !gap && (
        <p className="muted imp-note">Sin columna de tipo, las cantidades negativas cuentan como ventas y el resto como compras.</p>
      )}
      {gap ? (
        <div className="imp-warn imp-note">{gap}</div>
      ) : (
        <div className={`op-total imp-note ${parsed.ops.length ? '' : 'imp-total-bad'}`}>
          {parsed.ops.length ? (
            <>
              {parsed.ops.length === 1 ? 'Se entiende' : 'Se entienden'} <strong>{nOps(parsed.ops.length)}</strong>
              {parsed.skipped.length > 0 && <> y {n(parsed.skipped.length, 'línea se queda', 'líneas se quedan')} fuera</>}.
            </>
          ) : (
            <>Con estas columnas no se entiende ninguna operación. Mira abajo el motivo.</>
          )}
        </div>
      )}
    </section>
  );
}

function FileSummary({ parsed }) {
  const count = (k) => parsed.ops.filter((o) => o.kind === k).length;
  const parts = [
    [count('buy'), 'compra', 'compras'],
    [count('sell'), 'venta', 'ventas'],
    [count('income'), 'dividendo', 'dividendos'],
    [count('split'), 'desdoblamiento', 'desdoblamientos'],
  ].filter(([k]) => k);
  return (
    <div className="imp-summary">
      <strong>{nOps(parsed.ops.length)}</strong> de {n(listValues(parsed.ops).length, 'valor', 'valores')}, del{' '}
      {fmtDate(parsed.ops[0].date)} al {fmtDate(parsed.ops[parsed.ops.length - 1].date)}
      <small>{parts.map(([k, a, b]) => n(k, a, b)).join(' · ')}</small>
    </div>
  );
}

// Un valor del archivo y el activo al que va.
function ValueCard({ value, match, find, assets, opCur, priceCache, onSearch, onPick, onSkip, onReopen }) {
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState(value.isin || value.symbol || value.name);
  const ids = [value.isin, value.symbol && value.symbol !== value.name ? value.symbol : '', nOps(value.n)].filter(Boolean).join(' · ');
  const done = match?.status === 'ok' || match?.status === 'skip';
  const own = assets.filter((a) => a.type === value.cls);
  const best = !match && !picking ? find?.best : null;
  const cur = match?.asset ? assetCurrency(match.asset, priceCache) : null;
  const converts = cur && opCur.some((c) => c !== cur && !(c === 'GBp' && cur === 'GBX'));

  return (
    <div className={`imp-value ${done ? 'is-done' : ''} ${match?.status === 'skip' ? 'is-skip' : ''}`}>
      <div className="imp-value-head">
        <AssetAvatar asset={{ type: value.cls, symbol: value.symbol || value.name, name: value.name }} color="var(--accent)" />
        <div className="imp-value-name">
          <strong>{value.name}</strong>
          <small>{ids}</small>
        </div>
        {match && match.status !== 'loading' && (
          <button
            className="btn-text"
            onClick={() => {
              setPicking(false);
              onReopen();
            }}
          >
            Cambiar
          </button>
        )}
      </div>

      {match?.status === 'ok' && (
        <div className="imp-link">
          <Icon name="check" size={16} />
          <span>
            {match.asset.name} <small>{match.asset.ySymbol || match.asset.symbol}</small>
            <small className="imp-link-sub">
              {match.isNew ? 'Se creará en tu cartera' : 'Ya está en tu cartera'}
              {converts && `. Se guarda en ${cur}, al cambio de cada día`}
            </small>
          </span>
        </div>
      )}
      {match?.status === 'skip' && <div className="imp-link imp-link-off">Sus operaciones no se importan.</div>}
      {match?.status === 'loading' && <div className="muted">Consultando en qué divisa cotiza…</div>}
      {match?.status === 'currency' && (
        <label className="imp-currency">
          No he podido consultar en qué divisa cotiza {match.asset.symbol}. ¿Cuál es?
          <select value="" onChange={(e) => e.target.value && onPick({ ...match.picked, currency: e.target.value })}>
            <option value="">Elige…</option>
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {currencyLabel(c)}
              </option>
            ))}
          </select>
        </label>
      )}

      {!match && !picking && find?.loading && <div className="muted">Buscándolo…</div>}
      {best && (
        <div className="imp-suggest">
          <div className="imp-suggest-what">
            <span className="imp-suggest-q">¿Es este?</span>
            <strong>{best.name}</strong>
            <small>
              {best.ySymbol || best.symbol}
              {best.id ? ' · ya está en tu cartera' : best.detail ? ` · ${best.detail}` : ''}
            </small>
          </div>
          <button className="btn btn-primary imp-yes" onClick={() => onPick(best)}>
            <Icon name="check" size={16} /> Confirmar
          </button>
        </div>
      )}
      {!match && !picking && find && !find.loading && !best && (
        <div className="imp-warn">
          {find.err ? 'No se ha podido buscar: revisa la conexión y búscalo otra vez.' : 'No lo he encontrado. Búscalo por su nombre o su símbolo.'}
        </div>
      )}
      {!match && picking && (
        <div className="imp-pick">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim().length > 1) onSearch(query.trim());
            }}
          >
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={`Buscar ${value.name}`}
              placeholder="Nombre, símbolo o ISIN"
              maxLength={60}
            />
            <button className="btn">Buscar</button>
          </form>
          {find?.loading && <div className="muted">Buscando…</div>}
          {find?.err && <div className="form-err" role="alert">No se ha podido buscar: revisa la conexión.</div>}
          {!find?.loading && !find?.err && find?.results?.length === 0 && <div className="muted">Sin resultados.</div>}
          <div className="search-results">
            {(find?.results || []).map((r) => (
              <SearchRow key={(r.cgId || r.ySymbol) + r.symbol} r={r} onPick={onPick} />
            ))}
          </div>
          {own.length > 0 && (
            <label className="imp-own">
              O uno que ya tienes
              <select value="" onChange={(e) => onPick(own.find((a) => a.id === e.target.value))}>
                <option value="">Elige…</option>
                {own.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.symbol})
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {!match && (
        <div className="imp-value-actions">
          <button className="btn-text" onClick={() => setPicking(!picking)}>
            {picking ? 'Cerrar la búsqueda' : best ? 'Es otro' : 'Buscar'}
          </button>
          <button className="btn-text muted-btn" onClick={onSkip}>
            No importar este valor
          </button>
        </div>
      )}
    </div>
  );
}

// Una operación, en la divisa del archivo. El total lleva la comisión, como en la ficha.
function OpRow({ it, on, half, onToggle, show }) {
  const { op } = it;
  const price = (v, c) => (show ? fmtPrice(v, c) : HIDDEN);
  const meta = [];
  if (op.kind === 'buy' || op.kind === 'sell') {
    meta.push(show ? `${fmtQty(op.qty)} × ${fmtPrice(op.price, op.cur)}` : HIDDEN);
    if (op.fee > 0) {
      const how = op.feeCur !== op.cur ? 'aparte' : op.kind === 'buy' ? 'incluida' : 'descontada';
      meta.push(`comisión de ${price(op.fee, op.feeCur)} ${how}`);
    }
  } else if (op.kind === 'income' && op.withholding > 0) meta.push(`retención ${price(op.withholding, op.cur)}`);
  const fee = op.fee > 0 && op.feeCur === op.cur ? (op.kind === 'buy' ? op.fee : -op.fee) : 0;
  const notes = [...op.notes];
  if (half && on) notes.push(`Su otra mitad se queda fuera: esta se guarda como una ${op.kind === 'buy' ? 'compra' : 'venta'} normal.`);
  if (it.dup === 'ref') notes.unshift('Ya la importaste.');
  if (it.dup === 'igual') notes.unshift('Ya tienes apuntada una igual ese día.');
  if (it.twin && !it.dup) notes.unshift('Hay otra idéntica en el archivo: cada una cuenta por separado.');
  return (
    <label className={`imp-op ${on ? '' : 'is-off'} ${it.error ? 'is-err' : ''}`}>
      <input type="checkbox" checked={on} disabled={!!it.error} onChange={() => onToggle(it.key, !on)} />
      <span className="imp-op-main">
        <span className="imp-op-top">
          <strong>{KIND_NAME[op.kind]}</strong>
          <span className="imp-op-date">{fmtDate(op.date)}</span>
          {it.dup && <span className="imp-tag">Repetida</span>}
          <span className="imp-op-total">
            {op.kind === 'split'
              ? show
                ? `${fmtQty(op.splitFrom)} → ${fmtQty(op.splitTo)}`
                : HIDDEN
              : price(op.kind === 'income' ? op.qty : op.qty * op.price + fee, op.cur)}
          </span>
        </span>
        {meta.length > 0 && <span className="imp-op-meta">{meta.join(' · ')}</span>}
        {notes.map((x) => (
          <span key={x} className="imp-op-note">
            {x}
          </span>
        ))}
        {it.error && <span className="imp-op-note imp-warn">{it.error}</span>}
      </span>
    </label>
  );
}

function AssetGroup({ asset, isNew, items, selected, isHalf, onToggle, onSet, problem, short, onFix, show }) {
  const [all, setAll] = useState(false);
  const on = items.filter(selected).length;
  // La operación que hace fallar el saldo se enseña siempre.
  const shown = all ? items : items.filter((it, i) => i < ROWS_SHOWN || it.key === problem?.tx.id);
  const qty = (v) => (show ? fmtQty(Math.round(v * 1e8) / 1e8) : HIDDEN);
  return (
    <section className={`card imp-group ${problem ? 'has-problem' : ''}`}>
      <div className="imp-group-head">
        <AssetAvatar asset={asset} color="var(--accent)" />
        <div className="imp-value-name">
          <strong>{asset.name}</strong>
          <small>
            {asset.symbol}
            {isNew ? ' · nuevo' : ''} · {on} de {items.length} marcadas
          </small>
        </div>
        <button className="btn-text" onClick={() => onSet(items.map((i) => i.key), on === 0)}>
          {on === 0 ? 'Marcar todas' : 'Quitar todas'}
        </button>
      </div>
      {problem && (
        <div className="imp-problem" role="alert">
          <strong>
            <Icon name="alert" size={16} /> Venderías más de lo que tienes
          </strong>
          <p>
            La venta del {fmtDate(problem.tx.date)}
            {problem.fromFile ? '' : ', que ya tenías apuntada,'} es de {qty(problem.tx.qty)} y ese día solo habría{' '}
            {qty(problem.available)}.{' '}
            {problem.already
              ? 'Esta posición ya no cuadraba antes de importar: corrígela en su ficha.'
              : short
                ? 'Parece una venta en corto (vender primero y comprar después), y la app no las lleva. Lo más limpio es no importar este valor.'
              : 'Suele pasar si el archivo no empieza en la primera compra, si falta apuntar un desdoblamiento o si te llegaron de otra cuenta.'}
          </p>
          <div className="imp-problem-actions">
            {!problem.already && !short && (
              <button className="btn" onClick={() => onFix(asset.id)}>
                Dejar fuera las ventas que no cuadran
              </button>
            )}
            <button className="btn-text muted-btn" onClick={() => onSet(items.map((i) => i.key), false)}>
              No importar este valor
            </button>
          </div>
        </div>
      )}
      <div className="imp-ops">
        {shown.map((it) => (
          <OpRow key={it.key} it={it} on={selected(it)} half={isHalf(it)} onToggle={onToggle} show={show} />
        ))}
      </div>
      {(all || shown.length < items.length) && (
        <button className="btn-text imp-more" onClick={() => setAll(!all)}>
          {all ? 'Ver menos' : `Ver ${items.length - shown.length} más`}
        </button>
      )}
    </section>
  );
}

// ---------- pantalla ----------

export default function ImportCsv({ onBack, stepBack }) {
  const { data, mutate, notify, dismissToast, forgetPrices, privacy } = useBoveda();
  const show = privacy === 'normal';
  const [step, setStep] = useState('file');
  const [file, setFile] = useState(null); // { name, res }
  const [err, setErr] = useState(null); // { name, text }
  const [busy, setBusy] = useState(false);
  const [gen, setGen] = useState(null); // asignación manual, si hace falta
  const [matches, setMatches] = useState({}); // valor → { status, asset, isNew }
  const [finds, setFinds] = useState({}); // valor → { loading, results, best, err }
  const [picks, setPicks] = useState({}); // operación → marcada o no (si se ha tocado)
  const [extraFx, setExtraFx] = useState({});
  const [fxFail, setFxFail] = useState([]);
  const [fxTry, setFxTry] = useState(0);
  const [done, setDone] = useState(null); // { plan, n, assets, toast }
  const [undone, setUndone] = useState(null); // { kept }
  const alive = useRef(true);
  const round = useRef(0); // cambia con cada archivo: corta las búsquedas del anterior
  const matchesRef = useRef(matches);
  matchesRef.current = matches;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);

  const res = file?.res;
  const gap = gen ? mappingGap(gen.map) : '';
  const parsed = useMemo(() => {
    if (!res) return null;
    if (!gen) return res;
    return gap ? null : parseGeneric(res.rows, gen.header, gen.map, gen);
  }, [res, gen, gap]);
  const values = useMemo(() => (parsed ? listValues(parsed.ops) : []), [parsed]);

  // ---------- archivo ----------
  function resetChoices() {
    round.current++;
    setMatches({});
    setFinds({});
    setPicks({});
  }
  function manual(r) {
    const { header, map } = guessLayout(r.rows);
    setGen({ header, map, cls: 'stock', currency: 'EUR', types: typesOf(r.rows, header, map), ...inferOptions(r.rows, header, map, r.delimiter) });
  }
  function clearFile() {
    resetChoices();
    setFile(null);
    setGen(null);
  }
  async function readFile(f) {
    setErr(null);
    setBusy(true);
    const name = f.name.length > 60 ? `${f.name.slice(0, 57)}…` : f.name;
    try {
      if (f.size > MAX_BYTES) decodeCsv({ length: f.size }); // da el aviso sin leerlo entero
      const r = analyze(decodeCsv(new Uint8Array(await f.arrayBuffer())));
      if (!alive.current) return;
      resetChoices();
      setFile({ name, res: r });
      if (r.format) setGen(null);
      else manual(r);
    } catch (e) {
      if (!alive.current) return;
      clearFile();
      setErr({ name, text: e instanceof ImportError ? e.message : 'No se ha podido leer el archivo. Prueba a descargarlo otra vez.' });
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  // ---------- emparejar ----------
  const setFind = (key, v) => setFinds((f) => ({ ...f, [key]: { ...f[key], ...v } }));
  // Si lo encontrado ya está en la cartera, se enlaza con eso.
  const existingFor = (r) =>
    data.assets.find((a) => a.type === r.type && (r.type === 'crypto' ? a.cgId === r.cgId : a.ySymbol === r.ySymbol));

  // Solo viaja el texto que se busca: el ISIN, el símbolo o el nombre.
  async function search(value, terms, auto) {
    const mine = round.current;
    const stale = () => !alive.current || round.current !== mine;
    setFind(value.key, { loading: true, err: null });
    try {
      let results = [];
      for (const t of terms) {
        results = value.cls === 'crypto' ? await searchCrypto(t) : await searchStock(t);
        if (stale()) return;
        if (results.length) break;
      }
      const hit = value.cls === 'crypto' ? results.find((r) => r.symbol === value.symbol) : results[0];
      setFind(value.key, { loading: false, results, ...(auto ? { best: hit ? existingFor(hit) || hit : null } : {}) });
    } catch (e) {
      if (!stale()) setFind(value.key, { loading: false, results: [], err: String(e.message || e) });
    }
  }

  async function goMatch() {
    setStep('match');
    const mine = round.current;
    const found = {};
    const todo = [];
    for (const v of values) {
      if (finds[v.key]) continue;
      const m = matchExisting(v, data.assets);
      found[v.key] = m ? { loading: false, best: m.asset, results: [] } : { loading: true };
      if (!m) todo.push(v);
    }
    setFinds((f) => ({ ...f, ...found }));
    // De uno en uno: los buscadores gratuitos cortan si se les pregunta de golpe.
    for (const v of todo) {
      if (!alive.current || round.current !== mine) return;
      await search(v, searchTerms(v), true);
      await new Promise((r) => setTimeout(r, v.cls === 'crypto' ? 400 : 120));
    }
  }

  const setMatch = (key, m) => {
    const next = { ...matchesRef.current };
    if (m) next[key] = m;
    else delete next[key];
    matchesRef.current = next;
    setMatches(next);
  };

  async function pick(value, r) {
    if (!r) return;
    const own = r.id ? r : existingFor(r);
    if (own) return setMatch(value.key, { status: 'ok', asset: own, isNew: false });
    // Dos valores del archivo pueden ser el mismo activo nuevo.
    const twin = Object.values(matchesRef.current).find(
      (m) => m.isNew && (r.cgId ? m.asset.cgId === r.cgId : m.asset.ySymbol === r.ySymbol)
    );
    if (twin) return setMatch(value.key, { status: 'ok', asset: twin.asset, isNew: true });
    const asset = {
      id: crypto.randomUUID(),
      type: value.cls,
      name: r.name,
      symbol: r.symbol,
      ...(r.cgId ? { cgId: r.cgId } : { ySymbol: r.ySymbol, ...(value.isin ? { isin: value.isin } : {}) }),
      ...(r.currency ? { currency: r.currency } : {}),
    };
    if (value.cls === 'crypto' || r.currency) return setMatch(value.key, { status: 'ok', asset, isNew: true });
    setMatch(value.key, { status: 'loading', asset, picked: r });
    const q = await currentPrice(r).catch(() => null);
    // Mientras tanto pudo elegir otra cosa o cambiar de archivo.
    if (!alive.current || matchesRef.current[value.key]?.asset?.id !== asset.id) return;
    if (q?.price != null && q.currency) setMatch(value.key, { status: 'ok', asset: { ...asset, currency: q.currency }, isNew: true });
    else setMatch(value.key, { status: 'currency', asset, picked: r });
  }

  const solved = values.filter((v) => ['ok', 'skip'].includes(matches[v.key]?.status)).length;
  const linked = values.filter((v) => matches[v.key]?.status === 'ok').length;
  const curs = useMemo(() => {
    const m = {};
    for (const op of parsed?.ops || []) if (op.kind !== 'split') (m[valueKey(op)] ||= new Set()).add(op.cur);
    return m;
  }, [parsed]);

  // ---------- revisar ----------
  const reviewing = step === 'review' && !!parsed;
  const fx = useMemo(() => ({ ...data.fxCache, ...extraFx }), [data.fxCache, extraFx]);
  const assetOf = useMemo(() => {
    const own = new Map(data.assets.map((a) => [a.id, a]));
    return (op) => {
      const m = matches[valueKey(op)];
      if (m?.status !== 'ok') return null;
      return m.isNew ? m.asset : own.get(m.asset.id) || null;
    };
  }, [matches, data.assets]);
  const needFx = useMemo(() => {
    if (!reviewing) return '';
    const target = (op) => {
      const a = assetOf(op);
      return a && assetCurrency(a, data.priceCache);
    };
    return missingFx(parsed.ops, target, fx).join(', ');
  }, [reviewing, parsed, assetOf, fx, data.priceCache]);
  useEffect(() => {
    if (!needFx) return;
    let stop = false;
    (async () => {
      const got = {};
      const failed = [];
      for (const code of needFx.split(', ')) {
        try {
          got[code] = await fetchFx(code);
        } catch {
          failed.push(code);
        }
      }
      if (stop) return;
      setFxFail(failed);
      if (Object.keys(got).length) setExtraFx((x) => ({ ...x, ...got }));
    })();
    return () => {
      stop = true;
    };
  }, [needFx, fxTry]);
  const fxBusy = !!needFx && !needFx.split(', ').every((c) => fxFail.includes(c));

  const items = useMemo(() => (reviewing ? prepare(parsed.ops, assetOf, data, fx) : []), [reviewing, parsed, assetOf, data, fx]);
  const selected = (it) => !it.error && (picks[it.key] ?? !it.dup);
  const chosen = useMemo(() => items.filter((it) => !it.error && (picks[it.key] ?? !it.dup)), [items, picks]);
  const pairs = useMemo(() => swapPairs(chosen), [chosen]);
  const { problems } = useMemo(() => checkPositions(data.transactions, chosen), [data.transactions, chosen]);
  const groups = useMemo(() => {
    const m = new Map();
    for (const it of items) {
      if (!m.has(it.assetId)) m.set(it.assetId, []);
      m.get(it.assetId).push(it);
    }
    return [...m];
  }, [items]);
  const created = useMemo(() => new Map(Object.values(matches).filter((m) => m.status === 'ok' && m.isNew).map((m) => [m.asset.id, m.asset])), [matches]);
  const setMany = (keys, on) => setPicks((p) => ({ ...p, ...Object.fromEntries(keys.map((k) => [k, on])) }));
  const ignored = useMemo(() => {
    if (!parsed) return [];
    const off = parsed.ops.filter((op) => matches[valueKey(op)]?.status === 'skip');
    return [...parsed.skipped, ...off.map((op) => ({ line: op.line, what: `${KIND_NAME[op.kind]} de ${op.name}`, date: op.date, reason: 'Has elegido no importar este valor.' }))];
  }, [parsed, matches]);
  const dups = items.filter((i) => i.dup).length;
  const errors = items.filter((i) => i.error).length;

  function save() {
    const isins = new Map();
    for (const v of values) {
      const m = matches[v.key];
      if (m?.status === 'ok' && !m.isNew && v.isin && !isins.has(m.asset.id)) isins.set(m.asset.id, v.isin);
    }
    const plan = buildPlan(data, chosen, [...created.values()], isins);
    if (plan.error) return notify(plan.error, { kind: 'error' });
    mutate((d) => applyImport(d, plan));
    const toast = notify(`${nOps(chosen.length)} ${chosen.length === 1 ? 'importada' : 'importadas'}`, {
      kind: 'ok',
      ms: 12000,
      undo: () => undoSave(plan),
    });
    setDone({ plan, n: chosen.length, assets: plan.assets.length, toast });
    setStep('done');
  }

  function undoSave(plan) {
    let told = false;
    mutate((d) => {
      const r = undoImport(d, plan);
      if (!told) {
        told = true;
        setTimeout(() => {
          for (const id of r.gone) forgetPrices(id);
          notify(r.kept ? `Importación deshecha, menos ${nOps(r.kept)} que has cambiado o usado después` : 'Importación deshecha', {
            ms: r.kept ? 8000 : 4000,
          });
          if (alive.current) setUndone(r);
        });
      }
      return d;
    });
  }

  // Un paso atrás, con la flecha o con el botón del móvil. False: ya no quedan pasos y se sale.
  function goBack() {
    if (step === 'match') setStep('file');
    else if (step === 'review') setStep('match');
    else if (step === 'file' && file) clearFile();
    else return false;
    return true;
  }
  useEffect(() => {
    stepBack.current = goBack;
    return () => {
      stepBack.current = null;
    };
  });

  return (
    <div className="imp">
      <PageHead
        title="Importar operaciones"
        sub={file && step !== 'file' ? file.name : 'Desde el CSV de tu bróker'}
        onBack={() => goBack() || onBack()}
      />
      <Steps step={step} />

      {step === 'file' && !file && (
        <>
          <DropZone onFile={readFile} busy={busy} />
          {err && (
            <div className="imp-error" role="alert">
              <Icon name="alert" size={18} />
              <div>
                <strong>No puedo usar «{err.name}»</strong>
                <p>{err.text}</p>
              </div>
            </div>
          )}
          <section className="card">
            <h2 className="card-title">
              <Icon name="report" size={16} /> Archivos que reconoce
            </h2>
            <ul className="imp-formats">
              {FORMATS.map((f) => (
                <li key={f.id}>
                  <strong>{f.name}</strong>
                  <span>{f.file}</span>
                </li>
              ))}
              <li>
                <strong>Otro bróker</strong>
                <span>También sirve: tú dices qué es cada columna</span>
              </li>
            </ul>
            <div className="explain imp-private">
              <strong>El archivo no sale de tu dispositivo.</strong> Para encontrar cada valor y su precio solo se pregunta
              por su ISIN, su símbolo o su nombre, nunca por cantidades ni importes.
            </div>
          </section>
        </>
      )}

      {step === 'file' && file && (
        <>
          <section className="card">
            <div className="imp-file">
              <span className="imp-file-icon">
                <Icon name="report" size={20} />
              </span>
              <div className="imp-value-name">
                <strong>{file.name}</strong>
                <small>{gen ? 'Columnas elegidas a mano' : res.label}</small>
              </div>
              <button className="btn-text" onClick={clearFile}>
                Otro archivo
              </button>
            </div>
            {!gen && parsed.ops.length > 0 && <FileSummary parsed={parsed} />}
            {!gen && !parsed.ops.length && (
              <div className="imp-warn imp-note">
                Reconozco el formato, pero no hay ninguna compra, venta ni dividendo que se pueda importar. Abajo tienes el
                motivo de cada línea.
              </div>
            )}
            {!gen && res.format !== 'ibkr' && (
              <button
                className="btn-text imp-more"
                onClick={() => {
                  resetChoices();
                  manual(res);
                }}
              >
                No es ese formato: elegir yo las columnas
              </button>
            )}
          </section>
          {gen && (
            <Mapping
              res={res}
              gen={gen}
              setGen={(g) => {
                resetChoices();
                setGen(g);
              }}
              parsed={parsed}
              gap={gap}
            />
          )}
          {parsed && <Skipped skipped={parsed.skipped} />}
          <button className="btn btn-primary btn-block" disabled={!parsed?.ops.length} onClick={goMatch}>
            Continuar
          </button>
        </>
      )}

      {step === 'match' && (
        <>
          <p className="imp-intro">
            Confirma a qué activo corresponde cada valor del archivo.{' '}
            <strong>
              {solved} de {values.length}
            </strong>{' '}
            {values.length === 1 ? 'listo' : 'listos'}.
          </p>
          <div className="imp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={values.length} aria-valuenow={solved} aria-label="Valores emparejados">
            <span style={{ width: `${(solved / Math.max(1, values.length)) * 100}%` }} />
          </div>
          <div className="imp-values">
            {values.map((v) => (
              <ValueCard
                key={v.key}
                value={v}
                match={matches[v.key]}
                find={finds[v.key]}
                assets={data.assets}
                opCur={[...(curs[v.key] || [])]}
                priceCache={data.priceCache}
                onSearch={(q) => search(v, [q], false)}
                onPick={(r) => pick(v, r)}
                onSkip={() => setMatch(v.key, { status: 'skip' })}
                onReopen={() => setMatch(v.key, null)}
              />
            ))}
          </div>
          <button className="btn btn-primary btn-block" disabled={solved < values.length || !linked} onClick={() => setStep('review')}>
            {solved < values.length
              ? `Falta confirmar ${n(values.length - solved, 'valor', 'valores')}`
              : linked
                ? 'Continuar'
                : 'No queda nada que importar'}
          </button>
        </>
      )}

      {step === 'review' && (
        <>
          <section className="card">
            <div className="stats-grid imp-stats">
              <div>
                <div className="stat-label">Se importan</div>
                <div className="stat-value">{chosen.length.toLocaleString('es-ES')}</div>
              </div>
              <div>
                <div className="stat-label">Repetidas</div>
                <div className="stat-value">{dups.toLocaleString('es-ES')}</div>
              </div>
              <div>
                <div className="stat-label">Fuera</div>
                <div className="stat-value">{ignored.length.toLocaleString('es-ES')}</div>
              </div>
            </div>
            {dups > 0 && (
              <p className="muted imp-note">
                Las repetidas ya están en tu cartera, por eso salen sin marcar. Si alguna es una operación distinta, márcala.
              </p>
            )}
            <div className="explain imp-note">
              <strong>Tus cuentas de cash no cambian.</strong> El dinero de estas compras, ventas y dividendos no se resta ni
              se suma a ninguna cuenta. Si quieres reflejarlo, apúntalo tú en la cuenta.
            </div>
          </section>

          {fxBusy && <div className="muted imp-wait">Descargando el cambio histórico de {needFx}…</div>}
          {needFx && !fxBusy && (
            <div className="imp-error" role="alert">
              <Icon name="alert" size={18} />
              <div>
                <strong>Falta el cambio de {needFx} a euros</strong>
                <p>
                  {errors
                    ? `Sin él no se ${errors === 1 ? 'puede' : 'pueden'} convertir ${nOps(errors)}.`
                    : 'Se pueden guardar igual: la app lo completará cuando lo consiga.'}
                </p>
                <button
                  className="btn-text"
                  onClick={() => {
                    setFxFail([]);
                    setFxTry(fxTry + 1);
                  }}
                >
                  <Icon name="refresh" size={14} /> Reintentar
                </button>
              </div>
            </div>
          )}

          {groups.map(([assetId, list]) => (
            <AssetGroup
              key={assetId}
              asset={created.get(assetId) || data.assets.find((a) => a.id === assetId)}
              isNew={created.has(assetId)}
              items={list}
              selected={selected}
              isHalf={(it) => !!it.op.swap && !pairs.has(it.key)}
              onToggle={(k, on) => setMany([k], on)}
              onSet={setMany}
              problem={problems.find((p) => p.assetId === assetId)}
              short={problems.some((p) => p.assetId === assetId) && looksShort(data.transactions, chosen, assetId)}
              onFix={(id) => setMany(sellsToDrop(data.transactions, chosen, id), false)}
              show={show}
            />
          ))}
          <Skipped skipped={ignored} />

          {problems.length > 0 && (
            <div className="imp-warn imp-block">
              {problems.length === 1 ? 'Hay un valor que no cuadra' : `Hay ${problems.length} valores que no cuadran`}. Resuélvelo
              arriba para poder guardar.
            </div>
          )}
          <button className="btn btn-primary btn-block" disabled={!chosen.length || problems.length > 0 || fxBusy} onClick={save}>
            {chosen.length ? `Guardar ${nOps(chosen.length)}` : 'No hay nada marcado'}
          </button>
        </>
      )}

      {step === 'done' && (
        <section className="card imp-done" role="status">
          <span className={`imp-done-icon ${undone ? 'is-undone' : ''}`}>
            <Icon name={undone ? 'undo' : 'check'} size={28} />
          </span>
          <h2>{undone ? 'Importación deshecha' : `${nOps(done.n)} ${done.n === 1 ? 'guardada' : 'guardadas'}`}</h2>
          <p>
            {undone
              ? undone.kept
                ? `Se han quedado ${nOps(undone.kept)} que habías cambiado o usado después.`
                : 'Se han quitado las operaciones y los activos que añadió.'
              : `${done.assets ? `${n(done.assets, 'activo nuevo', 'activos nuevos')} en tu cartera. ` : ''}Las tienes en la ficha de cada activo. Las cuentas de cash no se han tocado.`}
          </p>
          <div className="btn-row imp-done-actions">
            {!undone && (
              <button
                className="btn"
                onClick={() => {
                  dismissToast(done.toast);
                  undoSave(done.plan);
                }}
              >
                <Icon name="undo" size={16} /> Deshacer
              </button>
            )}
            <button
              className="btn"
              onClick={() => {
                clearFile();
                setDone(null);
                setUndone(null);
                setStep('file');
              }}
            >
              Importar otro archivo
            </button>
            <button className="btn btn-primary" onClick={onBack}>
              Terminar
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
