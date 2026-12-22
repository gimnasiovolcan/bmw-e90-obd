import { describeDtc } from '../obd/dtc.js';
import { ecuName } from '../obd/session.js';
import { $, h } from './dom.js';
import { emit, on, state } from './state.js';

const KINDS = [
  ['stored', 'Confirmada'],
  ['pending', 'Pendiente'],
  ['permanent', 'Permanente'],
];
const TITLES = { stored: 'confirmadas (modo 03)', pending: 'pendientes (modo 07)', permanent: 'permanentes (modo 0A)' };

let busy = false;

function update() {
  const off = state.status !== 'on' || busy || state.probing;
  $('#btn-read').disabled = off;
  $('#btn-clear').disabled = off;
  $('#faults-offline').hidden = state.status === 'on';
}

const say = (text, isError = false) => {
  $('#faults-message').textContent = text;
  $('#faults-message').classList.toggle('error', isError);
};

/** Avisos sobre los modos que no han contestado. El 0A falta en los coches antiguos: no es un fallo. */
export function dtcNotes(result) {
  const notes = [];
  for (const [kind] of KINDS) {
    const { ecus, negative, noData } = result[kind];
    if (kind === 'permanent') {
      if (!ecus.length && (noData || negative.length)) {
        notes.push('Este coche no guarda averías permanentes (modo 0A); es normal en coches anteriores a 2010.');
      }
      continue;
    }
    if (noData) notes.push(`Sin respuesta para las averías ${TITLES[kind]}: puede que el coche no admita ese modo.`);
    for (const n of negative) notes.push(`${ecuName(n.ecu)} rechaza la lectura de averías ${TITLES[kind]}: ${n.message}.`);
  }
  return notes;
}

/** Titular de la lectura. «0 códigos» exige que alguna centralita haya contestado de verdad al modo 03. */
export function dtcSummary(result) {
  const { ecus, noData } = result.stored;
  if (!ecus.length) {
    return {
      isError: true,
      text: noData ? 'El coche no respondió a la lectura de averías confirmadas.'
        : 'El coche ha rechazado la lectura de averías confirmadas: no se sabe si hay alguna.',
    };
  }
  const total = KINDS.reduce((n, [k]) => n + result[k].ecus.reduce((m, e) => m + e.codes.length, 0), 0);
  return { isError: false, text: `Lectura completada: ${total} códigos.` };
}

function render(result, status) {
  const groups = new Map();
  for (const [kind, label] of KINDS) {
    const { ecus } = result[kind];
    for (const { ecu, codes } of ecus) {
      if (!groups.has(ecu)) groups.set(ecu, []);
      for (const code of codes) groups.get(ecu).push({ code, kind, label });
    }
  }
  const out = [];
  if (state.info?.simulated) out.push(h('p', { class: 'warning' }, 'Datos inventados del simulador: no son de tu coche.'));
  out.push(h('p', { class: `mil ${status?.mil ? 'on' : ''}` },
    !status ? 'Testigo de motor: sin datos'
      : status.mil ? `Testigo de motor ENCENDIDO · ${status.count} códigos` : 'Testigo de motor apagado'));
  for (const [ecu, items] of [...groups].sort()) {
    out.push(h('h3', {}, `${ecuName(ecu)} · ${ecu}`));
    if (!items.length) {
      const answered = result.stored.ecus.some((e) => e.ecu === ecu);
      out.push(h('p', { class: 'muted' }, answered ? 'Sin averías.' : 'Sin respuesta a las averías confirmadas.'));
      continue;
    }
    out.push(h('ul', { class: 'dtc-list' }, items.map(({ code, kind, label }) => h('li', {},
      h('span', { class: 'dtc-code' }, code),
      h('span', { class: `chip ${kind}` }, label),
      h('p', {}, describeDtc(code).text)))));
  }
  out.push(...dtcNotes(result).map((n) => h('p', { class: 'muted' }, n)));
  $('#faults-result').replaceChildren(...out);
}

/** @returns {Promise<string>} resumen de lo leído */
async function read() {
  const { session } = state;
  say('Leyendo averías…');
  $('#faults-result').replaceChildren(); // si falla, que no quede a la vista una lectura anterior
  const status = await session.readStatus();
  const result = await session.readDtcs();
  if (state.session !== session) return '';
  render(result, status);
  const { text, isError } = dtcSummary(result);
  say(text, isError);
  return text;
}

async function guard(task) {
  if (busy || state.probing || state.status !== 'on') return;
  busy = true;
  state.faultsBusy = true;
  emit('busy');
  update();
  try {
    await task();
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    state.faultsBusy = false;
    emit('busy');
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
  on('probe', update);
  on('status', (status) => {
    if (status === 'connecting') {
      $('#faults-result').replaceChildren();
      say('');
    }
    update();
  });
  update();
}
