import { useEffect, useMemo, useRef, useState } from 'react';
import { useBoveda } from '../lib/store.jsx';
import { assetDailyEurPairs, SEGMENTS, swapValue, txMarkers, weeklyFromPairs } from '../lib/portfolio.js';
import { euriborMap, loanState } from '../lib/loan.js';
import {
  fxAt,
  fxBase,
  incomeGross,
  qtyAvailableOn,
  sortTxs,
  splitFactor,
  swapLegs,
  TREATY_PCT,
  treatyPct,
  txCurrency,
  withholdingSplit,
} from '../lib/ledger.js';
import { errorText, planDeleteAsset, planDeleteTx, planSaveSwap, planSaveTx, sequenceBroken, snapQty } from '../lib/ops.js';
import { searchCrypto } from '../lib/prices.js';
import {
  fmtEur,
  fmtPct,
  fmtPrice,
  fmtQty,
  HIDDEN,
  money,
  moneySigned,
  numToInput,
  parseNum,
  roundSig,
} from '../lib/format.js';
import { daysBetween, fmtAgo, fmtDate, todayStr } from '../lib/dates.js';
import CandleChart, { RangePicker, rangeCutoff, RANGES } from './ChartArea.jsx';
import Icon, { AssetAvatar } from './Icon.jsx';
import Modal from './Modal.jsx';
import NumberInput from './NumberInput.jsx';
import PageHead from './PageHead.jsx';
import SearchRow from './SearchRow.jsx';
import useMedia from './useMedia.js';

const KIND_LABEL = {
  crypto: { buy: 'Compra', sell: 'Venta', swap: 'Permuta' },
  stock: { buy: 'Compra', sell: 'Venta', income: 'Dividendo', split: 'Desdoblamiento' },
  realestate: { buy: 'Compra', cost: 'Gasto / reforma', income: 'Alquiler', sell: 'Venta' },
  cash: { buy: 'Ingreso', sell: 'Retirada' },
};

const KIND_ICON = { buy: 'plus', sell: 'upload', swap: 'swap', income: 'income', split: 'chart', cost: 'edit' };
const symOf = (a) => a?.symbol || a?.name || '?';

function kindsFor(asset, tx) {
  const labels = KIND_LABEL[asset.type];
  let keys;
  if (asset.type === 'realestate') keys = ['cost', 'income', 'sell'];
  else keys = Object.keys(labels);
  // Una compra o una venta ya apuntada no se convierte en permuta (ni al revés).
  if (tx) keys = keys.filter((k) => k !== 'swap');
  // La compra inicial de un inmueble solo se edita, no se repite.
  if (tx && !keys.includes(tx.kind)) keys = [tx.kind, ...keys];
  return keys.map((k) => ({ key: k, label: labels[k] }));
}

// Permuta entre criptos: una venta y una compra enlazadas, en un solo paso.
function SwapFields({ asset, tx, date, onClose }) {
  const { data, mutate, notify, privacy } = useBoveda();
  const showNums = privacy === 'normal';
  const legs = swapLegs(data.transactions, tx);
  const cryptos = data.assets.filter((a) => a.type === 'crypto');
  const free = (id) =>
    qtyAvailableOn(data.transactions.filter((t) => t.assetId === id && t.id !== legs?.sell.id && t.id !== legs?.buy.id), date);
  // Desde la ficha de una cripto que aún no tienes, lo normal es que sea la que recibes.
  const [from, setFrom] = useState(() => {
    if (legs) return legs.sell.assetId;
    if (free(asset.id) > 0) return asset.id;
    return cryptos.find((a) => a.id !== asset.id && free(a.id) > 0)?.id || asset.id;
  });
  const [to, setTo] = useState(() => {
    if (legs) return legs.buy.assetId;
    if (from !== asset.id) return asset.id;
    return cryptos.find((a) => a.id !== from)?.id || NEW;
  });
  const [qtyFrom, setQtyFrom] = useState(legs ? numToInput(legs.sell.qty) : '');
  const [qtyTo, setQtyTo] = useState(legs ? numToInput(legs.buy.qty) : '');
  // null = aún sin tocar: se enseña el valor sugerido.
  const [value, setValue] = useState(legs ? numToInput(legs.sell.qty * legs.sell.price) : null);
  const [fee, setFee] = useState(legs?.sell.fee ? numToInput(legs.sell.fee) : '');
  const [picked, setPicked] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => setErr(''), [date, from, to, qtyFrom, qtyTo, value, fee, picked]);

  const available = free(from);
  const nFrom = snapQty(parseNum(qtyFrom), available);
  const nTo = parseNum(qtyTo);
  const sug = swapValue(data, { from, to: to === NEW ? null : to, date, qtyFrom: nFrom, qtyTo: nTo });
  const valueStr = value ?? (sug.value != null ? numToInput(sug.value) : '');
  const nValue = parseNum(valueStr, { money: true });
  const nFee = fee ? parseNum(fee, { money: true }) : 0;
  const both = sug.given != null && sug.received != null;
  const farApart = both && Math.abs(sug.given - sug.received) > 0.25 * Math.max(sug.given, sug.received);
  const sFrom = symOf(cryptos.find((a) => a.id === from));
  const sTo = to === NEW ? picked?.symbol || 'la nueva' : symOf(cryptos.find((a) => a.id === to));

  function chooseFrom(id) {
    if (id === to) setTo(from);
    setFrom(id);
  }
  function save() {
    let target = to;
    let created = null;
    if (to === NEW) {
      if (!picked) return setErr('Busca y elige la cripto que recibes.');
      created = { id: crypto.randomUUID(), type: 'crypto', name: picked.name, symbol: picked.symbol, cgId: picked.cgId };
      target = created.id;
    }
    if (!date) return setErr('Falta la fecha.');
    if (date > todayStr()) return setErr('La fecha no puede ser futura.');
    if (nFrom > available + 1e-9) {
      return setErr(showNums ? `En esa fecha solo tienes ${fmtQty(available)} ${sFrom}: no puedes entregar más.` : `En esa fecha no tenías tanto ${sFrom}.`);
    }
    const plan = planSaveSwap(
      data,
      { id: tx?.id, from, to: target, date, qtyFrom: nFrom, qtyTo: nTo, value: nValue, fee: nFee },
      created
    );
    if (plan.error) return setErr(errorText(plan, showNums));
    mutate((d) => {
      if (created) d.assets.push(created);
      d.transactions = plan.transactions;
      return d;
    });
    notify(legs ? 'Permuta actualizada' : 'Permuta guardada', { kind: 'ok' });
    onClose();
  }

  return (
    <>
      {!legs && (
        <div className="explain">
          Para Hacienda, cambiar una cripto por otra es <strong>vender la primera y comprar la segunda</strong>, aunque no
          pases por euros. Lo que hayas ganado con la que entregas cuenta en la renta de ese año.
        </div>
      )}
      <fieldset className="swap-side">
        <legend>Entregas</legend>
        <div className="swap-row">
          <select aria-label="Cripto que entregas" value={from} onChange={(e) => chooseFrom(e.target.value)}>
            {cryptos.map((a) => (
              <option key={a.id} value={a.id}>
                {symOf(a)}
              </option>
            ))}
          </select>
          <NumberInput value={qtyFrom} onChange={setQtyFrom} placeholder="Cantidad" aria-label="Cantidad que entregas" />
        </div>
        {showNums && (
          <span className="field-hint">
            Tienes {fmtQty(available)} en esa fecha.{' '}
            {available > 0 && (
              <button type="button" className="btn-text" onClick={() => setQtyFrom(numToInput(available))}>
                Entregar todo
              </button>
            )}
          </span>
        )}
      </fieldset>
      <fieldset className="swap-side">
        <legend>Recibes</legend>
        <div className="swap-row">
          <select aria-label="Cripto que recibes" value={to} onChange={(e) => setTo(e.target.value)}>
            {cryptos
              .filter((a) => a.id !== from)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {symOf(a)}
                </option>
              ))}
            <option value={NEW}>Otra…</option>
          </select>
          <NumberInput value={qtyTo} onChange={setQtyTo} placeholder="Cantidad" aria-label="Cantidad que recibes" />
        </div>
        {to === NEW && (
          <NewCrypto
            picked={picked}
            onPick={(r) => {
              // Si ya está en la bóveda, se usa esa ficha en vez de crear otra igual.
              const same = r && cryptos.find((a) => a.cgId === r.cgId);
              if (same && same.id !== from) setTo(same.id);
              else if (same) setErr(`${r.symbol} es la que entregas: elige otra.`);
              else setPicked(r);
            }}
          />
        )}
      </fieldset>
      <div className="field-pair">
        <label>
          Valor (€)
          <NumberInput value={valueStr} onChange={setValue} placeholder="0" />
        </label>
        <label>
          Comisión (€)
          <NumberInput value={fee} onChange={setFee} placeholder="0" />
        </label>
      </div>
      <span className="field-hint swap-hint">
        {both && showNums && (
          <>
            Al precio de ese día, entregas {fmtPrice(sug.given)} y recibes {fmtPrice(sug.received)}. Hacienda toma el mayor.{' '}
          </>
        )}
        {!both && sug.value != null && <>Valor calculado con el precio de ese día. </>}
        {sug.value == null && nFrom > 0 && nTo > 0 && <>No tengo los precios de ese día: pon tú el valor en euros. </>}
        {value != null && sug.value != null && Math.abs(nValue - sug.value) > 0.005 && (
          <button type="button" className="btn-text" onClick={() => setValue(null)}>
            Usar {showNums ? fmtPrice(sug.value) : 'el sugerido'}
          </button>
        )}
        {farApart && <span className="swap-warn">Son cifras muy distintas: revisa las cantidades. </span>}
        Si te cobraron la comisión en cripto, ponla en euros.
      </span>
      {nFrom > 0 && nTo > 0 && nValue > nFee && nFee >= 0 && showNums && (
        <div className="op-total">
          Vendes{' '}
          <strong>
            {fmtQty(nFrom)} {sFrom}
          </strong>{' '}
          por <strong>{fmtPrice(nValue - nFee)}</strong>
          {nFee > 0 && ' (comisión descontada)'} y compras{' '}
          <strong>
            {fmtQty(nTo)} {sTo}
          </strong>{' '}
          por lo mismo. El dinero que has aportado no cambia.
        </div>
      )}
      {err && <div className="form-err" role="alert">{err}</div>}
      <button className="btn btn-primary" onClick={save}>
        {legs ? 'Guardar cambios' : 'Guardar permuta'}
      </button>
    </>
  );
}

const NEW = '__new';

// Buscador para recibir una cripto que aún no está en la bóveda.
function NewCrypto({ picked, onPick }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [state, setState] = useState('idle'); // idle | loading | empty | error
  const seq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const mine = ++seq.current;
    if (q.length < 2) {
      setResults([]);
      setState('idle');
      return;
    }
    const timer = setTimeout(async () => {
      setState('loading');
      try {
        const r = await searchCrypto(q);
        if (mine !== seq.current) return;
        setResults(r.slice(0, 5));
        setState(r.length ? 'idle' : 'empty');
      } catch {
        if (mine === seq.current) setState('error');
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  if (picked) {
    return (
      <div className="picked-row swap-new">
        <strong>{picked.symbol}</strong> <span className="search-name">{picked.name}</span>
        <button type="button" className="btn-text" onClick={() => onPick(null)}>
          Cambiar
        </button>
      </div>
    );
  }
  return (
    <div className="swap-new">
      <input placeholder="Busca: solana, cardano…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar la cripto que recibes" />
      {state === 'loading' && <div className="muted">Buscando…</div>}
      {state === 'empty' && <div className="muted">Sin resultados.</div>}
      {state === 'error' && <div className="form-err" role="alert">No se pudo buscar: comprueba la conexión.</div>}
      {results.map((r) => (
        <SearchRow key={r.cgId} r={r} onPick={onPick} />
      ))}
    </div>
  );
}

function TxModal({ asset, tx, marketPrice, onClose, onDelete }) {
  const { data, mutate, notify, privacy } = useBoveda();
  const showNums = privacy === 'normal';
  const cur = txCurrency(asset, data.priceCache);
  const editing = !!tx;
  const editSwap = !!swapLegs(data.transactions, tx);
  const kinds = editSwap ? [{ key: 'swap', label: 'Permuta' }] : kindsFor(asset, tx);
  const isCash = asset.type === 'cash';
  const isRe = asset.type === 'realestate';
  const isMarket = asset.type === 'crypto' || asset.type === 'stock';

  const [kind, setKind] = useState(editSwap ? 'swap' : tx?.kind || kinds[0].key);
  const [date, setDate] = useState(tx?.date || todayStr());
  const [qty, setQty] = useState(tx && isMarket && tx.kind !== 'split' ? numToInput(tx.qty) : '');
  // Operación nueva en cripto/bolsa: precio de hoy pre-rellenado (editable).
  const [price, setPrice] = useState(() => {
    if (tx && ((isMarket && tx.kind !== 'split') || (isRe && (tx.kind === 'buy' || tx.kind === 'sell')))) return numToInput(tx.price);
    if (!tx && isMarket && marketPrice > 0) return numToInput(roundSig(marketPrice));
    return '';
  });
  const [fee, setFee] = useState(tx?.fee ? numToInput(tx.fee) : '');
  const [amount, setAmount] = useState(() => {
    if (!tx) return '';
    if (tx.kind === 'income') return numToInput(incomeGross(tx));
    if (tx.kind === 'cost') return numToInput(tx.qty * tx.price);
    if (isCash) return numToInput(tx.qty);
    return '';
  });
  // Retención: en un dividendo, la española y la extranjera van aparte. En un alquiler
  // solo hay una (la española).
  const oldWh = withholdingSplit(tx?.kind === 'income' ? tx : {}, asset);
  const [whEs, setWhEs] = useState(oldWh.es ? numToInput(oldWh.es) : '');
  const [whForeign, setWhForeign] = useState(oldWh.foreign ? numToInput(oldWh.foreign) : '');
  const [treaty, setTreaty] = useState(numToInput(treatyPct(tx || {})));
  const [splitFrom, setSplitFrom] = useState(tx?.kind === 'split' ? numToInput(tx.splitFrom) : '1');
  const [splitTo, setSplitTo] = useState(tx?.kind === 'split' ? numToInput(tx.splitTo) : '');
  const accounts = data.assets.filter(
    (a) => a.type === 'cash' && a.id !== asset.id && ((a.currency || 'EUR') === 'EUR' || a.currency === cur)
  );
  const [cashTo, setCashTo] = useState(editing ? tx.cashTo || '' : accounts[0]?.id || '');
  const [err, setErr] = useState('');
  // Un error se refiere a lo que había escrito: al cambiar los datos, se retira.
  useEffect(() => setErr(''), [kind, date, qty, price, fee, amount, whEs, whForeign, treaty, cashTo, splitFrom, splitTo]);

  const assetTxs = data.transactions.filter((t) => t.assetId === asset.id);
  const available = qtyAvailableOn(assetTxs, date, tx?.id);
  const usesCash = !isCash && (kind === 'sell' || kind === 'income');
  // Si no cambia el día, se respeta el tipo de cambio que ya tenía la operación.
  const fxDay =
    cur === 'EUR'
      ? 1
      : tx?.fxRate > 0 && tx.date === date
        ? tx.fxRate
        : data.fxCache?.[fxBase(cur).code]?.daily?.length
          ? fxAt(data.fxCache, cur, date)
          : null;

  const nQty = kind === 'sell' ? snapQty(parseNum(qty), available) : parseNum(qty);
  const nPrice = parseNum(price, { money: true });
  const nFee = fee ? parseNum(fee, { money: true }) : 0;
  const nAmount = parseNum(amount, { money: true });
  const nEs = whEs ? parseNum(whEs, { money: true }) : 0;
  const nForeign = whForeign && !isRe ? parseNum(whForeign, { money: true }) : 0;
  const nWh = nEs + nForeign;
  const nTreaty = parseNum(treaty);
  const nFrom = parseNum(splitFrom);
  const nTo = parseNum(splitTo);
  const splitOk = nFrom > 0 && nTo > 0 && nFrom !== nTo;
  const sf = splitOk ? nTo / nFrom : null;
  // Precio medio justo antes del desdoblamiento, para enseñar cómo queda.
  const avgBefore = useMemo(() => {
    if (kind !== 'split') return null;
    const before = sortTxs(assetTxs.filter((t) => t.id !== tx?.id && t.date <= date));
    let q = 0;
    let c = 0;
    for (const t of before) {
      if (t.kind === 'buy') {
        q += t.qty;
        c += t.qty * t.price + (t.fee || 0);
      } else if (t.kind === 'sell' && q > 0) {
        c -= (c * Math.min(t.qty, q)) / q;
        q -= Math.min(t.qty, q);
      } else if (t.kind === 'split') q *= splitFactor(t);
    }
    return q > 0 ? c / q : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, date, data.transactions]);

  // Importe neto de la operación en su divisa (lo que pagas o cobras).
  let net = null;
  if (isMarket && (kind === 'buy' || kind === 'sell') && nQty > 0 && nPrice > 0) {
    net = kind === 'buy' ? nQty * nPrice + (nFee || 0) : nQty * nPrice - (nFee || 0);
  } else if (isRe && (kind === 'sell' || kind === 'buy') && nPrice > 0) {
    net = kind === 'buy' ? nPrice + (nFee || 0) : nPrice - (nFee || 0);
  } else if (kind === 'income' && nAmount > 0) net = nAmount - (nWh || 0);
  else if (kind === 'cost' && nAmount > 0) net = nAmount;
  else if (isCash && nAmount > 0) net = nAmount;

  function save() {
    setErr('');
    if (!date) return setErr('Falta la fecha.');
    if (date > todayStr()) return setErr('La fecha no puede ser futura.');
    let t;
    const base = { ...(tx || {}), id: tx?.id || crypto.randomUUID(), assetId: asset.id, kind, date };
    delete base.withholding;
    delete base.withholdingEs;
    delete base.treatyPct;
    delete base.fxRate;
    delete base.splitFrom;
    delete base.splitTo;
    if (kind === 'split') {
      if (!splitOk) return setErr('Pon las dos cifras de la proporción, por ejemplo 1 y 10.');
      if (sf > 1000 || sf < 0.001) return setErr('Esa proporción es demasiado grande: revisa las cifras.');
      if (available <= 0) return setErr('En esa fecha no tenías acciones: el desdoblamiento no te afecta.');
      delete base.qty;
      delete base.price;
      delete base.fee;
      t = { ...base, splitFrom: nFrom, splitTo: nTo };
    } else if (isMarket && (kind === 'buy' || kind === 'sell')) {
      if (!(nQty > 0)) return setErr('Cantidad no válida.');
      if (!(nPrice > 0)) return setErr('Precio no válido.');
      if (!(nFee >= 0)) return setErr('Comisión no válida.');
      if (kind === 'sell' && nQty > available + 1e-9) {
        return setErr(showNums ? `En esa fecha solo tienes ${fmtQty(available)}: no puedes vender más.` : 'En esa fecha no tenías tanto: no puedes vender más de lo que hay.');
      }
      if (kind === 'sell' && nQty * nPrice - nFee < 0) return setErr('La comisión no puede ser mayor que lo que cobras.');
      t = { ...base, qty: nQty, price: nPrice, fee: nFee };
    } else if (isRe && (kind === 'sell' || kind === 'buy')) {
      if (!(nPrice > 0)) return setErr('Precio no válido.');
      if (!(nFee >= 0)) return setErr('Gastos no válidos.');
      if (kind === 'sell' && available < 1 - 1e-9) return setErr('En esa fecha el inmueble no era tuyo.');
      t = { ...base, qty: 1, price: nPrice, fee: nFee };
    } else if (kind === 'income') {
      if (!(nAmount > 0)) return setErr('Importe no válido.');
      if (!(nEs >= 0) || !(nForeign >= 0) || nWh > nAmount) return setErr('Lo retenido no puede ser mayor que el importe.');
      if (nForeign > 0 && !(nTreaty >= 0 && nTreaty <= 100)) return setErr('El límite del convenio es un porcentaje entre 0 y 100.');
      t = { ...base, qty: nAmount, price: 1, fee: 0 };
      if (nWh > 0) t.withholding = nWh;
      if (nWh > 0 && !isRe) t.withholdingEs = nEs;
      if (nForeign > 0 && nTreaty !== TREATY_PCT) t.treatyPct = nTreaty;
    } else if (kind === 'cost') {
      if (!(nAmount > 0)) return setErr('Importe no válido.');
      t = { ...base, qty: 1, price: nAmount, fee: 0 };
    } else {
      if (!(nAmount > 0)) return setErr('Importe no válido.');
      t = { ...base, qty: nAmount, price: 1, fee: 0 };
    }
    if (cur !== 'EUR' && fxDay > 0 && kind !== 'split') t.fxRate = fxDay;

    let cash = null;
    if (usesCash && cashTo) {
      const acct = data.assets.find((a) => a.id === cashTo);
      const acctCur = acct?.currency || 'EUR';
      let amt = net;
      if (acctCur !== cur) {
        if (!(fxDay > 0)) {
          return setErr(`Aún no tengo el cambio ${cur}→EUR de ese día: actualiza precios o elige "No ingresar".`);
        }
        amt = net * fxDay;
      }
      if (amt > 0) cash = { assetId: cashTo, amount: amt };
    }
    const plan = planSaveTx(data, t, cash);
    if (plan.error) return setErr(errorText(plan, showNums));
    mutate((d) => {
      d.transactions = plan.transactions;
      return d;
    });
    notify(editing ? 'Operación actualizada' : 'Operación guardada', { kind: 'ok' });
    onClose();
  }

  const curLabel = cur === 'EUR' ? '€' : cur === 'GBp' || cur === 'GBX' ? 'peniques, GBp' : cur;
  return (
    <Modal title={editSwap ? 'Editar permuta' : editing ? 'Editar operación' : 'Nueva operación'} onClose={onClose}>
      <div className="form-block">
        {editing && !showNums && (
          <div className="inline-note">
            <Icon name="eye" size={14} /> Para editar, los campos muestran las cifras aunque tengas la privacidad activa.
          </div>
        )}
        {kinds.length > 1 && (
          <div className={`seg-group seg-full ${kinds.length === 4 ? 'seg-grid' : ''}`}>
            {kinds.map((k) => (
              <button key={k.key} className={kind === k.key ? 'seg seg-on' : 'seg'} aria-pressed={kind === k.key} onClick={() => setKind(k.key)}>
                {k.label}
              </button>
            ))}
          </div>
        )}
        <label>
          Fecha
          <input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
        </label>

        {kind === 'swap' && <SwapFields asset={asset} tx={tx} date={date} onClose={onClose} />}

        {isMarket && (kind === 'buy' || kind === 'sell') && (
          <>
            <label>
              Cantidad
              <NumberInput value={qty} onChange={setQty} autoFocus={!editing} placeholder={asset.type === 'crypto' ? '0,05' : '10'} />
              {kind === 'sell' && showNums && (
                <span className="field-hint">
                  Tienes {fmtQty(available)} en esa fecha.{' '}
                  {available > 0 && (
                    <button type="button" className="btn-text" onClick={() => setQty(numToInput(available))}>
                      Vender todo
                    </button>
                  )}
                </span>
              )}
            </label>
            <label>
              Precio por unidad ({curLabel})
              <NumberInput value={price} onChange={setPrice} />
              {!editing && marketPrice > 0 && (
                <span className="field-hint">Prerrellenado con el precio de hoy: cámbialo si fue otro día.</span>
              )}
            </label>
            <label>
              Comisión ({curLabel}, opcional)
              <NumberInput value={fee} onChange={setFee} placeholder="0" />
            </label>
          </>
        )}

        {kind === 'split' && (
          <>
            <div className="explain">
              <strong>¿Qué es un desdoblamiento?</strong> La empresa divide cada acción en varias más pequeñas:
              tienes más acciones, cada una vale menos y tu dinero no cambia. Por ejemplo, Nvidia hizo uno de 10 por 1
              en junio de 2024: quien tenía 2 acciones de 1.200 $ pasó a tener 20 de 120 $. También existe al revés
              (contrasplit): juntar varias acciones en una. No es una venta, así que no paga impuestos.
              <span className="explain-foot">
                Normalmente no tendrás que apuntarlo a mano: cuando Yahoo informa de uno en una acción que tienes, la app
                te avisa en el panel.
              </span>
            </div>
            <div className="split-row">
              <span>Cada</span>
              <NumberInput value={splitFrom} onChange={setSplitFrom} aria-label="Acciones antes" />
              <span>{nFrom === 1 ? 'acción pasa' : 'acciones pasan'} a ser</span>
              <NumberInput value={splitTo} onChange={setSplitTo} autoFocus={!editing} placeholder="10" aria-label="Acciones después" />
            </div>
            {splitOk && showNums && available > 0 && (
              <div className="op-total">
                Tenías <strong>{fmtQty(available)}</strong>
                {avgBefore != null && <> a {fmtPrice(avgBefore, cur)} de precio medio</>}. Pasarás a tener{' '}
                <strong>{fmtQty(available * sf)}</strong>
                {avgBefore != null && <> a {fmtPrice(avgBefore / sf, cur)}</>}. Lo que pagaste en total no cambia.
              </div>
            )}
          </>
        )}

        {isRe && (kind === 'sell' || kind === 'buy') && (
          <>
            <label>
              {kind === 'sell' ? 'Precio de venta (€)' : 'Precio de compra (€)'}
              <NumberInput value={price} onChange={setPrice} autoFocus={!editing} placeholder="250.000" />
            </label>
            <label>
              {kind === 'sell' ? 'Gastos de la venta (€, opcional)' : 'Gastos de compra (€, opcional)'}
              <NumberInput value={fee} onChange={setFee} placeholder="0" />
            </label>
          </>
        )}

        {(kind === 'income' || kind === 'cost' || isCash) && (
          <label>
            {kind === 'income'
              ? isRe
                ? 'Renta cobrada, bruta (€)'
                : `Dividendo bruto (${curLabel})`
              : kind === 'cost'
                ? 'Importe del gasto (€)'
                : `Importe (${curLabel})`}
            <NumberInput value={amount} onChange={setAmount} autoFocus={!editing} />
            {kind === 'cost' && (
              <span className="field-hint">Suma al coste del inmueble. En la renta, al venderlo solo descuentan las mejoras, no las reparaciones.</span>
            )}
          </label>
        )}
        {kind === 'income' && isRe && (
          <label>
            Retención (€, opcional)
            <NumberInput value={whEs} onChange={setWhEs} placeholder="0" />
            <span className="field-hint">Si tu inquilino es una empresa y te retiene parte. Cuenta para el informe de la renta.</span>
          </label>
        )}
        {kind === 'income' && !isRe && (
          <>
            <div className="field-pair">
              <label>
                Retenido fuera ({curLabel})
                <NumberInput value={whForeign} onChange={setWhForeign} placeholder="0" />
              </label>
              <label>
                Retenido en España ({curLabel})
                <NumberInput value={whEs} onChange={setWhEs} placeholder="0" />
              </label>
            </div>
            {oldWh.assumed && (
              <div className="inline-note wh-note">
                <Icon name="info" size={14} /> Aquí solo había una retención. La he puesto como{' '}
                {oldWh.es ? 'española, porque la empresa es española' : 'extranjera, porque la empresa no parece española'}:
                corrígela si no es así. Al guardar queda confirmada.
              </div>
            )}
            <span className="field-hint swap-hint">
              Fuera: lo que se queda el país de la empresa. En España: lo que retiene tu banco o bróker si es español. En la
              renta van en sitios distintos.
            </span>
            {nForeign > 0 && (
              <label>
                Límite del convenio
                <NumberInput value={treaty} onChange={setTreaty} suffix="%" />
                <span className="field-hint">
                  En general el 15%, también con Estados Unidos. Es lo máximo que podrás deducir de lo retenido fuera.
                </span>
              </label>
            )}
          </>
        )}

        {usesCash && (
          <label>
            Ingresar el dinero en
            <select value={cashTo} onChange={(e) => setCashTo(e.target.value)}>
              <option value="">No ingresar (ya lo apunto yo)</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency || 'EUR'})
                </option>
              ))}
            </select>
            {!accounts.length && (
              <span className="field-hint">
                Crea una cuenta de cash para que el dinero que cobras siga contando en tu patrimonio.
              </span>
            )}
          </label>
        )}

        {net != null && showNums && (
          <div className="op-total">
            {!isCash && kind === 'buy' && <>Pagas </>}
            {!isCash && kind === 'sell' && <>Cobras </>}
            {kind === 'income' && <>Cobras neto </>}
            {kind === 'cost' && <>Sumas al coste </>}
            {isCash && kind === 'buy' && <>Ingresas </>}
            {isCash && kind === 'sell' && <>Retiras </>}
            <strong>{fmtPrice(net, cur)}</strong>
            {cur !== 'EUR' && fxDay > 0 && <> (≈ {fmtEur(net * fxDay)} al cambio de ese día)</>}
            {isMarket && kind !== 'income' && nQty > 0 && <> · {fmtQty(nQty)} unidades</>}. Si no cuadra con la operación
            real, revisa los datos.
          </div>
        )}
        {kind !== 'swap' && (
          <>
            {err && <div className="form-err" role="alert">{err}</div>}
            <button className="btn btn-primary" onClick={save}>
              {editing ? 'Guardar cambios' : 'Guardar'}
            </button>
          </>
        )}
        {editing && (
          <button
            className="btn btn-danger"
            onClick={() => {
              onClose();
              onDelete(tx);
            }}
          >
            <Icon name="trash" size={17} /> {editSwap ? 'Borrar permuta (en las dos fichas)' : 'Borrar operación'}
          </button>
        )}
      </div>
    </Modal>
  );
}

function ValuationModal({ asset, onClose }) {
  const { mutate, notify } = useBoveda();
  const [date, setDate] = useState(todayStr());
  const [value, setValue] = useState('');
  const [err, setErr] = useState('');
  function save() {
    const v = parseNum(value, { money: true });
    if (!(v > 0)) return setErr('Valor no válido.');
    if (!date || date > todayStr()) return setErr('Fecha no válida.');
    mutate((d) => {
      d.valuations.push({ id: crypto.randomUUID(), assetId: asset.id, date, value: v });
      d.valuations.sort((a, b) => (a.date < b.date ? -1 : 1));
      return d;
    });
    notify('Valoración guardada', { kind: 'ok' });
    onClose();
  }
  return (
    <Modal title="Nueva valoración" onClose={onClose}>
      <div className="form-block">
        <label>
          Fecha
          <input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label>
          Valor estimado (€)
          <NumberInput value={value} onChange={setValue} autoFocus placeholder="250.000" />
          <span className="field-hint">Una tasación o lo que piden por pisos parecidos en tu zona.</span>
        </label>
        {err && <div className="form-err" role="alert">{err}</div>}
        <button className="btn btn-primary" onClick={save}>
          Guardar
        </button>
      </div>
    </Modal>
  );
}

function Stat({ label, children, cls = '', sub }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${cls}`}>{children}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

const OPS_SHOWN = 8;

// Detalle de una operación: si no cabe, se parte entre datos y no por la mitad de uno. El
// punto que los separa lo pone el CSS, que lo quita al principio de cada línea.
function Meta({ parts }) {
  const list = parts.filter(Boolean);
  return (
    <span className="op-meta op-parts">
      {list.map((p, i) => (
        <span key={i} className="op-seg">
          {p}
        </span>
      ))}
    </span>
  );
}

const KIND_MARK = { C: 'compra', V: 'venta', P: 'permuta', D: 'desdoblamiento' };

// Gráfica de la ficha: velas semanales para lo que cotiza y una línea para cuentas e
// inmuebles. Con solo porcentajes, enseña cuánto ha variado desde el principio del periodo.
function AssetChart({ asset, height }) {
  const { data, privacy } = useBoveda();
  const [range, setRange] = useState('1y');
  const [day, setDay] = useState(null);
  const isMarket = asset.type === 'crypto' || asset.type === 'stock';
  const isCash = asset.type === 'cash';
  const percent = privacy === 'percent' && !isCash; // de una cuenta no hay rentabilidad que dar
  const show = privacy === 'normal';

  const pairs = useMemo(() => assetDailyEurPairs(data, asset.id), [data, asset.id]);
  const { candles, area, points } = useMemo(() => {
    const cut = rangeCutoff(range);
    const inRange = (x) => !cut || x.time >= cut;
    let bars = isMarket ? weeklyFromPairs(pairs).filter(inRange) : [];
    let line = isMarket ? null : pairs.map(([time, value]) => ({ time, value })).filter(inRange);
    // Lo de antes de tener nada no dice nada.
    if (line) line = line.slice(Math.max(0, line.findIndex((p) => p.value !== 0)));
    const base = isMarket ? bars[0]?.open : line[0]?.value;
    const rel = (v) => (base ? (v / base - 1) * 100 : 0);
    const points = isMarket ? bars.map((c) => ({ time: c.time, value: c.close, pct: rel(c.close) })) : line.map((p) => ({ ...p, pct: rel(p.value) }));
    if (percent) {
      bars = bars.map((c) => ({ time: c.time, open: rel(c.open), high: rel(c.high), low: rel(c.low), close: rel(c.close) }));
      line = line && line.map((p) => ({ time: p.time, value: rel(p.value) }));
    }
    return { candles: bars, area: line, points };
  }, [pairs, range, isMarket, percent]);

  // Solo se explican las letras que se ven en este periodo.
  const markers = useMemo(() => {
    const first = candles[0]?.time;
    return show && first ? txMarkers(data, asset.id).filter((m) => m.time >= first) : [];
  }, [data, asset.id, candles, show]);
  const letters = Object.keys(KIND_MARK).filter((k) => markers.some((m) => m.text === k));

  const at = (day && points.find((p) => p.time === day)) || points[points.length - 1];
  const when = day ? `${isMarket ? 'Semana del ' : ''}${fmtDate(day)}` : null;
  const title = isCash ? 'Evolución del saldo' : percent ? `Variación del ${isMarket ? 'precio' : 'valor'}` : isMarket ? 'Precio en € · velas semanales' : 'Evolución del valor';
  const items = [];
  if (at && !percent) items.push({ label: when || (isMarket ? 'Precio' : isCash ? 'Saldo' : 'Valor'), main: isMarket ? fmtPrice(at.value) : money(at.value, privacy) });
  if (at && !isCash && privacy !== 'hidden') {
    items.push({
      label: day ? (percent ? when : 'Hasta ahí') : `Variación ${RANGES.find((r) => r.key === range).text}`,
      main: fmtPct(at.pct),
      cls: Math.abs(at.pct) < 0.005 ? '' : at.pct > 0 ? 'up' : 'down',
    });
  }

  return (
    <section className="card detail-chart">
      <h2 className="card-title">{title}</h2>
      {items.length > 0 && (
        <div className={`readout ${day ? 'readout-day' : ''}`}>
          {items.map((x) => (
            <div key={x.label} className="ro-item">
              <div className="ro-label">{x.label}</div>
              <div className={`ro-value ${x.cls || ''}`}>{x.main}</div>
            </div>
          ))}
        </div>
      )}
      <CandleChart
        candles={candles}
        area={area}
        color={SEGMENTS.find((s) => s.key === asset.type)?.color}
        percent={percent}
        markers={markers}
        privacy={privacy}
        height={height}
        onScrub={setDay}
        scrubLabel={`${title}. Usa las flechas para recorrer la gráfica`}
        scrubText={items.map((x) => `${x.label}: ${x.main === HIDDEN ? 'oculto' : x.main}`).join('. ')}
      />
      <div className="chart-foot">
        {letters.length > 0 && <div className="chart-legend">{letters.map((k) => `${k} = ${KIND_MARK[k]}`).join(' · ')}</div>}
        <RangePicker value={range} onChange={setRange} />
      </div>
    </section>
  );
}

// Lo que ha entrado y salido de una cuenta en lo que va de mes, en su divisa.
function CashMonth({ txs, cur, privacy }) {
  const today = todayStr();
  const month = new Intl.DateTimeFormat('es-ES', { month: 'long', timeZone: 'UTC' }).format(new Date(`${today}T00:00:00Z`));
  const sum = (kind) => txs.filter((t) => t.kind === kind && t.date.startsWith(today.slice(0, 7))).reduce((s, t) => s + t.qty, 0);
  const val = (v) => (privacy === 'normal' ? fmtPrice(v, cur) : HIDDEN);
  return (
    <>
      <Stat label={`Entradas de ${month}`}>{val(sum('buy'))}</Stat>
      <Stat label={`Salidas de ${month}`}>{val(sum('sell'))}</Stat>
    </>
  );
}

export default function AssetDetail({ assetId, onBack }) {
  const { data, positions, privacy, mutate, notify, forgetPrices } = useBoveda();
  const [modal, setModal] = useState(null); // {type:'tx', tx?} | {type:'val'}
  const [allOps, setAllOps] = useState(false);
  const wide = useMedia('(min-width: 1000px)');

  const pos = positions.find((p) => p.asset.id === assetId);
  const asset = pos?.asset;

  // Deudas ligadas a este inmueble → equity = valor − capital pendiente.
  const linkedDebt = useMemo(() => {
    const linked = (data?.debts || []).filter((dd) => dd.linkedAssetId === assetId);
    if (!linked.length) return null;
    const ctx = { euribor: euriborMap(data.euriborCache) };
    return linked.reduce((s, dd) => s + loanState(dd, data.debtEvents, null, ctx).balance, 0);
  }, [data, assetId]);

  if (!asset) return null;
  const seg = SEGMENTS.find((s) => s.key === asset.type);
  const txs = sortTxs(data.transactions.filter((t) => t.assetId === assetId)).reverse();
  const vals = data.valuations.filter((v) => v.assetId === assetId).sort((a, b) => (a.date < b.date ? 1 : -1));
  const isRe = asset.type === 'realestate';
  const isCash = asset.type === 'cash';
  const isMarket = !isRe && !isCash;
  const show = privacy === 'normal';
  const labels = KIND_LABEL[asset.type];

  function delTx(t) {
    const plan = planDeleteTx(data, t.id);
    if (plan.error) return notify(errorText(plan, show), { kind: 'error', ms: 7000 });
    const removed = plan.removed;
    mutate((d) => {
      d.transactions = d.transactions.filter((x) => !removed.some((r) => r.id === x.id));
      return d;
    });
    notify(swapLegs(data.transactions, t) ? 'Permuta borrada en las dos fichas' : 'Operación borrada', {
      undo: () => mutate((d) => plan.undo(d)),
    });
  }
  function delValuation(v) {
    const at = data.valuations.findIndex((x) => x.id === v.id);
    mutate((d) => {
      d.valuations = d.valuations.filter((x) => x.id !== v.id);
      return d;
    });
    notify('Valoración borrada', {
      undo: () =>
        mutate((d) => {
          // En su sitio: si hay dos del mismo día vale la última.
          if (!d.valuations.some((x) => x.id === v.id)) d.valuations.splice(at, 0, v);
          return d;
        }),
    });
  }
  function delAsset() {
    const plan = planDeleteAsset(data, assetId);
    if (!plan) return;
    let msg = `¿Eliminar ${asset.name} con todas sus operaciones?`;
    if (plan.keptSwaps.length) {
      const names = [...new Set(plan.keptSwaps.map((k) => symOf(k.asset)))].join(', ');
      msg += `\n\nHay permutas con ${names}: allí se quedan como compras o ventas normales, por el mismo valor. Las ventas de ${symOf(asset)} dejarán de salir en el informe para la renta.`;
    }
    if (!window.confirm(msg)) return;
    mutate((d) => plan.apply(d));
    forgetPrices(assetId);
    notify(`Eliminado: ${asset.name}`, { undo: () => mutate((d) => plan.undo(d)) });
    onBack();
  }

  // Qué se enseña de cada operación: título, importe a la derecha y detalle debajo.
  function opView(t) {
    const cur = pos.cur;
    const p = (v) => fmtPrice(v, cur);
    const legs = swapLegs(data.transactions, t);
    // El importe de la derecha ya la lleva: sumada al comprar, restada al vender.
    const sold = t.kind === 'sell';
    const fee =
      t.fee > 0
        ? isRe
          ? `gastos de ${p(t.fee)} ${sold ? 'descontados' : 'incluidos'}`
          : `comisión de ${p(t.fee)} ${sold ? 'descontada' : 'incluida'}`
        : null;
    const v = { title: labels[t.kind] || t.kind, icon: KIND_ICON[t.kind] || 'info', amount: null, detail: [] };
    if (legs) {
      const other = legs.sell.id === t.id ? legs.buy : legs.sell;
      const sym = symOf(data.assets.find((a) => a.id === other.assetId));
      v.icon = 'swap';
      v.title = t.kind === 'sell' ? `Permuta a ${sym}` : `Permuta desde ${sym}`;
      v.amount = p(t.kind === 'sell' ? t.qty * t.price - (t.fee || 0) : t.qty * t.price);
      v.detail =
        t.kind === 'sell'
          ? [`${fmtQty(t.qty)} ${symOf(asset)} por ${fmtQty(other.qty)} ${sym}`, fee]
          : [`${fmtQty(t.qty)} ${symOf(asset)} por ${fmtQty(other.qty)} ${sym}`];
    } else if (t.kind === 'income') {
      const g = incomeGross(t);
      const wh = withholdingSplit(t, asset);
      v.amount = `+${p(g - wh.es - wh.foreign)}`;
      if (wh.es || wh.foreign) {
        v.detail = [`bruto ${p(g)}`, wh.foreign ? `fuera ${p(wh.foreign)}` : null, wh.es ? `${isRe ? 'retención' : 'España'} ${p(wh.es)}` : null];
        v.review = wh.assumed;
      }
    } else if (t.kind === 'cost') v.amount = p(t.qty * t.price);
    else if (t.kind === 'split') v.amount = `${fmtQty(t.splitFrom)} → ${fmtQty(t.splitTo)}`;
    else if (isCash) v.amount = `${t.kind === 'sell' ? '−' : '+'}${p(t.qty)}`;
    else {
      v.amount = p(t.kind === 'sell' ? t.qty * t.price - (t.fee || 0) : t.qty * t.price + (t.fee || 0));
      v.detail = isRe ? [fee] : [`${fmtQty(t.qty)} × ${p(t.price)}`, fee];
    }
    if (!show) {
      v.amount = '•••';
      v.detail = [];
    }
    return v;
  }
  function txLink(t) {
    if (t.linkedTo) {
      const src = data.transactions.find((x) => x.id === t.linkedTo);
      const sa = src && data.assets.find((a) => a.id === src.assetId);
      if (sa) return `De ${src.kind === 'income' ? 'un cobro de' : 'la venta de'} ${sa.symbol || sa.name}`;
    }
    if (t.cashTo) {
      const ca = data.assets.find((a) => a.id === t.cashTo);
      if (ca) return `Ingresado en ${ca.name}`;
    }
    return null;
  }

  const stats = pos.stats;
  const stale = isRe && pos.lastValuation && daysBetween(pos.lastValuation.date, todayStr()) >= 180;

  return (
    <div className="detail">
      <PageHead
        title={isMarket ? asset.symbol || asset.name : asset.name}
        sub={[isMarket && asset.name, seg?.label, pos.cur !== 'EUR' && `${isCash ? 'en' : 'opera en'} ${pos.cur}`].filter(Boolean).join(' · ')}
        onBack={onBack}
        avatar={<AssetAvatar asset={asset} color={seg?.color} size={40} />}
      />
      <div className="detail-cols">
        <section className="card detail-stats">
          <div className="stat-hero">
            <div className="stat-label">{pos.closed ? 'Posición cerrada' : isCash ? 'Saldo' : linkedDebt != null ? 'Valor de mercado' : 'Valor actual'}</div>
            <div className="stat-hero-value">{!pos.closed ? money(pos.valueEur, privacy) : privacy === 'percent' && stats ? fmtPct(stats.simplePct) : moneySigned(pos.totalGainEur, privacy)}</div>
            {!isCash && !pos.closed && pos.pnl != null && privacy !== 'hidden' && (
              <div className={`stat-hero-sub ${pos.pnl >= 0 ? 'up' : 'down'}`}>
                {fmtPct(pos.pnlPct)}
                {show && <> · {moneySigned(pos.pnl, privacy)}</>} sin vender
              </div>
            )}
            {pos.closed && <div className="stat-hero-sub muted">Resultado total de la posición, ya vendida</div>}
          </div>
          <div className="stats-grid">
            {isCash && <CashMonth txs={txs} cur={pos.cur} privacy={privacy} />}
            {linkedDebt != null && !pos.closed && (
              <>
                <Stat label="Deuda pendiente">
                  −{money(linkedDebt, privacy)}
                </Stat>
                <Stat label="Lo que es tuyo" cls="up" sub="Valor menos deuda">
                  {money((pos.valueEur ?? 0) - linkedDebt, privacy)}
                </Stat>
              </>
            )}
            {isMarket && !pos.closed && (
              <>
                <Stat label="Cantidad">{show ? fmtQty(pos.qty) : '•••'}</Stat>
                <Stat label="Precio medio">{show ? fmtPrice(pos.avgPrice, pos.cur) : '•••'}</Stat>
                <Stat
                  label="Precio actual"
                  sub={
                    pos.change24h != null ? (
                      <span className={pos.change24h >= 0 ? 'up' : 'down'}>{fmtPct(pos.change24h)} hoy</span>
                    ) : null
                  }
                >
                  {fmtPrice(pos.price, pos.priceCur)}
                </Stat>
                <Stat label="Te ha costado">{money(pos.costEur, privacy)}</Stat>
              </>
            )}
            {isRe && !pos.closed && (
              <Stat label="Coste total" sub="Compra, gastos y reformas">
                {money(pos.costEur, privacy)}
              </Stat>
            )}
          </div>
          <div className="stats-grid stats-gain">
            {!isCash && Math.abs(pos.realizedEur ?? 0) > 0.005 && (
              <Stat label="Ganado en ventas" cls={privacy === 'hidden' ? '' : pos.realizedEur >= 0 ? 'up' : 'down'} sub="De lo que ya vendiste">
                {show ? moneySigned(pos.realizedEur, privacy) : '•••'}
              </Stat>
            )}
            {!isCash && (pos.incomeEur ?? 0) > 0.005 && (
              <Stat label={isRe ? 'Rentas cobradas' : 'Dividendos cobrados'} cls="up" sub="Netos de retención">
                {show ? moneySigned(pos.incomeEur, privacy) : '•••'}
              </Stat>
            )}
            {!isCash && stats && privacy !== 'hidden' && (
              <Stat
                label={stats.irrPct != null ? 'Rentabilidad anual' : 'Rentabilidad'}
                cls={(stats.irrPct ?? stats.simplePct) >= 0 ? 'up' : 'down'}
                sub={stats.irrPct != null ? `${fmtPct(stats.simplePct)} en total` : stats.irrFailed ? 'En total: por año no se puede calcular' : 'En total: aún no ha pasado un año'}
              >
                {fmtPct(stats.irrPct ?? stats.simplePct)}
              </Stat>
            )}
          </div>
          {!isCash && stats?.irrPct != null && privacy !== 'hidden' && (
            <p className="chart-note">
              La rentabilidad anual (TIR) es lo que has ganado de media cada año, contando cuándo pusiste cada euro.
            </p>
          )}
          {!isCash && sequenceBroken(data, assetId) && (
            <div className="chart-gap-warn">
              <Icon name="alert" size={14} /> Hay una venta de más cantidad de la que tenías en esa fecha: revisa las operaciones
              de abajo (las cifras de esta posición no serán exactas hasta corregirla).
            </div>
          )}
          {pos.missingFx && (
            <div className="chart-gap-warn">
              <Icon name="alert" size={14} /> Falta el tipo de cambio de alguna operación: los euros son aproximados hasta
              que se actualicen los precios.
            </div>
          )}
        </section>

        <AssetChart asset={asset} height={wide ? 380 : 240} />

        <div className="detail-side">
          <div className="detail-actions">
            <button className="btn btn-primary" onClick={() => setModal({ type: 'tx' })}>
              <Icon name="plus" size={18} /> {isCash ? 'Ingreso o retirada' : 'Añadir operación'}
            </button>
            {isRe && !pos.closed && (
              <button className="btn" onClick={() => setModal({ type: 'val' })}>
                <Icon name="home" size={18} /> Nueva valoración
              </button>
            )}
          </div>

          {isRe && (
            <section className="card">
              <h2 className="card-title">Valoraciones</h2>
              {stale && (
                <div className="inline-note">
                  <Icon name="info" size={14} /> La última es de {fmtAgo(pos.lastValuation.date)}: conviene actualizarla.
                </div>
              )}
              {vals.map((v) => (
                <div key={v.id} className="val-row">
                  <span className="op-meta">{fmtDate(v.date)}</span>
                  <span className="op-amount">{money(v.value, privacy)}</span>
                  <button className="btn-icon sm danger" aria-label={`Borrar valoración del ${fmtDate(v.date)}`} onClick={() => delValuation(v)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              ))}
              {!vals.length && <div className="muted">Sin valoraciones: se usa el precio de compra.</div>}
            </section>
          )}

          <section className="card">
            <h2 className="card-title">Operaciones</h2>
            <ul className="ops">
              {(allOps ? txs : txs.slice(0, OPS_SHOWN)).map((t) => {
                const v = opView(t);
                const link = txLink(t);
                const body = (
                  <>
                    <span className={`op-icon op-${v.icon}`}>
                      <Icon name={v.icon} size={17} />
                    </span>
                    <span className="op-main">
                      <span className="op-top">
                        <span className="op-title">{v.title}</span>
                        <span className="op-amount">{v.amount}</span>
                      </span>
                      <Meta parts={[fmtDate(t.date), ...v.detail]} />
                      {link && <span className="op-meta">{link}</span>}
                      {v.review && <span className="op-review">Comprueba de qué país es la retención</span>}
                    </span>
                    <Icon name={t.linkedTo ? 'lock' : 'chevron'} size={15} className="op-end" />
                  </>
                );
                return (
                  <li key={t.id}>
                    {t.linkedTo ? (
                      <div className="op" title="Se cambia desde la operación de origen">
                        {body}
                      </div>
                    ) : (
                      <button className="op" aria-haspopup="dialog" title="Editar o borrar" onClick={() => setModal({ type: 'tx', tx: t })}>
                        {body}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {txs.length > OPS_SHOWN && (
              <button className="btn-text ops-more" onClick={() => setAllOps((x) => !x)}>
                {allOps ? 'Ver menos' : `Ver las ${txs.length} operaciones`}
              </button>
            )}
            {!txs.length && <div className="muted">Sin operaciones.</div>}
          </section>

          <button className="btn btn-danger btn-block" onClick={delAsset}>
            <Icon name="trash" size={18} /> Eliminar activo
          </button>
        </div>
      </div>

      {modal?.type === 'tx' && (
        <TxModal
          asset={asset}
          tx={modal.tx}
          marketPrice={pos.priceCur === pos.cur ? pos.price : null}
          onClose={() => setModal(null)}
          onDelete={delTx}
        />
      )}
      {modal?.type === 'val' && <ValuationModal asset={asset} onClose={() => setModal(null)} />}
    </div>
  );
}
