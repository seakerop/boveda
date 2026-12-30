// Operaciones de edición sobre la bóveda que tocan varias cosas a la vez y deben
// quedar coherentes: una venta (o un cobro) puede ingresar el dinero en una cuenta
// de cash, creando una operación enlazada (venta.cashTx ↔ ingreso.linkedTo), y una
// permuta son una venta y una compra que se apuntan la una a la otra (swapTx).
// Todas validan antes de tocar nada: ninguna deja una posición en negativo.

import { swapLegs, validateSequence } from './ledger.js';
import { fmtDate } from './dates.js';
import { fmtPrice, fmtQty } from './format.js';

const round = (v, d = 8) => Math.round(v * 10 ** d) / 10 ** d;

// "Vender todo" escribe la cantidad redondeada: si lo tecleado es lo que hay salvo ese
// redondeo, se toma lo que hay (ni sobra una pizca ni parece que vendas de más).
export const snapQty = (q, available) =>
  Number.isFinite(q) && Math.abs(q - available) <= Math.max(1e-9, Math.abs(available) * 1e-11) ? available : q;

// Devuelve operaciones borradas a su sitio de antes: el orden dentro del mismo día
// importa (vender y recomprar no es lo mismo que comprar y vender).
function restoreTxs(d, removed, order) {
  const alive = new Set(d.assets.map((a) => a.id));
  const have = new Set(d.transactions.map((t) => t.id));
  const pos = new Map(order.map((id, i) => [id, i]));
  for (const t of removed) {
    if (have.has(t.id) || !alive.has(t.assetId)) continue;
    const p = pos.get(t.id);
    // Justo detrás de la última que iba antes que ella.
    let at = 0;
    d.transactions.forEach((x, i) => {
      if (pos.has(x.id) && pos.get(x.id) < p) at = i + 1;
    });
    d.transactions.splice(at, 0, { ...t });
  }
  // Si entretanto se borró la otra mitad, no quedan enlaces a la nada.
  const ids = new Set(d.transactions.map((t) => t.id));
  const back = new Set(removed.map((t) => t.id));
  for (const t of d.transactions) {
    if (!back.has(t.id)) continue;
    if (t.swapTx && !ids.has(t.swapTx)) delete t.swapTx;
    if (t.linkedTo && !ids.has(t.linkedTo)) delete t.linkedTo;
    if (t.cashTx && !ids.has(t.cashTx)) {
      delete t.cashTx;
      delete t.cashTo;
    }
  }
}

// Una posición que YA era incoherente (sobreventa heredada de una versión
// antigua) no bloquea las ediciones: así se puede arreglar. La ficha lo avisa.
export const sequenceBroken = (data, assetId) =>
  !validateSequence(data.transactions.filter((t) => t.assetId === assetId)).ok;

// Los errores llevan cantidades. `errorHidden` dice lo mismo sin ellas, para cuando las
// cifras están ocultas; si falta, es que `error` ya no enseña ninguna.
export const errorText = (plan, showNumbers) => (showNumbers ? plan.error : plan.errorHidden || plan.error);

function seqError(data, assetId, txs) {
  if (sequenceBroken(data, assetId)) return null;
  const v = validateSequence(txs.filter((t) => t.assetId === assetId));
  if (v.ok) return null;
  const a = data.assets.find((x) => x.id === assetId);
  if (a?.type === 'cash') {
    const hidden = `La retirada del ${fmtDate(v.tx.date)} dejaría "${a.name}" en negativo`;
    return {
      error: `${hidden}: en esa fecha habría ${fmtPrice(round(v.available, 2), a.currency || 'EUR')}.`,
      errorHidden: `${hidden}.`,
    };
  }
  const what = a?.type === 'realestate' ? 'el inmueble' : `${fmtQty(v.tx.qty)}`;
  return {
    error: `La venta del ${fmtDate(v.tx.date)} sería de ${what}, pero en esa fecha solo tendrías ${fmtQty(round(v.available))}.`,
    errorHidden: `La venta del ${fmtDate(v.tx.date)} sería de más de lo que tendrías en esa fecha.`,
  };
}

// Guarda (alta o edición) una operación y su ingreso enlazado.
// cash: null | {assetId, amount}  (importe ya en la divisa de la cuenta)
export function planSaveTx(data, tx, cash) {
  const old = data.transactions.find((t) => t.id === tx.id) || null;
  if (swapLegs(data.transactions, old)) return { error: 'Esta operación es la mitad de una permuta: edítala como permuta.' };
  const oldLinked = old?.cashTx ? data.transactions.find((t) => t.id === old.cashTx) : null;
  const nt = { ...tx };
  delete nt.cashTx;
  delete nt.cashTo;
  let linked = null;
  if (cash && cash.amount > 0 && cash.assetId) {
    const lid = oldLinked?.id || crypto.randomUUID();
    nt.cashTx = lid;
    nt.cashTo = cash.assetId;
    linked = {
      id: lid,
      assetId: cash.assetId,
      kind: 'buy',
      date: tx.date,
      qty: round(cash.amount, 2),
      price: 1,
      fee: 0,
      linkedTo: tx.id,
    };
  }
  const next = [];
  for (const t of data.transactions) {
    if (t.id === tx.id) next.push(nt);
    else if (oldLinked && t.id === oldLinked.id) {
      if (linked) next.push(linked);
    } else next.push(t);
  }
  if (!old) next.push(nt);
  if (linked && !oldLinked) next.push(linked);

  const affected = new Set([tx.assetId, cash?.assetId, oldLinked?.assetId].filter(Boolean));
  for (const aid of affected) {
    const e = seqError(data, aid, next);
    if (e) return e;
  }
  return { transactions: next };
}

// Guarda (alta o edición) una permuta entre dos criptos.
//   swap: {id?, from, to, date, qtyFrom, qtyTo, value, fee}  (id = cualquiera de las patas)
//   newAsset: la cripto que se recibe, si aún no estaba en la bóveda.
// La comisión se descuenta UNA vez, de lo que entregas: la venta es de value − fee y la
// compra cuesta esos mismos euros. Así ni el dinero aportado ni la TIR total se mueven.
export function planSaveSwap(data, swap, newAsset = null) {
  const { from, to, date } = swap;
  const [qtyFrom, qtyTo, value, fee] = [swap.qtyFrom, swap.qtyTo, swap.value, swap.fee || 0].map(Number);
  const assets = newAsset ? [...data.assets, newAsset] : data.assets;
  const isCrypto = (id) => assets.some((a) => a.id === id && a.type === 'crypto');
  if (!isCrypto(from) || !isCrypto(to)) return { error: 'Elige las dos criptos de la permuta.' };
  if (from === to) return { error: 'Entregas y recibes la misma cripto: elige otra.' };
  if (!date) return { error: 'Falta la fecha.' };
  if (!(qtyFrom > 0)) return { error: 'Falta la cantidad que entregas.' };
  if (!(qtyTo > 0)) return { error: 'Falta la cantidad que recibes.' };
  if (!(value > 0)) return { error: 'Falta el valor en euros.' };
  if (!(fee >= 0)) return { error: 'Comisión no válida.' };
  if (fee >= value) return { error: 'La comisión no puede ser mayor que el valor de lo que entregas.' };

  const old = swap.id ? swapLegs(data.transactions, data.transactions.find((t) => t.id === swap.id)) : null;
  if (swap.id && !old) return { error: 'Esa permuta ya no existe.' };
  const sellId = old?.sell.id || crypto.randomUUID();
  const buyId = old?.buy.id || crypto.randomUUID();
  const sell = { ...old?.sell, id: sellId, assetId: from, kind: 'sell', date, qty: qtyFrom, price: value / qtyFrom, fee, swapTx: buyId };
  const buy = { ...old?.buy, id: buyId, assetId: to, kind: 'buy', date, qty: qtyTo, price: (value - fee) / qtyTo, fee: 0, swapTx: sellId };
  const next = old
    ? data.transactions.map((t) => (t.id === sellId ? sell : t.id === buyId ? buy : t))
    : [...data.transactions, sell, buy];

  const after = { ...data, assets };
  for (const aid of new Set([from, to, old?.sell.assetId, old?.buy.assetId].filter(Boolean))) {
    const e = seqError(after, aid, next);
    if (e) return e;
  }
  return { transactions: next, asset: newAsset, sellId, buyId };
}

// Borra una operación (y su ingreso enlazado, o la otra pata de la permuta).
// Devuelve lo borrado y cómo deshacerlo.
export function planDeleteTx(data, txId) {
  const t = data.transactions.find((x) => x.id === txId);
  if (!t) return { error: 'Esa operación ya no existe.' };
  if (t.linkedTo) {
    return { error: 'Este ingreso viene de una venta o de un cobro: edítalo o bórralo desde esa operación.' };
  }
  const ids = new Set([t.id]);
  if (t.cashTx) ids.add(t.cashTx);
  const legs = swapLegs(data.transactions, t);
  if (legs) ids.add(legs.sell.id).add(legs.buy.id);
  const next = data.transactions.filter((x) => !ids.has(x.id));
  const affected = new Set(data.transactions.filter((x) => ids.has(x.id)).map((x) => x.assetId));
  for (const aid of affected) {
    const e = seqError(data, aid, next);
    const why = (t) => `No se puede borrar: ${t.charAt(0).toLowerCase()}${t.slice(1)} Borra o ajusta antes esa operación.`;
    if (e) return { error: why(e.error), errorHidden: why(e.errorHidden) };
  }
  const removed = data.transactions.filter((x) => ids.has(x.id));
  const order = data.transactions.map((x) => x.id);
  return {
    transactions: next,
    removed,
    undo(d) {
      restoreTxs(d, removed, order);
      return d;
    },
  };
}

// Borra un activo con todo lo suyo. Los ingresos que sus ventas hicieron en
// cuentas de cash se quedan (es dinero real), solo pierden el enlace. Igual con sus
// permutas: lo que pasó en la OTRA cripto sigue siendo cierto (entró o salió esa
// cantidad a ese valor), así que su pata se queda como una compra o una venta normal.
// `keptSwaps` las lista para poder avisar antes.
export function planDeleteAsset(data, assetId) {
  const asset = data.assets.find((a) => a.id === assetId);
  if (!asset) return null;
  const assetAt = data.assets.indexOf(asset);
  const txs = data.transactions.filter((t) => t.assetId === assetId);
  const txIds = new Set(txs.map((t) => t.id));
  const vals = data.valuations.filter((v) => v.assetId === assetId);
  const unlinkDeposits = data.transactions
    .filter((t) => t.assetId !== assetId && t.linkedTo && txIds.has(t.linkedTo))
    .map((t) => ({ id: t.id, linkedTo: t.linkedTo }));
  const unlinkSources = data.transactions
    .filter((t) => t.assetId !== assetId && t.cashTx && txIds.has(t.cashTx))
    .map((t) => ({ id: t.id, cashTx: t.cashTx, cashTo: t.cashTo }));
  const keptSwaps = data.transactions
    .filter((t) => t.assetId !== assetId && t.swapTx && txIds.has(t.swapTx))
    .map((t) => ({ id: t.id, swapTx: t.swapTx, kind: t.kind, date: t.date, asset: data.assets.find((a) => a.id === t.assetId) }));
  const order = data.transactions.map((t) => t.id);
  const debts = (data.debts || []).filter((d) => d.linkedAssetId === assetId).map((d) => d.id);

  return {
    keptSwaps,
    apply(d) {
      d.assets = d.assets.filter((a) => a.id !== assetId);
      d.transactions = d.transactions.filter((t) => t.assetId !== assetId);
      d.valuations = d.valuations.filter((v) => v.assetId !== assetId);
      for (const t of d.transactions) {
        if (unlinkDeposits.some((u) => u.id === t.id)) delete t.linkedTo;
        if (unlinkSources.some((u) => u.id === t.id)) {
          delete t.cashTx;
          delete t.cashTo;
        }
        if (keptSwaps.some((k) => k.id === t.id)) delete t.swapTx;
      }
      for (const db of d.debts) if (debts.includes(db.id)) db.linkedAssetId = null;
      return d;
    },
    undo(d) {
      if (d.assets.some((a) => a.id === assetId)) return d;
      d.assets.splice(Math.min(assetAt, d.assets.length), 0, asset);
      restoreTxs(d, txs, order);
      d.valuations.push(...vals);
      for (const t of d.transactions) {
        const dep = unlinkDeposits.find((u) => u.id === t.id);
        if (dep) t.linkedTo = dep.linkedTo;
        const src = unlinkSources.find((u) => u.id === t.id);
        if (src) {
          t.cashTx = src.cashTx;
          t.cashTo = src.cashTo;
        }
        const kept = keptSwaps.find((k) => k.id === t.id);
        if (kept) t.swapTx = kept.swapTx;
      }
      for (const db of d.debts) if (debts.includes(db.id)) db.linkedAssetId = assetId;
      return d;
    },
  };
}
