import Icon from './Icon.jsx';

// Cabecera de todas las pantallas menos el panel. Las secciones de la barra no llevan
// flecha de volver; las que cuelgan de otra, sí.
export default function PageHead({ title, sub, onBack, avatar }) {
  return (
    <header className="page-head">
      {onBack && (
        <button className="btn-icon" aria-label="Volver" onClick={onBack}>
          <Icon name="back" />
        </button>
      )}
      {avatar}
      <div className="page-titles">
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
    </header>
  );
}
