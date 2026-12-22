// ELM327 falso a nivel de texto, con un E90 en marcha detrás.
import { Transport } from './base.js';

export const PROFILES = {
  can: 'E90 desde 03/2007 (CAN 500 kbit)',
  kline: 'E90 anterior (línea K)',
};

export const SIM_VIN = 'WBASIMULADOR00001';
const VERSION = 'ELM327 v1.5';
const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const word = (n) => [(n >> 8) & 0xff, n & 0xff];
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const byte = (n) => clamp(Math.round(n), 0, 255);

const dtcBytes = (code) => {
  const high = ('PCBU'.indexOf(code[0]) << 6) | (parseInt(code[1], 16) << 4) | parseInt(code[2], 16);
  return [high, parseInt(code.slice(3), 16)];
};

const COMMON_PIDS = [0x01, 0x04, 0x05, 0x06, 0x07, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0x10, 0x11, 0x1f, 0x21];

// Trama congelada (modo 02): 45 % de carga, 85 °C, 2150 rpm, 72 km/h y 22 % de mariposa.
const FREEZE = { 0x04: [0x73], 0x05: [0x7d], 0x0c: [0x21, 0x98], 0x0d: [0x48], 0x11: [0x38] };

// PID 01, bytes B, C y D. Motor de gasolina: EVAP pendiente. La caja solo vigila sus componentes.
const MONITORS = { engine: [0x07, 0x65, 0x04], gearbox: [0x04, 0x00, 0x00] };

function createEcus(profile) {
  const engine = {
    id: profile === 'can' ? '7E8' : '12',
    pids: profile === 'can' ? [...COMMON_PIDS, 0x2f, 0x31, 0x33, 0x42, 0x46, 0x5c] : COMMON_PIDS,
    stored: ['P0301', 'P0171', 'P0128', 'P1083'],
    pending: ['P0302'],
    permanent: ['P0420'],
    vin: true,
    monitors: MONITORS.engine,
    freeze: true,
  };
  if (profile !== 'can') return [engine];
  const gearbox = {
    id: '7E9', pids: [0x01, 0x05, 0x0c, 0x0d], stored: ['P0715'], pending: [], permanent: [], monitors: MONITORS.gearbox,
  };
  return [engine, gearbox];
}

function liveValues(t) {
  const drive = clamp(Math.sin(t / 11) * 1.3, 0, 1); // tramos parado y tramos en marcha
  const wobble = Math.sin(t * 2.1) * 0.5 + Math.sin(t * 5.3) * 0.5;
  const speed = drive * 110 + (drive > 0 ? wobble : 0);
  const rpm = 780 + drive * 1900 + wobble * 35;
  const throttle = 13 + drive * 28 + wobble;
  const load = 22 + drive * 45 + wobble * 2;
  return {
    speed, rpm, throttle, load,
    coolant: Math.min(91, 55 + t / 3),
    oil: Math.min(98, 45 + t / 4),
    iat: 24 + drive * 4,
    ambient: 18,
    map: 32 + drive * 60 + wobble * 2,
    maf: (rpm / 1000) * (load / 100) * 16 + 1,
    stft: wobble * 4,
    ltft: 2.3,
    timing: 8 + drive * 18 + wobble,
    runtime: t,
    fuel: 62,
    baro: 101,
    voltage: 14.1 + wobble * 0.1,
  };
}

function pidData(pid, v, cleared) {
  switch (pid) {
    case 0x04: return [byte((v.load * 255) / 100)];
    case 0x05: return [byte(v.coolant + 40)];
    case 0x06: return [byte((v.stft * 128) / 100 + 128)];
    case 0x07: return [byte((v.ltft * 128) / 100 + 128)];
    case 0x0b: return [byte(v.map)];
    case 0x0c: return word(Math.round(v.rpm * 4));
    case 0x0d: return [byte(v.speed)];
    case 0x0e: return [byte((v.timing + 64) * 2)];
    case 0x0f: return [byte(v.iat + 40)];
    case 0x10: return word(Math.round(v.maf * 100));
    case 0x11: return [byte((v.throttle * 255) / 100)];
    case 0x1f: return word(Math.round(v.runtime));
    case 0x21: return word(cleared ? 0 : 42);
    case 0x2f: return [byte((v.fuel * 255) / 100)];
    case 0x31: return word(cleared ? 0 : 1280);
    case 0x33: return [byte(v.baro)];
    case 0x42: return word(Math.round(v.voltage * 1000));
    case 0x46: return [byte(v.ambient + 40)];
    case 0x5c: return [byte(v.oil + 40)];
    default: return null;
  }
}

function bitmap(pids, base) {
  const bytes = [0, 0, 0, 0];
  const mark = (p) => { const i = p - base - 1; bytes[i >> 3] |= 0x80 >> (i % 8); };
  pids.filter((p) => p > base && p <= base + 32).forEach(mark);
  if (pids.some((p) => p > base + 32)) mark(base + 32);
  return bytes;
}

export class SimulatorTransport extends Transport {
  /**
   * @param {object} options
   * @param {'can'|'kline'} options.profile
   * @param {number} options.delayScale multiplicador de las demoras (0 en los tests)
   * @param {boolean} options.chunking partir las respuestas en trozos aleatorios
   */
  constructor({ profile = 'can', delayScale = 1, chunking = true, random = Math.random } = {}) {
    super();
    this.profile = profile;
    this.delayScale = delayScale;
    this.chunking = chunking;
    this.random = random;
    this.ecus = createEcus(profile);
    this.cleared = false;
    this.input = '';
    this.last = '';
    this.timer = null;
    this.open = false;
    this.#reset();
  }

  get reportText() {
    return `Simulador: ${PROFILES[this.profile]}`;
  }

  #reset() {
    this.echo = true;
    this.linefeeds = false;
    this.spaces = true;
    this.headers = false;
    this.searched = false;
  }

  async connect() {
    this.open = true;
    this.started = Date.now();
    this.info = { name: `Simulador (${PROFILES[this.profile]})`, service: 'simulador', characteristic: this.profile };
  }

  async disconnect() {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.timer);
    this.timer = null;
    this.emitDisconnect();
  }

  async write(text) {
    if (!this.open) throw new Error('Simulador desconectado');
    for (const ch of text) {
      if (this.timer !== null) { // un carácter mientras está ocupado interrumpe
        clearTimeout(this.timer);
        this.timer = null;
        this.#send(['STOPPED'], 1);
        return;
      }
      if (ch !== '\r') { this.input += ch; continue; }
      const typed = this.input;
      this.input = '';
      const cmd = typed.replace(/\s/g, '').toUpperCase() || this.last; // CR solo = repetir
      this.last = cmd;
      const echo = this.echo ? [typed] : [];
      const { lines, delay } = this.#execute(cmd);
      this.#send([...echo, ...lines], delay);
    }
  }

  #send(lines, delay) {
    const eol = this.linefeeds ? '\r\n' : '\r';
    const text = `${lines.join(eol)}${eol}${eol}>`;
    const chunks = [];
    if (this.chunking) {
      for (let i = 0; i < text.length;) {
        const size = 1 + Math.floor(this.random() * 12);
        chunks.push(text.slice(i, i + size));
        i += size;
      }
    } else {
      chunks.push(text);
    }
    const step = (i, wait) => {
      this.timer = setTimeout(() => {
        if (i === chunks.length - 1) this.timer = null;
        this.emitData(chunks[i]);
        if (i < chunks.length - 1) step(i + 1, 3);
      }, wait * this.delayScale);
    };
    step(0, delay);
  }

  #execute(cmd) {
    if (cmd.startsWith('AT')) return this.#at(cmd.slice(2));
    if (!/^[0-9A-F]{2,}$/.test(cmd)) return { lines: ['?'], delay: 10 };
    const prefix = [];
    let delay = this.profile === 'can' ? 25 : 110;
    if (!this.searched) {
      this.searched = true;
      prefix.push(this.profile === 'can' ? 'SEARCHING...' : 'BUS INIT: ...OK');
      delay = this.profile === 'can' ? 600 : 1800;
    }
    const lines = this.#obd(cmd);
    return { lines: [...prefix, ...(lines.length ? lines : ['NO DATA'])], delay };
  }

  #at(arg) {
    const ok = { lines: ['OK'], delay: 10 };
    const flag = /^([ELSH])([01])$/.exec(arg);
    if (flag) {
      const key = { E: 'echo', L: 'linefeeds', S: 'spaces', H: 'headers' }[flag[1]];
      this[key] = flag[2] === '1';
      return ok;
    }
    if (arg === 'Z') { this.#reset(); return { lines: ['', '', VERSION], delay: 400 }; }
    if (arg === 'I') return { lines: [VERSION], delay: 10 };
    if (arg === 'RV') return { lines: [`${liveValues(this.#time()).voltage.toFixed(1)}V`], delay: 15 };
    if (arg === 'DPN') {
      const n = this.profile === 'can' ? '6' : '3';
      return { lines: [this.searched ? `A${n}` : 'A0'], delay: 10 };
    }
    if (/^SPA?[0-9A-C]$/.test(arg)) { this.searched = false; return ok; }
    if (/^AT[012]$/.test(arg) || /^ST[0-9A-F]{2}$/.test(arg)) return ok;
    return { lines: ['?'], delay: 10 };
  }

  #time() {
    return (Date.now() - (this.started ?? Date.now())) / 1000;
  }

  /** Mensajes de servicio de cada centralita para una petición. */
  #respond(ecu, cmd) {
    const mode = parseInt(cmd.slice(0, 2), 16);
    const dtcs = { 0x03: ecu.stored, 0x07: ecu.pending, 0x0a: ecu.permanent }[mode];
    if (dtcs) {
      if (mode === 0x0a && this.profile !== 'can') return [];
      const data = dtcs.flatMap(dtcBytes);
      if (this.profile === 'can') return [[mode + 0x40, dtcs.length, ...data]];
      const messages = [];
      for (let i = 0; i === 0 || i < data.length; i += 6) {
        const part = data.slice(i, i + 6);
        while (part.length < 6) part.push(0);
        messages.push([mode + 0x40, ...part]);
      }
      return messages;
    }
    if (mode === 0x04) {
      ecu.stored = [];
      ecu.pending = [];
      this.cleared = true; // los permanentes no se borran con el modo 04
      return [[0x44]];
    }
    const pid = parseInt(cmd.slice(2, 4), 16);
    if (mode === 0x09 && pid === 0x02 && ecu.vin) {
      const vin = [...SIM_VIN].map((c) => c.charCodeAt(0));
      if (this.profile === 'can') return [[0x49, 0x02, 0x01, ...vin]];
      const padded = [0, 0, 0, ...vin];
      return [0, 1, 2, 3, 4].map((i) => [0x49, 0x02, i + 1, ...padded.slice(i * 4, i * 4 + 4)]);
    }
    if (mode === 0x02 && ecu.freeze && cmd.length === 6 && cmd.endsWith('00')) {
      const [code] = ecu.stored;
      if (pid === 0x02) return [[0x42, 0x02, 0x00, ...(code ? dtcBytes(code) : [0, 0])]];
      if (!code) return [];
      if (pid === 0x00) return [[0x42, 0x00, 0x00, ...bitmap([0x02, ...Object.keys(FREEZE).map(Number)], 0)]];
      return FREEZE[pid] ? [[0x42, pid, 0x00, ...FREEZE[pid]]] : [];
    }
    if (mode !== 0x01 || cmd.length < 4) return [];
    if (pid % 0x20 === 0) {
      if (pid !== 0 && !ecu.pids.some((p) => p > pid)) return [];
      return [[0x41, pid, ...bitmap(ecu.pids, pid)]];
    }
    if (!ecu.pids.includes(pid)) return [];
    if (pid === 0x01) {
      const count = ecu.stored.length;
      const [b, c, d] = ecu.monitors;
      // Tras borrar, todos los monitores no continuos vuelven a estar pendientes.
      return [[0x41, 0x01, (count ? 0x80 : 0) | count, b, c, this.cleared ? c : d]];
    }
    const data = pidData(pid, liveValues(this.#time()), this.cleared);
    return data ? [[0x41, pid, ...data]] : [];
  }

  #line(id, bytes) {
    const sep = this.spaces ? ' ' : '';
    const data = bytes.map(hex).join(sep);
    return id ? `${id}${sep}${data}` : data;
  }

  #obd(cmd) {
    const perEcu = this.ecus
      .map((ecu) => ({ ecu, messages: this.#respond(ecu, cmd) }))
      .filter((r) => r.messages.length);
    if (this.profile !== 'can') {
      return perEcu.flatMap(({ ecu, messages }) => messages.map((payload) => {
        const full = [0x48, 0x6b, parseInt(ecu.id, 16), ...payload];
        const checksum = full.reduce((a, b) => a + b, 0) & 0xff;
        return this.#line(null, this.headers ? [...full, checksum] : payload);
      }));
    }
    // CAN: tramas ISO-TP, intercaladas entre centralitas como en el bus real.
    const queues = perEcu.map(({ ecu, messages }) => messages.flatMap((p) => this.#frames(ecu.id, p)));
    const lines = [];
    for (let i = 0; queues.some((q) => i < q.length); i++) {
      for (const q of queues) if (i < q.length) lines.push(q[i]);
    }
    return lines;
  }

  #frames(id, payload) {
    const pad = (frame) => { while (frame.length < 8) frame.push(0x55); return frame; };
    if (payload.length <= 7) {
      if (!this.headers) return [this.#line(null, payload)];
      return [this.#line(id, pad([payload.length, ...payload]))];
    }
    const frames = [pad([0x10 | (payload.length >> 8), payload.length & 0xff, ...payload.slice(0, 6)])];
    for (let i = 6, seq = 1; i < payload.length; i += 7, seq++) {
      frames.push(pad([0x20 | (seq & 0x0f), ...payload.slice(i, i + 7)]));
    }
    if (this.headers) return frames.map((f) => this.#line(id, f));
    const length = payload.length.toString(16).toUpperCase().padStart(3, '0');
    return [length, ...frames.map((f, i) => `${i.toString(16).toUpperCase()}: ${this.#line(null, f.slice(i ? 1 : 2))}`)];
  }
}
