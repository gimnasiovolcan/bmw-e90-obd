// Sondeo en turnos de los PIDs seleccionados y sus tarjetas.
import { estimateConsumption, FUELS, PID_MAP, PIDS } from '../obd/pids.js';
import { $, h } from './dom.js';
import { emit, on, saveSettings, settings, state } from './state.js';

const WINDOW_MS = 60000;
const history = new Map();
const tiles = new Map();
let running = false;

const selected = () => settings.selection.filter((p) => PID_MAP.has(p) && state.supported.has(p));

// Se sondea en «En vivo»; en «Registro» solo si se está grabando.
const shouldPoll = () => state.status === 'on' && !state.probing && !state.faultsBusy && !document.hidden
  && (state.screen === 'live' || (state.screen === 'log' && state.recording));

const format = (value, decimals) => (value === null || value === undefined ? '—'
  : value.toLocaleString('es-ES', { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false }));

function renderPicker() {
  const available = PIDS.filter((p) => state.supported.has(p.pid));
  $('#pid-picker').replaceChildren(...available.map((p) => {
    const box = h('input', { type: 'checkbox', value: p.pid });
    box.checked = settings.selection.includes(p.pid);
    box.addEventListener('change', () => {
      const set = new Set(settings.selection);
      if (box.checked) set.add(p.pid); else set.delete(p.pid);
      settings.selection = [...set];
      saveSettings();
      renderTiles();
    });
    return h('label', { class: 'check' }, box, h('span', {}, p.name));
  }));
}

function renderTiles() {
  tiles.clear();
  const list = selected();
  $('#tiles').replaceChildren(...list.map((pid) => {
    const p = PID_MAP.get(pid);
    const value = h('span', { class: 'value' }, '—');
    const bar = h('span', { class: 'bar-fill' });
    const canvas = h('canvas', { class: 'spark', 'aria-hidden': 'true' });
    tiles.set(pid, { value, bar, canvas, def: p });
    return h('article', { class: 'tile', 'data-pid': pid },
      h('h3', {}, p.name),
      h('p', { class: 'reading' }, value, h('span', { class: 'unit' }, p.unit)),
      h('div', { class: 'bar' }, bar),
      canvas);
  }));
  $('#live-empty').hidden = state.status !== 'on' || list.length > 0;
  $('#consumption').hidden = state.status !== 'on' || !(state.supported.has(0x10) && state.supported.has(0x0d));
}

function draw({ canvas, def }, points, now) {
  const ratio = window.devicePixelRatio || 1;
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  if (!width || !height) return;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  if (points.length < 2) return;
  const values = points.map((p) => p.v);
  let low = Math.min(...values);
  let high = Math.max(...values);
  const minSpan = (def.max - def.min) * 0.05; // evita amplificar el ruido
  if (high - low < minSpan) {
    const mid = (high + low) / 2;
    low = mid - minSpan / 2;
    high = mid + minSpan / 2;
  }
  ctx.strokeStyle = getComputedStyle(canvas).color;
  ctx.lineWidth = 1.5 * ratio;
  ctx.beginPath();
  points.forEach((p, i) => {
    const x = width - ((now - p.t) / WINDOW_MS) * width;
    const y = height - 2 * ratio - ((p.v - low) / (high - low)) * (height - 4 * ratio);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.stroke();
}

function show(pid, value) {
  const now = Date.now();
  const points = history.get(pid) ?? [];
  if (value !== null) points.push({ t: now, v: value });
  while (points.length && now - points[0].t > WINDOW_MS) points.shift();
  history.set(pid, points);
  const tile = tiles.get(pid);
  if (!tile) return;
  const { min, max, decimals } = tile.def;
  tile.value.textContent = format(value, decimals);
  const share = value === null ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  tile.bar.style.width = `${share * 100}%`;
  draw(tile, points, now);
}

function showConsumption(values) {
  const estimate = estimateConsumption(values[0x10], values[0x0d], settings.fuel);
  const fuel = FUELS[settings.fuel] ?? FUELS.petrol;
  const stopped = estimate && estimate.l100 === null;
  $('#consumption-value').textContent = !estimate ? '—' : format(stopped ? estimate.lh : estimate.l100, 1);
  $('#consumption-unit').textContent = stopped ? 'L/h' : 'L/100 km';
  $('#consumption-note').textContent = !estimate ? 'Selecciona «Caudal de aire (MAF)» y «Velocidad».'
    : `Estimación a partir del MAF (${fuel.label.toLowerCase()})${settings.fuel === 'diesel' ? '; en diésel suele salir muy por encima del real' : ''}.`;
  return estimate?.l100 ?? null;
}

let wakeLock = null;

// Evita que se apague la pantalla mientras hay datos en vivo (si el navegador lo permite).
async function keepAwake(wanted) {
  try {
    if (wanted && !wakeLock && navigator.wakeLock) {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener?.('release', () => { if (wakeLock === lock) wakeLock = null; });
    } else if (!wanted && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch {
    wakeLock = null;
  }
}

async function loop() {
  if (running || !shouldPoll()) return;
  running = true;
  keepAwake(true);
  try {
    while (shouldPoll()) {
      const { session } = state;
      const list = selected();
      const started = performance.now();
      const values = {};
      let got = 0;
      let failure = '';
      for (const pid of list) {
        if (!shouldPoll() || state.session !== session) break;
        try {
          values[pid] = await session.readPid(pid);
        } catch (error) {
          values[pid] = null;
          failure = error.message;
        }
        if (values[pid] !== null) got++;
        if (state.session === session) show(pid, values[pid]);
      }
      if (state.session !== session || !shouldPoll()) continue;
      const seconds = (performance.now() - started) / 1000;
      const consumption = showConsumption(values);
      if (got) {
        $('#live-rate').textContent = `${format(1 / seconds, 1)} actualizaciones/s · ${format(got / seconds, 0)} lecturas/s`;
        emit('sample', { t: Date.now(), values, consumption });
      } else {
        $('#live-rate').textContent = list.length ? failure || 'El coche no responde.' : 'No hay datos seleccionados.';
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  } finally {
    running = false;
    keepAwake(false);
    if (state.status === 'on') $('#live-rate').textContent = 'En pausa';
  }
}

export function initLive() {
  const refresh = () => {
    $('#live-offline').hidden = state.status === 'on';
    renderPicker();
    renderTiles();
  };
  on('status', (status) => {
    if (status !== 'on') {
      history.clear();
      $('#live-rate').textContent = '';
      showConsumption({});
    }
    refresh();
    loop();
  });
  on('screen', loop);
  on('recording', loop);
  on('probe', loop);
  on('busy', loop);
  on('settings', () => showConsumption({}));
  document.addEventListener('visibilitychange', loop);
  refresh();
}
