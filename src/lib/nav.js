// Navegación dentro de la app sobre el historial del navegador, para que el botón
// Atrás del móvil vuelva a la pantalla anterior en vez de cerrar la app.
//
// En el historial solo se guarda un número de orden y el de la sesión: la dirección
// no cambia y qué pantalla era (con su activo) vive solo en memoria. Al bloquear se
// olvida todo y el navegador se rebobina hasta la primera entrada.
//
// history: window.history (o uno de mentira en las pruebas).
// onChange(entry, info): enseñar entry.view. info.closedOverlay: se ha salido de un modal de la app.
// modalOpen / closeModal: modales que abren las pantallas por su cuenta (useModal).
// stepBack(): la pantalla tiene pasos dentro (importar) y ha retrocedido uno: true.
export const HOME = { name: 'dashboard' };

export function createNav({ history, onChange, modalOpen = () => false, closeModal = () => {}, stepBack = () => false, getScroll = () => 0, now = Date.now }) {
  let session = now();
  let stack = [{ view: HOME }];
  let pos = 0;
  let open = false;
  let leaving = 0; // cuándo se pidió el último salto propio, a la espera de su popstate

  const mark = () => ({ boveda: session, n: pos });
  const indexOf = (state) => (Number.isInteger(state?.n) ? state.n : 0);
  const busy = () => leaving && now() - leaving < 600;
  const jump = (k) => {
    leaving = now();
    history.go(k);
  };

  return {
    // Al cargar la página: si se recargó estando dentro, vuelta a la primera entrada.
    start() {
      const n = indexOf(history.state);
      if (n > 0) history.go(-n);
      else history.replaceState(mark(), '');
    },
    unlock() {
      open = true;
    },
    // Al bloquear no queda rastro de por dónde se andaba.
    lock() {
      const back = pos;
      open = false;
      leaving = 0;
      session = Math.max(session + 1, now());
      stack = [{ view: HOME }];
      pos = 0;
      if (back > 0) history.go(-back);
    },
    push(view, overlay = false) {
      if (busy()) return;
      stack[pos].scroll = getScroll();
      stack.length = pos + 1;
      stack.push({ view, overlay });
      pos++;
      history.pushState(mark(), '');
      onChange(stack[pos], {});
    },
    // Cambia la pantalla de debajo sin añadir pasos (p. ej. con un modal encima).
    replace(view) {
      for (const i of stack[pos].overlay ? [pos - 1, pos] : [pos]) stack[i] = { ...stack[i], view, scroll: 0 };
      onChange(stack[pos], {});
    },
    back() {
      if (pos > 0 && !busy()) jump(-1);
    },
    home() {
      if (pos > 0 && !busy()) jump(-pos);
    },
    get entry() {
      return stack[pos];
    },
    get depth() {
      return pos;
    },
    onPop(state) {
      const own = leaving > 0;
      leaving = 0;
      const n = indexOf(state);
      // Bloqueada, o entradas de una sesión anterior: no se enseña nada.
      if (!open || (n > 0 && state.boveda !== session)) {
        if (n > 0) history.go(-n);
        return;
      }
      if (n === pos) return;
      const from = stack[pos];
      if (n < pos && !own && !from.overlay && modalOpen()) {
        // Atrás con un modal abierto: se cierra el modal y la pantalla se queda.
        history.go(pos - n);
        closeModal();
        return;
      }
      if (n === pos - 1 && !own && !from.overlay && stepBack()) {
        history.go(1);
        return;
      }
      // Adelante hacia un modal que ya se cerró, o hacia algo que ya no existe.
      if (!stack[n] || (n > pos && stack[n].overlay)) {
        history.go(pos - n);
        return;
      }
      if (!from.overlay) from.scroll = getScroll();
      pos = n;
      onChange(stack[pos], { closedOverlay: !!from.overlay });
    },
  };
}
