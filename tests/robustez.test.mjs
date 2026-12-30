import test from 'node:test';
import assert from 'node:assert/strict';
import * as vc from '../src/lib/vaultCrypto.js';
import { copiesToDrop, SessionClosed, vaultSession, writeCopy } from '../src/lib/db.js';
import { keepOlder, previousClose, refreshMarket, sameCoin } from '../src/lib/prices.js';
import { foreignReport } from '../src/lib/dates.js';
import { BadRequest, yahooProxy } from '../api/_lib/yahoo.js';
import handler from '../api/yahoo.js';

// Copia hecha con el código de la versión anterior (commit 35281ba).
const OLD_BACKUP = '{"format":"boveda-backup","version":1,"exportedAt":"2026-12-30T10:00:00.000Z","salt":"0Blr/66beCmeqEyTerLDbg==","iter":600000,"iv":"rkxcVxdeESWSI+MH","data":"yM3iZgJdzpkRg2JP5VXxc/hhPhoglQUUo0FdTdDqrtCI8dbKWQMTBY3mf41fa3mBHPMF1fcdFmUSJS8L2EUL3qVrWNkVY+os5xua76WzcoLpUCAkxlSczqgApcKDICdg1POHJ8IrJQ+bm/C8lozCFvuKirNQDwz+MzwCPwny0CbuILa9ushoKwVvLdRczJjtDHxpau10zqwJECmqDpmia2dHLzlqGL4y59lOEVkHDWlIx1OuPfJyTSaxFlfQVedcheYI/SlKIGb54F9UQ/HEpjNs78kWhPj/GFkJ3RgW14Ue4R+CHwQl5S4jEubM9ubcfqJ173MviBiwhHga8n3gITxSVL3u/KsR9NjeetMt5hQV48bBU4AwnvPXZgxcV/Rd8cKtVCIC0rTD7Q0RUBcabzsMGDEkykQN"}';

test('una copia de la versión anterior se sigue abriendo', async () => {
  const b = vc.parseBackup(OLD_BACKUP);
  assert.equal(b.exportedAt.toISOString(), '2026-12-30T10:00:00.000Z');
  const key = await vc.deriveKey('una frase de prueba larga', vc.unb64(b.salt), b.iter);
  const d = await vc.decryptJson(key, b.iv, b.data);
  assert.equal(d.transactions[0].qty, 100);
  const bad = await vc.deriveKey('otra', vc.unb64(b.salt), b.iter);
  await assert.rejects(vc.decryptJson(bad, b.iv, b.data));
  // Y al volver a exportarla sale lo mismo, sin datos legibles.
  const again = JSON.stringify(vc.backupPayload(b, b.exportedAt));
  assert.equal(again, OLD_BACKUP);
});

test('los archivos que no son una copia se rechazan', () => {
  const ok = JSON.parse(OLD_BACKUP);
  for (const x of ['', '{', 'null', '[]', '{"format":"otro"}']) assert.throws(() => vc.parseBackup(x));
  for (const c of [{ salt: 5 }, { data: '<b>' }, { iv: '' }, { iter: 10 }, { iter: 1e9 }, { version: 2 }]) {
    assert.throws(() => vc.parseBackup(JSON.stringify({ ...ok, ...c })));
  }
  assert.equal(vc.parseBackup(JSON.stringify({ ...ok, exportedAt: 'x' })).exportedAt, null);
});

// ---------- guardado con varias pestañas ----------

// Almacén en memoria con la misma regla que patchVault.
function store(initial) {
  const db = { rec: { id: 'v', salt: 's1', iter: 1, ...initial }, fail: null, shrunk: 0 };
  db.io = {
    get: async () => db.rec,
    patch: async (id, iv, patch) => {
      if (db.fail) throw db.fail;
      if (!db.rec || (iv && db.rec.iv !== iv)) return { ok: false, current: db.rec };
      db.rec = { ...db.rec, ...patch };
      return { ok: true, record: db.rec };
    },
  };
  return db;
}
let ivs = 0;
const crypt = {
  enc: async (key, d) => ({ iv: `iv${++ivs}`, data: `${key}|${JSON.stringify(d)}` }),
  dec: async (key, r) => {
    const i = r.data.indexOf('|');
    if (r.data.slice(0, i) !== key) throw new Error('clave');
    return JSON.parse(r.data.slice(i + 1));
  },
};
const start = { iv: 'iv0', data: 'k|{"ops":[]}' };
function tab(db, extra = {}) {
  const log = { merged: [], closed: [] };
  const s = vaultSession({
    id: 'v',
    key: 'k',
    record: db.rec,
    data: { ops: [] },
    io: { ...db.io, ...extra },
    crypt,
    on: { merged: (d) => log.merged.push(d), closed: (w) => log.closed.push(w) },
  });
  return { s, log };
}
const add = (x) => (d) => {
  d.ops.push(x);
  return d;
};
const stored = async (db, key = 'k') => (await crypt.dec(key, db.rec)).ops;

test('dos pestañas: ninguna pisa lo que guarda la otra', async () => {
  const db = store(start);
  const a = tab(db);
  const b = tab(db);
  await a.s.commit(add('a1'));
  // b no se ha enterado: guarda tres cambios seguidos sobre una versión vieja.
  b.s.commit(add('b1'));
  b.s.commit(add('b2'));
  await b.s.commit(add('b3'));
  assert.deepEqual(await stored(db), ['a1', 'b1', 'b2', 'b3']);
  assert.deepEqual(b.s.head.ops, ['a1', 'b1', 'b2', 'b3']); // y su pantalla lo enseña
  assert.equal(b.log.merged.length, 1);
  // a se pone al día con el aviso y sigue editando mientras tanto.
  const synced = a.s.sync();
  a.s.commit(add('a2'));
  await synced;
  await a.s.idle();
  assert.deepEqual(await stored(db), ['a1', 'b1', 'b2', 'b3', 'a2']);
  assert.deepEqual(a.s.head.ops, ['a1', 'b1', 'b2', 'b3', 'a2']);
});

test('ediciones a la vez en las dos: se conservan todas', async () => {
  const db = store(start);
  const tabs = [tab(db), tab(db)];
  for (let i = 0; i < 20; i++) tabs[i % 2].s.commit(add(i));
  await Promise.all(tabs.map((t) => t.s.idle()));
  assert.deepEqual((await stored(db)).sort((x, y) => x - y), [...Array(20).keys()]);
});

test('una bóveda borrada en otra pestaña no resucita', async () => {
  const db = store(start);
  const a = tab(db);
  db.rec = undefined;
  await assert.rejects(a.s.commit(add('x')), SessionClosed);
  assert.equal(db.rec, undefined);
  assert.deepEqual(a.log.closed, ['borrada']);
});

test('contraseña cambiada en otra pestaña: esta se cierra sin escribir', async () => {
  const db = store(start);
  const a = tab(db);
  const b = tab(db);
  const change = a.s.rekey('k2', 's2', 1, {});
  a.s.commit(add('después')); // ya va con la clave nueva
  await change;
  await a.s.idle();
  await assert.rejects(b.s.commit(add('x')), SessionClosed);
  assert.deepEqual(b.log.closed, ['contraseña']);
  assert.deepEqual(await stored(db, 'k2'), ['después']);
  assert.equal(db.rec.salt, 's2');
  assert.equal(db.rec.bio, null);
});

test('si el cambio de contraseña no se puede escribir, sigue la anterior', async () => {
  const db = store(start);
  const a = tab(db);
  await a.s.commit(add('x'));
  db.fail = new Error('disco');
  await assert.rejects(a.s.rekey('k2', 's2', 1, {}));
  db.fail = null;
  await a.s.commit(add('y'));
  assert.deepEqual(await stored(db, 'k'), ['x', 'y']);
  assert.equal(db.rec.salt, 's1');
});

test('almacenamiento lleno: vacía la caché de precios y reintenta; si no, queda pendiente', async () => {
  const db = store(start);
  db.fail = Object.assign(new Error('lleno'), { name: 'QuotaExceededError' });
  const a = tab(db, {
    shrink: async () => {
      db.shrunk++;
      db.fail = null;
    },
  });
  await a.s.commit(add('x'));
  assert.equal(db.shrunk, 1);
  assert.deepEqual(await stored(db), ['x']);

  db.fail = Object.assign(new Error('lleno'), { name: 'QuotaExceededError' });
  const b = tab(db, { shrink: async () => {} });
  b.s.head = b.s.saved = { ops: ['x'] };
  await assert.rejects(b.s.commit(add('y')));
  await b.s.idle();
  await new Promise((r) => setImmediate(r));
  assert.equal(b.s.dirty, true);
  assert.deepEqual(b.s.head.ops, ['x', 'y']); // no se pierde: sigue en pantalla
  db.fail = null;
  await b.s.commit(null);
  assert.equal(b.s.dirty, false);
  assert.deepEqual(await stored(db), ['x', 'y']);
});

// ---------- copias en una carpeta ----------

function folder(files = {}) {
  const nf = () => Object.assign(new Error('no'), { name: 'NotFoundError' });
  return {
    files,
    async getFileHandle(n, o) {
      if (!(n in files) && !o?.create) throw nf();
      if (!(n in files)) files[n] = '';
      return {
        getFile: async () => ({ text: async () => files[n] }),
        createWritable: async () => {
          let buf = '';
          return { write: async (t) => (buf += t), close: async () => void (files[n] = buf) };
        },
      };
    },
    async removeEntry(n) {
      if (!(n in files)) throw nf();
      delete files[n];
    },
  };
}
const day = (i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);

test('rotación: 7 últimas y una por mes, y nada más se borra', async () => {
  const other = { 'fotos.txt': 'mías', 'boveda-copia-2025-12-31.json': '{"iv":"de otra"}' };
  const dir = folder({ ...other });
  let list = [];
  for (let i = 0; i < 100; i++) list = await writeCopy(dir, list, { iv: `c${i}` }, day(i), '1000');
  // 100 días desde el 1 de enero: hasta el 10 de abril.
  const kept = list.map((f) => f.d).sort();
  assert.deepEqual(kept, ['2026-01-31', '2026-02-28', '2026-03-31', ...[4, 5, 6, 7, 8, 9, 10].map((n) => `2026-04-${String(n).padStart(2, '0')}`)]);
  assert.equal(Object.keys(dir.files).length, kept.length + 2);
  for (const [n, t] of Object.entries(other)) assert.equal(dir.files[n], t);
});

test('el mismo día se actualiza la misma copia', async () => {
  const dir = folder();
  let list = await writeCopy(dir, [], { iv: 'a' }, day(0), '1000');
  list = await writeCopy(dir, list, { iv: 'b' }, day(0), '1200');
  assert.deepEqual(Object.keys(dir.files), ['boveda-copia-2026-01-01.json']);
  assert.equal(list.length, 1);
  assert.equal(list[0].iv, 'b');
});

test('un archivo que no es el que escribió la app ni se pisa ni se borra', async () => {
  const n = 'boveda-copia-2026-01-01.json';
  const dir = folder({ [n]: '{"iv":"de otra bóveda"}' });
  let list = await writeCopy(dir, [], { iv: 'a' }, day(0), '1000');
  assert.equal(dir.files[n], '{"iv":"de otra bóveda"}');
  assert.equal(list[0].n, 'boveda-copia-2026-01-01-1000.json');
  // Alguien sustituye una copia nuestra por otra cosa: al rotar, se respeta.
  dir.files[list[0].n] = 'notas a mano';
  for (let i = 1; i < 60; i++) list = await writeCopy(dir, list, { iv: `c${i}` }, day(i), '1000');
  assert.equal(dir.files['boveda-copia-2026-01-01-1000.json'], 'notas a mano');
  assert.ok(!list.some((f) => f.d === day(0)));
});

test('copiesToDrop no se cree con derecho a nada con pocas copias', () => {
  assert.deepEqual(copiesToDrop([]), []);
  assert.deepEqual(copiesToDrop([0, 1, 2].map((i) => ({ n: String(i), d: day(i), iv: 'x' }))), []);
});

// ---------- precios ----------

test('variación de hoy: contra el cierre anterior, no contra el de hace una semana', () => {
  const s = (d, h = 14) => Date.UTC(2026, 11, d, h) / 1000;
  const res = {
    meta: { regularMarketPrice: 343.4, chartPreviousClose: 342.01, regularMarketTime: s(29, 21), gmtoffset: -18000 },
    timestamp: [22, 23, 24, 28, 29].map((d) => s(d)),
    indicators: { quote: [{ close: [341.54, 342.43, 345.67, 343.76, null] }] },
  };
  assert.equal(previousClose(res), 343.76);
  res.indicators.quote[0].close[4] = 343.4; // cerrada, con el dato de hoy ya puesto
  assert.equal(previousClose(res), 343.76);
  // Bolsa cuya sesión empieza el día anterior en UTC (Sídney).
  const syd = {
    meta: { regularMarketTime: s(29, 5), gmtoffset: 39600 },
    timestamp: [s(27, 23), s(28, 23)],
    indicators: { quote: [{ close: [10, 11] }] },
  };
  assert.equal(previousClose(syd), 10);
  assert.equal(previousClose({}), null);
});

test('un histórico de otra moneda con las mismas siglas no vale', () => {
  assert.equal(sameCoin({ daily: [['2026-12-29', 0.0014]] }, 0.637), false); // TON
  assert.equal(sameCoin({ daily: [['2026-12-29', 59.23]] }, 55.72), true); // SOL en dólares
  assert.equal(sameCoin({ daily: [['2026-12-29', 5]] }, undefined), true); // sin precio no se juzga
});

test('el respaldo de un año no recorta un histórico más largo', () => {
  const prev = { currency: 'EUR', daily: [['2020-01-01', 1], ['2026-01-01', 9]] };
  const next = { currency: 'EUR', fetchedAt: 5, daily: [['2026-01-01', 10], ['2026-01-02', 11]] };
  assert.deepEqual(keepOlder(prev, next).daily, [['2020-01-01', 1], ['2026-01-01', 10], ['2026-01-02', 11]]);
  assert.equal(keepOlder({ ...prev, currency: 'USD' }, next).currency, 'USD');
  assert.equal(keepOlder(undefined, next), next);
});

async function withFetch(fake, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const json = (j, status = 200) => ({ ok: status < 400, status, json: async () => j, text: async () => JSON.stringify(j) });

test('una fuente caída no arrastra a las demás ni borra lo que había', async () => {
  const old = Date.now() - 1e9;
  const data = {
    assets: [
      { id: 'btc', type: 'crypto', symbol: 'BTC', cgId: 'bitcoin' },
      { id: 'x', type: 'stock', symbol: 'X', ySymbol: 'X', currency: 'EUR' },
    ],
    debts: [],
    priceCache: {
      btc: { fetchedAt: old, currency: 'EUR', daily: [['2020-01-01', 8000], ['2026-12-01', 45000]] },
      x: { fetchedAt: old, currency: 'EUR', daily: [['2026-12-01', 5]] },
    },
    fxCache: {},
  };
  const yahooDown = async (url) => {
    if (String(url).startsWith('/api/yahoo')) return json({ error: 'x' }, 502);
    if (String(url).includes('/simple/price')) return json({ bitcoin: { eur: 45100, eur_24h_change: 1 } });
    if (String(url).includes('market_chart')) return json({ prices: [[Date.UTC(2026, 0, 1), 40000], [Date.UTC(2026, 11, 28), 45050]] });
    throw new Error('sin red');
  };
  const r = await withFetch(yahooDown, () => refreshMarket(data));
  assert.equal(r.priceCache.btc.daily[0][0], '2020-01-01');
  assert.equal(r.quotes.btc.price, 45100);
  assert.deepEqual(r.priceCache.x.daily, [['2026-12-01', 5]]);
  assert.equal(r.errors.length, 2); // histórico y cotización de X
  const off = await withFetch(async () => Promise.reject(new Error('sin red')), () => refreshMarket(data));
  assert.deepEqual(off.priceCache, data.priceCache);
});

// ---------- proxy ----------

test('el proxy solo deja pasar lo suyo', async () => {
  const urls = [];
  const fake = async (u) => {
    urls.push(String(u));
    return json({});
  };
  await withFetch(fake, async () => {
    const bad = [
      {}, { fn: 'otra' }, { fn: 'search' }, { fn: 'search', q: '  ' }, { fn: 'chart' }, { fn: 'chart', symbol: '..' },
      { fn: 'chart', symbol: 'A/../../x' }, { fn: 'chart', symbol: 'A?b=1' }, { fn: 'chart', symbol: 'A', interval: '1m' },
      { fn: 'chart', symbol: 'A', range: '5d&x=1' }, { fn: 'chart', symbol: ['A', 'B'] },
    ];
    for (const p of bad) await assert.rejects(yahooProxy(p), BadRequest, JSON.stringify(p));
    assert.equal(urls.length, 0);
    await yahooProxy({ fn: 'chart', symbol: '^GSPC', period1: '-5', period2: '9e99' });
    await yahooProxy({ fn: 'search', q: 'a&b=c#' });
  });
  assert.ok(urls.every((u) => new URL(u).origin === 'https://query1.finance.yahoo.com'));
  assert.match(urls[0], /chart\/%5EGSPC\?interval=1d&period1=0&period2=\d{10}&events=split$/);
  assert.match(urls[1], /q=a%26b%3Dc%23&/);
});

test('el proxy corta otras webs, otros métodos y el exceso', async () => {
  const call = async (req) => {
    const res = { code: 0, h: {}, setHeader: (k, v) => (res.h[k] = v), status: (c) => ((res.code = c), res), json: () => res };
    return handler({ method: 'GET', headers: {}, query: {}, ...req }, res);
  };
  assert.equal((await call({ method: 'POST' })).code, 405);
  assert.equal((await call({ headers: { 'sec-fetch-site': 'cross-site' } })).code, 403);
  let last;
  for (let i = 0; i < 301; i++) last = await call({ headers: { 'x-forwarded-for': '1.2.3.4' } });
  assert.equal(last.code, 429);
  assert.equal((await call({ headers: { 'x-forwarded-for': '5.6.7.8' } })).code, 400);
});

// ---------- modelos 720 y 721 ----------

test('recordatorio del 720 y el 721: solo en temporada y si puede venir a cuento', () => {
  const v = { stock: 60000, crypto: 1000, cash: 90000, realestate: 300000 };
  assert.equal(foreignReport('2027-04-01', undefined, v), null);
  assert.equal(foreignReport('2026-12-31', undefined, v), null);
  assert.equal(foreignReport('2027-01-01', undefined, undefined), null); // sin datos de ese día
  // Sin contestar: ni pisos ni cuentas, que lo normal es que estén aquí.
  assert.deepEqual(foreignReport('2027-01-01', undefined, v), { year: 2026, asked: false, m720: ['securities'], m721: false });
  assert.equal(foreignReport('2027-03-31', undefined, { stock: 3000, crypto: 900 }), null);
  const no = { accounts: false, securities: false, realestate: false, crypto: false };
  assert.equal(foreignReport('2027-02-01', no, v), null);
  assert.deepEqual(foreignReport('2027-02-01', { ...no, realestate: true, crypto: true }, { ...v, crypto: 50001 }), {
    year: 2026,
    asked: true,
    m720: ['realestate'],
    m721: true,
  });
});

// ---------- casos de la revisión de seguridad ----------

test('un cambio que no se pudo guardar sobrevive a lo que guarde otra pestaña', async () => {
  const db = store(start);
  const p = tab(db);
  const q = tab(db);
  db.fail = new Error('disco');
  await assert.rejects(p.s.commit(add('p1')));
  await assert.rejects(p.s.commit(add('p2')));
  db.fail = null;
  await q.s.commit(add('q1'));
  await p.s.sync(); // aviso de la otra pestaña
  await p.s.idle();
  assert.deepEqual(p.s.head.ops, ['q1', 'p1', 'p2']); // sigue en pantalla
  assert.equal(p.s.dirty, true);
  await p.s.commit(null);
  assert.equal(p.s.dirty, false);
  assert.deepEqual(await stored(db), ['q1', 'p1', 'p2']);
  await p.s.commit(add('p3')); // y no se repite
  assert.deepEqual(await stored(db), ['q1', 'p1', 'p2', 'p3']);
});

test('reintentar sin haberse enterado de la otra pestaña tampoco pierde nada', async () => {
  const db = store(start);
  const p = tab(db);
  const q = tab(db);
  db.fail = new Error('disco');
  await assert.rejects(p.s.commit(add('p1')));
  db.fail = null;
  await q.s.commit(add('q1'));
  await p.s.commit(null);
  await p.s.idle();
  assert.deepEqual(await stored(db), ['q1', 'p1']);
  assert.deepEqual(p.s.head.ops, ['q1', 'p1']);
});

test('cambiar la contraseña con un cambio pendiente lo guarda también', async () => {
  const db = store(start);
  const p = tab(db);
  const q = tab(db);
  db.fail = new Error('disco');
  await assert.rejects(p.s.commit(add('p1')));
  db.fail = null;
  await q.s.commit(add('q1'));
  await p.s.rekey('k2', 's2', 1, {});
  assert.deepEqual(await stored(db, 'k2'), ['q1', 'p1']);
});

test('con el reloj atrasado no se borra la copia recién hecha', async () => {
  const dir = folder();
  let list = [];
  for (let i = 40; i < 52; i++) list = await writeCopy(dir, list, { iv: `c${i}` }, day(i), '1000');
  list = await writeCopy(dir, list, { iv: 'nueva' }, day(33), '1000');
  const made = list.find((f) => f.iv === 'nueva');
  assert.ok(made && dir.files[made.n]);
});
