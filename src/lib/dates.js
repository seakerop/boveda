// Fechas como cadenas 'YYYY-MM-DD'. "Hoy" es el día LOCAL del usuario (en España,
// toISOString() daría todavía el día anterior entre medianoche y la 1-2 h).
// La aritmética de días se hace en UTC sobre la cadena, que no tiene huso.

const pad = (n) => String(n).padStart(2, '0');

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(dateStr, k) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
}

export function addMonthsStr(dateStr, k) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + k);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// '2026-03-15' → '15 mar 2026'
export function fmtDate(dateStr) {
  if (!dateStr) return '—';
  const [y, m, d] = dateStr.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
}

// '2049-12-05' o '2049-12' → 'dic 2049'
export function fmtMonthYear(dateStr) {
  if (!dateStr) return '—';
  const [y, m] = dateStr.split('-');
  return `${MONTHS[Number(m) - 1]} ${y}`;
}

// 'hace 3 días', 'hace 2 meses'… para avisos.
export function fmtAgo(dateStr, today = todayStr()) {
  const n = daysBetween(dateStr, today);
  if (n <= 0) return 'hoy';
  if (n === 1) return 'ayer';
  if (n < 45) return `hace ${n} días`;
  const m = Math.round(n / 30.44);
  if (m < 18) return `hace ${m} meses`;
  return `hace ${Math.round(n / 365.25)} años`;
}

// '1430' con la hora local, para nombres de archivo.
export function timeStr(d = new Date()) {
  return pad(d.getHours()) + pad(d.getMinutes());
}

// ---------- modelos 720 y 721 (bienes y criptos en el extranjero) ----------
// Reglas de la AEAT (preguntas frecuentes, consultadas en diciembre de 2026): se
// informa entre el 1 de enero y el 31 de marzo de lo que había a 31 de diciembre.
//  720: tres bloques por separado (cuentas; valores, fondos y seguros; inmuebles),
//       cada uno si supera 50.000 €. En cuentas cuenta también el saldo medio del
//       último trimestre.
//  721: criptos que guarda una empresa no residente (las de cartera propia, no),
//       si entre todas superan 50.000 €.
//  Ya presentado, se repite si el bloque sube más de 20.000 € o si se deja de tener.
//  Con cotitulares se mira el total, sin repartir.
export const AEAT_720 =
  'https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/declaraciones-informativas/modelo-720-decla_____sobre-bienes-derechos-extranjero_/preguntas-frecuentes.html';
export const AEAT_721 =
  'https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/declaraciones-informativas/modelo-721-decla-sobre-monedas-extranjero/preguntas-frecuentes-sobre-modelo-721.html';

// La app no sabe dónde está custodiado nada: abroad es lo que se haya contestado en
// Ajustes ({accounts, securities, realestate, crypto} o nada). values: valor en
// euros por tipo a 31 de diciembre. Por debajo de la mitad del límite no se avisa;
// entre la mitad y el límite sí, porque la app puede no tenerlo todo o ser
// compartido. → null | {year, asked, m720: [bloques], m721}
const BLOCKS = { accounts: 'cash', securities: 'stock', realestate: 'realestate', crypto: 'crypto' };
export function foreignReport(today, abroad, values) {
  const month = Number(today.slice(5, 7));
  if (month > 3 || !values) return null;
  // Sin contestar solo se pregunta por lo que suele estar fuera sin pensarlo.
  const ask = abroad || { securities: true, crypto: true };
  const hit = Object.keys(BLOCKS).filter((k) => ask[k] && (values[BLOCKS[k]] || 0) >= 25000);
  if (!hit.length) return null;
  return {
    year: Number(today.slice(0, 4)) - 1,
    asked: !!abroad,
    m720: hit.filter((k) => k !== 'crypto'),
    m721: hit.includes('crypto'),
  };
}
