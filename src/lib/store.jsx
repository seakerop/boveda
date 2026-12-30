import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as db from './db.js';
import * as vc from './vaultCrypto.js';
import * as bio from './bioUnlock.js';
import { refreshMarket } from './prices.js';
import { buildDailySeries, computePositions } from './portfolio.js';
import { applyBackfill, backfillPatch, DEFAULT_SETTINGS, normalizeVault, VAULT_VERSION } from './migrate.js';
import { timeStr, todayStr } from './dates.js';
import { demoVault } from './demo.js';

const EMPTY_VAULT = () => ({
  version: VAULT_VERSION,
  settings: { ...DEFAULT_SETTINGS },
  assets: [],
  transactions: [],
  valuations: [],
  debts: [],
  debtEvents: [],
});

const EMPTY_MARKET = () => ({ priceCache: {}, fxCache: {}, euriborCache: null });

const Ctx = createContext(null);
export const useBoveda = () => useContext(Ctx);

async function writeMarketRecord(id, key, market) {
  await db.putMarket({ id, ...(await vc.encryptJson(key, market)) });
}

// La contraseña abre esta bóveda → {key, data}; si no, null.
async function tryOpen(record, password) {
  try {
    const key = await vc.deriveKey(password, vc.unb64(record.salt), record.iter || vc.PBKDF2_ITER);
    return { key, data: await vc.decryptJson(key, record.iv, record.data) };
  } catch {
    return null;
  }
}

// Dos bóvedas con la misma contraseña: solo se podría abrir una de ellas, y sin
// avisar de cuál. Se comprueba antes de crear o cambiar. No revela nada que no
// revele ya escribir esa contraseña en la pantalla de bloqueo.
const SAME_PW = 'Esa contraseña ya abre una bóveda de este dispositivo. Usa otra.';
async function passwordTaken(password) {
  for (const v of await db.allVaults()) if (await tryOpen(v, password)) return true;
  return false;
}

// Lo que se enseña de una bóveda antes de restaurar.
function vaultSummary(raw) {
  const { vault } = normalizeVault(raw);
  return {
    assets: vault.assets.length + vault.debts.length,
    txs: vault.transactions.length,
    lastTx: vault.transactions.reduce((m, t) => (t.date > m ? t.date : m), '') || null,
  };
}

// Aviso entre pestañas de que se ha escrito en una bóveda (solo su id interno).
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('boveda');
const announce = (id) => channel?.postMessage(id);

// Pide que el navegador no borre los datos si falta espacio. Chrome decide solo;
// Firefox pregunta, así que como mucho una vez al mes.
async function askPersist() {
  try {
    if (await navigator.storage.persisted()) return;
    const last = Number(localStorage.getItem('boveda:persist') || 0);
    if (Date.now() - last < 30 * 86400000) return;
    localStorage.setItem('boveda:persist', String(Date.now()));
    await navigator.storage.persist();
  } catch {
    // navegador sin soporte: se queda como estaba
  }
}

// El móvil deja compartir archivos con el menú del sistema.
export const canShareFiles = () =>
  !!window.matchMedia?.('(pointer: coarse)').matches && typeof File !== 'undefined' && !!navigator.canShare;

const HIDE_LOCK_MS = 20000;
const HOLD_MS = 2 * 60000;
const COPY_DELAY_MS = 15000;

const REFRESH_EVERY_MS = 5 * 60 * 1000;

export function BovedaProvider({ children }) {
  const [stage, setStage] = useState('loading'); // loading | setup | locked | open
  const [vault, setVault] = useState(null);
  const [market, setMarket] = useState(EMPTY_MARKET);
  const [quotes, setQuotes] = useState({});
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefresh, setLastRefresh] = useState(null);
  const [marketErrors, setMarketErrors] = useState([]);
  const [privacy, setPrivacy] = useState('normal'); // normal | hidden | percent
  const [toasts, setToasts] = useState([]);
  // Huella: disponibilidad del dispositivo y estado en la pantalla de bloqueo
  // (ready = hay bóvedas desbloqueables; expired = las hay pero toca contraseña).
  const [bioState, setBioState] = useState({ avail: false, ready: false, expired: false });
  const [bioOn, setBioOn] = useState(false); // la bóveda abierta tiene huella activa
  // Cartera de ejemplo abierta: sin clave ni registro, así que nada se guarda.
  const [demo, setDemo] = useState(false);
  const demoRef = useRef(false);
  demoRef.current = demo;
  // Cambia en cada sesión: un refresco que empezó en otra no escribe en esta.
  const sessionRef = useRef(0);

  // Motivo por el que se ha vuelto a la pantalla de bloqueo, si no fue la persona.
  const [lockNote, setLockNote] = useState('');
  // Carpeta de copias de la bóveda abierta: off | ok | saving | paused | lost | error
  const [copyState, setCopyState] = useState('off');

  // Sesión de la bóveda abierta (db.js): clave, cola de guardado y versión escrita.
  const sessRef = useRef(null);
  const vaultRef = useRef(null);
  const marketRef = useRef(EMPTY_MARKET());
  const copyTimer = useRef(null);
  const changeSeq = useRef(0);
  const refreshSig = useRef('');
  const refreshBusy = useRef(false);
  const refreshPending = useRef(false);
  const lastRefreshRef = useRef(0);
  const hideHold = useRef(0); // hasta cuándo se perdona estar en segundo plano (holdHideLock)
  // La referencia va siempre por delante del estado: dos cambios seguidos en el
  // mismo toque parten uno del otro, no del último pintado.
  const showVault = useCallback((v) => {
    vaultRef.current = v;
    setVault(v);
  }, []);
  // Llamar justo antes de abrir algo del sistema que tapa la app (elegir un archivo,
  // compartir): en el móvil cuenta como salir, y a los 20 s se bloquearía a mitad.
  // Da dos minutos como mucho y se anula sola al volver, o con la función que
  // devuelve. El bloqueo por inactividad no cambia.
  const holdHideLock = useCallback(() => {
    const until = Date.now() + HOLD_MS;
    hideHold.current = until;
    return () => {
      if (hideHold.current === until) hideHold.current = 0;
    };
  }, []);
  const showMarket = useCallback((m) => {
    marketRef.current = m;
    setMarket(m);
  }, []);

  // Lo que ven los componentes: la bóveda con las cachés de mercado al lado.
  const data = useMemo(() => (vault ? { ...vault, ...market } : null), [vault, market]);
  const dataRef = useRef(null);
  dataRef.current = data;

  const refreshBio = useCallback(async () => {
    const avail = await bio.bioSupported();
    if (!avail) return setBioState({ avail: false, ready: false, expired: false });
    const vaults = await db.allVaults();
    const enrolled = vaults.filter((v) => v.bio);
    const fresh = enrolled.filter((v) => bio.pwFresh(v.bio));
    setBioState({ avail, ready: fresh.length > 0, expired: !fresh.length && enrolled.length > 0 });
  }, []);

  const [bootError, setBootError] = useState(null);
  useEffect(() => {
    db.allVaults()
      .then((v) => setStage(v.length ? 'locked' : 'setup'))
      .catch((e) => {
        // Sin acceso a IndexedDB (navegación privada estricta, otra pestaña con
        // una versión vieja abierta…): mejor decirlo que quedarse cargando.
        setBootError(String(e?.message || e?.name || e));
        setStage('error');
      });
    refreshBio().catch(() => {});
  }, [refreshBio]);

  // Con la app bloqueada, recalcular el estado de la huella al volver el foco:
  // si la ventana de 14 días expira con la pestaña abierta, el botón se retira.
  useEffect(() => {
    if (stage !== 'locked') return;
    const onFocus = () => refreshBio();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [stage, refreshBio]);

  // ---------- avisos (toasts) ----------
  const dismissToast = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const notify = useCallback(
    (text, opts = {}) => {
      const id = crypto.randomUUID();
      setToasts((t) => [...t.slice(-2), { id, text, kind: opts.kind || 'info', undo: opts.undo || null }]);
      setTimeout(() => dismissToast(id), opts.ms || (opts.undo ? 7000 : 4000));
      return id;
    },
    [dismissToast]
  );

  // ---------- persistencia ----------
  const saveFailed = useRef(0);
  const reportSaveError = useCallback(
    (s, e) => {
      if (e instanceof db.SessionClosed) return; // ya se ha explicado al cerrar
      console.error('Error guardando la bóveda:', e);
      const full = e?.name === 'QuotaExceededError';
      const why = full ? 'no queda espacio en el dispositivo' : e?.name || 'error';
      if (sessRef.current !== s) {
        // Se bloqueó con el guardado en marcha: que se sepa al volver.
        setLockNote(`El último cambio no se pudo guardar (${why}). Al entrar, comprueba que esté.`);
        return;
      }
      // Un aviso por ráfaga de errores, no uno por edición.
      if (Date.now() - saveFailed.current < 15000) return;
      saveFailed.current = Date.now();
      notify(
        full
          ? 'No queda espacio en el dispositivo y el último cambio no se ha guardado. Libera espacio sin cerrar la app: se volverá a intentar.'
          : `No se pudo guardar el último cambio (${why}). Se volverá a intentar; no cierres la app todavía.`,
        { kind: 'error', ms: 12000 }
      );
    },
    [notify]
  );

  // Guardados y copias en marcha, también los que siguen tras bloquear.
  const jobs = useRef(new Set());
  const track = useCallback((p) => {
    jobs.current.add(p);
    const end = () => jobs.current.delete(p);
    p.then(end, end);
    return p;
  }, []);
  // Espera a que acaben (con tope: una carpeta que no responde no lo bloquea todo).
  const settled = useCallback(
    () => Promise.race([Promise.allSettled([...jobs.current]), new Promise((r) => setTimeout(r, 15000))]),
    []
  );

  const scheduleCopyRef = useRef(null);
  const commit = useCallback(
    (fn, silent = false) => {
      const s = sessRef.current;
      if (!s) return;
      // Sin fn solo se reintenta lo que no se pudo guardar.
      const change =
        fn &&
        ((d) => {
          const next = fn(d);
          // Que hay algo por copiar se guarda con el propio cambio: si la app se
          // cierra antes de copiarlo, se hace la próxima vez.
          if (next && !silent && next.settings.autoCopy) next.settings.autoCopy.pending = true;
          return next;
        });
      const saved = track(s.commit(change));
      showVault(s.head);
      if (!silent) {
        changeSeq.current++;
        scheduleCopyRef.current?.();
      }
      saved.then(
        () => announce(s.id),
        (e) => reportSaveError(s, e)
      );
      return saved;
    },
    [showVault, reportSaveError, track]
  );

  const mutate = useCallback(
    (fn) => {
      if (sessRef.current) return void commit(fn);
      if (vaultRef.current) showVault(fn(structuredClone(vaultRef.current)) || vaultRef.current); // cartera de ejemplo
    },
    [commit, showVault]
  );

  const persistMarket = useCallback((m) => {
    const s = sessRef.current;
    if (!s) return;
    s.enqueue(() => writeMarketRecord(s.id, s.key, m)).catch((e) => {
      if (!(e instanceof db.SessionClosed)) console.error('Error guardando la caché de mercado:', e);
    });
  }, []);

  const updateMarket = useCallback(
    (fn) => {
      const next = fn(marketRef.current);
      showMarket(next);
      persistMarket(next);
    },
    [persistMarket, showMarket]
  );

  const resetSession = useCallback(() => {
    clearTimeout(copyTimer.current);
    sessRef.current = null;
    refreshSig.current = '';
    lastRefreshRef.current = 0;
    showVault(null);
    showMarket(EMPTY_MARKET());
    setQuotes({});
    setMarketErrors([]);
    setLastRefresh(null);
    setToasts([]);
    setPrivacy('normal');
    setBioOn(false);
    setDemo(false);
    setCopyState('off');
    sessionRef.current += 1;
  }, [showVault, showMarket]);

  // A donde toque según haya o no bóvedas. Mientras se comprueba, pantalla de
  // carga: con la cartera ya vaciada no puede quedar ninguna vista leyéndola.
  const leave = useCallback(() => {
    resetSession();
    setStage('loading');
    db.allVaults()
      .then((v) => setStage(v.length ? 'locked' : 'setup'))
      .catch(() => setStage('setup'));
    refreshBio();
  }, [refreshBio, resetSession]);

  const copyNowRef = useRef(null);
  const lock = useCallback(() => {
    if (demoRef.current) return leave(); // al salir del ejemplo se vuelve a donde se estaba
    // Último intento de lo que no se pudo guardar; si falla, reportSaveError lo deja
    // dicho en la pantalla de bloqueo.
    if (sessRef.current?.dirty) commit(null, true);
    // La copia pendiente sale ya: va cifrada y no necesita la pantalla abierta.
    if (vaultRef.current?.settings.autoCopy?.pending) copyNowRef.current?.().catch(() => {});
    resetSession();
    setLockNote('');
    setStage('locked');
    refreshBio();
  }, [commit, leave, refreshBio, resetSession]);

  // Abre la sesión de guardado de un registro ya descifrado.
  const startSession = useCallback(
    (record, key, d, m) => {
      const s = db.vaultSession({
        id: record.id,
        key,
        record,
        data: d,
        io: {
          get: db.getVault,
          patch: db.patchVault,
          shrink: (k) => writeMarketRecord(record.id, k, EMPTY_MARKET()),
        },
        crypt: {
          enc: vc.encryptJson,
          dec: async (k, rec) => normalizeVault(await vc.decryptJson(k, rec.iv, rec.data)).vault,
        },
        on: {
          merged: (v, hasBio) => {
            if (sessRef.current !== s) return;
            setBioOn(hasBio);
            showVault(v);
          },
          closed: (why) => {
            if (sessRef.current !== s) return;
            setLockNote(
              why === 'borrada'
                ? 'Esta bóveda se ha borrado desde otra pestaña.'
                : 'La contraseña se ha cambiado desde otra pestaña. Entra con la nueva.'
            );
            leave();
          },
        },
      });
      sessRef.current = s;
      setBioOn(!!record.bio);
      setLockNote('');
      showMarket(m);
      showVault(d);
      setStage('open');
      askPersist();
      return s;
    },
    [leave, showMarket, showVault]
  );

  // Otra pestaña ha escrito: si es en esta bóveda, se pone al día; si aquí aún no
  // había ninguna, ya la hay.
  useEffect(() => {
    if (!channel) return;
    const onMsg = (e) => {
      const s = sessRef.current;
      if (s) {
        if (e.data === s.id) {
          s.sync().then(
            (rec) => sessRef.current === s && setBioOn(!!rec.bio),
            () => {}
          );
        }
      } else if (!demoRef.current) {
        db.allVaults().then((v) => setStage((st) => (st === 'locked' && !v.length ? 'setup' : st === 'setup' && v.length ? 'locked' : st)), () => {});
      }
    };
    channel.addEventListener('message', onMsg);
    return () => channel.removeEventListener('message', onMsg);
  }, []);

  // Un cambio sin escribir: se reintenta cada poco y se avisa antes de cerrar.
  useEffect(() => {
    if (stage !== 'open') return;
    const timer = setInterval(() => {
      const s = sessRef.current;
      if (s?.dirty && !s.pending) commit(null, true);
    }, 20000);
    const onLeave = (e) => {
      const s = sessRef.current;
      if (s?.dirty || s?.pending) e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => {
      clearInterval(timer);
      window.removeEventListener('beforeunload', onLeave);
    };
  }, [stage, commit]);

  // Espera a que todo lo encolado esté escrito (antes de recargar por una versión nueva).
  const flush = useCallback(async () => {
    await sessRef.current?.idle();
    return !sessRef.current?.dirty;
  }, []);

  const openDemo = useCallback(async (beforeOpen) => {
    await runBeforeOpen(beforeOpen);
    resetSession();
    showVault(normalizeVault(demoVault()).vault);
    setDemo(true);
    setStage('open');
  }, [resetSession, showVault]);

  async function createVaultRecord(password) {
    if (await passwordTaken(password)) throw new Error(SAME_PW);
    const salt = vc.newSalt();
    const key = await vc.deriveKey(password, salt);
    const id = crypto.randomUUID();
    const d = EMPTY_VAULT();
    const record = { id, salt: vc.b64(salt), iter: vc.PBKDF2_ITER, ...(await vc.encryptJson(key, d)) };
    // Toda bóveda (señuelo incluido) tiene su registro de caché desde el
    // principio: que exista o no, no delata cuál se usa a diario.
    await db.putVault(record, { id, ...(await vc.encryptJson(key, EMPTY_MARKET())) });
    announce(id);
    return { record, key, d };
  }

  // beforeOpen (opcional): se espera justo antes de mostrar los datos. La pantalla
  // de bloqueo lo usa para la animación de la caja fuerte abriéndose.
  const runBeforeOpen = async (beforeOpen) => {
    if (!beforeOpen) return;
    try {
      await beforeOpen();
    } catch {
      // una animación que falle nunca debe impedir abrir la bóveda
    }
  };

  const createAndOpen = useCallback(
    async (password, beforeOpen) => {
      const { record, key, d } = await createVaultRecord(password);
      await runBeforeOpen(beforeOpen);
      startSession(record, key, d, EMPTY_MARKET());
    },
    [startSession]
  );

  const createDecoy = useCallback(async (password) => {
    await createVaultRecord(password);
  }, []);

  // Abre un registro ya descifrado: carga su caché de mercado y migra si toca.
  const openRecord = useCallback(
    async (record, key, rawData) => {
      const { vault: v, legacy, migrated } = normalizeVault(rawData);
      let m = EMPTY_MARKET();
      let marketOk = false;
      try {
        const rec = await db.getMarket(record.id);
        if (rec) {
          m = { ...m, ...(await vc.decryptJson(key, rec.iv, rec.data)) };
          delete m.benchCache; // de cuando había comparación con índices
          marketOk = true;
        }
      } catch {
        // caché ilegible (o relleno aleatorio de la actualización): se
        // reconstruye sola con el próximo refresco
      }
      const marketWasEmpty = !Object.keys(m.priceCache || {}).length;
      if (Object.keys(legacy).length && marketWasEmpty) m = { ...m, ...legacy };
      startSession(record, key, v, m);
      // Primero la caché y después la bóveda: si la app se cerrase entre las dos
      // escrituras, la bóveda vieja (con las cachés dentro) sigue intacta.
      if (!marketOk || Object.keys(legacy).length) persistMarket(m);
      if (migrated) commit(null, true);
      scheduleCopyRef.current?.();
    },
    [startSession, commit, persistMarket]
  );

  const unlock = useCallback(
    async (password, beforeOpen) => {
      for (const v of await db.allVaults()) {
        const hit = await tryOpen(v, password);
        if (!hit) continue; // no es la de esta bóveda: probar la siguiente
        let record = v;
        if (v.bio) {
          // Entrar con contraseña re-arma el recordatorio de la huella (pwAt). Solo
          // si nadie ha guardado mientras se derivaba la clave.
          const r = await db.patchVault(v.id, v.iv, { bio: { ...v.bio, pwAt: Date.now() } }).catch(() => null);
          if (r?.ok) record = r.record;
        }
        await runBeforeOpen(beforeOpen);
        await openRecord(record, hit.key, hit.data);
        return true;
      }
      return false;
    },
    [openRecord]
  );

  // Desbloqueo con huella: una verificación contra las bóvedas con huella
  // vigente; la que responda se abre. Sin registros vigentes no hay botón.
  const unlockWithBio = useCallback(async (beforeOpen) => {
    try {
      const vaults = await db.allVaults();
      const fresh = vaults.filter((v) => v.bio && bio.pwFresh(v.bio));
      if (!fresh.length) {
        refreshBio(); // retira el botón y muestra la nota de los 14 días
        return { ok: false, error: 'Hoy toca escribir la contraseña.' };
      }
      const { record, keyBits } = await bio.bioUnlock(fresh);
      const key = await vc.keyFromBits(keyBits);
      const d = await vc.decryptJson(key, record.iv, record.data);
      await runBeforeOpen(beforeOpen);
      await openRecord(record, key, d);
      return { ok: true };
    } catch (e) {
      if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') return { ok: false, cancelled: true };
      return { ok: false, error: bio.bioErrMsg(e) };
    }
  }, [openRecord, refreshBio]);

  // Activar la huella exige la contraseña maestra en el momento: confirma que
  // el dueño la sabe (y por eso re-arma pwAt), y evita retener los bits de la
  // clave en memoria durante toda la sesión.
  const enableBio = useCallback(
    async (password) => {
      const s = sessRef.current;
      await s.idle(); // que el registro leído refleje escrituras encoladas (no rechaza nunca)
      const rec = await db.getVault(s.id);
      if (!rec) throw new Error('No se encontró la bóveda.');
      let bits;
      try {
        bits = await vc.deriveBits(password, vc.unb64(rec.salt), rec.iter || vc.PBKDF2_ITER);
        await vc.decryptJson(await vc.keyFromBits(bits), rec.iv, rec.data);
      } catch {
        throw new Error('Contraseña incorrecta.');
      }
      const enrolled = await bio.enrollBio(bits);
      try {
        await s.enqueue(() => db.patchVault(s.id, null, { bio: { ...enrolled, pwAt: Date.now() } }));
      } catch (e) {
        throw new Error(`No se pudo guardar la huella (${e?.name || 'error'}).`);
      }
      announce(s.id);
      setBioOn(true);
      refreshBio();
    },
    [refreshBio]
  );

  const disableBio = useCallback(async () => {
    const s = sessRef.current;
    try {
      await s.enqueue(() => db.patchVault(s.id, null, { bio: null }));
      announce(s.id);
      setBioOn(false);
    } finally {
      refreshBio();
    }
  }, [refreshBio]);

  const changePassword = useCallback(
    async (newPassword) => {
      const s = sessRef.current;
      if (await passwordTaken(newPassword)) throw new Error(SAME_PW);
      const salt = vc.newSalt();
      const key = await vc.deriveKey(newPassword, salt);
      try {
        await s.rekey(key, vc.b64(salt), vc.PBKDF2_ITER, marketRef.current);
      } catch (e) {
        if (e instanceof db.SessionClosed) throw e;
        throw new Error(`No se pudo cambiar la contraseña (${e?.name || 'error'}): sigue siendo la anterior.`);
      }
      announce(s.id);
      setBioOn(false);
      refreshBio();
    },
    [refreshBio]
  );

  // ---------- copias ----------
  // El registro cifrado tal como está escrito, con lo último ya guardado.
  const currentRecord = useCallback(async (s) => {
    await s.idle();
    if (s.dirty) await commit(null, true); // si sigue sin poder escribirse, falla y se dice
    const rec = await db.getVault(s.id);
    if (!rec) throw new Error('No se encontró la bóveda.');
    return rec;
  }, [commit]);

  // Copia a mano. En el móvil, con el menú "Compartir" del sistema (Drive, Archivos,
  // correo…), que en una app instalada es más fiable que una descarga; en ordenador,
  // o con download = true, descarga normal.
  const exportBackup = useCallback(async ({ download = false } = {}) => {
    const s = sessRef.current;
    const json = JSON.stringify(vc.backupPayload(await currentRecord(s)));
    // Chrome en Android no deja compartir .json, pero sí .txt: el contenido es el mismo.
    const ext = /Android/.test(navigator.userAgent) ? 'txt' : 'json';
    const type = ext === 'txt' ? 'text/plain' : 'application/json';
    const name = `boveda-backup-${todayStr()}`;
    let shared = false;
    if (!download && canShareFiles()) {
      const file = new File([json], `${name}.${ext}`, { type });
      if (navigator.canShare({ files: [file] })) {
        // La hoja de compartir pasa la app a segundo plano: que no se bloquee
        // mientras eliges dónde guardar el backup.
        const release = holdHideLock();
        try {
          await navigator.share({ files: [file], title: 'Copia de seguridad de Bóveda' });
          shared = true;
        } catch (e) {
          if (e?.name === 'AbortError') return { ok: false, cancelled: true };
          // NotAllowedError u otro: se cae a la descarga normal
        } finally {
          release();
        }
      }
    }
    if (!shared) {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }
    if (sessRef.current === s) {
      commit((d) => {
        d.settings.lastBackupAt = todayStr();
        return d;
      }, true);
    }
    return { ok: true, shared };
  }, [commit, currentRecord, holdHideLock]);

  // Guarda en la carpeta elegida la copia del día. ask: se puede pedir permiso
  // (solo tras un toque).
  const copyWork = useCallback(async ({ ask = false } = {}) => {
    const s = sessRef.current;
    const conf = s?.head.settings.autoCopy;
    if (!conf) return { ok: false };
    const show = (st) => sessRef.current === s && setCopyState(st);
    clearTimeout(copyTimer.current);
    try {
      const dir = await db.getFolder(conf.dir);
      if (!dir) {
        show('lost');
        return { ok: false };
      }
      const release = ask ? holdHideLock() : () => {};
      if (!(await db.folderAllowed(dir, ask).finally(release))) {
        show('paused');
        return { ok: false };
      }
      show('saving');
      const seq = changeSeq.current;
      const rec = await s.enqueue(() => db.getVault(s.id));
      const day = todayStr();
      const files = await db.writeCopy(dir, s.head.settings.autoCopy?.files || [], vc.backupPayload(rec), day, timeStr());
      // Directo a la sesión: puede haberse bloqueado la pantalla entretanto.
      await s.commit((d) => {
        if (d.settings.autoCopy) Object.assign(d.settings.autoCopy, { files, at: day, pending: seq !== changeSeq.current });
        return d;
      });
      if (sessRef.current === s) showVault(s.head);
      announce(s.id);
      show('ok');
      return { ok: true };
    } catch (e) {
      if (e instanceof db.SessionClosed) return { ok: false };
      console.error('Copia automática:', e);
      show(e?.name === 'NotFoundError' ? 'lost' : e?.name === 'NotAllowedError' ? 'paused' : 'error');
      return { ok: false };
    }
  }, [showVault, holdHideLock]);
  const copyNow = useCallback((opts) => track(copyWork(opts)), [copyWork, track]);
  copyNowRef.current = copyNow;

  scheduleCopyRef.current = () => {
    clearTimeout(copyTimer.current);
    if (sessRef.current?.head.settings.autoCopy?.pending) copyTimer.current = setTimeout(copyNow, COPY_DELAY_MS);
  };

  // Estado de la carpeta al abrir la bóveda.
  const copyDir = vault?.settings.autoCopy?.dir;
  useEffect(() => {
    if (!copyDir) return setCopyState('off');
    let alive = true;
    (async () => {
      const dir = await db.getFolder(copyDir);
      const st = !dir ? 'lost' : (await db.folderAllowed(dir)) ? 'ok' : 'paused';
      if (alive) setCopyState((prev) => (prev === 'saving' ? prev : st));
    })().catch(() => alive && setCopyState('error'));
    return () => {
      alive = false;
    };
  }, [copyDir]);

  const chooseCopyFolder = useCallback(async () => {
    const s = sessRef.current;
    const release = holdHideLock();
    let dir;
    try {
      // Siempre desde Documentos: sin esto, el selector se abriría en la última
      // carpeta usada, que puede ser la de otra bóveda.
      dir = await window.showDirectoryPicker({ mode: 'readwrite', startIn: 'documents' });
    } catch (e) {
      if (e?.name === 'AbortError') return { ok: false, cancelled: true };
      throw new Error('El navegador no ha dejado usar esa carpeta. Prueba con otra.');
    } finally {
      release();
    }
    if (sessRef.current !== s) return { ok: false };
    const old = s.head.settings.autoCopy?.dir;
    const key = crypto.randomUUID();
    await db.putFolder(key, dir);
    // Carpeta nueva, lista nueva: lo que hubiera en la anterior se queda como está.
    await commit((d) => {
      d.settings.autoCopy = { dir: key, name: dir.name, files: [], at: null };
      return d;
    });
    if (old) await db.dropFolder(old).catch(() => {});
    return copyNow({ ask: true });
  }, [commit, copyNow, holdHideLock]);

  // Deja de copiar. Las copias ya hechas no se tocan.
  const stopCopies = useCallback(async () => {
    const conf = sessRef.current?.head.settings.autoCopy;
    if (!conf) return;
    clearTimeout(copyTimer.current);
    await commit((d) => {
      delete d.settings.autoCopy;
      return d;
    }, true);
    await db.dropFolder(conf.dir).catch(() => {});
  }, [commit]);

  // Restaurar, en dos pasos. Aquí se abre la copia con su contraseña y se mira qué
  // hay en el dispositivo; no se escribe nada. Lo que se sustituiría solo se dice
  // después de acertar la contraseña: antes, la pantalla de bloqueo no puede contar
  // a cualquiera con un archivo qué bóvedas existen aquí.
  const openBackup = useCallback(async (backup, password) => {
    const hit = await tryOpen(backup, password);
    if (!hit) throw new Error('Esa contraseña no abre esta copia. Es la que tenías cuando la hiciste.');
    const out = { backup, key: hit.key, data: hit.data, summary: vaultSummary(hit.data), replaces: null };
    for (const v of await db.allVaults()) {
      const same = v.salt === backup.salt && (v.iter || vc.PBKDF2_ITER) === backup.iter;
      const mine = await tryOpen(v, password);
      if (!same && !mine) continue;
      out.replaces = { record: v, same, summary: mine ? vaultSummary(mine.data) : null, equal: v.iv === backup.iv };
      if (same) break;
    }
    return out;
  }, []);

  // Escribe la copia ya abierta y entra en ella. Si sustituye a una bóveda, solo si
  // sigue siendo la que se enseñó.
  const restoreBackup = useCallback(
    async ({ backup, key, data: raw, replaces }, beforeOpen) => {
      const { salt, iter, iv, data: ct } = backup;
      const market = async (id) => ({ id, ...(await vc.encryptJson(key, EMPTY_MARKET())) });
      let record;
      if (replaces) {
        const { id, iv: seen } = replaces.record;
        // Misma sal: la clave es la misma, así que la huella y la caché siguen valiendo.
        const res = await db.patchVault(
          id,
          seen,
          { salt, iter, iv, data: ct, ...(replaces.same ? {} : { bio: null }) },
          replaces.same ? undefined : await market(id)
        );
        if (!res.ok) throw new Error('La bóveda de este dispositivo acaba de cambiar en otra pestaña. Vuelve a elegir el archivo.');
        record = res.record;
      } else {
        const id = crypto.randomUUID();
        record = { id, salt, iter, iv, data: ct };
        await db.putVault(record, await market(id));
      }
      announce(record.id);
      await runBeforeOpen(beforeOpen);
      await openRecord(record, key, raw);
    },
    [openRecord]
  );

  const wipeVault = useCallback(async () => {
    const s = sessRef.current;
    const dir = s.head.settings.autoCopy?.dir;
    try {
      await s.enqueue(() => db.deleteVault(s.id)); // detrás de lo encolado: nada la vuelve a crear
    } catch (e) {
      throw new Error(`No se pudo borrar la bóveda (${e?.name || 'error'}).`);
    }
    if (dir) await db.dropFolder(dir).catch(() => {}); // solo el acceso; las copias siguen en su carpeta
    announce(s.id);
    leave();
  }, [leave]);

  // ---------- mercado ----------
  const doRefreshRef = useRef(null);
  const doRefresh = useCallback(async () => {
    const d = dataRef.current;
    if (!d) return;
    if (refreshBusy.current) {
      // Ya hay uno en marcha: se repite al terminar (p. ej. si acabas de añadir un activo).
      refreshPending.current = true;
      return;
    }
    if (!d.assets.length && !d.debts?.length) return;
    const session = sessionRef.current;
    refreshBusy.current = true;
    refreshPending.current = false;
    setRefreshing(true);
    try {
      const res = await refreshMarket(d);
      if (sessionRef.current !== session) return; // se bloqueó o cambió de bóveda mientras tanto
      setQuotes(res.quotes);
      setMarketErrors(res.errors);
      updateMarket((m) => {
        // Solo activos que siguen existiendo: un refresco que empezó antes de
        // borrar un activo no debe resucitar su histórico.
        const alive = new Set((vaultRef.current?.assets || []).map((a) => a.id));
        const priceCache = Object.fromEntries(Object.entries(res.priceCache).filter(([k]) => alive.has(k)));
        return { ...m, priceCache, fxCache: res.fxCache, euriborCache: res.euriborCache };
      });
      const now = Date.now();
      lastRefreshRef.current = now;
      setLastRefresh(now);
    } catch (e) {
      setMarketErrors([String(e.message || e)]);
    } finally {
      refreshBusy.current = false;
      setRefreshing(false);
      if (refreshPending.current) {
        refreshPending.current = false;
        setTimeout(() => doRefreshRef.current?.(), 0);
      }
    }
  }, [updateMarket]);
  doRefreshRef.current = doRefresh;

  const forgetPrices = useCallback(
    (assetId) => {
      updateMarket((m) => {
        if (!m.priceCache?.[assetId]) return m;
        const priceCache = { ...m.priceCache };
        delete priceCache[assetId];
        return { ...m, priceCache };
      });
    },
    [updateMarket]
  );

  // Refrescar mercado al abrir y cuando cambia la composición de la cartera.
  useEffect(() => {
    if (stage !== 'open' || !vault) return;
    const sig = JSON.stringify([
      vault.assets.map((a) => a.id).sort(),
      vault.transactions.length,
      (vault.debts || []).map((d) => d.id + (d.rate?.type || '')).sort(),
    ]);
    if (sig !== refreshSig.current) {
      refreshSig.current = sig;
      doRefresh();
    }
  }, [stage, vault, doRefresh]);

  // Y cada 5 minutos mientras la app está en pantalla (o al volver a ella).
  useEffect(() => {
    if (stage !== 'open') return;
    const tick = () => {
      if (!document.hidden && Date.now() - lastRefreshRef.current >= REFRESH_EVERY_MS) doRefresh();
    };
    const timer = setInterval(tick, 60 * 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [stage, doRefresh]);

  // Completa divisa y cambio histórico de operaciones antiguas en cuanto hay datos.
  useEffect(() => {
    if (stage !== 'open' || !vault) return;
    const patch = backfillPatch(vault, market);
    if (!patch) return;
    mutate((d) => applyBackfill(d, patch));
  }, [stage, vault, market, mutate]);

  const positions = useMemo(() => (data ? computePositions(data, quotes) : []), [data, quotes]);
  const series = useMemo(() => (data ? buildDailySeries(data) : []), [data]);

  // Auto-bloqueo por inactividad y al pasar a segundo plano (con 20s de gracia:
  // un cambio fugaz de app no obliga a re-teclear la contraseña).
  useEffect(() => {
    if (stage !== 'open') return;
    let timer;
    let hideTimer;
    let lastUse = Date.now();
    let hiddenAt = 0;
    const idleMs = () => (vaultRef.current?.settings?.autoLockMin ?? 5) * 60000;
    // En segundo plano el sistema congela la página (el móvil a los pocos segundos,
    // el portátil al suspenderse) y los temporizadores no corren: al volver manda
    // el reloj, no el temporizador.
    const overdue = () =>
      (idleMs() > 0 && Date.now() - lastUse >= idleMs()) ||
      (hiddenAt > 0 &&
        vaultRef.current?.settings?.lockOnHide &&
        Date.now() - hiddenAt >= HIDE_LOCK_MS &&
        Date.now() >= hideHold.current);
    const arm = () => {
      if (overdue()) return lock();
      lastUse = Date.now();
      clearTimeout(timer);
      if (idleMs() > 0) timer = setTimeout(lock, idleMs());
    };
    const onVis = () => {
      clearTimeout(hideTimer);
      if (document.hidden) {
        hiddenAt = Date.now();
        hideTimer = setTimeout(() => {
          if (document.hidden && overdue()) lock();
        }, Math.max(HIDE_LOCK_MS, hideHold.current - Date.now()) + 50);
      } else {
        if (overdue()) lock();
        hiddenAt = 0;
        hideHold.current = 0;
      }
    };
    // En ordenador el selector no oculta la página: al volver solo llega el foco. (Si
    // sí la ocultó, lo resuelve onVis, que puede llegar después.)
    const onFocus = () => {
      if (!hiddenAt) hideHold.current = 0;
    };
    window.addEventListener('focus', onFocus);
    const evs = ['pointerdown', 'keydown', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, arm, { passive: true }));
    document.addEventListener('visibilitychange', onVis);
    arm();
    return () => {
      clearTimeout(timer);
      clearTimeout(hideTimer);
      evs.forEach((e) => window.removeEventListener(e, arm));
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onFocus);
      hideHold.current = 0;
    };
  }, [stage, lock, vault?.settings.autoLockMin]);

  const cyclePrivacy = useCallback(() => {
    setPrivacy((p) => (p === 'normal' ? 'hidden' : p === 'hidden' ? 'percent' : 'normal'));
  }, []);

  const value = {
    stage,
    bootError,
    data,
    quotes,
    positions,
    series,
    refreshing,
    lastRefresh,
    marketErrors,
    privacy,
    cyclePrivacy,
    setPrivacy,
    toasts,
    notify,
    dismissToast,
    unlock,
    unlockWithBio,
    bioState,
    bioOn,
    enableBio,
    disableBio,
    createAndOpen,
    createDecoy,
    demo,
    openDemo,
    lock,
    mutate,
    doRefresh,
    forgetPrices,
    changePassword,
    exportBackup,
    copyState,
    copyNow,
    chooseCopyFolder,
    stopCopies,
    openBackup,
    restoreBackup,
    wipeVault,
    lockNote,
    flush,
    settled,
    holdHideLock,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
