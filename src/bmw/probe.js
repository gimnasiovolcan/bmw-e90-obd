// Prueba de compatibilidad BMW: qué chip es el adaptador y qué buses y peticiones acepta el coche.
// Sin DOM y SOLO LECTURA: nada de borrar, escribir, codificar ni cambiar de sesión.
import { cleanLines, detectError } from '../obd/parse.js';
import { describeProtocol } from '../obd/session.js';

// Debe coincidir con VERSION de sw.js (lo comprueba una prueba).
export const APP_VERSION = 'v5';
const TIMEOUT = 12000; // la inicialización a 5 baudios tarda

export const IDENTIFY = ['ATI', 'AT@1', 'AT@2', 'STI', 'STDI', 'ATRV', 'ATIGN', 'ATDP', 'ATDPN'];
export const GENERIC = ['ATH1', 'ATS1', '0100', '0101', '03', '07', '0902'];
export const KLINE_CURRENT = ['ATSH 82 12 F1', '1A 80', '18 02 FF FF'];
export const KLINE_FAST = ['ATSP5', 'ATSH 82 12 F1', 'ATFI', '1A 80', '18 02 FF FF'];
export const KLINE_SLOW = ['ATSP4', 'ATIIA 12', 'ATSH 82 12 F1', 'ATSI', '1A 80'];
export const KLINE_END = ['ATIIA 33'];
export const DCAN_SETUP = ['ATSP6', 'ATH1', 'ATCAF1', 'ATSH 6F1', 'ATFCSH 6F1'];
export const DCAN_ADDRESSES = ['12', '00', '40', '60'];
export const dcanAddress = (aa) => [`ATCEA ${aa}`, `ATCRA 6${aa}`, `ATFCSD ${aa} 30 00 00`, 'ATFCSM1', '1A 80'];
// ATFCSD se repite porque el bucle anterior deja el control de flujo apuntando a otra dirección.
export const DCAN_RAW = ['ATCEA', 'ATCAF0', 'ATCRA 612', 'ATFCSD 12 30 00 00', '12 02 1A 80 FF FF FF FF'];
export const RESTORE_COMMANDS = ['ATCEA', 'ATCRA', 'ATFCSM0', 'ATCAF1', 'ATD'];

export const ALL_COMMANDS = [
  ...IDENTIFY, ...GENERIC, ...KLINE_CURRENT, ...KLINE_FAST, ...KLINE_SLOW, ...KLINE_END,
  ...DCAN_SETUP, ...DCAN_ADDRESSES.flatMap(dcanAddress), ...DCAN_RAW, ...RESTORE_COMMANDS,
];

/**
 * Vuelve a la inicialización normal de la app. Si la búsqueda automática no encuentra el coche,
 * se repite fijando el protocolo que había antes de la prueba.
 */
export async function reinitSession(session, protocol) {
  try {
    return await session.init();
  } catch (error) {
    if (!protocol || protocol === '0' || error.code === 'DISCONNECTED' || error.code === 'NOT_ELM327') throw error;
    return session.init({ protocol });
  }
}

/** Qué dice la respuesta a un servicio KWP: positiva, negativa (7F) o nada útil. */
export function classify(reply, service) {
  const lines = cleanLines(reply)
    .map((l) => l.replace(/\s+/g, ''))
    .filter((l) => /^[0-9A-F]+$/.test(l))
    .map((l) => (l.length % 2 ? l.slice(3) : l).match(/../g)?.map((b) => parseInt(b, 16)) ?? []);
  // El servicio va tras la cabecera: línea K (3 o 4 bytes) o dirección extendida y PCI en CAN.
  const found = (test) => lines.some((b) => [1, 2, 3, 4].some((i) => test(b, i)));
  const positive = service === 0x1a
    ? found((b, i) => b[i] === 0x5a && b[i + 1] === 0x80)
    : found((b, i) => i > 1 && b[i] === 0x58);
  if (positive) return 'respuesta positiva';
  if (found((b, i) => b[i] === 0x7f && b[i + 1] === service)) return 'respuesta negativa (7F)';
  const error = detectError(reply);
  return `sin respuesta o error (${error ? cleanLines(reply).join(' | ') : 'respuesta no reconocida'})`;
}

const oneLine = (reply) => (reply === undefined ? 'sin respuesta' : cleanLines(reply).join(' | ') || 'vacía');

/** Texto que el adaptador repite a casi todo (salvo OK, ? y los mensajes de error ELM), o null. */
export function fixedReply(replies) {
  const answered = [...replies].filter((r) => r !== undefined);
  const counts = new Map();
  for (const reply of answered) {
    const text = reply.trim().replace(/\s*[\r\n]+\s*/g, ' | ');
    if (!text || /^(OK|\?)$/i.test(text) || detectError(reply)) continue;
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const [text, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return count >= 3 && count > answered.length / 2 ? text : null;
}

/**
 * @param {(command: string, options: {timeout: number}) => Promise<string>} send
 * @param {object} [options]
 * @param {(protocol: string) => Promise<unknown>} [options.reinit] inicialización normal tras la prueba
 * @param {AbortSignal} [options.signal] cancela entre comandos; la restauración se hace igualmente
 * @param {(step: number, total: number) => void} [options.onProgress]
 * @returns {Promise<{text: string, cancelled: boolean, restored: boolean}>}
 */
export async function runProbe(send, {
  reinit, signal, onProgress = () => {}, adapter = 'desconocido', userAgent = globalThis.navigator?.userAgent,
  now = new Date(), timeout = TIMEOUT,
} = {}) {
  const out = [
    'Prueba de compatibilidad BMW (solo lectura)',
    `Fecha: ${now.toLocaleString('es-ES')} (${now.toISOString()})`,
    `Versión de la app: ${APP_VERSION}`,
    `Navegador: ${userAgent ?? 'desconocido'}`,
    `Adaptador: ${adapter}`,
  ];
  const total = ALL_COMMANDS.length + 1; // + inicialización final
  let step = 0;
  let lost = false;
  let protocol = '';
  const replies = new Map(); // 'bloque comando' -> respuesta
  const stopped = () => lost || signal?.aborted;
  const advance = (n = 1) => {
    step += n;
    onProgress(step, total);
  };

  async function ask(block, command) {
    advance();
    const started = Date.now();
    let reply;
    let failure = '';
    try {
      reply = await send(command, { timeout });
    } catch (error) {
      failure = `ERROR: ${error.message}`;
      if (error.code === 'DISCONNECTED') lost = true;
    }
    out.push(`> ${command}  (${Date.now() - started} ms)`);
    for (const line of failure ? [failure] : reply.split(/[\r\n]+/)) out.push(`    ${line}`);
    replies.set(`${block} ${command}`, reply);
    return reply;
  }

  async function run(block, commands) {
    for (const command of commands) {
      if (stopped()) return;
      await ask(block, command);
    }
  }

  const title = (text) => out.push('', `== ${text} ==`);
  const omit = (count, why) => {
    out.push(`(omitido: ${why})`);
    advance(count);
  };

  let iiaChanged = false;
  const addresses = [];
  let c1Done = false;

  const blocks = [
    ['A. Identificación', async () => {
      await run('A', IDENTIFY);
      protocol = (replies.get('A ATDPN') ?? '').replace(/\s/g, '').toUpperCase();
      if (protocol.length > 1 && protocol.startsWith('A')) protocol = protocol.slice(1);
      if (!/^[0-9A-C]$/.test(protocol)) protocol = '';
    }],
    ['B. OBD genérico en crudo', () => run('B', GENERIC)],
    ['C1. KWP al motor por el protocolo actual', async () => {
      if (!['3', '4', '5'].includes(protocol)) return omit(KLINE_CURRENT.length, 'el protocolo actual no es línea K');
      c1Done = true;
      await run('C1', KLINE_CURRENT);
    }],
    ['C2. KWP al motor con inicialización rápida', () => run('C2', KLINE_FAST)],
    ['C3. KWP al motor con inicialización a 5 baudios', async () => {
      iiaChanged = true;
      await run('C3', KLINE_SLOW);
      if (stopped()) return;
      await run('C3', KLINE_END);
      iiaChanged = false;
    }],
    ['D. D-CAN BMW (500k, direccionamiento extendido, tester 6F1)', async () => {
      await run('D', DCAN_SETUP);
      for (const [i, aa] of DCAN_ADDRESSES.entries()) {
        if (stopped()) return;
        out.push(`-- Dirección ${aa}`);
        await run(`D${aa}`, dcanAddress(aa));
        if (stopped()) return;
        addresses.push(aa);
        if (!i && /CAN ERROR|UNABLE TO CONNECT|BUS INIT/i.test(replies.get(`D${aa} 1A 80`) ?? '')) {
          omit((DCAN_ADDRESSES.length - 1) * dcanAddress(aa).length, 'resto de direcciones; el bus CAN no responde');
          break;
        }
      }
      if (stopped()) return;
      out.push('-- Dirección 12 sin formateo automático');
      await run('DRAW', DCAN_RAW);
    }],
  ];

  let restored = true;
  try {
    for (const [name, block] of blocks) {
      if (stopped()) break;
      title(name);
      await block();
    }
  } finally {
    const cancelled = signal?.aborted && !lost;
    if (cancelled) out.push('', 'PRUEBA CANCELADA por el usuario. El informe está incompleto.');
    if (lost) out.push('', 'CONEXIÓN PERDIDA durante la prueba. El informe está incompleto.');
    title('E. Restauración');
    step = total - RESTORE_COMMANDS.length - 1;
    for (const command of [...(iiaChanged ? KLINE_END : []), ...RESTORE_COMMANDS]) await ask('E', command);
    if (reinit) {
      try {
        await reinit(protocol);
        out.push('Inicialización normal de la app: correcta.');
      } catch (error) {
        restored = false;
        out.push(`Inicialización normal de la app: HA FALLADO (${error.message}). Desconecta y vuelve a conectar.`);
      }
    }
    onProgress(total, total);
  }

  const kwp = (block, command, service) => (replies.has(`${block} ${command}`)
    ? classify(replies.get(`${block} ${command}`) ?? '', service) : 'no probado');
  const both = (block) => `identificación: ${kwp(block, '1A 80', 0x1a)}; averías: ${kwp(block, '18 02 FF FF', 0x18)}`;
  title('Resumen automático');
  const fixed = fixedReply(replies.values());
  if (fixed) out.push(`El adaptador devuelve «${fixed}» a casi todo: no es un ELM327 funcional`);
  out.push(
    `Chip: ATI = ${oneLine(replies.get('A ATI'))}; STI = ${oneLine(replies.get('A STI'))}`,
    `Protocolo OBD genérico: ${protocol && protocol !== '0' ? `${protocol} (${describeProtocol(protocol)})` : 'no detectado'}`,
    `C1: ${c1Done ? both('C1') : 'omitido'}`,
    `C2: ${both('C2')}`,
    `C3: identificación: ${kwp('C3', '1A 80', 0x1a)}`,
    ...(addresses.length
      ? addresses.map((aa) => `D, dirección ${aa}: ${kwp(`D${aa}`, '1A 80', 0x1a)}`)
      : ['D: no probado']),
    `D, dirección 12 sin formateo: ${kwp('DRAW', '12 02 1A 80 FF FF FF FF', 0x1a)}`,
  );

  return { text: out.join('\n'), cancelled: Boolean(signal?.aborted), restored };
}
