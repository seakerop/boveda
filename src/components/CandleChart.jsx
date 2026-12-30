import { useEffect, useMemo, useRef } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  TickMarkType,
} from 'lightweight-charts';
import { axisFormatter, fmtPct } from '../lib/format.js';
import { fmtDate } from '../lib/dates.js';
import { LINE } from './ChartArea.jsx';

export const UP = '#34c77b';
export const DOWN = '#f06b6b';

// Si el valor apenas cambia, varias marcas del eje se redondean a la misma cifra: se
// escribe una vez.
const axisLabels = (fmt) => (prices) => {
  const text = prices.map(fmt);
  return text.map((t, i) => (text.indexOf(t) === i ? t : ''));
};

// Una línea plana se dibuja a media altura, con algo de escala alrededor.
function flatRoom(original) {
  const r = original();
  if (!r?.priceRange) return r;
  const { minValue, maxValue } = r.priceRange;
  const top = Math.max(Math.abs(maxValue), Math.abs(minValue));
  const room = top * 0.02 || 0.01;
  if (maxValue - minValue > top * 0.0005) return r;
  return { ...r, priceRange: { minValue: minValue - room, maxValue: maxValue + room } };
}

// Eje de fechas: el año, el mes o, en periodos cortos, el día con su mes. (De fábrica
// salía un número suelto al final: "sept · nov · 23".)
function tickLabel(time, type) {
  if (typeof time !== 'string') return null; // la librería usa su formato
  const [day, month, year] = fmtDate(time).split(' ');
  return type === TickMarkType.Year ? year : type === TickMarkType.Month ? month : `${day} ${month}`;
}

const NO_MARKERS = [];

// candles: velas [{time, open, high, low, close}]. area: [{time, value}]; si viene, se
// pinta en vez de las velas (color = el de la línea; percent = los valores son %).
// lineData (opcional): [{time, value}] como línea discontinua, el "dinero aportado". En
// los modos de privacidad no se pinta.
// onScrub(time | null): recorrer la gráfica con el dedo, el ratón o las flechas. No hay
// zoom ni arrastre: el dedo en vertical sigue moviendo la página.
export default function CandleChart({
  candles,
  markers = NO_MARKERS,
  lineData = null,
  privacy = 'normal',
  height = 280,
  area = null,
  color = '#4c8dea',
  percent = false,
  onScrub,
  scrubLabel,
  scrubText,
  emptyText = 'Aún no hay histórico que mostrar',
}) {
  const boxRef = useRef(null);
  const apiRef = useRef(null);
  const fittedFor = useRef(null);
  const at = useRef(null); // posición recorrida, o null

  const points = useMemo(
    () => area || candles.map((c) => ({ time: c.time, value: c.close })),
    [area, candles]
  );

  useEffect(() => {
    const chart = createChart(boxRef.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#8791a8',
        fontFamily: "'Inter Variable', system-ui, -apple-system, 'Segoe UI', sans-serif",
        fontSize: 11,
        // La atribución que pide la licencia va como enlace al pie del panel:
        // el logo flotante tapaba la esquina de la gráfica en el móvil.
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: 'rgba(255,255,255,0.045)' },
      },
      rightPriceScale: { borderVisible: false, entireTextOnly: true, scaleMargins: { top: 0.12, bottom: 0.08 } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true, lockVisibleTimeRangeOnResize: true, tickMarkFormatter: tickLabel },
      crosshair: {
        vertLine: { color: 'rgba(255,255,255,0.3)', labelVisible: false },
        horzLine: { visible: false, labelVisible: false },
      },
      handleScroll: false,
      handleScale: false,
      localization: { locale: 'es-ES' },
    });
    const areaS = chart.addSeries(AreaSeries, {
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerBorderColor: '#0d131e',
      crosshairMarkerBorderWidth: 2,
      crosshairMarkerRadius: 5,
      autoscaleInfoProvider: flatRoom,
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: UP,
      downColor: DOWN,
      borderVisible: false,
      wickUpColor: UP,
      wickDownColor: DOWN,
      priceLineVisible: false,
      lastValueVisible: false, // el valor se lee encima de la gráfica
      autoscaleInfoProvider: flatRoom,
    });
    const line = chart.addSeries(LineSeries, {
      color: LINE,
      lineWidth: 2,
      lineStyle: LineStyle.Dashed,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    });
    const markersApi = createSeriesMarkers(series, []);
    apiRef.current = { chart, series, areaS, line, markersApi };
    return () => {
      chart.remove();
      apiRef.current = null;
    };
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const shown = points.length > 0;
    const bars = area ? [] : candles;
    const fmt = percent ? (v) => fmtPct(v, true) : axisFormatter;
    api.chart.applyOptions({
      localization: { priceFormatter: fmt, tickmarksPriceFormatter: axisLabels(fmt) },
    });
    api.areaS.applyOptions({ lineColor: color, topColor: `${color}42`, bottomColor: `${color}00`, crosshairMarkerBackgroundColor: color });
    api.areaS.setData(area || []);
    api.series.setData(bars);
    api.line.setData(privacy === 'normal' && lineData && shown ? lineData.filter((p) => p.time >= points[0].time) : []);
    // Marcas fuera del rango visible: la librería las pegaría al borde izquierdo.
    const first = bars[0]?.time;
    api.markersApi.setMarkers(bars.length ? markers.filter((m) => m.time >= first) : []);
    api.chart.priceScale('right').applyOptions({
      visible: privacy === 'normal' || (privacy === 'percent' && percent),
    });
    // Re-encuadrar solo cuando cambian los datos (otro rango, otra pestaña…), no
    // en cada repintado.
    if (fittedFor.current !== points) {
      fittedFor.current = points;
      api.chart.timeScale().fitContent();
    }
  }, [candles, area, points, color, percent, markers, lineData, privacy]);

  // ---------- recorrer la gráfica ----------
  const scrubRef = useRef(onScrub);
  scrubRef.current = onScrub;

  const moveTo = (i) => {
    const api = apiRef.current;
    if (!api || !points.length) return;
    if (i == null) {
      if (at.current == null) return;
      at.current = null;
      api.chart.clearCrosshairPosition();
      scrubRef.current?.(null);
      return;
    }
    const k = Math.max(0, Math.min(points.length - 1, i));
    if (k === at.current) return;
    at.current = k;
    api.chart.setCrosshairPosition(points[k].value, points[k].time, area ? api.areaS : api.series);
    scrubRef.current?.(points[k].time);
  };
  const moveToX = (e) => {
    const api = apiRef.current;
    if (!api || !points.length) return;
    const l = api.chart.timeScale().coordinateToLogical(e.clientX - boxRef.current.getBoundingClientRect().left);
    if (l != null) moveTo(Math.round(l));
  };
  const clear = useRef(null);
  clear.current = () => moveTo(null);

  // Con otros datos la posición deja de tener sentido; y tocar fuera la quita.
  useEffect(() => () => clear.current?.(), [points]);
  useEffect(() => {
    const off = (e) => !boxRef.current?.parentNode.contains(e.target) && clear.current();
    document.addEventListener('pointerdown', off);
    return () => document.removeEventListener('pointerdown', off);
  }, []);

  const onKeyDown = (e) => {
    const n = points.length;
    const cur = at.current ?? n - 1;
    const big = Math.max(1, Math.round(n / 12));
    const to = {
      ArrowLeft: cur - 1, ArrowDown: cur - 1, ArrowRight: cur + 1, ArrowUp: cur + 1,
      PageDown: cur - big, PageUp: cur + big, Home: 0, End: n - 1,
    }[e.key];
    if (to != null) {
      e.preventDefault();
      moveTo(to);
    } else if (e.key === 'Escape') moveTo(null);
  };

  return (
    <div className="chart-wrap" style={{ height }}>
      <div ref={boxRef} style={{ position: 'absolute', inset: 0 }} aria-hidden="true" />
      {points.length > 0 && (
        <div
          className="chart-scrub"
          role="slider"
          tabIndex={0}
          aria-label={scrubLabel}
          aria-valuemin={0}
          aria-valuemax={points.length - 1}
          aria-valuenow={at.current ?? points.length - 1}
          aria-valuetext={scrubText}
          onPointerDown={moveToX}
          onPointerMove={(e) => (e.pointerType === 'mouse' || e.buttons) && moveToX(e)}
          onPointerLeave={(e) => e.pointerType === 'mouse' && moveTo(null)}
          onPointerCancel={() => moveTo(null)}
          onBlur={() => moveTo(null)}
          onKeyDown={onKeyDown}
        />
      )}
      {!points.length && <div className="chart-empty">{emptyText}</div>}
    </div>
  );
}
