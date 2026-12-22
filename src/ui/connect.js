import { Elm } from '../elm.js';
import { ObdSession } from '../obd/session.js';
import { BleTransport, normalizeUuid } from '../transport/ble.js';
import { isNativeApp, NativeBleTransport } from '../transport/native.js';
import { SerialTransport } from '../transport/serial.js';
import { PROFILES, SimulatorTransport } from '../transport/simulator.js';
import { $, copyText, h } from './dom.js';
import { emit, on, saveSettings, settings, state } from './state.js';

let report = '';
let attempt = 0;

function setMessage(text, isError = false) {
  const el = $('#connect-message');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function setStatus(status) {
  state.status = status;
  const pill = $('#status-pill');
  pill.textContent = {
    off: 'Sin conexión', connecting: 'Conectando…', on: 'Conectado', limited: 'No compatible',
  }[status];
  if (status === 'on' && state.info?.simulated) pill.textContent = 'Simulador';
  pill.dataset.status = status;
  for (const id of ['#btn-ble', '#btn-serial', '#btn-sim']) $(id).disabled = status !== 'off';
  $('#btn-disconnect').hidden = status === 'off';
  $('#car-info').hidden = status !== 'on';
  emit('status', status);
}

function showReport(transport, traffic) {
  const lines = [transport.reportText];
  if (traffic.length) lines.push('', 'Comunicación con el adaptador:', ...traffic);
  report = lines.join('\n');
  $('#report-text').textContent = report;
  $('#copy-result').textContent = '';
  $('#report').hidden = false;
}

function renderInfo(info) {
  const rows = [
    ['Adaptador', info.name],
    ['Versión', info.adapter],
    ['Protocolo', info.protocolName],
    ['Batería', info.voltage ?? 'No disponible'],
    ['VIN', info.vin ?? 'No disponible'],
    ['Testigo motor', info.mil === undefined ? 'No disponible' : info.mil ? `Encendido (${info.count} códigos)` : 'Apagado'],
  ];
  $('#car-info').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

async function connect(transport) {
  const id = ++attempt;
  const init = [];
  let initialising = true;
  setStatus('connecting');
  state.transport = transport;
  $('#report').hidden = true;
  setMessage('Conectando con el adaptador…');
  try {
    await transport.connect();
    if (id !== attempt) return void transport.disconnect();
    const elm = new Elm(transport, {
      timeout: settings.timeout * 1000,
      onTraffic: (direction, text) => {
        if (initialising) {
          init.push(`${new Date().toLocaleTimeString('es-ES')} ${direction.toUpperCase()} ${text.replace(/\r/g, ' | ')}`);
        }
        state.traffic.push({ direction, text });
        if (state.traffic.length > 300) state.traffic.shift();
        emit('traffic');
      },
    });
    transport.onDisconnect(() => {
      if (id !== attempt) return;
      attempt++;
      reset();
      setMessage('Se ha cerrado la conexión con el adaptador.', true);
    });
    const session = new ObdSession(elm);
    state.elm = elm;
    state.session = session;
    const info = await session.init({ onStep: setMessage });
    info.name = transport.info.name;
    info.simulated = transport instanceof SimulatorTransport;
    setMessage('Leyendo datos del coche…');
    state.supported = await session.readSupported();
    // Lo siguiente es informativo: si falla, la conexión sigue siendo válida.
    info.vin = await session.readVin().catch(() => null);
    const status = await session.readStatus().catch(() => null);
    if (status) Object.assign(info, { mil: status.mil, count: status.count });
    if (id !== attempt) return;
    initialising = false;
    state.info = info;
    renderInfo(info);
    showReport(transport, init);
    setMessage('Conectado.');
    setStatus('on');
  } catch (error) {
    if (id !== attempt) return;
    initialising = false;
    if (error.code === 'NOT_ELM327') {
      // El enlace sigue abierto solo para el Terminal y la prueba BMW; Averías y En vivo exigen 'on'.
      state.session = null;
      showReport(transport, init);
      $('#report').open = true;
      setMessage(`${error.message} La conexión queda abierta solo para el Terminal y la prueba BMW.`, true);
      setStatus('limited');
      return;
    }
    attempt++;
    const cancelled = /cancel|chooser|no device selected|user gesture/i.test(error.message);
    showReport(transport, init);
    if (!cancelled) $('#report').open = true;
    await transport.disconnect().catch(() => {});
    reset();
    setMessage(cancelled ? 'No se ha seleccionado ningún dispositivo.' : error.message, !cancelled);
  }
}

function reset() {
  state.elm?.close();
  state.elm = null;
  state.session = null;
  state.transport = null;
  state.info = null;
  state.supported = new Set();
  setStatus('off');
}

async function disconnect() {
  const transport = state.transport;
  attempt++;
  reset();
  setMessage('Desconectado.');
  await transport?.disconnect().catch(() => {});
}

function explainNoBluetooth() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  $('#no-ble').textContent = ios
    ? 'Apple no permite usar Bluetooth desde Safari ni Chrome en iPhone o iPad. Instala desde la App Store el navegador gratuito Bluefy (o WebBLE) y abre en él esta página por HTTPS. El simulador sí funciona aquí.'
    : 'Este navegador no permite usar Bluetooth. Usa Chrome en Android o Chrome/Edge en Windows, con la página abierta por HTTPS o desde localhost. El simulador sí funciona aquí.';
  $('#no-ble').hidden = false;
}

export function initConnect() {
  const ble = $('#btn-ble');
  // En la app de iPhone el Bluetooth es nativo: no depende de lo que ofrezca el navegador.
  const native = isNativeApp();
  if (!native && !BleTransport.available()) {
    ble.hidden = true;
    explainNoBluetooth();
  }
  ble.addEventListener('click', () => connect(native ? new NativeBleTransport() : new BleTransport({
    extraServices: settings.extraServices.split(/[\s,;]+/).filter(Boolean),
  })));
  $('#btn-serial').hidden = native || !SerialTransport.available();
  $('#btn-serial').addEventListener('click', () => connect(new SerialTransport({ baudRate: Number(settings.baud) })));

  const profile = $('#sim-profile');
  profile.append(...Object.entries(PROFILES).map(([value, label]) => h('option', { value }, label)));
  profile.value = settings.profile;
  profile.addEventListener('change', () => { settings.profile = profile.value; saveSettings(); });
  $('#btn-sim').addEventListener('click', () => connect(new SimulatorTransport({ profile: profile.value })));
  $('#btn-disconnect').addEventListener('click', disconnect);
  $('#btn-copy-report').addEventListener('click', async () => {
    const ok = await copyText(report);
    if (!ok) window.getSelection().selectAllChildren($('#report-text'));
    $('#copy-result').textContent = ok ? 'Informe copiado.' : 'No se ha podido copiar solo: el texto queda seleccionado, cópialo a mano.';
  });

  const bind = (id, key, parse = (v) => v) => {
    const input = $(id);
    input.value = settings[key];
    input.addEventListener('change', () => {
      settings[key] = parse(input.value);
      input.value = settings[key];
      saveSettings();
      if (key === 'timeout' && state.elm) state.elm.timeout = settings.timeout * 1000;
      emit('settings');
    });
  };
  bind('#set-services', 'extraServices', (v) => {
    const invalid = v.split(/[\s,;]+/).filter((s) => s && !normalizeUuid(s));
    $('#services-error').textContent = invalid.length ? `UUID no válido (se ignora): ${invalid.join(', ')}` : '';
    return v.trim();
  });
  bind('#set-fuel', 'fuel');
  bind('#set-baud', 'baud', Number);
  bind('#set-timeout', 'timeout', (v) => Math.min(30, Math.max(2, Number(v) || 5)));

  // Refresca la tensión de batería al volver a la pantalla de conexión.
  on('screen', async (screen) => {
    if (screen !== 'connect' || state.status !== 'on' || state.probing) return;
    const { session, info } = state;
    const voltage = await session.readVoltage().catch(() => null);
    if (voltage && state.info === info) {
      info.voltage = voltage;
      renderInfo(info);
    }
  });
}
