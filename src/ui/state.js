// Estado compartido de la interfaz y ajustes persistentes.
import { DEFAULT_SELECTION } from '../obd/pids.js';

const KEY = 'e90obd.settings';
const DEFAULTS = {
  extraServices: '', fuel: 'petrol', baud: 38400, timeout: 5, profile: 'can', selection: DEFAULT_SELECTION,
};

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = load();

export function saveSettings() {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // modo privado sin almacenamiento
  }
}

export const state = {
  status: 'off', // off | connecting | on
  session: null,
  elm: null,
  transport: null,
  supported: new Set(),
  info: null,
  screen: 'connect',
  recording: false,
  probing: false, // prueba BMW en curso: nadie más manda comandos
  faultsBusy: false,
  traffic: [],
};

const bus = new EventTarget();
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
