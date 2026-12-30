import { useEffect, useState } from 'react';
import { canShareFiles, useBoveda } from '../lib/store.jsx';
import { folderSupported } from '../lib/db.js';
import { SEGMENTS } from '../lib/portfolio.js';
import { AEAT_720, AEAT_721, fmtAgo } from '../lib/dates.js';
import { numToInput, parseNum } from '../lib/format.js';
import Icon from './Icon.jsx';
import NumberInput from './NumberInput.jsx';
import PageHead from './PageHead.jsx';
import PasswordMeter, { pwStrength } from './PasswordMeter.jsx';
import { setVaultAnimPref, vaultAnimEnabled } from './VaultDoor.jsx';

// ---------- piezas ----------

function Group({ title, danger, children }) {
  return (
    <section className={`set-group ${danger ? 'set-danger' : ''}`}>
      <h2>{title}</h2>
      <div className="set-card">{children}</div>
    </section>
  );
}

function RowText({ icon, title, sub }) {
  return (
    <>
      <span className="set-icon">
        <Icon name={icon} size={18} />
      </span>
      <span className="set-text">
        <strong>{title}</strong>
        {sub && <small>{sub}</small>}
      </span>
    </>
  );
}

// Fila que se despliega con el detalle dentro.
function Fold({ icon, title, sub, children }) {
  return (
    <details className="set-fold">
      <summary className="set-row">
        <RowText icon={icon} title={title} sub={sub} />
        <Icon name="chevron" size={16} className="set-chev" />
      </summary>
      <div className="set-body">{children}</div>
    </details>
  );
}

function LinkRow({ icon, title, sub, onClick }) {
  return (
    <button className="set-row" onClick={onClick}>
      <RowText icon={icon} title={title} sub={sub} />
      <Icon name="chevron" size={16} className="set-chev" />
    </button>
  );
}

function SwitchRow({ icon, title, sub, ...input }) {
  return (
    <label className="set-row">
      <RowText icon={icon} title={title} sub={sub} />
      <input type="checkbox" className="switch" {...input} />
    </label>
  );
}

function Msg({ text }) {
  if (!text) return null;
  const ok = text.startsWith('✓');
  return (
    <div className={ok ? 'form-ok' : 'form-err'} role={ok ? 'status' : 'alert'}>
      {ok ? text.slice(2) : text}
    </div>
  );
}

function PwForm({ label, onSubmit, okMsg }) {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  async function go(e) {
    e.preventDefault();
    setMsg('');
    if (pw.length < 8) return setMsg('Mínimo 8 caracteres.');
    if (pw !== pw2) return setMsg('No coinciden.');
    if (pwStrength(pw).score <= 1 && !window.confirm('Es una contraseña débil, fácil de adivinar. ¿Usarla de todos modos?')) {
      return;
    }
    setBusy(true);
    try {
      await onSubmit(pw);
      setMsg(okMsg);
      setPw('');
      setPw2('');
    } catch (e2) {
      setMsg(String(e2.message || e2));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="set-form" onSubmit={go}>
      <input type="password" placeholder="Nueva contraseña" aria-label="Nueva contraseña" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
      <PasswordMeter password={pw} />
      <input type="password" placeholder="Repítela" aria-label="Repite la contraseña" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
      <Msg text={msg} />
      <button className="btn btn-primary" disabled={busy || !pw} type="submit">
        {busy ? 'Cifrando…' : label}
      </button>
    </form>
  );
}

// ---------- copias ----------

const COPY_TEXT = {
  paused: 'En pausa: el navegador pide permiso otra vez',
  lost: 'No se encuentra la carpeta',
  error: 'No se ha podido escribir en la carpeta',
  saving: 'Guardando…',
};

function Backups() {
  const { data, exportBackup, copyState, copyNow, chooseCopyFolder, stopCopies, notify } = useBoveda();
  const [busy, setBusy] = useState(false);
  const [persisted, setPersisted] = useState(true);
  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted, () => {});
  }, []);
  const s = data.settings;
  const auto = s.autoCopy;
  const share = canShareFiles();
  const last = [s.lastBackupAt, auto?.at].filter(Boolean).sort().pop();
  const bad = auto && ['paused', 'lost', 'error'].includes(copyState);

  async function run(fn) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(String(e.message || e), { kind: 'error', ms: 7000 });
    } finally {
      setBusy(false);
    }
  }
  const backup = (opts) =>
    run(async () => {
      const r = await exportBackup(opts);
      if (r.ok) notify(r.shared ? 'Copia compartida' : 'Copia descargada', { kind: 'ok' });
    });
  const copy = (fn) =>
    run(async () => {
      const r = await fn();
      if (r.ok) notify('Copia guardada en tu carpeta', { kind: 'ok' });
    });

  return (
    <Group title="Copias">
      <div className="set-block">
        <div className="set-status">
          <span className={`set-icon ${last ? 'is-ok' : 'is-warn'}`}>
            <Icon name={last ? 'shield' : 'alert'} size={18} />
          </span>
          <span className="set-text">
            <strong>{last ? `Última copia: ${fmtAgo(last)}` : 'Aún no hay ninguna copia'}</strong>
            <small>Tus datos solo están en este dispositivo. La copia va cifrada con tu contraseña.</small>
          </span>
        </div>
        <div className="set-actions">
          <button className="btn btn-primary" onClick={() => backup()} disabled={busy}>
            <Icon name="share" size={18} /> {share ? 'Compartir copia' : 'Descargar copia'}
          </button>
          {share && (
            <button className="btn" onClick={() => backup({ download: true })} disabled={busy}>
              Descargar
            </button>
          )}
        </div>
      </div>

      {folderSupported() ? (
        <div className="set-block">
          <div className="set-status">
            <span className={`set-icon ${bad ? 'is-warn' : auto ? 'is-ok' : ''}`}>
              <Icon name="folder" size={18} />
            </span>
            <span className="set-text">
              <strong>Copia automática</strong>
              <small>
                {!auto
                  ? 'Elige una carpeta y la app guardará allí una copia cifrada cuando cambies algo. Mejor una que se sincronice (OneDrive, Drive…).'
                  : COPY_TEXT[copyState] ||
                    `En la carpeta «${auto.name}»${auto.at ? `, última ${fmtAgo(auto.at)}` : ''}`}
              </small>
            </span>
          </div>
          <div className="set-actions">
            {!auto || copyState === 'lost' ? (
              <button className="btn" disabled={busy} onClick={() => copy(chooseCopyFolder)}>
                Elegir carpeta
              </button>
            ) : (
              <button className={`btn ${bad ? 'btn-primary' : ''}`} disabled={busy} onClick={() => copy(() => copyNow({ ask: true }))}>
                {copyState === 'paused' ? 'Reanudar' : 'Copiar ahora'}
              </button>
            )}
            {auto && copyState !== 'lost' && (
              <button className="btn-text" disabled={busy} onClick={() => copy(chooseCopyFolder)}>
                Cambiar carpeta
              </button>
            )}
            {auto && (
              <button className="btn-text muted-btn" disabled={busy} onClick={() => run(stopCopies)}>
                Dejar de copiar
              </button>
            )}
          </div>
          {auto && (
            <p className="set-note">
              Una copia por día con cambios: las 7 últimas y una de cada mes durante un año. Solo se retiran archivos creados
              por la app.
            </p>
          )}
        </div>
      ) : (
        <p className="set-note set-pad">
          Este navegador no deja guardar copias solas en una carpeta. La app te avisará cada 30 días para que hagas una.
        </p>
      )}
      <p className="set-note set-pad">
        Para recuperar una copia: bloquea la app y toca «Restaurar una copia».
        {!persisted && ' Este navegador puede borrar los datos de la app si se queda sin espacio: no te quedes sin copia.'}
      </p>
    </Group>
  );
}

// ---------- seguridad ----------

function Bio() {
  const { bioState, bioOn, enableBio, disableBio } = useBoveda();
  const [pw, setPw] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(fn, okMsg, cancelMsg) {
    setMsg('');
    setBusy(true);
    try {
      await fn();
      setMsg(okMsg);
    } catch (e) {
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') {
        if (cancelMsg) setMsg(cancelMsg);
      } else {
        setMsg(String(e.message || e));
      }
    } finally {
      setBusy(false);
    }
  }

  function activate() {
    if (pw.length < 8) return setMsg('Escribe tu contraseña maestra para activarla.');
    run(
      async () => {
        await enableBio(pw);
        setPw('');
      },
      '✓ Huella activada en este dispositivo',
      'Cancelado: la huella NO ha quedado activada. Si el sistema llegó a crear una passkey "Bóveda", puedes borrarla en sus ajustes.'
    );
  }

  if (!bioState.avail) return <p>Este dispositivo o navegador no permite usar la huella o la cara en webs.</p>;
  return (
    <>
      {bioOn ? (
        <>
          <p>
            Cualquier desbloqueo del dispositivo (huella, cara o su PIN) abre la bóveda. Tu contraseña sigue valiendo, y se
            pide cada 14 días para que no se te olvide.
          </p>
          <button
            className="btn"
            disabled={busy}
            onClick={() =>
              run(
                disableBio,
                '✓ Desactivada. La entrada «Bóveda» puede seguir en los ajustes de tu sistema: puedes borrarla desde ahí.'
              )
            }
          >
            Desactivar en este dispositivo
          </button>
        </>
      ) : (
        <>
          <p>
            Vale cualquier desbloqueo del dispositivo, también su PIN: con esto, la bóveda es tan fuerte como tu bloqueo de
            pantalla. La contraseña sigue valiendo y se pide cada 14 días. El sistema te pedirá la huella dos veces seguidas.
          </p>
          <p>
            Si usas la cartera señuelo en serio, piénsatelo: queda una clave «Bóveda» a la vista en el sistema y se nota qué
            bóveda la tiene.
          </p>
          <form
            className="set-form"
            onSubmit={(e) => {
              e.preventDefault();
              activate();
            }}
          >
            <input
              type="password"
              placeholder="Tu contraseña maestra"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              aria-label="Contraseña maestra para activar la huella"
              autoComplete="current-password"
            />
            <button className="btn btn-primary" disabled={busy} type="submit">
              {busy ? 'Esperando al sensor…' : 'Activar en este dispositivo'}
            </button>
          </form>
        </>
      )}
      <Msg text={msg} />
    </>
  );
}

const LOCK_MINUTES = [1, 2, 5, 10, 15, 30, 60];

function Security() {
  const { data, mutate, bioOn, changePassword, createDecoy } = useBoveda();
  const s = data.settings;
  const [vaultAnim, setVaultAnim] = useState(vaultAnimEnabled);
  const reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const minutes = [...new Set([...LOCK_MINUTES, s.autoLockMin])].filter((m) => m > 0).sort((a, b) => a - b);
  const set = (k, v) =>
    mutate((d) => {
      d.settings[k] = v;
      return d;
    });
  return (
    <Group title="Seguridad">
      <label className="set-row">
        <RowText icon="lock" title="Bloqueo automático" sub={s.autoLockMin ? 'Tras un rato sin usarla' : 'La app no se bloquea sola'} />
        <select value={s.autoLockMin} onChange={(e) => set('autoLockMin', Number(e.target.value))}>
          {minutes.map((m) => (
            <option key={m} value={m}>
              {m} min
            </option>
          ))}
          <option value={0}>Nunca</option>
        </select>
      </label>
      <SwitchRow
        icon="eyeOff"
        title="Bloquear al salir"
        sub="Si pasas a otra app más de 20 segundos"
        checked={s.lockOnHide}
        onChange={(e) => set('lockOnHide', e.target.checked)}
      />
      <Fold icon="fingerprint" title="Huella o cara" sub={bioOn ? 'Activada en este dispositivo' : 'Entrar sin escribir la contraseña'}>
        <Bio />
      </Fold>
      <Fold icon="edit" title="Cambiar contraseña" sub="La que abre esta bóveda">
        <p>
          La bóveda se vuelve a cifrar con la nueva. Las copias de antes se siguen abriendo con la antigua. Si usabas la
          huella, habrá que activarla otra vez.
        </p>
        <PwForm label="Cambiar contraseña" onSubmit={changePassword} okMsg="✓ Contraseña cambiada" />
      </Fold>
      <Fold icon="wallet" title="Cartera señuelo" sub="Otra bóveda, por si te obligan a abrir la app">
        <p>
          Se abre con su propia contraseña y es independiente. Rellénala con datos modestos. Si activas la copia automática,
          usa una carpeta distinta para cada bóveda. No es invisible: alguien con conocimientos técnicos puede ver en el
          navegador que hay más de una.
        </p>
        <PwForm label="Crear señuelo" onSubmit={createDecoy} okMsg="✓ Creada. Bloquea la app y entra con su contraseña para rellenarla." />
      </Fold>
      <SwitchRow
        icon="shield"
        title="Animación de la caja fuerte"
        sub={reducedMotion ? 'Tu sistema pide reducir el movimiento' : 'Al abrir y al bloquear'}
        checked={vaultAnim}
        disabled={reducedMotion}
        onChange={(e) => {
          setVaultAnimPref(e.target.checked);
          setVaultAnim(e.target.checked);
        }}
      />
    </Group>
  );
}

// ---------- tu cartera ----------

function Targets() {
  const { data, mutate, notify } = useBoveda();
  const current = data.settings.targets || null;
  const [vals, setVals] = useState(() =>
    Object.fromEntries(SEGMENTS.map((s) => [s.key, current ? numToInput(current[s.key] || 0) : '']))
  );
  const [err, setErr] = useState('');
  const nums = Object.fromEntries(SEGMENTS.map((s) => [s.key, vals[s.key] === '' ? 0 : parseNum(vals[s.key])]));
  const sum = Object.values(nums).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);

  function save() {
    setErr('');
    if (Object.values(nums).some((v) => !Number.isFinite(v) || v < 0 || v > 100)) return setErr('Cada objetivo va de 0 a 100.');
    if (Math.abs(sum - 100) > 0.5) return setErr(`Tienen que sumar 100% (ahora suman ${numToInput(Math.round(sum * 10) / 10)}%).`);
    mutate((d) => {
      d.settings.targets = nums;
      return d;
    });
    notify('Reparto objetivo guardado', { kind: 'ok' });
  }
  function clear() {
    mutate((d) => {
      delete d.settings.targets;
      return d;
    });
    setVals(Object.fromEntries(SEGMENTS.map((s) => [s.key, ''])));
    notify('Reparto objetivo quitado');
  }

  return (
    <>
      <p>Cuánto quieres tener de cada cosa. En Inicio verás cuánto te desvías.</p>
      <div className="targets-grid">
        {SEGMENTS.map((s) => (
          <label key={s.key} className="target-field">
            <span>
              <span className="dot" style={{ background: s.color }} /> {s.label}
            </span>
            <NumberInput
              value={vals[s.key]}
              onChange={(v) => setVals((o) => ({ ...o, [s.key]: v }))}
              placeholder="0"
              suffix="%"
              aria-label={`Objetivo ${s.label}`}
            />
          </label>
        ))}
      </div>
      <div className={`targets-sum ${Math.abs(sum - 100) <= 0.5 ? 'up' : ''}`}>
        Suma: {numToInput(Math.round(sum * 10) / 10)}%
      </div>
      {err && <div className="form-err" role="alert">{err}</div>}
      <div className="set-actions">
        <button className="btn btn-primary" onClick={save}>
          Guardar objetivo
        </button>
        {current && (
          <button className="btn" onClick={clear}>
            Quitar
          </button>
        )}
      </div>
    </>
  );
}

const ABROAD = [
  ['securities', 'Acciones, fondos o seguros', 'En un bróker o banco extranjero'],
  ['accounts', 'Cuentas', 'En un banco o bróker extranjero'],
  ['crypto', 'Criptomonedas', 'En una plataforma extranjera. Las de tu propia cartera no cuentan'],
  ['realestate', 'Inmuebles', 'Fuera de España'],
];
const NOTHING = { accounts: false, securities: false, realestate: false, crypto: false };

function Abroad() {
  const { data, mutate } = useBoveda();
  const abroad = data.settings.abroad;
  const set = (v) =>
    mutate((d) => {
      d.settings.abroad = v;
      return d;
    });
  return (
    <>
      <p>
        La app no sabe dónde guardas cada cosa. Si marcas algo, de enero a marzo te recordará los modelos 720 y 721 de
        Hacienda cuando te acerques a su límite: 50.000 € por bloque a 31 de diciembre.
      </p>
      <div className="set-inner">
        {ABROAD.map(([k, title, sub]) => (
          <label key={k} className="set-check">
            <span className="set-text">
              <strong>{title}</strong>
              <small>{sub}</small>
            </span>
            <input type="checkbox" className="switch" checked={!!abroad?.[k]} onChange={(e) => set({ ...NOTHING, ...abroad, [k]: e.target.checked })} />
          </label>
        ))}
      </div>
      <div className="set-actions">
        {!abroad && (
          <button className="btn" onClick={() => set(NOTHING)}>
            No tengo nada fuera
          </button>
        )}
        <a className="btn-text" href={AEAT_720} target="_blank" rel="noopener noreferrer">
          Reglas del 720
        </a>
        <a className="btn-text" href={AEAT_721} target="_blank" rel="noopener noreferrer">
          Reglas del 721
        </a>
      </div>
      <p className="set-note">
        En las cuentas cuenta también el saldo medio del último trimestre, y si sois varios titulares se mira el total. Es un
        recordatorio: si te toca o no, lo dicen las reglas de la Agencia Tributaria.
      </p>
    </>
  );
}

function abroadSub(abroad) {
  if (!abroad) return 'Para recordarte los modelos 720 y 721';
  const on = ABROAD.filter(([k]) => abroad[k]).map(([, t]) => t.split(/[ ,]/)[0].toLowerCase());
  return on.length ? `Marcado: ${on.join(', ')}` : 'Nada fuera';
}

// ---------- borrar ----------

function Wipe() {
  const { wipeVault, notify } = useBoveda();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  async function go(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await wipeVault();
    } catch (e2) {
      notify(String(e2.message || e2), { kind: 'error' });
      setBusy(false);
    }
  }
  return (
    <form className="set-form" onSubmit={go}>
      <p>Se borra de este dispositivo y no se puede deshacer. Las copias que hayas guardado fuera no se tocan.</p>
      <input placeholder="Escribe BORRAR para confirmar" aria-label="Escribe BORRAR para confirmar" autoCapitalize="characters" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="btn btn-danger" disabled={busy || text.trim() !== 'BORRAR'} type="submit">
        Borrar definitivamente
      </button>
    </form>
  );
}

export default function Settings({ onOpenTour, onOpenImport }) {
  const { data, demo, privacy } = useBoveda();
  const hidden = privacy === 'hidden';
  const targets = data.settings.targets;
  return (
    <div className="settings">
      <PageHead title="Ajustes" />
      {/* En la cartera de ejemplo no hay bóveda que guardar, proteger ni borrar. */}
      {!demo && <Backups />}
      {!demo && <Security />}
      <Group title="Tu cartera">
        <Fold
          icon="target"
          title="Reparto objetivo"
          sub={
            !targets
              ? 'Cuánto quieres tener en cada tipo de activo'
              : hidden
                ? 'Oculto'
                : SEGMENTS.filter((s) => targets[s.key] > 0)
                    .map((s) => `${s.label} ${numToInput(targets[s.key])}%`)
                    .join(', ')
          }
        >
          {hidden ? <p>Está oculto. Muestra las cifras para verlo o cambiarlo.</p> : <Targets />}
        </Fold>
        <Fold icon="bank" title="Bienes fuera de España" sub={abroadSub(data.settings.abroad)}>
          <Abroad />
        </Fold>
        <LinkRow icon="upload" title="Importar operaciones" sub="El historial de tu bróker, desde un CSV" onClick={onOpenImport} />
      </Group>
      <Group title="Ayuda">
        <LinkRow icon="info" title="Cómo funciona la app" sub="Vuelve a ver el tutorial" onClick={onOpenTour} />
      </Group>
      {!demo && (
        <Group title="Zona peligrosa" danger>
          <Fold icon="trash" title="Borrar esta bóveda" sub="Sin una copia, los datos se pierden">
            <Wipe />
          </Fold>
        </Group>
      )}
    </div>
  );
}
