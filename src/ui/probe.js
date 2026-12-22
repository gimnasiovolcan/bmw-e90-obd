// Botón «Prueba de compatibilidad BMW» de la pestaña Terminal.
import { reinitSession, runProbe } from '../bmw/probe.js';
import { $, copyText } from './dom.js';
import { emit, on, state } from './state.js';

let controller = null;
let report = '';

// 'limited' = adaptador que no habla ELM327: la prueba sirve para documentarlo.
const usable = () => state.status === 'on' || state.status === 'limited';

function update() {
  $('#btn-probe').disabled = !usable() || state.probing || state.faultsBusy;
}

async function start() {
  if (!usable() || state.probing || state.faultsBusy) return;
  const { elm, session, transport } = state;
  const { name, service, characteristic } = transport.info;
  controller = new AbortController();
  state.probing = true; // pausa los datos en vivo y bloquea averías y terminal
  emit('probe');
  update();
  $('#probe-output').hidden = true;
  $('#probe-running').hidden = false;
  $('#btn-probe-cancel').disabled = false;
  $('#probe-progress').textContent = 'Preparando…';
  try {
    const result = await runProbe((command, options) => elm.command(command, options), {
      signal: controller.signal,
      reinit: session ? (protocol) => reinitSession(session, protocol) : undefined,
      adapter: [name, service, characteristic].filter(Boolean).join(' · '),
      onProgress: (step, total) => {
        $('#probe-progress').textContent = `Paso ${step} de ${total} · no bloquees la pantalla`;
      },
    });
    report = result.text;
    $('#probe-report').textContent = report;
    $('#probe-result').textContent = !result.restored
      ? 'Prueba terminada, pero no se ha podido restaurar la conexión: desconecta y vuelve a conectar.'
      : result.cancelled ? 'Prueba cancelada.' : 'Prueba terminada.';
    $('#probe-output').hidden = false;
  } finally {
    state.probing = false;
    controller = null;
    $('#probe-running').hidden = true;
    emit('probe');
    update();
  }
}

export function initProbe() {
  $('#btn-probe').addEventListener('click', start);
  $('#btn-probe-cancel').addEventListener('click', () => {
    controller?.abort();
    $('#btn-probe-cancel').disabled = true;
    $('#probe-progress').textContent = 'Cancelando y restaurando…';
  });
  $('#btn-probe-copy').addEventListener('click', async () => {
    const ok = await copyText(report);
    if (!ok) window.getSelection().selectAllChildren($('#probe-report'));
    $('#probe-result').textContent = ok ? 'Informe copiado.' : 'No se ha podido copiar solo: el texto queda seleccionado, cópialo a mano.';
  });
  const share = $('#btn-probe-share');
  share.hidden = !navigator.share;
  share.addEventListener('click', () => {
    navigator.share({ title: 'Prueba de compatibilidad BMW', text: report }).catch(() => {});
  });
  on('status', (status) => {
    if (status === 'off' || status === 'connecting') controller?.abort();
    update();
  });
  on('busy', update);
  update();
}
