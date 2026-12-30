// Fuentes de precios (todas gratuitas, sin key):
//  - Crypto: CoinGecko (búsqueda + precio actual en EUR) e histórico de Yahoo.
//  - Bolsa: Yahoo Finance vía nuestro proxy /api/yahoo (histórico completo + cotización).
//  - Divisas: frankfurter.dev (BCE, serie diaria histórica), Yahoo de respaldo.
// Las cantidades del usuario NUNCA viajan en estas peticiones: solo tickers públicos.

import { todayStr } from './dates.js';
import { fxBase, fxNow } from './ledger.js';

export { todayStr };

const CG = 'https://api.coingecko.com/api/v3';
const STALE_MS = 12 * 3600 * 1000;

const msToDate = (ms) => new Date(ms).toISOString().slice(0, 10);

// Con límite de tiempo: una fuente que se queda colgada no puede dejar el refresco
// de precios esperando para siempre.
const get = (url) => fetch(url, { signal: AbortSignal.timeout(15000) });

async function getJson(url) {
  const r = await get(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function searchCrypto(q) {
  const j = await getJson(`${CG}/search?query=${encodeURIComponent(q)}`);
  return (j.coins || []).slice(0, 8).map((c) => ({
    type: 'crypto',
    cgId: c.id,
    symbol: (c.symbol || '').toUpperCase(),
    name: c.name,
    detail: 'CoinGecko',
  }));
}

export async function searchStock(q) {
  const j = await getJson(`/api/yahoo?fn=search&q=${encodeURIComponent(q)}`);
  return (j.quotes || [])
    .filter((x) => ['EQUITY', 'ETF', 'MUTUALFUND', 'INDEX'].includes(x.quoteType))
    .slice(0, 8)
    .map((x) => ({
      type: 'stock',
      ySymbol: x.symbol,
      symbol: x.symbol,
      name: x.shortname || x.longname || x.symbol,
      detail: x.exchDisp || x.exchange || '',
    }));
}

export async function fetchYahooDaily(symbol) {
  // Hasta el final del día UTC en curso: la URL es la misma todo el día y la
  // caché del servidor (5 min) puede servirla en vez de preguntar a Yahoo.
  const now = Math.ceil(Date.now() / 86400000) * 86400;
  const j = await getJson(
    `/api/yahoo?fn=chart&symbol=${encodeURIComponent(symbol)}&interval=1d&period1=0&period2=${now}`
  );
  const res = j?.chart?.result?.[0];
  if (!res) throw new Error(j?.chart?.error?.description || `sin datos para ${symbol}`);
  const ts = res.timestamp || [];
  const close = res.indicators?.quote?.[0]?.close || [];
  const map = new Map();
  for (let i = 0; i < ts.length; i++) {
    if (close[i] != null) map.set(msToDate(ts[i] * 1000), close[i]);
  }
  const daily = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!daily.length) throw new Error(`histórico vacío para ${symbol}`);
  // Desdoblamientos que conoce Yahoo (sus precios antiguos ya vienen corregidos por
  // ellos): la app los usa para avisar de los que no estén apuntados.
  const splits = Object.values(res.events?.splits || {})
    .filter((s) => s.numerator > 0 && s.denominator > 0 && s.numerator !== s.denominator)
    .map((s) => ({ date: msToDate(s.date * 1000), from: s.denominator, to: s.numerator }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return { fetchedAt: Date.now(), currency: res.meta?.currency || 'USD', daily, ...(splits.length ? { splits } : {}) };
}

// El histórico completo de crypto sale de Yahoo (pares BTC-EUR / BTC-USD, sin
// límite temporal); CoinGecko gratuito solo permite 365 días (devuelve 401 con
// days=max), así que queda como respaldo para monedas sin par en Yahoo.
// Las siglas se repiten entre criptos (en Yahoo, TON-USD y ARB-USD son otras
// monedas): con el precio de CoinGecko delante, un histórico que no se le parece
// es de otra y no sirve. El margen es amplio porque puede venir en dólares.
export function sameCoin(cache, priceEur) {
  const last = cache?.daily?.[cache.daily.length - 1]?.[1];
  if (!(priceEur > 0) || !(last > 0)) return true;
  const r = last / priceEur;
  return r > 0.5 && r < 2;
}

async function fetchCryptoHistory(asset, priceEur, prev) {
  for (const suffix of ['-EUR', '-USD']) {
    try {
      const h = await fetchYahooDaily(`${asset.symbol}${suffix}`);
      if (sameCoin(h, priceEur)) return h;
    } catch {
      // sin ese par en Yahoo: probar el siguiente
    }
  }
  const j = await getJson(`${CG}/coins/${encodeURIComponent(asset.cgId)}/market_chart?vs_currency=eur&days=365`);
  const map = new Map();
  for (const [ms, p] of j.prices || []) map.set(msToDate(ms), p);
  if (!map.size) throw new Error('sin histórico');
  const daily = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return keepOlder(prev, { fetchedAt: Date.now(), currency: 'EUR', daily });
}

// El respaldo solo trae un año: si ya había un histórico más largo, se conserva lo
// de antes en vez de cambiarlo por uno recortado.
export function keepOlder(prev, next) {
  const start = next.daily[0][0];
  const older = (prev?.daily || []).filter(([d]) => d < start);
  if (!older.length) return next;
  // En otra divisa no se pueden mezclar: mejor el largo, aunque le falten días.
  if (prev.currency !== next.currency) return prev;
  return { ...next, daily: [...older, ...next.daily] };
}

// Cierre de la sesión anterior: el último de un día anterior al de la cotización.
// (chartPreviousClose, con range=5d, es el de antes de esos cinco días.)
export function previousClose(res) {
  const off = res.meta?.gmtoffset || 0;
  const day = (s) => msToDate((s + off) * 1000);
  const ts = res.timestamp || [];
  const close = res.indicators?.quote?.[0]?.close || [];
  const today = day(res.meta?.regularMarketTime ?? ts[ts.length - 1] ?? 0);
  for (let i = ts.length - 1; i >= 0; i--) if (close[i] != null && day(ts[i]) < today) return close[i];
  return null;
}

async function fetchStockQuote(ySymbol) {
  const j = await getJson(`/api/yahoo?fn=chart&symbol=${encodeURIComponent(ySymbol)}&interval=1d&range=5d`);
  const res = j?.chart?.result?.[0];
  if (!res) throw new Error('sin cotización');
  return {
    price: res.meta?.regularMarketPrice ?? null,
    prevClose: previousClose(res),
    currency: res.meta?.currency || 'USD',
  };
}

// Serie diaria de EUR por unidad de `code` (código ISO, sin subunidades).
export async function fetchFx(code) {
  // Primero frankfurter (BCE, directo desde el cliente); si la red lo bloquea,
  // respaldo vía nuestro proxy de Yahoo con el par USDEUR=X (mismo formato daily).
  try {
    const j = await getJson(`https://api.frankfurter.dev/v1/2000-01-01..?base=${encodeURIComponent(code)}&symbols=EUR`);
    const daily = Object.entries(j.rates || {})
      .map(([d, o]) => [d, o.EUR])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    if (!daily.length) throw new Error(`sin FX para ${code}`);
    return { fetchedAt: Date.now(), daily, latest: daily[daily.length - 1][1] };
  } catch {
    const h = await fetchYahooDaily(`${code}EUR=X`);
    return { fetchedAt: h.fetchedAt, daily: h.daily, latest: h.daily[h.daily.length - 1][1] };
  }
}

// Euríbor 12M, media mensual, del ECB Data Portal (sin key, CORS abierto).
// Es la referencia que usan las revisiones de hipotecas variables en España.
async function fetchEuribor() {
  const url =
    'https://data-api.ecb.europa.eu/service/data/FM/M.U2.EUR.RT.MM.EURIBOR1YD_.HSTA?format=csvdata&startPeriod=1999-01';
  const r = await get(url);
  if (!r.ok) throw new Error(`BCE ${r.status}`);
  const lines = (await r.text()).trim().split('\n').slice(1);
  const monthly = [];
  for (const line of lines) {
    // TIME_PERIOD y OBS_VALUE son las columnas 9 y 10; las comas entrecomilladas
    // del CSV aparecen mucho más a la derecha, así que el split simple es seguro.
    const cols = line.split(',');
    const period = cols[8];
    const val = parseFloat(cols[9]);
    if (/^\d{4}-\d{2}$/.test(period) && Number.isFinite(val)) monthly.push([period, val]);
  }
  monthly.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  if (!monthly.length) throw new Error('el BCE no devolvió datos');
  return { fetchedAt: Date.now(), monthly, latest: monthly[monthly.length - 1][1] };
}

// Precio actual de un activo recién elegido, para pre-rellenar el formulario.
export async function currentPrice(picked) {
  if (picked.type === 'crypto') {
    const j = await getJson(`${CG}/simple/price?ids=${encodeURIComponent(picked.cgId)}&vs_currencies=eur`);
    return { price: j[picked.cgId]?.eur ?? null, currency: 'EUR' };
  }
  const q = await fetchStockQuote(picked.ySymbol);
  return { price: q.price, currency: q.currency };
}

function mergeToday(cache, price, currency, fxCache) {
  if (!cache || price == null) return;
  if (currency && cache.currency !== currency) {
    // Criptos con histórico en dólares y precio de hoy en euros: se pasa a dólares para
    // que la gráfica acabe en el mismo valor que la cabecera.
    const fx = currency === 'EUR' ? fxNow(fxCache, cache.currency) : null;
    if (!(fx > 0)) return;
    price /= fx;
  }
  const t = todayStr();
  const map = new Map(cache.daily);
  map.set(t, price);
  cache.daily = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

// Divisas (código ISO) que necesita la cartera: las de las operaciones y las de
// los precios. Subunidades como GBp se resuelven a su código base (GBP).
function neededCurrencies(data, priceCache) {
  const curs = new Set();
  const add = (c) => {
    if (!c) return;
    const { code } = fxBase(c);
    if (code !== 'EUR') curs.add(code);
  };
  for (const a of data.assets) {
    add(a.currency);
    add(priceCache[a.id]?.currency);
  }
  return curs;
}

// Actualiza cachés (histórico si >12h) y devuelve cotizaciones actuales.
// Cada activo falla de forma aislada: sin red se sigue con lo cacheado.
export async function refreshMarket(data) {
  const priceCache = structuredClone(data.priceCache || {});
  const fxCache = structuredClone(data.fxCache || {});
  const quotes = {};
  const errors = [];
  const stale = (c) => !c || Date.now() - c.fetchedAt > STALE_MS || !c.daily?.length;

  const cryptos = data.assets.filter((a) => a.type === 'crypto');
  const stocks = data.assets.filter((a) => a.type === 'stock');

  // Primero el precio de ahora: sirve para comprobar que el histórico es de esa moneda.
  let cgPrices = {};
  if (cryptos.length) {
    try {
      const ids = [...new Set(cryptos.map((a) => a.cgId))].join(',');
      cgPrices = await getJson(`${CG}/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=eur&include_24hr_change=true`);
    } catch (e) {
      errors.push(`Precios cripto no disponibles (${e.message})`);
    }
  }
  for (const a of cryptos) {
    const priceEur = cgPrices[a.cgId]?.eur;
    if (!sameCoin(priceCache[a.id], priceEur)) delete priceCache[a.id];
    if (stale(priceCache[a.id])) {
      try {
        priceCache[a.id] = await fetchCryptoHistory(a, priceEur, priceCache[a.id]);
      } catch (e) {
        errors.push(`${a.symbol}: histórico no disponible (${e.message})`);
      }
    }
  }
  for (const a of stocks) {
    if (stale(priceCache[a.id])) {
      try {
        priceCache[a.id] = await fetchYahooDaily(a.ySymbol);
      } catch (e) {
        errors.push(`${a.symbol}: histórico no disponible (${e.message})`);
      }
    }
  }
  for (const cur of neededCurrencies(data, priceCache)) {
    if (stale(fxCache[cur])) {
      try {
        fxCache[cur] = await fetchFx(cur);
      } catch (e) {
        errors.push(`Cambio ${cur}→EUR no disponible (${e.message})`);
      }
    }
  }

  for (const a of cryptos) {
    const q = cgPrices[a.cgId];
    if (!(q?.eur > 0)) continue;
    quotes[a.id] = { price: q.eur, change24h: q.eur_24h_change ?? null, currency: 'EUR' };
    mergeToday(priceCache[a.id], q.eur, 'EUR', fxCache);
  }
  for (const a of stocks) {
    try {
      const q = await fetchStockQuote(a.ySymbol);
      if (q.price != null) {
        quotes[a.id] = {
          price: q.price,
          change24h: q.prevClose ? (q.price / q.prevClose - 1) * 100 : null,
          currency: q.currency,
        };
        mergeToday(priceCache[a.id], q.price, q.currency);
      }
    } catch (e) {
      errors.push(`${a.symbol}: cotización no disponible (${e.message})`);
    }
  }

  // Euríbor solo si hay deudas a tipo variable (caché de 24h).
  let euriborCache = data.euriborCache || null;
  const hasVariable = (data.debts || []).some((d) => d.rate?.type === 'variable');
  if (hasVariable && (!euriborCache?.monthly?.length || Date.now() - euriborCache.fetchedAt > 24 * 3600 * 1000)) {
    try {
      euriborCache = await fetchEuribor();
    } catch (e) {
      errors.push(`Euríbor no disponible (${e.message})`);
    }
  }

  return { quotes, priceCache, fxCache, euriborCache, errors };
}

