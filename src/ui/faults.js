import { describeDtc } from '../obd/dtc.js';
import { ecuName } from '../obd/session.js';
import { $, h } from './dom.js';
import { on, state } from './state.js';

const KINDS = [
  ['stored', 'Confirmada'],
  ['pending', 'Pendiente'],
  ['permanent', 'Permanente'],
];
const TITLES = { stored: 'confirmadas (modo 03)', pending: 'pendientes (modo 07)', permanent: 'permanentes (modo 0A)' };

let busy = false;

function update() {
  const off = state.status !== 'on' || busy;
  $('#btn-read').disabled = off;
  $('#btn-clear').disabled = off;
  $('#faults-offline').hidden = state.status === 'on';
}

const say = (text, isError = false) => {
  $('#faults-message').textContent = text;
  $('#faults-message').classList.toggle('error', isError);
};

function render(result, status) {
  const groups = new Map();
  const notes = [];
  for (const [kind, label] of KINDS) {
    const { ecus, negative, noData } = result[kind];
    if (noData) notes.push(`Sin respuesta para las averías ${TITLES[kind]}: puede que el coche no admita ese modo.`);
    for (const n of negative) notes.push(`${ecuName(n.ecu)} rechaza la lectura de averías ${TITLES[kind]}: ${n.message}.`);
    for (const { ecu, codes } of ecus) {
      if (!groups.has(ecu)) groups.set(ecu, []);
      for (const code of codes) groups.get(ecu).push({ code, kind, label });
    }
  }
  const out = [];
  out.push(h('p', { class: `mil ${status?.mil ? 'on' : ''}` },
    !status ? 'Testigo de motor: sin datos'
      : status.mil ? `Testigo de motor ENCENDIDO · ${status.count} códigos` : 'Testigo de motor apagado'));
  for (const [ecu, items] of [...groups].sort()) {
    out.push(h('h3', {}, `${ecuName(ecu)} · ${ecu}`));
    if (!items.length) {
      out.push(h('p', { class: 'muted' }, 'Sin averías.'));
      continue;
    }
    out.push(h('ul', { class: 'dtc-list' }, items.map(({ code, kind, label }) => h('li', {},
      h('span', { class: 'dtc-code' }, code),
      h('span', { class: `chip ${kind}` }, label),
      h('p', {}, describeDtc(code).text)))));
  }
  out.push(...notes.map((n) => h('p', { class: 'muted' }, n)));
  $('#faults-result').replaceChildren(...out);
}

/** @returns {Promise<string>} resumen de lo leído */
async function read() {
  const { session } = state;
  say('Leyendo averías…');
  const status = await session.readStatus();
  const result = await session.readDtcs();
  if (state.session !== session) return '';
  render(result, status);
  if (result.stored.noData) {
    const message = 'El coche no ha respondido a la lectura de averías confirmadas.';
    say(message, true);
    return message;
  }
  const total = KINDS.reduce((n, [k]) => n + result[k].ecus.reduce((m, e) => m + e.codes.length, 0), 0);
  const message = `Lectura completada: ${total} códigos.`;
  say(message);
  return message;
}

async function guard(task) {
  if (busy || state.status !== 'on') return;
  busy = true;
  update();
  try {
    await task();
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    update();
  }
}

async function clear() {
  const { session } = state;
  say('Borrando averías…');
  const result = await session.clearDtcs();
  if (!result.ok) {
    const why = result.negative.map((n) => `${ecuName(n.ecu)}: ${n.message}`).join('; ');
    throw new Error(`No se han podido borrar todas las averías. ${why || 'Ninguna centralita ha confirmado el borrado.'}`);
  }
  say(`Averías borradas. ${await read()}`);
}

export function initFaults() {
  const dialog = $('#confirm-clear');
  $('#btn-read').addEventListener('click', () => guard(read));
  $('#btn-clear').addEventListener('click', () => {
    if (typeof dialog.showModal === 'function') {
      dialog.returnValue = '';
      dialog.showModal();
    } else if (window.confirm(dialog.querySelector('.confirm-text').textContent.replace(/\s+/g, ' '))) {
      guard(clear); // Safari/WKWebView anterior a 15.4 no tiene <dialog>
    }
  });
  dialog.addEventListener('close', () => {
    if (dialog.returnValue === 'confirm') guard(clear);
  });
  on('status', (status) => {
    if (status === 'connecting') {
      $('#faults-result').replaceChildren();
      say('');
    }
    update();
  });
  update();
}
