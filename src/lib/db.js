// IndexedDB: solo guarda registros ya cifrados. Nada legible sale del módulo de cifrado.
//   vaults  {id, salt, iter, iv, data, bio?}  la bóveda (tus datos)
//   market  {id, iv, data}                    caché de precios de esa bóveda, cifrada
//                                             con la misma clave pero en registro
//                                             aparte: editar una operación no
//                                             re-cifra miles de precios diarios.
// Aparte, en su propia base, el acceso a la carpeta de copias automáticas (al final).
// Y, si se eligen, el acceso a la carpeta de copias automáticas (abajo).

const DB_NAME = 'boveda';
const VAULTS = 'vaults';
const MARKET = 'market';

// Relleno indistinguible de un registro cifrado (AES-GCM no se distingue de
// bytes aleatorios). Al descifrarlo falla, y la app lo trata como caché vacía.
function fillerRecord(id) {
  const rnd = (n) => {
    const u = new Uint8Array(n);
    for (let i = 0; i < n; i += 65536) crypto.getRandomValues(u.subarray(i, Math.min(n, i + 65536)));
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  return { id, iv: rnd(12), data: rnd(2048 + Math.floor(Math.random() * 30000)) };
}

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VAULTS)) db.createObjectStore(VAULTS, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MARKET)) {
        const market = db.createObjectStore(MARKET, { keyPath: 'id' });
        // Al estrenar el almacén, cada bóveda existente recibe un registro de
        // relleno: así no se distingue cuál se usa (señuelo incluido) por tener
        // o no caché de mercado.
        if (ev.oldVersion >= 1) {
          const keysReq = req.transaction.objectStore(VAULTS).getAllKeys();
          keysReq.onsuccess = () => {
            for (const id of keysReq.result) market.put(fillerRecord(id));
          };
        }
      }
    };
    // Otra pestaña abierta con una versión vieja: se espera a que la suelte.
    req.onblocked = () => {};
    req.onsuccess = () => {
      const db = req.result;
      // Si otra pestaña con una versión más nueva necesita actualizar, se cede.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => resolve(out.result !== undefined ? out.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

async function run(store, mode, fn) {
  const db = await open();
  try {
    return await tx(db, store, mode, fn);
  } finally {
    db.close();
  }
}

export const allVaults = () => run(VAULTS, 'readonly', (s) => s.getAll());
export const getVault = (id) => run(VAULTS, 'readonly', (s) => s.get(id));
export const getMarket = (id) => run(MARKET, 'readonly', (s) => s.get(id));
export const putMarket = (record) => run(MARKET, 'readwrite', (s) => s.put(record));

// Bóveda nueva con su registro de mercado, en una sola transacción.
export async function putVault(record, marketRecord) {
  await write((vaults, market) => {
    vaults.put(record);
    if (marketRecord) market.put(marketRecord);
  });
}

// Borra la bóveda y su caché de mercado a la vez.
export const deleteVault = (id) =>
  write((vaults, market) => {
    vaults.delete(id);
    market.delete(id);
  });

// Cambia partes de un registro leyendo y escribiendo en la misma transacción, y
// solo si sigue siendo el que se esperaba (cada guardado estrena iv): así una
// pestaña no pisa lo que otra acaba de guardar. bio: null quita la huella.
// → {ok: true, record} | {ok: false, current}  (current sin definir: ya no existe)
export async function patchVault(id, expectedIv, patch, marketRecord) {
  let result;
  await write((vaults, market) => {
    const req = vaults.get(id);
    req.onsuccess = () => {
      const current = req.result;
      if (!current || (expectedIv && current.iv !== expectedIv)) {
        result = { ok: false, current };
        return;
      }
      const record = { ...current, ...patch };
      if (!record.bio) delete record.bio;
      vaults.put(record);
      if (marketRecord) market.put(marketRecord);
      result = { ok: true, record };
    };
  });
  return result;
}

async function write(fn) {
  const db = await open();
  try {
    await new Promise((resolve, reject) => {
      // strict: el navegador confirma cuando está en el disco, no antes.
      const t = db.transaction([VAULTS, MARKET], 'readwrite', { durability: 'strict' });
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
      fn(t.objectStore(VAULTS), t.objectStore(MARKET));
    });
  } finally {
    db.close();
  }
}

// ============================================================
// Sesión de una bóveda abierta: una cola de escrituras que convive con otras
// pestañas. io y crypt se inyectan para poder probarla fuera del navegador.
//   io     {get(id), patch(id, iv, cambios, market), shrink()}
//   crypt  {enc(key, data), dec(key, registro)}
//   on     {merged(data, bio), closed(motivo)}
// ============================================================
export class SessionClosed extends Error {}

export function vaultSession({ id, key, record, data, io, crypt, on }) {
  const s = {
    id,
    key,
    salt: record.salt,
    iv: record.iv,
    head: data, // lo que ve la pantalla
    saved: data, // lo último que se sabe escrito
    lineage: 0, // de qué versión guardada desciende head
    epoch: 0, // cuántas veces se ha adoptado lo guardado por otra pestaña
    pending: 0,
    dirty: false, // hay un cambio que no se pudo guardar
    failed: [], // esos cambios, para repetirlos si otra pestaña guarda entretanto
    closed: null,
  };
  let chain = Promise.resolve();

  const close = (why) => {
    if (!s.closed) {
      s.closed = why;
      on.closed(why);
    }
    throw new SessionClosed(why);
  };

  // Lo escrito más los cambios nuestros que aún no han podido escribirse.
  function withFailed() {
    return s.failed.reduce((d, fn) => {
      try {
        return fn(structuredClone(d)) || d;
      } catch (e) {
        console.error('Un cambio pendiente ya no encaja con lo guardado en otra pestaña:', e);
        return d;
      }
    }, s.saved);
  }

  async function adopt(current) {
    if (!current) close('borrada');
    if (current.salt !== s.salt) close('contraseña');
    s.saved = await crypt.dec(s.key, current);
    s.iv = current.iv;
    s.bio = !!current.bio;
    s.epoch++;
  }

  // Cada escritura va detrás de la anterior; si una falla, la cola sigue.
  function enqueue(fn) {
    s.pending++;
    const job = chain
      .then(() => {
        if (s.closed) throw new SessionClosed(s.closed);
        return fn();
      })
      .finally(() => {
        s.pending--;
        // Otra pestaña había guardado algo: al vaciarse la cola, la pantalla pasa
        // a lo que de verdad está escrito (lo suyo más lo nuestro).
        if (!s.pending && !s.closed && s.lineage !== s.epoch) {
          s.lineage = s.epoch;
          s.head = withFailed();
          on.merged(s.head, s.bio);
        }
      });
    chain = job.catch(() => {});
    return job;
  }

  async function save(next, fn, lineage) {
    const replay = () => {
      const base = withFailed();
      return (fn && fn(structuredClone(base))) || base;
    };
    if (lineage !== s.epoch) next = replay();
    let shrunk = false;
    for (;;) {
      let res;
      const enc = await crypt.enc(s.key, next);
      try {
        res = await io.patch(id, s.iv, enc);
      } catch (e) {
        // Almacenamiento lleno: la caché de precios se puede volver a bajar.
        if (e?.name !== 'QuotaExceededError' || shrunk || !io.shrink) throw e;
        shrunk = true;
        await io.shrink(s.key);
        continue;
      }
      if (res.ok) {
        s.iv = enc.iv;
        s.saved = next;
        s.dirty = false;
        s.failed = [];
        return;
      }
      await adopt(res.current);
      next = replay();
    }
  }

  // Aplica el cambio ya y lo guarda en orden. fn recibe una copia y devuelve la
  // bóveda nueva; si otra pestaña guardó entretanto, se repite sobre lo suyo. Sin fn
  // solo se vuelve a intentar lo que no se pudo guardar.
  s.commit = (fn) => {
    const next = (fn && fn(structuredClone(s.head))) || s.head;
    const lineage = s.lineage;
    s.head = next;
    return enqueue(async () => {
      try {
        await save(next, fn, lineage);
      } catch (e) {
        if (!(e instanceof SessionClosed)) {
          s.dirty = true;
          if (fn) s.failed.push(fn);
        }
        throw e;
      }
    });
  };
  s.enqueue = enqueue;
  s.idle = () => chain;

  // Otra pestaña avisa de que ha escrito.
  s.sync = () =>
    enqueue(async () => {
      const current = await io.get(id);
      if (!current || current.iv !== s.iv || current.salt !== s.salt) await adopt(current);
      return current;
    });

  // Contraseña nueva: bóveda y caché en una sola transacción, así que o cambia
  // todo o no cambia nada. La huella envolvía la clave vieja: se quita.
  s.rekey = (newKey, salt, iter, market) =>
    enqueue(async () => {
      let next = s.lineage === s.epoch ? s.head : withFailed();
      for (;;) {
        const enc = await crypt.enc(newKey, next);
        const res = await io.patch(id, s.iv, { ...enc, salt, iter, bio: null }, { id, ...(await crypt.enc(newKey, market)) });
        if (res.ok) {
          Object.assign(s, { key: newKey, salt, iv: enc.iv, saved: next, dirty: false, failed: [] });
          return;
        }
        await adopt(res.current);
        next = withFailed();
      }
    });
  return s;
}

// ============================================================
// Carpeta de copias automáticas (File System Access API). El acceso a la carpeta
// no se puede cifrar, así que va en una base aparte, con un id al azar que solo
// conoce la bóveda que la eligió (en sus ajustes cifrados): la app no la enseña desde
// otra bóveda, aunque con herramientas de desarrollo se ve que hay una carpeta.
// ============================================================
const FOLDERS = 'carpetas';

function openFolders() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('boveda-carpetas', 1);
    req.onupgradeneeded = () => req.result.createObjectStore(FOLDERS);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function folders(mode, fn) {
  const db = await openFolders();
  try {
    return await tx(db, FOLDERS, mode, fn);
  } finally {
    db.close();
  }
}
export const getFolder = (key) => folders('readonly', (s) => s.get(key));
export const putFolder = (key, handle) => folders('readwrite', (s) => s.put(handle, key));
export const dropFolder = (key) => folders('readwrite', (s) => s.delete(key));

export const folderSupported = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

// El permiso caduca (al cerrar la app, salvo que se conceda para siempre). Pedirlo
// de nuevo solo se puede desde un toque: ask = true.
export async function folderAllowed(dir, ask = false) {
  const opts = { mode: 'readwrite' };
  if ((await dir.queryPermission(opts)) === 'granted') return true;
  return ask && (await dir.requestPermission(opts)) === 'granted';
}

// Qué copias sobran: se quedan las de los últimos 7 días con cambios y la última
// de cada mes durante un año. files: [{n: nombre, d: día, iv}].
export function copiesToDrop(files, { days = 7, months = 12 } = {}) {
  const sorted = [...files].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  const keep = new Set(sorted.slice(0, days));
  const seen = new Set();
  for (const f of sorted) {
    const m = f.d.slice(0, 7);
    if (seen.has(m)) continue;
    if (seen.size >= months) break;
    seen.add(m);
    keep.add(f);
  }
  return sorted.filter((f) => !keep.has(f));
}

// iv de una copia que hay en la carpeta: null si no existe, undefined si el
// archivo es otra cosa.
async function copyIv(dir, name) {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    return JSON.parse(await file.text())?.iv;
  } catch (e) {
    if (e?.name === 'NotFoundError') return null;
    if (e instanceof SyntaxError || e?.name === 'TypeMismatchError') return undefined;
    throw e;
  }
}

// Escribe la copia del día y retira las que sobran. Solo toca archivos de la
// lista y cuyo contenido sigue siendo el que escribió la app: si alguien puso otro
// con el mismo nombre, ni se pisa ni se borra. Devuelve la lista nueva.
export async function writeCopy(dir, files, payload, day, time) {
  const mine = files.find((f) => f.d === day);
  let name = null;
  if (mine) {
    const iv = await copyIv(dir, mine.n);
    if (iv === null || iv === mine.iv) name = mine.n;
  }
  for (const n of [`boveda-copia-${day}.json`, `boveda-copia-${day}-${time}.json`]) {
    if (!name && (await copyIv(dir, n)) === null) name = n;
  }
  name ||= `boveda-copia-${day}-${time}-${Math.random().toString(36).slice(2, 6)}.json`;

  // createWritable escribe en un temporal y sustituye al cerrar: si se corta a
  // medias, la copia anterior sigue entera.
  const out = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try {
    await out.write(JSON.stringify(payload));
    await out.close();
  } catch (e) {
    await out.abort?.().catch(() => {});
    throw e;
  }
  if ((await copyIv(dir, name)) !== payload.iv) throw new Error('la copia no se ha escrito bien');

  let list = [...files.filter((f) => f.n !== name), { n: name, d: day, iv: payload.iv }];
  for (const f of copiesToDrop(list)) {
    if (f.n === name) continue; // la recién hecha nunca, aunque el reloj vaya atrasado
    try {
      if ((await copyIv(dir, f.n)) === f.iv) await dir.removeEntry(f.n);
      list = list.filter((x) => x !== f);
    } catch {
      // en uso o sin permiso: se intentará en la próxima
    }
  }
  return list;
}
