// Resultado de buscar una cripto o un valor de bolsa: el nombre y, debajo, el mercado.
export default function SearchRow({ r, onPick }) {
  return (
    <button type="button" className="search-row" onClick={() => onPick(r)}>
      <span className="search-sym">{r.symbol}</span>
      <span className="search-what">
        <span className="search-name">{r.name}</span>
        {r.detail && <span className="search-detail">{r.detail}</span>}
      </span>
    </button>
  );
}
