import { Component } from 'react';

// Las pantallas se bajan aparte: si el trozo de una ya no existe (hay una versión
// nueva publicada) o no llega, el navegador lanza uno de estos errores.
export const isChunkError = (e) =>
  /dynamically imported module|importing a module script failed|unable to preload css|loading (css )?chunk/i.test(
    String(e?.message || e)
  );

const KEY = 'boveda:recarga';

// Recargar solo una vez: si hace menos de cinco minutos ya se hizo por esto mismo,
// no era cosa de la versión. Sin sessionStorage no se puede saber: no se recarga.
function mayReload() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY) || 0) < 5 * 60000) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

// Tira el código guardado y vuelve a bajarlo. Solo la app: los datos están en otro
// sitio y no se tocan. Sin conexión no se borra nada, o no habría con qué abrir.
async function freshReload() {
  try {
    const up = await fetch('/sw.js', { method: 'HEAD', cache: 'no-store' });
    if (up.ok) {
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
      await Promise.all(regs.map((r) => r.unregister()));
      const keys = (await window.caches?.keys()) || [];
      await Promise.all(keys.filter((k) => k.startsWith('boveda-')).map((k) => caches.delete(k)));
    }
  } catch {
    // sin conexión: se recarga con lo que haya
  }
  location.reload();
}

// Si un componente falla al pintarse, en vez de una pantalla en blanco se ve este
// aviso. Los datos no se tocan: están cifrados en el dispositivo.
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, reloading: false };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Bóveda: error al pintar la pantalla', error, info?.componentStack);
    if (isChunkError(error) && navigator.onLine && mayReload()) {
      this.setState({ reloading: true });
      freshReload();
    }
  }

  render() {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;
    if (reloading) return <div className="splash" />;
    const chunk = isChunkError(error);
    return (
      <div className="lock-screen">
        <div className="lock-card">
          <h1>{chunk ? 'Falta una parte de la app' : 'Algo ha fallado'}</h1>
          <p className="lock-sub">
            {chunk
              ? 'Esta pantalla no se ha podido descargar. Comprueba la conexión y vuelve a cargar. Tus datos siguen a salvo en este dispositivo.'
              : 'La pantalla no se ha podido mostrar. Tus datos están a salvo: siguen cifrados en este dispositivo.'}
          </p>
          <button className="btn btn-primary btn-block" onClick={freshReload}>
            Recargar la app
          </button>
          <p className="bio-note">Detalle técnico: {String(error?.message || error)}</p>
        </div>
      </div>
    );
  }
}
