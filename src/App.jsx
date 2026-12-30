import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useBoveda } from './lib/store.jsx';
import LockScreen, { BrandMark } from './components/LockScreen.jsx';
import { vaultAnimEnabled } from './components/VaultDoor.jsx';
import Dashboard from './components/Dashboard.jsx';
import AddAsset from './components/AddAsset.jsx';
import Tour from './components/Tour.jsx';
import Icon from './components/Icon.jsx';

// Las pantallas que no son el panel se bajan aparte: el panel abre antes y el
// service worker ya las tiene guardadas para cuando no hay conexión.
const AssetDetail = lazy(() => import('./components/AssetDetail.jsx'));
const DebtDetail = lazy(() => import('./components/DebtDetail.jsx'));
const Settings = lazy(() => import('./components/Settings.jsx'));
const TaxReport = lazy(() => import('./components/TaxReport.jsx'));
const Plan = lazy(() => import('./components/Plan.jsx'));
const ImportCsv = lazy(() => import('./components/ImportCsv.jsx'));

const TABS = [
  { name: 'dashboard', label: 'Inicio', icon: 'home' },
  { name: 'plan', label: 'Plan', icon: 'compass' },
  { name: 'tax', label: 'Renta', icon: 'report' },
  { name: 'settings', label: 'Ajustes', icon: 'settings' },
];
// Qué pestaña queda marcada en las pantallas que cuelgan de otra.
const TAB_OF = { asset: 'dashboard', debt: 'dashboard', import: 'settings' };

const PRIVACY_ICON = { normal: 'eye', hidden: 'eyeOff', percent: 'percent' };
const PRIVACY_TITLE = {
  normal: 'Cifras visibles — pulsa para ocultarlas',
  hidden: 'Cifras ocultas — pulsa para ver solo porcentajes',
  percent: 'Solo porcentajes — pulsa para mostrar cifras',
};

function Toasts() {
  const { toasts, dismissToast } = useBoveda();
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span className="toast-icon">
            <Icon name={t.kind === 'error' ? 'alert' : t.kind === 'ok' ? 'check' : 'info'} size={16} />
          </span>
          <span className="toast-text">{t.text}</span>
          {t.undo && (
            <button
              className="toast-undo"
              onClick={() => {
                t.undo();
                dismissToast(t.id);
              }}
            >
              <Icon name="undo" size={15} /> Deshacer
            </button>
          )}
          <button className="toast-close" aria-label="Cerrar aviso" onClick={() => dismissToast(t.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const { stage, bootError, privacy, cyclePrivacy, lock, refreshing, doRefresh, data, mutate, demo } = useBoveda();
  const [view, setView] = useState({ name: 'dashboard' });
  const [adding, setAdding] = useState(false);
  const [tourAgain, setTourAgain] = useState(false);
  // Cómo entra la pantalla de bloqueo: intro la primera vez que se abre la app y
  // la puerta cerrándose cuando se bloquea estando dentro.
  // Se calcula durante el pintado (no en un efecto) para que la pantalla nazca ya
  // con su entrada correcta, sin un fotograma intermedio.
  const booted = useRef(false);
  const prevStage = useRef('loading');
  const lockEntry = useRef('intro');
  if (stage !== prevStage.current) {
    if (stage === 'locked' || stage === 'setup') {
      lockEntry.current = !booted.current ? 'intro' : prevStage.current === 'open' ? 'closing' : 'none';
      booted.current = true;
    }
    prevStage.current = stage;
  }

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [view]);

  // Al bloquear, la próxima sesión empieza en el panel principal.
  useEffect(() => {
    if (stage !== 'open') {
      setView({ name: 'dashboard' });
      setAdding(false);
      setTourAgain(false);
    }
  }, [stage]);

  if (stage === 'error') {
    return (
      <div className="lock-screen">
        <div className="lock-card">
          <h1>No puedo abrir la bóveda</h1>
          <p className="lock-sub">
            El navegador no deja acceder al almacenamiento de la app. Suele pasar si hay otra pestaña de Bóveda abierta
            con una versión anterior (ciérrala) o en navegación privada. Tus datos no se han tocado.
          </p>
          <button className="btn btn-primary btn-block" onClick={() => location.reload()}>
            Reintentar
          </button>
          {bootError && <p className="bio-note">Detalle técnico: {bootError}</p>}
        </div>
      </div>
    );
  }
  if (stage === 'loading') {
    // Vacía a propósito: dura unos milisegundos y la intro de la caja fuerte
    // entra justo después (un logo aquí parpadearía antes de la animación).
    return <div className="splash" />;
  }
  if (stage !== 'open') {
    return <LockScreen key={stage} entry={lockEntry.current} />;
  }

  const home = () => setView({ name: 'dashboard' });
  // Tutorial: la primera vez que se entra en cada bóveda, o cuando se pide desde Ajustes.
  const showTour = tourAgain || (data && !data.settings.tourDone);
  const endTour = () => {
    setTourAgain(false);
    if (!data.settings.tourDone) {
      mutate((d) => {
        d.settings.tourDone = true;
        return d;
      });
    }
  };
  const empty = data && !data.assets.length && !(data.debts || []).length;
  const current = TAB_OF[view.name] || view.name;
  const tab = (t) => (
    <button
      key={t.name}
      className={`tab ${current === t.name ? 'tab-on' : ''}`}
      aria-current={current === t.name ? 'page' : undefined}
      onClick={() => setView({ name: t.name })}
    >
      <Icon name={t.icon} size={22} />
      {t.label}
    </button>
  );
  return (
    <div className={`app ${vaultAnimEnabled() ? "" : "app-static"}`}>
      <header className="topbar">
        <button className="brand" onClick={home} aria-label="Ir al inicio">
          <BrandMark size={26} />
          <span>Bóveda</span>
        </button>
        <div className="topbar-actions">
          <button className="btn-icon" aria-label="Actualizar precios" title="Actualizar precios" onClick={doRefresh} disabled={refreshing}>
            <Icon name="refresh" className={refreshing ? 'spin' : ''} />
          </button>
          <button
            className={`btn-icon ${privacy !== 'normal' ? 'btn-icon-on' : ''}`}
            aria-label={PRIVACY_TITLE[privacy]}
            title={PRIVACY_TITLE[privacy]}
            onClick={cyclePrivacy}
          >
            <Icon name={PRIVACY_ICON[privacy]} />
          </button>
          <button className="btn-icon" aria-label="Bloquear" title="Bloquear" onClick={lock}>
            <Icon name="lock" />
          </button>
        </div>
      </header>
      {demo && (
        <div className="demo-bar" role="status">
          <span>Cartera de ejemplo con datos ficticios. Los cambios no se guardan.</span>
          <button className="btn-text" onClick={lock}>
            Salir
          </button>
        </div>
      )}
      <main>
        <Suspense fallback={<div className="view-loading" />}>
          {view.name === 'dashboard' && (
            <Dashboard
              onOpenAsset={(id) => setView({ name: 'asset', id })}
              onOpenDebt={(id) => setView({ name: 'debt', id })}
              onOpenSettings={() => setView({ name: 'settings' })}
              onAdd={() => setAdding(true)}
            />
          )}
          {view.name === 'asset' && <AssetDetail key={view.id} assetId={view.id} onBack={home} />}
          {view.name === 'debt' && <DebtDetail key={view.id} debtId={view.id} onBack={home} />}
          {view.name === 'settings' && (
            <Settings
              onBack={home}
                onOpenTour={() => setTourAgain(true)}
              onOpenImport={() => setView({ name: 'import' })}
            />
          )}
          {view.name === 'tax' && <TaxReport onBack={home} />}
          {view.name === 'plan' && (
            <Plan onOpenAsset={(id) => setView({ name: 'asset', id })} onOpenSettings={() => setView({ name: 'settings' })} />
          )}
          {view.name === 'import' && <ImportCsv onBack={() => setView({ name: 'settings' })} />}
        </Suspense>
      </main>
      <nav className="tabbar" aria-label="Secciones">
        {TABS.slice(0, 2).map(tab)}
        <button className="tab-add" aria-label="Añadir" title="Añadir" onClick={() => setAdding(true)}>
          <Icon name="plus" size={26} strokeWidth={2.2} />
        </button>
        {TABS.slice(2).map(tab)}
      </nav>
      {adding && <AddAsset onClose={() => setAdding(false)} />}
      {showTour && !adding && (
        <Tour
          onDone={endTour}
          onAddFirst={
            empty
              ? () => {
                  endTour();
                  home();
                  setAdding(true);
                }
              : null
          }
        />
      )}
      <Toasts />
    </div>
  );
}
