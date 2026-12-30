// Cifrado de la bóveda: AES-256-GCM con clave derivada por PBKDF2 (600k iteraciones).
// La contraseña y la clave derivada nunca se persisten; un fallo de descifrado
// (AES-GCM autentica) equivale a contraseña incorrecta.

const enc = new TextEncoder();
const dec = new TextDecoder();

export const PBKDF2_ITER = 600000;

export function b64(buf) {
  const u8 = new Uint8Array(buf);
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    s += String.fromCharCode.apply(null, u8.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

export function unb64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

export function newSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

// Derivación en dos pasos (bits → clave) para poder envolver los bits con el
// desbloqueo por huella. La clave importada sigue siendo no extraíble.
export async function deriveBits(password, salt, iterations = PBKDF2_ITER) {
  const material = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, material, 256);
}

export function keyFromBits(bits) {
  return crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function deriveKey(password, salt, iterations = PBKDF2_ITER) {
  return keyFromBits(await deriveBits(password, salt, iterations));
}

export async function encryptJson(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), data: b64(ct) };
}

export async function decryptJson(key, ivB64, dataB64) {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(ivB64) }, key, unb64(dataB64));
  return JSON.parse(dec.decode(pt));
}

// ---------- archivo de copia ----------
// El mismo registro cifrado que hay en el dispositivo, tal cual: exportar o copiar
// a una carpeta no necesita la clave ni pasa por datos legibles.

export function backupPayload(rec, at = new Date()) {
  return {
    format: 'boveda-backup',
    version: 1,
    exportedAt: at.toISOString(),
    salt: rec.salt,
    iter: rec.iter,
    iv: rec.iv,
    data: rec.data,
  };
}

const isB64 = (s) => typeof s === 'string' && s.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);

// Lee y valida el texto de una copia. La fecha va sin cifrar: orienta, no prueba nada.
export function parseBackup(text) {
  const bad = () => new Error('El archivo no es un backup de Bóveda válido.');
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw bad();
  }
  if (j?.format !== 'boveda-backup' || !isB64(j.salt) || !isB64(j.iv) || !isB64(j.data)) throw bad();
  if (j.version > 1) throw new Error('Este backup es de una versión más nueva de la app. Actualízala y vuelve a probar.');
  const iter = j.iter || PBKDF2_ITER;
  // Un archivo manipulado con iteraciones desorbitadas colgaría el desbloqueo.
  if (!Number.isInteger(iter) || iter < 100000 || iter > 5000000) throw bad();
  const at = new Date(j.exportedAt);
  return { salt: j.salt, iter, iv: j.iv, data: j.data, exportedAt: Number.isNaN(at.getTime()) ? null : at };
}
