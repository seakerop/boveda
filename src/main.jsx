import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BovedaProvider, useBoveda } from './lib/store.jsx';
import App from './App.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import Icon from './components/Icon.jsx';
import '@fontsource-variable/inter';
import './styles.css';
import './styles/nav.css';
import './styles/asset.css';
import './styles/import.css';
import './styles/plan.css';
import './styles/settings.css';

// Archivo principal con el que está funcionando esta página: identifica su versión.
const MAIN = new URL(import.meta.url).pathname;

function ask(worker, main) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => resolve(e.data);
    setTimeout(() => resolve(false), 3000);
    worker.postMessage({ main }, [ch.port2]);
  });
}

// Registra el service worker y avisa cuando hay una versión nueva descargada y
// esperando. Nunca recarga por su cuenta con la bóveda abierta.
function useUpdate() {
  const [waiting, setWaiting] = useState(null);
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let reg;
    let last = Date.now();
    const found = async (worker) => {
      // Primera instalación, o una que ya es la de esta página: no hay nada que avisar.
      if (!worker || !navigator.serviceWorker.controller) return;
      if (await ask(worker, MAIN)) worker.postMessage('actualizar');
      else setWaiting(worker);
    };
    navigator.serviceWorker
      .register('/sw.js')
      .then((r) => {
        reg = r;
        found(r.waiting);
        r.addEventListener('updatefound', () => {
          const w = r.installing;
          w?.addEventListener('statechange', () => w.state === 'installed' && found(w));
        });
      })
      .catch(() => {}); // sin service worker la app funciona igual, con conexión
    // Instalada en el móvil puede pasar días sin recargarse: se mira al volver.
    const onVis = () => {
      if (document.hidden || !reg || Date.now() - last < 3600000) return;
      last = Date.now();
      reg.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  return waiting;
}

function UpdateBar() {
  const { stage, flush, settled, notify } = useBoveda();
  const waiting = useUpdate();
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  const reload = useRef(false);

  useEffect(() => {
    if (!waiting) return;
    // Bloqueada y en segundo plano no hay nada que perder ni nadie mirando.
    let alive = true;
    const idle = () => alive && document.hidden && stage !== 'open';
    // Al bloquear puede quedar una copia o un guardado terminando: se le espera.
    const whenIdle = (fn) => idle() && settled().then(() => idle() && fn());
    // La activa esta pestaña (se recarga) u otra: entonces aquí se deja el aviso, y
    // lo que se esté haciendo sigue funcionando con la versión de antes.
    const onChange = () => (reload.current ? location.reload() : whenIdle(() => location.reload()));
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    const quiet = () => whenIdle(() => waiting.postMessage('actualizar-si-sola'));
    quiet();
    document.addEventListener('visibilitychange', quiet);
    return () => {
      alive = false;
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
      document.removeEventListener('visibilitychange', quiet);
    };
  }, [waiting, stage, settled]);

  async function update() {
    setBusy(true);
    if (!(await flush())) {
      setBusy(false);
      return notify('Hay un cambio sin guardar. Espera un momento y vuelve a probar.', { kind: 'error' });
    }
    if (waiting.state === 'activated') return location.reload(); // ya la activó otra pestaña
    reload.current = true;
    waiting.postMessage('actualizar');
  }

  if (!waiting || closed) return null;
  return (
    <div className="update-bar" role="status">
      <span>
        <strong>Hay una versión nueva</strong>
        {stage === 'open' && <small>Acaba lo que estés escribiendo: tendrás que volver a entrar.</small>}
      </span>
      <button className="btn-text" disabled={busy} onClick={update}>
        Actualizar
      </button>
      <button className="toast-close" aria-label="Ahora no" onClick={() => setClosed(true)}>
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

// Sin StrictMode a propósito: el doble montaje de efectos en dev duplicaría
// las llamadas a las APIs de precios (rate limits de CoinGecko).
createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    <BovedaProvider>
      <App />
      <UpdateBar />
    </BovedaProvider>
  </ErrorBoundary>
);
