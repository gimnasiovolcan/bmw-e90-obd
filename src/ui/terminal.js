import { $, h } from './dom.js';
import { on, state } from './state.js';

const PREFIX = { tx: '> ', rx: '  ', info: '! ' };
let dirty = false;
let frame = 0;

function render() {
  if (state.screen !== 'terminal' || frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const box = $('#term-log');
    box.replaceChildren(...state.traffic.map(({ direction, text }) =>
      h('div', { class: direction }, `${PREFIX[direction]}${text.replace(/\r/g, '\n  ')}`)));
    box.scrollTop = box.scrollHeight;
  });
}

async function send(command) {
  if (!state.elm || state.status === 'connecting' || state.probing || state.faultsBusy || !command.trim()) return;
  if (/^\s*at/i.test(command)) dirty = true;
  try {
    await state.elm.command(command, { timeout: Math.max(12000, state.elm.timeout) });
  } catch (error) {
    state.traffic.push({ direction: 'info', text: error.message });
    render();
  }
}

export function initTerminal() {
  const input = $('#term-input');
  $('#term-form').addEventListener('submit', (event) => {
    event.preventDefault();
    send(input.value);
    input.value = '';
  });
  for (const button of document.querySelectorAll('[data-command]')) {
    button.addEventListener('click', () => send(button.dataset.command));
  }
  const update = () => {
    const off = state.status !== 'on' && state.status !== 'limited';
    for (const el of document.querySelectorAll('.quick button, #term-form input, #term-form button')) {
      el.disabled = off || state.probing || state.faultsBusy;
    }
    $('#term-offline').hidden = !off;
  };
  on('status', (status) => {
    if (status === 'connecting') state.traffic.length = 0;
    dirty = false;
    update();
    render();
  });
  on('traffic', render);
  on('busy', update);
  on('probe', () => {
    dirty = false; // la prueba termina reinicializando el adaptador
    update();
  });
  on('screen', (screen) => {
    if (screen === 'terminal') return render();
    // Los comandos AT escritos a mano pueden cambiar el formato de las respuestas.
    if (dirty && state.status === 'on' && !state.probing && !state.faultsBusy) {
      dirty = false;
      state.session.restore();
    }
  });
  update();
}
