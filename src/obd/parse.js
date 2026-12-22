// Lógica pura: texto del adaptador ELM327 -> bytes de servicio por centralita.

export const ERRORES = {
  NO_DATA: 'Sin datos: la centralita no ha respondido a esa petición.',
  UNABLE_TO_CONNECT: 'No se puede conectar con el coche. Comprueba que el contacto está puesto y el lector bien enchufado.',
  BUS_INIT: 'Ha fallado la inicialización de la línea K. Quita el contacto, espera 10 segundos y vuelve a ponerlo.',
  CAN_ERROR: 'Error en el bus CAN. Comprueba el contacto y el enchufe del lector.',
  BUS_ERROR: 'Error en el bus del vehículo.',
  BUS_BUSY: 'El bus del vehículo está ocupado.',
  STOPPED: 'El adaptador ha interrumpido la petición (STOPPED).',
  BUFFER_FULL: 'Se ha llenado el búfer del adaptador.',
  DATA_ERROR: 'Datos recibidos con errores.',
  LV_RESET: 'El adaptador se ha reiniciado por baja tensión.',
  UNKNOWN_COMMAND: 'El adaptador no reconoce el comando (?).',
  ERROR: 'El adaptador ha devuelto un error.',
};

export class ObdError extends Error {
  constructor(code, message = ERRORES[code] ?? ERRORES.ERROR) {
    super(message);
    this.name = 'ObdError';
    this.code = code;
  }
}

/** Líneas útiles de una respuesta: sin vacías, sin SEARCHING ni BUS INIT correcto. */
export function cleanLines(raw) {
  return String(raw)
    .replace(/\0/g, '')
    .replace(/>/g, '')
    .split(/[\r\n]+/)
    .map((l) => l.trim().toUpperCase())
    .map((l) => l.replace(/^SEARCHING\.*/, '').replace(/^BUS INIT:\s*(\.\.\.)?\s*OK/, '').trim())
    .filter(Boolean);
}

/** Devuelve el código de error presente en la respuesta, o null. */
export function detectError(raw) {
  for (const line of cleanLines(raw)) {
    if (line.includes('UNABLE TO CONNECT')) return 'UNABLE_TO_CONNECT';
    if (line.startsWith('BUS INIT') && line.includes('ERROR')) return 'BUS_INIT';
    if (line.includes('CAN ERROR')) return 'CAN_ERROR';
    if (line.includes('BUS ERROR')) return 'BUS_ERROR';
    if (line.includes('BUS BUSY')) return 'BUS_BUSY';
    if (line.includes('BUFFER FULL')) return 'BUFFER_FULL';
    if (line.includes('STOPPED')) return 'STOPPED';
    if (line.includes('NO DATA')) return 'NO_DATA';
    if (line.includes('LV RESET')) return 'LV_RESET';
    if (line.includes('DATA ERROR') || line.includes('RX ERROR')) return 'DATA_ERROR';
    if (line === '?') return 'UNKNOWN_COMMAND';
    if (/\bERR(OR|\d\d)\b/.test(line)) return 'ERROR';
  }
  return null;
}

const toBytes = (hex) => hex.match(/../g).map((h) => parseInt(h, 16));

function hexLines(raw) {
  return cleanLines(raw)
    .map((l) => l.replace(/\s+/g, ''))
    .filter((l) => /^[0-9A-F]+$/.test(l));
}

// `bad` recibe las líneas que no se pueden interpretar (parseResponse las ignora).
function parseCan(lines, bad = () => {}) {
  const out = [];
  const pending = new Map();
  for (const line of lines) {
    // 11 bits: cabecera de 3 dígitos (longitud total impar). 29 bits: 8 dígitos (par).
    const headerLen = line.length % 2 === 1 ? 3 : 8;
    if (line.length < headerLen + 4) {
      bad(line);
      continue;
    }
    const ecu = line.slice(0, headerLen);
    const data = toBytes(line.slice(headerLen));
    const type = data[0] >> 4;
    if (type === 0) {
      const len = data[0] & 0x0f;
      if (len > 0 && data.length > len) out.push({ ecu, bytes: data.slice(1, 1 + len) });
      else bad(line);
    } else if (type === 1) {
      const length = ((data[0] & 0x0f) << 8) | data[1];
      pending.set(ecu, { length, bytes: data.slice(2), next: 1, line });
    } else if (type === 2) {
      const msg = pending.get(ecu);
      if (!msg) {
        bad(line);
        continue;
      }
      if ((data[0] & 0x0f) !== msg.next) {
        bad(line);
        pending.delete(ecu); // trama perdida: mejor descartar que inventar datos
        continue;
      }
      msg.next = (msg.next + 1) & 0x0f;
      msg.bytes.push(...data.slice(1));
      if (msg.bytes.length >= msg.length) {
        out.push({ ecu, bytes: msg.bytes.slice(0, msg.length) });
        pending.delete(ecu);
      }
    } else if (type !== 3) { // 3 = control de flujo, no lleva datos
      bad(line);
    }
  }
  for (const { line } of pending.values()) bad(line); // mensaje incompleto
  return out;
}

// K-line: 3 bytes de cabecera + datos + checksum. Cada línea es un mensaje independiente.
function parseLegacy(lines, bad = () => {}) {
  const out = [];
  for (const line of lines) {
    if (line.length % 2 !== 0 || line.length < 10) {
      bad(line);
      continue;
    }
    const bytes = toBytes(line);
    out.push({ ecu: line.slice(4, 6), bytes: bytes.slice(3, -1) });
  }
  return out;
}

/**
 * @param {string} raw respuesta del adaptador (con cabeceras, ATH1)
 * @param {'can'|'legacy'} family
 * @returns {{ecu: string, bytes: number[]}[]}
 */
export function parseResponse(raw, family) {
  const lines = hexLines(raw);
  return family === 'can' ? parseCan(lines) : parseLegacy(lines);
}

export function unrecognized(raw) {
  const text = String(raw).replace(/[\0>]/g, '').trim().replace(/\s*[\r\n]+\s*/g, ' | ').slice(0, 80);
  return new ObdError('UNRECOGNIZED', `Respuesta no reconocida del adaptador: «${text || '(vacía)'}»`);
}

// Una positiva de averías sin sus bytes de datos no puede contar como «0 códigos».
function completeDtcs(bytes, family) {
  if (family !== 'can') return bytes.length >= 3;
  return bytes.length >= 2 && bytes.length >= 2 + bytes[1] * 2;
}

/**
 * Como parseResponse, pero para creerse una respuesta: todas las líneas deben ser datos
 * hexadecimales coherentes del servicio pedido (positiva o 7F). Si no, lanza UNRECOGNIZED.
 */
export function parseReply(raw, family, service) {
  const lines = cleanLines(raw).map((l) => l.replace(/\s+/g, ''));
  let valid = lines.length > 0 && lines.every((l) => /^[0-9A-F]+$/.test(l));
  const bad = () => { valid = false; };
  const messages = !valid ? [] : family === 'can' ? parseCan(lines, bad) : parseLegacy(lines, bad);
  for (const { bytes } of messages) {
    if (bytes[0] === 0x7f) {
      if (bytes.length < 3 || bytes[1] !== service) bad();
    } else if (bytes[0] !== service + 0x40) {
      bad();
    } else if ([0x03, 0x07, 0x0a].includes(service) && !completeDtcs(bytes, family)) {
      bad();
    }
  }
  if (!valid) throw unrecognized(raw);
  return messages;
}

export const NRC = {
  0x10: 'rechazo general',
  0x11: 'servicio no soportado',
  0x12: 'subfunción no soportada',
  0x21: 'centralita ocupada, repite la petición',
  0x22: 'condiciones no correctas (para el motor y deja el contacto puesto)',
  0x31: 'petición fuera de rango',
  0x33: 'acceso denegado',
  0x78: 'respuesta pendiente',
};

/** Separa respuestas positivas (SID+0x40) de negativas (7F sid nrc) para un servicio. */
export function splitResponses(messages, service) {
  const positive = messages.filter((m) => m.bytes[0] === service + 0x40);
  const negative = messages
    .filter((m) => m.bytes[0] === 0x7f && m.bytes[1] === service && m.bytes[2] !== 0x78)
    .map((m) => ({
      ecu: m.ecu,
      sid: m.bytes[1],
      nrc: m.bytes[2],
      message: NRC[m.bytes[2]] ?? `código 0x${(m.bytes[2] ?? 0).toString(16)}`,
    }));
  return { positive, negative };
}
