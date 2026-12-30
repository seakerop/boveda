import { useEffect, useRef, useState } from 'react';

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

// Comportamiento común de los modales: Escape cierra, el tabulador da vueltas dentro, el
// fondo no se desplaza y, al cerrarse, el foco vuelve a donde estaba. Devuelve la ref que
// va en la caja del modal, que necesita tabIndex={-1}.
export default function useModal(onClose) {
  const box = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Se mira al pintar: en el efecto, un campo con autoFocus ya se habría llevado el foco.
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') closeRef.current?.();
      if (e.key !== 'Tab' || !box.current) return;
      const list = [...box.current.querySelectorAll(FOCUSABLE)].filter((x) => x.tabIndex >= 0 && !x.disabled && x.getClientRects().length);
      const now = document.activeElement;
      const out = !box.current.contains(now) || now === box.current;
      const last = list[list.length - 1];
      let to = null;
      if (e.shiftKey && (out || now === list[0])) to = last;
      else if (!e.shiftKey && (out || now === last)) to = list[0];
      if (!to) return;
      e.preventDefault();
      to.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      const back = opener && opener !== document.body && opener.isConnected ? opener : document.querySelector('main');
      back?.focus({ preventScroll: true });
    };
  }, [opener]);

  // Al abrir, o si desaparece lo que lo tenía (se ha pasado a otro paso), el foco se
  // queda en el modal y no en la pantalla de detrás.
  useEffect(() => {
    const now = document.activeElement;
    if (now === document.body || now === opener) box.current?.focus({ preventScroll: true });
  });

  return box;
}
