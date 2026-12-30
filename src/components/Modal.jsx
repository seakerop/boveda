import { useRef } from 'react';
import useModal from './useModal.js';
import Icon from './Icon.jsx';

// Ventana sobre la pantalla: fondo, cabecera y cierre. onBack: flecha para volver un paso.
export default function Modal({ title, label = title, onClose, onBack, backLabel = 'Volver', children }) {
  const box = useModal(onClose);
  const pressed = useRef(false); // el toque empezó en el fondo
  const touched = useRef(false);

  // Tocar el fondo cierra, salvo que haya algo escrito que se perdería.
  const written = () => touched.current && [...box.current.querySelectorAll('input, select')].some((x) => x.value);
  return (
    <div
      className="modal-back"
      onPointerDown={(e) => (pressed.current = e.target === e.currentTarget)}
      onPointerUp={(e) => e.target !== e.currentTarget && (pressed.current = false)}
      onClick={(e) => e.target === e.currentTarget && pressed.current && !written() && onClose()}
    >
      <div
        ref={box}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        onInput={() => (touched.current = true)}
        // «Vender todo» y parecidos también rellenan campos.
        onClick={(e) => e.target.closest('.field-hint button') && (touched.current = true)}
      >
        <div className="modal-head">
          {onBack && (
            <button type="button" className="btn-icon" aria-label={backLabel} onClick={onBack}>
              <Icon name="back" />
            </button>
          )}
          <h2>{title}</h2>
          <button type="button" className="btn-icon" aria-label="Cerrar" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
