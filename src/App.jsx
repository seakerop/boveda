import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useBoveda } from './lib/store.jsx';
import { createNav, HOME } from './lib/nav.js';
import LockScreen, { BrandMark } from './components/LockScreen.jsx';
import { vaultAnimEnabled } from './components/VaultDoor.jsx';
import Dashboard from './components/Dashboard.jsx';
import AddAsset from './components/AddAsset.jsx';
import Tour from './components/Tour.jsx';
import Icon from './components/Icon.jsx';
import useMedia from './components/useMedia.js';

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
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : undefined}>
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

// Hueco mientras se baja una pantalla: aparece solo si tarda (nav.css).
function ViewLoading() {
  return (
    <div className="view-loading" role="status" aria-label="Cargando">
      <span className="skel" style={{ width: '45%', height: 26 }} />
      <span className="skel" style={{ height: 150 }} />
      <span className="skel" style={{ height: 230 }} />
    </div>
  );
}

export default function App() {
  const { stage, bootError, privacy, cyclePrivacy, lock, refreshing, doRefresh, data, mutate, demo } = useBoveda();
  const [view, setView] = useState(HOME);
  const [adding, setAdding] = useState(null); // null | { type } del alta que está abierta
  const [tourAgain, setTourAgain] = useState(false);
  const wide = useMedia('(min-width: 860px)'); // navegación arriba en vez de abajo
  const mainRef = useRef(null);
  const scrollGoal = useRef(0); // a qué altura se abre la pantalla que entra
  const panelMemo = useRef({}); // pestaña, periodo… del panel, para encontrarlo igual al volver
  const closeOverlay = useRef(null);
  const stepBack = useRef(null); // retroceder un paso dentro de la pantalla (importar)
  const [nav] = useState(() =>
    createNav({
      history: window.history,
      getScroll: () => window.scrollY,
      modalOpen: () => !!document.querySelector('.modal-back'),
      // useModal cierra con Escape: sirve para los modales de cualquier pantalla.
      closeModal: () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
      stepBack: () => !!stepBack.current?.(),
      onChange: (entry, info) => {
        if (info.closedOverlay) closeOverlay.current?.();
        scrollGoal.current = entry.scroll || 0;
        setView(entry.view);
      },
    })
  );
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
    window.history.scrollRestoration = 'manual';
    const onPop = (e) => nav.onPop(e.state);
    window.addEventListener('popstate', onPop);
    nav.start();
    return () => window.removeEventListener('popstate', onPop);
  }, [nav]);

  // Pantalla nueva: arriba del todo, o donde se dejó si se vuelve a ella. El foco pasa
  // al contenido solo si se había quedado en un botón que ya no existe.
  useLayoutEffect(() => {
    window.scrollTo(0, scrollGoal.current);
    if (view !== HOME && document.activeElement === document.body) mainRef.current?.focus({ preventScroll: true });
  }, [view]);
  // La pantalla de la contraseña puede haber quedado desplazada (por el teclado del
  // móvil): el panel se abre arriba.
  useLayoutEffect(() => {
    if (stage === 'open') window.scrollTo(0, 0);
  }, [stage]);

  // Al bloquear, la próxima sesión empieza en el panel principal y el botón Atrás no
  // encuentra ninguna pantalla de esta.
  useEffect(() => {
    if (stage === 'open') {
      nav.unlock();
      return;
    }
    nav.lock();
    scrollGoal.current = 0;
    panelMemo.current = {};
    setView(HOME);
    setAdding(null);
    setTourAgain(false);
  }, [stage, nav]);

  // Tutorial: la primera vez que se entra en cada bóveda, o cuando se pide desde Ajustes.
  const showTour = stage === 'open' && (tourAgain || !!(data && !data.settings.tourDone));
  const endTour = () => {
    setTourAgain(false);
    if (data && !data.settings.tourDone) {
      mutate((d) => {
        d.settings.tourDone = true;
        return d;
      });
    }
  };
  // El alta y el tutorial ocupan un paso del historial: Atrás los cierra también en el
  // panel, donde si no se saldría de la app.
  const overlay = stage === 'open' && (!!adding || showTour);
  useEffect(() => {
    if (overlay && !nav.entry.overlay) nav.push(nav.entry.view, true);
    else if (!overlay && nav.entry.overlay) nav.back();
  }, [overlay, nav]);
  closeOverlay.current = () => {
    if (adding) setAdding(null);
    else if (showTour) endTour();
  };

  // Una ficha de algo que ya no existe (borrado, o deshecho su alta): atrás.
  const gone =
    stage === 'open' &&
    data &&
    ((view.name === 'asset' && !data.assets.some((x) => x.id === view.id)) ||
      (view.name === 'debt' && !(data.debts || []).some((x) => x.id === view.id)));
  useEffect(() => {
    if (gone) nav.back();
  }, [gone, view, nav]);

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

  const toTop = () => window.scrollTo({ top: 0, behavior: vaultAnimEnabled() ? 'smooth' : 'auto' });
  const back = () => nav.back();
  const home = () => (nav.depth ? nav.home() : toTop());
  const go = (name, id) => {
    if (name === 'dashboard') home();
    else if (view.name === name && view.id === id) toTop();
    else nav.push(id ? { name, id } : { name });
  };
  const empty = data && !data.assets.length && !(data.debts || []).length;
  const current = TAB_OF[view.name] || view.name;
  const tab = (t) => (
    <button
      key={t.name}
      className={`tab ${current === t.name ? 'tab-on' : ''}`}
      aria-current={current === t.name ? 'page' : undefined}
      onClick={() => go(t.name)}
    >
      <Icon name={t.icon} size={wide ? 18 : 22} />
      {t.label}
    </button>
  );
  const addButton = (
    <button className="tab-add" aria-label="Añadir" title="Añadir" onClick={() => setAdding({ type: null })}>
      <Icon name="plus" size={wide ? 18 : 26} strokeWidth={2.2} />
      {wide && <span>Añadir</span>}
    </button>
  );
  return (
    <div className={`app ${vaultAnimEnabled() ? '' : 'app-static'}`} data-view={view.name}>
      <header className="topbar">
        <button className="brand" onClick={home} aria-label="Bóveda, ir al inicio">
          <BrandMark size={26} />
          <span>Bóveda</span>
        </button>
        {wide && (
          <nav className="topnav" aria-label="Secciones">
            {TABS.map(tab)}
          </nav>
        )}
        <div className="topbar-actions">
          {wide && addButton}
          <button
            className="btn-icon"
            aria-label={refreshing ? 'Actualizando precios' : 'Actualizar precios'}
            title="Actualizar precios"
            onClick={doRefresh}
            disabled={refreshing}
          >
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
          <span>Cartera de ejemplo: no se guarda nada.</span>
          <button className="btn-text" onClick={lock}>
            Salir
          </button>
        </div>
      )}
      <main ref={mainRef} tabIndex={-1}>
        {/* La clave hace que cada pantalla entre con su transición. */}
        <div className="view" key={view.name + (view.id || '')}>
          <Suspense fallback={<ViewLoading />}>
            {view.name === 'dashboard' && (
              <Dashboard
                memo={panelMemo}
                onOpenAsset={(id) => go('asset', id)}
                onOpenDebt={(id) => go('debt', id)}
                onOpenSettings={() => go('settings')}
                onOpenImport={() => go('import')}
                onAdd={(type = null) => setAdding({ type })}
              />
            )}
            {view.name === 'asset' && <AssetDetail assetId={view.id} onBack={back} />}
            {view.name === 'debt' && <DebtDetail debtId={view.id} onBack={back} />}
            {view.name === 'settings' && (
              <Settings onBack={back} onOpenTour={() => setTourAgain(true)} onOpenImport={() => go('import')} />
            )}
            {view.name === 'tax' && <TaxReport />}
            {view.name === 'plan' && (
              <Plan onOpenAsset={(id) => go('asset', id)} onOpenSettings={() => go('settings')} />
            )}
            {view.name === 'import' && <ImportCsv onBack={back} stepBack={stepBack} />}
          </Suspense>
        </div>
      </main>
      {!wide && (
        <nav className="tabbar" aria-label="Secciones">
          {TABS.slice(0, 2).map(tab)}
          {addButton}
          {TABS.slice(2).map(tab)}
        </nav>
      )}
      {adding && <AddAsset initialType={adding.type} onClose={() => setAdding(null)} />}
      {showTour && !adding && (
        <Tour
          onDone={endTour}
          onAddFirst={
            empty
              ? () => {
                  // El alta ocupa el sitio del tutorial, con el panel debajo.
                  endTour();
                  if (view.name !== 'dashboard') nav.replace(HOME);
                  setAdding({ type: null });
                }
              : null
          }
        />
      )}
      <Toasts />
    </div>
  );
}
