import { useMemo, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { taxCsv, taxReport, taxYears } from '../lib/ledger.js';
import { fmtEurCents, fmtPct, fmtQty } from '../lib/format.js';
import { fmtDate, todayStr } from '../lib/dates.js';
import Icon from './Icon.jsx';

async function shareOrDownload(text, name) {
  const mobile = window.matchMedia?.('(pointer: coarse)').matches;
  if (mobile && typeof File !== 'undefined') {
    const file = new File([text], name, { type: 'text/csv' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e?.name === 'AbortError') return;
      }
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const tone = (v) => (v > 0.005 ? 'up' : v < -0.005 ? 'down' : '');
const nameOf = (a) => a?.symbol || a?.name || '';
const plural = (n, one, many) => `${n} ${String(n) === '1' ? one : many}`;

function Line({ label, sub, value, cls = '', strong }) {
  return (
    <div className={`rep-line ${strong ? 'rep-strong' : ''}`}>
      <span>
        {label}
        {sub && <small>{sub}</small>}
      </span>
      <strong className={cls}>{value}</strong>
    </div>
  );
}

function SalesLine({ label, b }) {
  // Con solo ganancias o solo pérdidas, el neto ya lo dice todo.
  const mixed = b.gains > 0.005 && b.losses < -0.005;
  const sub = mixed ? `Ganancias ${fmtEurCents(b.gains)} · pérdidas ${fmtEurCents(-b.losses)}` : null;
  return <Line label={label} sub={sub} value={fmtEurCents(b.net, true)} cls={tone(b.net)} />;
}

function Help({ title, children }) {
  return (
    <details className="rep-help">
      <summary>
        {title}
        <Icon name="chevron" size={16} />
      </summary>
      <div className="rep-help-body">{children}</div>
    </details>
  );
}

export default function TaxReport() {
  const { data, privacy, setPrivacy } = useBoveda();
  const years = useMemo(() => taxYears(data), [data]);
  const thisYear = Number(todayStr().slice(0, 4));
  const [year, setYear] = useState(years.includes(thisYear - 1) ? thisYear - 1 : years[0] ?? thisYear - 1);
  const r = useMemo(() => taxReport(data, year), [data, year]);
  const hidden = privacy !== 'normal';
  const divs = r.dividends;
  const hasSales = r.sales.length > 0;
  const nothing = !hasSales && !r.income.length;

  // Es una pestaña de la barra de abajo: no lleva flecha de volver.
  const head = (
    <div className="rep-head">
      <h1 className="detail-title">Informe para la renta</h1>
      <div className="detail-sub">Ventas, dividendos y alquileres de cada año</div>
    </div>
  );

  if (!years.length) {
    return (
      <div className="detail">
        {head}
        <section className="card">
          <div className="empty-state">
            <div className="empty-icon">
              <Icon name="report" size={28} />
            </div>
            <p>Nada que declarar todavía</p>
            <p className="empty-sub">Aquí aparecerán tus ventas, dividendos y alquileres de cada año.</p>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="detail">
      {head}
      <div className="rep-bar">
        <div className="seg-group seg-scroll" role="tablist" aria-label="Año">
          {[...new Set([...years, thisYear])]
            .sort((a, b) => b - a)
            .map((y) => (
              <button key={y} role="tab" aria-selected={year === y} className={year === y ? 'seg seg-on' : 'seg'} onClick={() => setYear(y)}>
                {y}
              </button>
            ))}
        </div>
        {!hidden && !nothing && (
          <button className="btn-text rep-export" onClick={() => shareOrDownload(taxCsv(r), `boveda-renta-${year}.csv`)}>
            <Icon name="share" size={15} /> Exportar CSV
          </button>
        )}
      </div>

      {hidden ? (
        <section className="card">
          <div className="tax-hidden">
            <p>El informe solo se enseña con las cifras visibles.</p>
            <button className="btn" onClick={() => setPrivacy('normal')}>
              <Icon name="eye" size={18} /> Mostrar cifras
            </button>
          </div>
        </section>
      ) : (
        <>
          {r.missingFx.length > 0 && (
            <div className="inline-note rep-warn">
              <Icon name="alert" size={15} />
              <span>
                Falta el tipo de cambio de algunas operaciones de {r.missingFx.join(', ')}: actualiza precios antes de usar estas
                cifras.
              </span>
            </div>
          )}
          {nothing && (
            <section className="card">
              <p className="muted rep-none">Ninguna venta ni cobro en {year}.</p>
            </section>
          )}

          {hasSales && (
            <section className="card">
              <div className="rep-hero">
                <div className="stat-label">Resultado de tus ventas</div>
                <div className={`stat-hero-value ${tone(r.total.net)}`}>{fmtEurCents(r.total.net, true)}</div>
                <div className="stat-sub">
                  {plural(r.sales.length, 'venta', 'ventas')}
                  {year === thisYear && ' · el año aún no ha terminado'}
                </div>
              </div>
              {r.sales.some((s) => s.asset.type === 'stock') && <SalesLine label="Acciones y ETF" b={r.stock} />}
              {r.sales.some((s) => s.asset.type === 'crypto') && <SalesLine label="Criptomonedas" b={r.crypto} />}
            </section>
          )}

          {divs.gross > 0 && (
            <section className="card">
              <div className="card-title">Dividendos</div>
              <Line label="Bruto" value={fmtEurCents(divs.gross)} strong />
              <Line label="Retenido en España" sub="A cuenta de tu renta" value={fmtEurCents(divs.whEs)} />
              <Line label="Retenido fuera" value={fmtEurCents(divs.whForeign)} />
              {divs.whForeign > 0.005 && (
                <div className="rep-sub">
                  <Line label="Deducible, como máximo" sub="Por doble imposición" value={fmtEurCents(divs.deductible)} />
                  {divs.excess > 0.005 && (
                    <Line label="Por encima del convenio" sub="Se reclama al país que lo retuvo" value={fmtEurCents(divs.excess)} />
                  )}
                </div>
              )}
              {divs.assumed > 0 && (
                <div className="inline-note rep-warn">
                  <Icon name="info" size={15} />
                  <span>
                    {divs.assumed === 1 ? 'Un cobro no dice' : `${divs.assumed} cobros no dicen`} de qué país es la retención y está
                    supuesto por el mercado. Confírmalo en la ficha del activo.
                  </span>
                </div>
              )}
            </section>
          )}

          {r.rents.gross > 0 && (
            <section className="card">
              <div className="card-title">Alquileres</div>
              <Line label="Cobrado, bruto" value={fmtEurCents(r.rents.gross)} strong />
              {r.rents.withholding > 0 && <Line label="Retenido" value={fmtEurCents(r.rents.withholding)} />}
            </section>
          )}

          {hasSales && (
            <section className="card">
              <div className="card-title">Venta a venta</div>
              {r.sales.map((s) => (
                <div key={s.id} className="rep-row">
                  <div className="op-top">
                    <span className="op-title">{nameOf(s.asset)}</span>
                    <span className={`op-amount ${tone(s.resultado)}`}>{fmtEurCents(s.resultado, true)}</span>
                  </div>
                  <div className="op-meta">
                    {fmtDate(s.date)} · {s.swap ? `${fmtQty(s.qty)} por ${fmtQty(s.swap.qty)} ${nameOf(s.swap.asset)}` : plural(fmtQty(s.qty), 'unidad', 'unidades')}
                  </div>
                  <div className="rep-pair">
                    <span>
                      Transmisión <strong>{fmtEurCents(s.transmision)}</strong>
                    </span>
                    <span>
                      Adquisición <strong>{fmtEurCents(s.adquisicion)}</strong>
                    </span>
                  </div>
                  {(s.swap || s.twoMonths || s.unmatched) && (
                    <div className="rep-tags">
                      {s.swap && <span className="rep-tag">Permuta</span>}
                      {s.twoMonths && <span className="rep-tag rep-tag-warn">Regla de los dos meses</span>}
                      {s.unmatched && <span className="rep-tag rep-tag-warn">Faltan compras por apuntar</span>}
                    </div>
                  )}
                  {s.deferred > 0.005 && (
                    <p className="rep-note">
                      {fmtEurCents(s.deferred)} de pérdida quedan aplazados hasta que vendas lo que recompraste.
                    </p>
                  )}
                  {s.integrated > 0.005 && (
                    <p className="rep-note">Incluye {fmtEurCents(s.integrated)} de una pérdida aplazada de antes.</p>
                  )}
                </div>
              ))}
            </section>
          )}

          {r.income.length > 0 && (
            <section className="card">
              <div className="card-title">Cobro a cobro</div>
              {r.income.map((x) => (
                <div key={x.id} className="rep-row">
                  <div className="op-top">
                    <span className="op-title">{nameOf(x.asset)}</span>
                    <span className="op-amount">{fmtEurCents(x.gross)}</span>
                  </div>
                  <div className="op-meta">
                    {fmtDate(x.date)} · {x.rent ? 'Alquiler' : 'Dividendo'}, bruto
                  </div>
                  {x.withholding > 0 && (
                    <div className="op-meta">
                      {x.rent
                        ? `Retenido ${fmtEurCents(x.withholding)}`
                        : [
                            x.whForeign > 0.005 && `Fuera ${fmtEurCents(x.whForeign)} (${fmtPct(Math.round((x.whForeign / x.gross) * 1000) / 10, false)})`,
                            x.whEs > 0.005 && `España ${fmtEurCents(x.whEs)}`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </div>
                  )}
                  {x.assumed && <div className="op-review">País de la retención sin confirmar</div>}
                </div>
              ))}
            </section>
          )}
        </>
      )}

      <section className="card rep-helps">
        <div className="card-title">Cómo se calcula</div>
        <Help title="Por qué no coincide con tu precio medio">
          <p>
            Hacienda usa <strong>FIFO</strong>: lo primero que compraste es lo primero que vendes. La ficha de cada activo usa el
            precio medio, y por eso el coste puede ser otro.
          </p>
          <p>
            Transmisión es lo que cobras menos la comisión. Adquisición, lo que pagaste más la comisión. En otra divisa, cada
            cosa va al cambio de su día.
          </p>
        </Help>
        <Help title="Permutas entre criptos">
          <p>
            Cambiar una cripto por otra cuenta como vender la que entregas, aunque no pases por euros. El valor es el mayor entre
            lo que vale lo entregado y lo que vale lo recibido.
          </p>
          <p>La que recibes se queda con ese valor, menos la comisión, como precio de compra para cuando la vendas.</p>
        </Help>
        <Help title="La regla de los dos meses">
          <p>
            Si vendes acciones o ETF con pérdidas y compras lo mismo dos meses antes o después, la pérdida de lo recomprado no
            cuenta todavía: se aplaza a cuando vendas esos títulos. El resultado ya lo tiene en cuenta.
          </p>
          <p>
            En fondos y en algunas bolsas de fuera de la UE el plazo puede ser de un año en vez de dos meses. La app usa
            siempre dos: si es tu caso, revísalo.
          </p>
          <p>Solo se detecta dentro de la misma ficha. El mismo ETF comprado en dos bolsas cuenta por separado.</p>
        </Help>
        <Help title="Retenciones de los dividendos">
          <p>
            Lo <strong>retenido en España</strong> es un pago a cuenta de tu renta. En la Renta 2025 va en la casilla 0597.
          </p>
          <p>
            Lo <strong>retenido fuera</strong> no va ahí, sino en la deducción por doble imposición internacional (casilla 0588 en
            la Renta 2025). Se deduce la menor de dos cifras: lo que pagaste fuera, sin pasar del tope del convenio, o lo que
            pagarías en España por esos dividendos según tu tipo medio.
          </p>
          <p>
            El tope del convenio es en general el 15 % del bruto, también con Estados Unidos. Tu tipo medio sale de la
            declaración entera y la app no lo sabe: por eso pone «como máximo».
          </p>
          <p>
            Si un cobro antiguo tiene una sola retención, se toma por española si la empresa es española y por extranjera si no.
            Se corrige en la ficha. Las casillas pueden cambiar de un año a otro.
          </p>
        </Help>
        <Help title="Qué no calcula">
          <p>
            Las ventas de inmuebles, que tienen reglas propias. Tampoco los traspasos entre fondos, que no tributan: no los
            apuntes como venta.
          </p>
        </Help>
        <p className="rep-foot">Es una ayuda para preparar la declaración, no asesoramiento fiscal. Ante la duda, pregunta a un gestor.</p>
      </section>
    </div>
  );
}
