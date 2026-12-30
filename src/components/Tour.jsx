import { useEffect, useRef, useState } from 'react';
import useModal from './useModal.js';
import Icon from './Icon.jsx';
import VaultDoor, { vaultAnimEnabled } from './VaultDoor.jsx';

// Tutorial de la primera vez que se entra en una bóveda. Se puede saltar en
// cualquier momento y volver a ver desde Ajustes.
const STEPS = [
  {
    art: 'vault',
    title: 'Esta es tu bóveda',
    text: (
      <>
        Aquí reúnes todo lo que tienes y lo que debes: criptomonedas, acciones y fondos, pisos, cuentas y préstamos. Se
        guarda cifrado en este dispositivo, sin cuentas ni servidores, así que nadie más puede verlo.
      </>
    ),
    tip: 'Te enseño lo básico en un minuto. Puedes saltarlo cuando quieras.',
  },
  {
    icon: 'plus',
    title: 'Añade lo que tienes',
    text: (
      <>
        Con el botón <strong>+</strong>, que tienes siempre a mano. En cripto y bolsa buscas por nombre (Bitcoin, Apple, un
        ETF…) y los precios se actualizan solos. Un piso se apunta con lo que pagaste y el dinero del banco va como
        cuenta. Los préstamos se restan de tu patrimonio mes a mes.
      </>
    ),
    tip: 'En la ficha de cada préstamo puedes ver cuánto ahorras si amortizas antes.',
    where: 'Botón +, abajo en el móvil y arriba en el ordenador',
  },
  {
    icon: 'coins',
    title: 'Apunta tus operaciones',
    text: (
      <>
        Entra en un activo y pulsa <strong>Añadir operación</strong>: compras, ventas, permutas (cambiar una cripto por
        otra), dividendos o alquileres. Con eso la app calcula tu precio medio y lo que ganas.
      </>
    ),
    tip: '¿Tienes ya un historial? Descarga el CSV de tu bróker o de tu plataforma de cripto e impórtalo entero.',
    where: 'Ajustes → Importar operaciones',
  },
  {
    icon: 'chart',
    title: 'Cómo leer el panel',
    text: (
      <>
        Arriba está tu <strong>patrimonio neto</strong>: lo que tienes menos lo que debes. La{' '}
        <strong>rentabilidad anual</strong> es lo que has ganado de media cada año, contando cuándo metiste cada
        euro. En la gráfica, <strong>ganado</strong> y <strong>aportado</strong> van aparte: meter dinero no es ganarlo.
      </>
    ),
    tip: 'Pasa el dedo por la gráfica para ver cualquier día. También puedes verla en velas y con la línea del dinero que has puesto.',
  },
  {
    icon: 'compass',
    title: 'Mira hacia delante',
    text: (
      <>
        En <strong>Plan</strong> ves dónde poner el próximo dinero para acercarte al reparto que tú elijas, cuánto podrías
        tener dentro de unos años y qué cobros y cuotas vienen en los próximos 12 meses.
      </>
    ),
    tip: 'Son cuentas con los supuestos que tú pongas, no una previsión.',
    where: 'Plan, en la barra de secciones',
  },
  {
    icon: 'report',
    title: 'La renta, más fácil',
    text: (
      <>
        En <strong>Renta</strong> tienes, año a año, lo que ganaste o perdiste al vender, calculado como lo
        hace Hacienda, y los dividendos con su retención. Se puede exportar para tenerlo a mano al hacer la declaración.
      </>
    ),
    tip: 'Es una ayuda para no hacer cuentas a mano: revisa las cifras antes de presentarla.',
    where: 'Renta, en la barra de secciones',
  },
  {
    icon: 'eye',
    title: 'Privacidad y copias',
    text: (
      <>
        El botón del <strong>ojo</strong> oculta las cifras o deja solo porcentajes, por si alguien mira la pantalla. En
        Ajustes puedes activar la huella y el bloqueo automático.
      </>
    ),
    tip: 'Lo más importante: la contraseña no se puede recuperar. Haz una copia de seguridad de vez en cuando; la app te lo recuerda cada mes.',
    where: 'Ojo y candado arriba; huella en Ajustes',
  },
];

// Destello de cuatro puntas que parpadea alrededor del símbolo.
function Sparkle({ className }) {
  return (
    <svg className={`tour-spark ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 0C12.9 7.2 16.8 11.1 24 12 16.8 12.9 12.9 16.8 12 24 11.1 16.8 7.2 12.9 0 12 7.2 11.1 11.1 7.2 12 0Z" />
    </svg>
  );
}

// La puerta del primer paso: aparece cerrada, gira el dial y se abre.
function OpeningDoor() {
  const door = useRef(null);
  const [anim] = useState(vaultAnimEnabled);
  useEffect(() => {
    if (!anim) return;
    let alive = true;
    const t = setTimeout(async () => {
      if (!alive) return;
      door.current?.spin();
      await new Promise((r) => setTimeout(r, 700));
      if (alive) door.current?.open();
    }, 650);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [anim]);
  return <VaultDoor ref={door} size={96} initial={anim ? 'closed' : 'open'} />;
}

export default function Tour({ onDone, onAddFirst }) {
  const [i, setI] = useState(0);
  // Hacia dónde fue el último cambio de paso: el contenido entra desde ese lado.
  const [dir, setDir] = useState(1);
  const touch = useRef(null);
  const box = useModal(onDone);
  const step = STEPS[i];
  const last = i === STEPS.length - 1;
  const jump = (k) => {
    if (k === i || k < 0 || k >= STEPS.length) return;
    setDir(k > i ? 1 : -1);
    setI(k);
  };
  const go = (k) => jump(i + k);

  // Deslizar el dedo pasa de paso, como en cualquier carrusel del móvil.
  const onTouchStart = (e) => {
    const t = e.touches[0];
    touch.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e) => {
    const s = touch.current;
    touch.current = null;
    if (!s) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(t.clientY - s.y) * 1.5) go(dx < 0 ? 1 : -1);
  };

  return (
    <div className="modal-back tour-back">
      <div
        ref={box}
        tabIndex={-1}
        className="modal tour"
        role="dialog"
        aria-modal="true"
        aria-label="Cómo funciona Bóveda"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <div className="tour-top">
          <span className="tour-count">
            {i + 1} de {STEPS.length}
          </span>
          {!last && (
            <button className="btn-text muted-btn" onClick={onDone}>
              Saltar tutorial
            </button>
          )}
        </div>
        <div className={`tour-step ${dir > 0 ? 'from-right' : 'from-left'}`} key={i} aria-live="polite">
          <div className={`tour-art ${last ? 'is-last' : ''}`}>
            <span className="tour-glow" />
            <span className="tour-halo" />
            {step.art === 'vault' ? (
              <span className="tour-pop">
                <OpeningDoor />
              </span>
            ) : (
              <span className="tour-icon tour-pop">
                <Icon name={step.icon} size={32} />
              </span>
            )}
            <Sparkle className="s1" />
            <Sparkle className="s2" />
            <Sparkle className="s3" />
            {last && <Sparkle className="s4" />}
          </div>
          <h2>{step.title}</h2>
          <p className="tour-text">{step.text}</p>
          {step.tip && <p className="tour-tip">{step.tip}</p>}
          {step.where && (
            <span className="tour-where">
              <Icon name="info" size={13} /> {step.where}
            </span>
          )}
        </div>
        <div className="tour-dots" aria-hidden="true">
          {STEPS.map((_, k) => (
            <button key={k} tabIndex={-1} className={k === i ? 'on' : k < i ? 'done' : ''} onClick={() => jump(k)} />
          ))}
        </div>
        <div className="tour-nav">
          {i > 0 ? (
            <button className="btn" onClick={() => go(-1)}>
              Atrás
            </button>
          ) : (
            <span />
          )}
          {last ? (
            <button className="btn btn-primary tour-next tour-finish" autoFocus onClick={onAddFirst || onDone}>
              {onAddFirst ? 'Añadir lo primero' : 'Empezar'}
            </button>
          ) : (
            <button className="btn btn-primary tour-next" autoFocus onClick={() => go(1)}>
              Siguiente <Icon name="chevron" size={17} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
