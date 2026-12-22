// Operaciones OBD2 de alto nivel sobre la capa ELM. Sin DOM.
import { ObdError, detectError, parseReply, parseResponse, splitResponses, unrecognized } from './parse.js';
import { BITMAP_PIDS, PID_MAP, decodeMonitors, decodePid, decodeStatus, hex2, supportedFromBitmap } from './pids.js';
import { decodeDtc, decodeDtcMessages } from './dtc.js';

const RESTORE = ['ATE0', 'ATL0', 'ATS0', 'ATH1', 'ATAT1'];
const PROTOCOLS = {
  1: 'SAE J1850 PWM', 2: 'SAE J1850 VPW', 3: 'ISO 9141-2', 4: 'KWP2000 (init lenta)', 5: 'KWP2000 (init rápida)',
  6: 'CAN 11 bits 500 kbit/s', 7: 'CAN 29 bits 500 kbit/s', 8: 'CAN 11 bits 250 kbit/s', 9: 'CAN 29 bits 250 kbit/s',
};

export function describeProtocol(num) {
  if (num === '6') return 'CAN 500 kbit — E90 desde 2007';
  if (['3', '4', '5'].includes(num)) return `Línea K — E90 hasta 2007 (${PROTOCOLS[num]})`;
  return PROTOCOLS[num] ?? `Protocolo ${num || 'desconocido'}`;
}

export function ecuName(ecu) {
  if (ecu === '7E8' || ['10', '11', '12'].includes(ecu)) return 'Motor (DME/DDE)';
  if (ecu === '7E9' || ecu === '18') return 'Caja de cambios (EGS)';
  return `Centralita ${ecu}`;
}

const lastLine = (reply) => reply.trim().split(/[\r\n]+/).at(-1).trim().toUpperCase();

function notElm(text) {
  const error = new ObdError('NOT_ELM327', `Este adaptador no está respondiendo como un ELM327: contesta «${text}» a todas las órdenes `
    + 'y no se ha podido hablar con el coche. Con el lector de Carly ha pasado alguna vez: pon el contacto, '
    + 'cierra la app de Carly, desconecta y vuelve a conectar.');
  error.reply = text;
  return error;
}

export class ObdSession {
  constructor(elm) {
    this.elm = elm;
    this.family = 'can';
    this.protocol = null;
  }

  async init({ onStep = () => {}, firstTimeout = 12000, protocol = '0' } = {}) {
    onStep('Reiniciando el adaptador…');
    // ATZ puede devolver basura o no contestar en algunos clones: no es fatal.
    await this.elm.command('ATZ', { timeout: Math.max(this.elm.timeout, 5000) }).catch((e) => {
      if (e.code === 'DISCONNECTED' || e.code === 'WRITE') throw e;
    });
    onStep('Configurando el adaptador…');
    let answered = 0;
    let headers = null; // respuesta a ATH1
    const repeats = new Map(); // texto que no es OK ni ? -> órdenes que lo han recibido
    for (const cmd of RESTORE.concat(`ATSP${protocol}`)) {
      try {
        const reply = await this.elm.command(cmd);
        answered++;
        if (cmd === 'ATH1') headers = reply;
        const text = reply.trim().replace(/\s*[\r\n]+\s*/g, ' | ');
        // Un «ERROR 1002» repetido es un adaptador que rechaza órdenes opcionales, no uno que no entiende nada.
        if (text && !['OK', '?'].includes(lastLine(reply)) && !detectError(reply)) repeats.set(text, (repeats.get(text) ?? 0) + 1);
      } catch (e) {
        if (e.code !== 'TIMEOUT') throw e;
        if (!answered) {
          throw new ObdError('NO_ADAPTER', 'El adaptador no responde a comandos ELM327. Copia el informe de conexión.');
        }
      }
    }
    for (const [text, count] of repeats) {
      if (count >= 3) throw notElm(text.slice(0, 80));
    }
    // Sin cabeceras no se puede saber qué centralita contesta.
    if (headers !== null && lastLine(headers) !== 'OK') throw unrecognized(headers);
    const adapter = (await this.#optional('ATI')) ?? 'Desconocido';
    const voltage = await this.readVoltage();

    onStep('Buscando el protocolo del coche (puede tardar unos segundos)…');
    const reply = await this.elm.command('0100', { timeout: Math.max(firstTimeout, this.elm.timeout) });
    const error = detectError(reply);
    if (error) {
      throw new ObdError(error, error === 'NO_DATA'
        ? 'El coche no responde. Comprueba que el contacto está puesto.'
        : undefined);
    }
    let num = ((await this.#optional('ATDPN')) ?? '').replace(/\s/g, '').toUpperCase();
    if (num.length > 1 && num.startsWith('A')) num = num.slice(1);
    if (!/^[0-9A-C]$/.test(num)) num = '';
    this.protocol = num;
    if (num) this.family = '6789'.includes(num) ? 'can' : 'legacy';
    else this.family = parseResponse(reply, 'can').some((m) => /^(7E|18DA)/.test(m.ecu)) ? 'can' : 'legacy';
    // Solo hay coche si alguna centralita contesta 41 00 con su mapa de PIDs.
    if (!parseResponse(reply, this.family).some((m) => m.bytes[0] === 0x41 && m.bytes[1] === 0x00 && m.bytes.length >= 6)) {
      throw unrecognized(reply);
    }
    return { adapter, voltage, protocol: num, family: this.family, protocolName: describeProtocol(num) };
  }

  /** Vuelve a fijar el formato que espera el analizador (tras usar el terminal). */
  async restore() {
    for (const cmd of RESTORE) await this.elm.command(cmd).catch(() => {});
  }

  async #optional(cmd) {
    try {
      const reply = await this.elm.command(cmd);
      return detectError(reply) ? null : reply.trim() || null;
    } catch (e) {
      if (e.code === 'DISCONNECTED') throw e;
      return null;
    }
  }

  async readVoltage() {
    const reply = await this.#optional('ATRV');
    // Algunos adaptadores (el de Carly) devuelven el número sin la «V».
    const match = reply && /^(\d+(?:\.\d+)?)\s*V?$/i.exec(reply);
    if (!match) return null;
    return /V$/i.test(reply) ? reply : `${match[1]} V`;
  }

  /** Petición OBD. NO DATA no es un error: devuelve noData. Lo que no se entiende, sí lo es. */
  async request(hex, options) {
    const reply = await this.elm.command(hex, options);
    const error = detectError(reply);
    if (error === 'NO_DATA') return { messages: [], noData: true };
    if (error) throw new ObdError(error);
    return { messages: parseReply(reply, this.family, parseInt(hex.slice(0, 2), 16)), noData: false };
  }

  async readSupported() {
    const supported = new Set();
    for (const base of BITMAP_PIDS) {
      let messages;
      try {
        ({ messages } = await this.request(`01${hex2(base)}`));
      } catch (error) {
        // Sin el primer bloque no hay conexión; los siguientes solo añaden datos.
        if (!base || error.code !== 'UNRECOGNIZED') throw error;
        break;
      }
      for (const { bytes } of messages) {
        if (bytes[0] === 0x41 && bytes[1] === base && bytes.length >= 6) {
          supportedFromBitmap(base, bytes.slice(2, 6)).forEach((p) => supported.add(p));
        }
      }
      if (!supported.has(base + 0x20)) break;
    }
    return supported;
  }

  /** Valor de un PID; si responden varias centralitas manda la del motor (dirección más baja). */
  async readPid(pid) {
    const { messages } = await this.request(`01${hex2(pid)}`);
    const hit = messages
      .filter((m) => m.bytes[0] === 0x41 && m.bytes[1] === pid)
      .sort((a, b) => a.ecu.localeCompare(b.ecu))[0];
    return hit ? decodePid(pid, hit.bytes.slice(2)) : null;
  }

  async readStatus() {
    const { messages } = await this.request('0101');
    const all = messages
      .filter((m) => m.bytes[0] === 0x41 && m.bytes[1] === 0x01 && m.bytes.length > 2)
      .map((m) => ({ ecu: m.ecu, ...decodeStatus(m.bytes.slice(2)), monitors: decodeMonitors(m.bytes.slice(2)) }));
    if (!all.length) return null;
    return { mil: all.some((s) => s.mil), count: all.reduce((n, s) => n + s.count, 0), ecus: all };
  }

  /**
   * Modo 02, trama 00. NO DATA o un «ERROR» del lector significan que el coche no lo ofrece: null.
   * Devuelve las positivas al PID pedido (puede no haber ninguna si el coche contesta 7F).
   */
  async #freezeRequest(pid) {
    const reply = await this.elm.command(`02${hex2(pid)}00`);
    const error = detectError(reply);
    if (error === 'NO_DATA' || error === 'ERROR') return null;
    if (error) throw new ObdError(error);
    const messages = parseReply(reply, this.family, 0x02);
    const positive = messages.filter((m) => m.bytes[0] === 0x42);
    const hits = positive.filter((m) => m.bytes[1] === pid && m.bytes[2] === 0x00 && m.bytes.length > 3);
    if (positive.length && !hits.length) throw unrecognized(reply);
    return { hits: hits.sort((a, b) => a.ecu.localeCompare(b.ecu)), reply };
  }

  /** Avería que provocó la captura de datos congelados: {ecu, code}, o null si no hay. */
  async readFreezeDtc() {
    const result = await this.#freezeRequest(0x02);
    if (!result) return null;
    if (result.hits.some((m) => m.bytes.length < 5)) throw unrecognized(result.reply);
    const hit = result.hits.find((m) => m.bytes[3] || m.bytes[4]);
    return hit ? { ecu: hit.ecu, code: decodeDtc(hit.bytes[3], hit.bytes[4]) } : null;
  }

  /** PIDs que la centralita `ecu` guardó en la trama 00. */
  async #readFreezeSupported(ecu) {
    const supported = new Set();
    for (const base of BITMAP_PIDS) {
      let result;
      try {
        result = await this.#freezeRequest(base);
      } catch (error) {
        // Como en el modo 01: sin el primer bloque no hay nada; los siguientes solo añaden datos.
        if (!base || error.code === 'DISCONNECTED') throw error;
        break;
      }
      const hit = result?.hits.find((m) => m.ecu === ecu && m.bytes.length >= 7);
      if (hit) supportedFromBitmap(base, hit.bytes.slice(3, 7)).forEach((p) => supported.add(p));
      if (!supported.has(base + 0x20)) break;
    }
    return supported;
  }

  /** Valores congelados que la app sabe decodificar. Un PID que falle se omite. */
  async readFreezeFrame(ecu, { onProgress = () => {} } = {}) {
    const pids = [...await this.#readFreezeSupported(ecu)].filter((p) => PID_MAP.has(p));
    const values = [];
    for (const [i, pid] of pids.entries()) {
      onProgress(i + 1, pids.length);
      try {
        const hit = (await this.#freezeRequest(pid))?.hits.find((m) => m.ecu === ecu);
        const value = hit ? decodePid(pid, hit.bytes.slice(3)) : null;
        if (value !== null) values.push({ pid, value });
      } catch (error) {
        if (error.code === 'DISCONNECTED') throw error;
      }
    }
    return values;
  }

  async readDtcMode(service) {
    const { messages, noData } = await this.request(hex2(service));
    const { negative } = splitResponses(messages, service);
    const ecus = decodeDtcMessages(messages, { can: this.family === 'can', service });
    return { ecus, negative, noData: noData || (!ecus.length && !negative.length) };
  }

  async readDtcs() {
    return {
      stored: await this.readDtcMode(0x03),
      pending: await this.readDtcMode(0x07),
      permanent: await this.readDtcMode(0x0a),
    };
  }

  /** Modo 04: lo único que la app escribe en el coche. */
  async clearDtcs() {
    const reply = await this.elm.command('04', { timeout: Math.max(10000, this.elm.timeout) });
    const error = detectError(reply);
    if (error) throw new ObdError(error);
    const { positive, negative } = splitResponses(parseReply(reply, this.family, 0x04), 0x04);
    return { ok: positive.length > 0 && negative.length === 0, positive, negative };
  }

  async readVin() {
    const { messages } = await this.request('0902');
    const parts = messages
      .filter((m) => m.bytes[0] === 0x49 && m.bytes[1] === 0x02)
      .sort((a, b) => a.ecu.localeCompare(b.ecu));
    if (!parts.length) return null;
    const own = parts.filter((m) => m.ecu === parts[0].ecu);
    // CAN: un solo mensaje. Línea K: varios, numerados en el tercer byte.
    if (this.family !== 'can') own.sort((a, b) => a.bytes[2] - b.bytes[2]);
    const chars = (this.family === 'can' ? own.slice(0, 1) : own)
      .flatMap((m) => m.bytes.slice(3))
      .filter((c) => c > 0x20 && c < 0x7f);
    const vin = String.fromCharCode(...chars);
    return vin.length === 17 ? vin : null;
  }
}
