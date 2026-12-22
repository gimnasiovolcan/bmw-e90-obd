import { toCsv } from '../obd/csv.js';
import { PID_MAP } from '../obd/pids.js';
import { $, copyText } from './dom.js';
import { emit, on, state } from './state.js';

const MAX_SAMPLES = 100000;
let samples = [];
let elapsed = 0; // ms grabados en tramos anteriores
let since = 0;

const duration = () => elapsed + (state.recording ? Date.now() - since : 0);
const say = (text) => { $('#log-message').textContent = text; };

function update() {
  const seconds = Math.floor(duration() / 1000);
  $('#log-count').textContent = String(samples.length);
  $('#log-duration').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  const button = $('#btn-record');
  button.textContent = state.recording ? 'Parar grabación' : 'Empezar a grabar';
  button.setAttribute('aria-pressed', String(state.recording));
  button.disabled = state.status !== 'on' && !state.recording;
  $('#btn-export').disabled = !samples.length;
  $('#btn-copy-csv').disabled = !samples.length;
  $('#btn-log-clear').disabled = !samples.length && !state.recording;
}

function setRecording(value) {
  if (state.recording === value) return;
  if (value) since = Date.now();
  else elapsed += Date.now() - since;
  state.recording = value;
  say(value ? 'Grabando…' : 'Grabación detenida.');
  update();
  emit('recording', value);
}

function csv() {
  const pids = [...new Set(samples.flatMap((s) => Object.keys(s.values).map(Number)))];
  const withConsumption = samples.some((s) => s.consumption !== null);
  const header = ['Fecha y hora', 'Tiempo (s)', ...pids.map((p) => `${PID_MAP.get(p).name} (${PID_MAP.get(p).unit})`)];
  if (withConsumption) header.push('Consumo estimado (L/100 km)');
  const start = samples[0].t;
  const rows = samples.map((s) => {
    const row = [new Date(s.t).toLocaleString('es-ES'), (s.t - start) / 1000, ...pids.map((p) => s.values[p] ?? null)];
    if (withConsumption) row.push(s.consumption);
    return row;
  });
  return toCsv(header, rows);
}

const fileName = () => `e90-registro-${new Date(samples[0].t).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;

// En iPhone (WKWebView) la descarga con <a download> no suele hacer nada: primero se intenta compartir.
async function exportCsv() {
  const name = fileName();
  const text = csv();
  if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && typeof File === 'function') {
    const file = new File([text], name, { type: 'text/csv' });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        say(`Compartido: ${name}`);
        return;
      } catch (error) {
        if (error.name === 'AbortError') return say('Exportación cancelada.');
      }
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  say(`Exportado: ${name}. Si no aparece el archivo, usa «Copiar CSV».`);
}

async function copyCsv() {
  const text = csv();
  const area = $('#csv-text');
  if (await copyText(text)) {
    area.hidden = true;
    say('CSV copiado al portapapeles.');
    return;
  }
  area.value = text;
  area.hidden = false;
  area.focus();
  area.select();
  say('No se ha podido copiar solo: selecciona el texto de abajo y cópialo.');
}

export function initLog() {
  $('#btn-record').addEventListener('click', () => setRecording(!state.recording));
  $('#btn-export').addEventListener('click', exportCsv);
  $('#btn-copy-csv').addEventListener('click', copyCsv);
  $('#btn-log-clear').addEventListener('click', () => {
    if (samples.length && !window.confirm('¿Borrar el registro grabado?')) return;
    setRecording(false);
    samples = [];
    elapsed = 0;
    $('#csv-text').hidden = true;
    $('#csv-text').value = '';
    say('Registro vaciado.');
    update();
  });
  on('sample', (sample) => {
    if (!state.recording) return;
    samples.push(sample);
    if (samples.length >= MAX_SAMPLES) setRecording(false);
    update();
  });
  on('status', (status) => {
    if (status !== 'on') setRecording(false);
    update();
  });
  window.addEventListener('beforeunload', (event) => {
    if (!samples.length) return;
    event.preventDefault();
    event.returnValue = '';
  });
  setInterval(() => { if (state.recording) update(); }, 1000);
  update();
}
