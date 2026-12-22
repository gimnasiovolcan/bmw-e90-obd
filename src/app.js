import { $ } from './ui/dom.js';
import { initConnect } from './ui/connect.js';
import { initFaults } from './ui/faults.js';
import { initLive } from './ui/live.js';
import { initLog } from './ui/log.js';
import { initTerminal } from './ui/terminal.js';
import { initProbe } from './ui/probe.js';
import { emit, state } from './ui/state.js';
import { isNativeApp } from './transport/native.js';
import { APP_VERSION } from './bmw/probe.js';

function showScreen(name) {
  state.screen = name;
  for (const section of document.querySelectorAll('.screen')) section.hidden = section.id !== `screen-${name}`;
  for (const tab of document.querySelectorAll('[data-screen]')) {
    if (tab.dataset.screen === name) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  window.scrollTo(0, 0);
  emit('screen', name);
}

for (const tab of document.querySelectorAll('[data-screen]')) {
  tab.addEventListener('click', () => showScreen(tab.dataset.screen));
}

// La versión que está cargada de verdad (la caché puede ir por detrás de la publicada).
$('#app-version').textContent = APP_VERSION;
initConnect();
initFaults();
initLive();
initLog();
initTerminal();
initProbe();
showScreen('connect');
$('#boot-error')?.remove();

// El service worker es opcional: algunos navegadores (WKWebView) no lo tienen,
// y en la app nativa los archivos ya van dentro.
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
if (!isNativeApp() && 'serviceWorker' in navigator && !(local && new URLSearchParams(location.search).has('nosw'))) {
  try {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  } catch {
    // sin modo sin conexión
  }
}
