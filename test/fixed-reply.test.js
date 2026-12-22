import test from 'node:test';
import assert from 'node:assert/strict';
import { Elm } from '../src/elm.js';
import { ObdSession } from '../src/obd/session.js';
import { parseReply } from '../src/obd/parse.js';
import { decodeDtcMessages } from '../src/obd/dtc.js';
import { runProbe } from '../src/bmw/probe.js';
import { dtcSummary } from '../src/ui/faults.js';
import { Transport } from '../src/transport/base.js';

// Adaptador de texto: contesta lo que diga `answer`, siempre con el prompt de un ELM327.
class Scripted extends Transport {
  sent = [];
  constructor(answer) {
    super();
    this.answer = answer;
  }

  async write(text) {
    const command = text.trim();
    this.sent.push(command);
    setTimeout(() => this.emitData(`${this.answer(command)}\r\r>`), 0);
  }
}

// Lo que contestó el lector real (registro de conexión).
const health360 = (command) => (command === 'ATI' ? 'ELM327 v1.4 v100 HEALTH FF FF' : 'Health360');

const open = (answer) => {
  const transport = new Scripted(answer);
  const elm = new Elm(transport);
  return { transport, elm, session: new ObdSession(elm) };
};

test('Health360: la inicialización falla con un error propio y no llega a preguntar al coche', async () => {
  const { transport, session } = open(health360);
  await assert.rejects(session.init(), (error) => {
    assert.equal(error.code, 'NOT_ELM327');
    assert.equal(error.reply, 'Health360');
    assert.match(error.message, /contesta «Health360» a todas las órdenes/);
    return true;
  });
  assert.ok(!transport.sent.includes('0100'));
});

test('Health360: ninguna lectura devuelve un resultado vacío con éxito', async () => {
  const { session } = open(health360);
  for (const family of ['can', 'legacy']) {
    session.family = family;
    await assert.rejects(session.readDtcs(), { code: 'UNRECOGNIZED', message: /«Health360»/ });
    await assert.rejects(session.readStatus(), { code: 'UNRECOGNIZED' });
    await assert.rejects(session.readPid(0x0c), { code: 'UNRECOGNIZED' });
    await assert.rejects(session.clearDtcs(), { code: 'UNRECOGNIZED' });
  }
  assert.equal(await session.readVoltage(), null);
});

test('0100 sin un 41 00 válido no cuenta como coche detectado', async () => {
  for (const reply of ['Health360', '7E8 06 41 20 BE 3E B8 13', '12345', 'OK']) {
    const { session } = open((c) => (c.startsWith('AT') ? (c === 'ATDPN' ? 'A6' : 'OK') : reply));
    await assert.rejects(session.init(), { code: 'UNRECOGNIZED' }, reply);
  }
});

test('configuración: se toleran eco y ? en las opcionales', async () => {
  const { session } = open((c) => {
    if (c === 'ATAT1') return '?';
    if (c === 'ATE0') return 'ATE0\rOK';
    if (c === '0100') return '7E8 06 41 00 BE 3E B8 13';
    if (c === 'ATDPN') return 'A6';
    if (c === 'ATRV') return '12.4V';
    return c === 'ATI' ? 'ELM327 v1.5' : 'OK';
  });
  assert.equal((await session.init()).voltage, '12.4V');
});

test('parseo estricto: líneas que no son datos coherentes', () => {
  const bad = {
    can: ['Health360', '7E8 04 43 01 03 0G', '7E8 04 43 01 03', '', 'SEARCHING...', 'OK',
      '7E8 06 41 00 BE 3E B8 13', '7E8 01 43', '7E8 02 43 02', '7E8 02 43 00\rHealth360', '7E8 10 0A 43 04 03 01 01 71'],
    legacy: ['Health360', '48 6B 12 43 00 00 00 00 00 00 0', '43 00', '48 6B 12 41 00 BE 3E B8 13 CC', '48 6B 12 43 CC'],
  };
  for (const [family, replies] of Object.entries(bad)) {
    for (const reply of replies) assert.throws(() => parseReply(reply, family, 3), { code: 'UNRECOGNIZED' }, reply);
  }
});

test('parseo estricto: NO DATA es «sin respuesta», no «sin averías»', async () => {
  const { session } = open(() => 'NO DATA');
  const result = await session.readDtcs();
  assert.equal(result.stored.noData, true);
  assert.deepEqual(result.stored.ecus, []);
  assert.deepEqual(dtcSummary(result), { isError: true, text: 'El coche no respondió a la lectura de averías confirmadas.' });
  assert.equal(await session.readStatus(), null);
  assert.equal(await session.readPid(0x0c), null);
});

test('una negativa (7F) al modo 03 tampoco es «0 códigos»', async () => {
  const { session } = open((c) => `7E8 03 7F ${c} 11`);
  const summary = dtcSummary(await session.readDtcs());
  assert.equal(summary.isError, true);
  assert.doesNotMatch(summary.text, /0 códigos/);
});

for (const [family, replies] of Object.entries({
  can: { '03': '7E8 02 43 00', '07': '7E8 02 47 00', '0A': '7E8 02 4A 00' },
  legacy: { '03': '48 6B 12 43 00 00 00 00 00 00 C8', '07': '48 6B 12 47 00 00 00 00 00 00 CC', '0A': 'NO DATA' },
})) {
  test(`positiva válida con 0 códigos (${family})`, async () => {
    const { session } = open((c) => replies[c]);
    session.family = family;
    const result = await session.readDtcs();
    assert.equal(result.stored.ecus.length, 1);
    assert.deepEqual(result.stored.ecus[0].codes, []);
    assert.deepEqual(dtcSummary(result), { isError: false, text: 'Lectura completada: 0 códigos.' });
    const messages = parseReply(replies['03'], family, 3);
    assert.equal(decodeDtcMessages(messages, { can: family === 'can', service: 3 }).length, 1);
  });
}

test('prueba BMW: el texto fijo repetido encabeza el resumen', async () => {
  const { elm } = open(health360);
  const { text } = await runProbe((command, options) => elm.command(command, options));
  const summary = text.split('== Resumen automático ==\n')[1];
  assert.equal(summary.split('\n')[0], 'El adaptador devuelve «Health360» a casi todo: no es un ELM327 funcional');
  const normal = await runProbe(async (c) => (c.startsWith('AT') ? 'OK' : 'NO DATA'));
  assert.doesNotMatch(normal.text, /no es un ELM327 funcional/);
});

// Respuestas reales del lector Carly CUA-V200 en un E90 de 2006 (prueba de compatibilidad, v3).
// ATE0/ATL0/ATAT1 con «ERROR 1002» es el peor caso: no se sabe qué contestó a esas tres.
const carlyReal = (command) => ({
  ATZ: 'ELM327 v1.4 v100 HEALTH FF FF', ATI: 'ELM327 v1.4 v100 HEALTH FF FF',
  ATE0: 'ERROR 1002', ATL0: 'ERROR 1002', ATAT1: 'ERROR 1002',
  ATRV: '14.16', ATDPN: 'A5',
  '0100': '86 F1 12 41 00 98 3B 00 11 AE ',
  '0101': '86 F1 12 41 01 00 06 80 80 D1 ',
  '03': '87 F1 12 43 00 00 00 00 00 00 CD ',
  '07': '87 F1 12 47 00 00 00 00 00 00 D1 ',
}[command] ?? (command.startsWith('AT') ? 'OK' : 'NO DATA'));

test('lector Carly real: conecta por línea K, da el voltaje sin «V» y lee 0 códigos de verdad', async () => {
  const { session } = open(carlyReal);
  const info = await session.init();
  assert.equal(info.protocol, '5');
  assert.equal(info.family, 'legacy');
  assert.equal(info.voltage, '14.16 V');
  for (const mode of ['03', '07']) {
    const { messages, noData } = await session.request(mode);
    assert.equal(noData, false);
    assert.deepEqual(messages.map((m) => m.ecu), ['12']);
    assert.equal(decodeDtcMessages(messages, 'legacy', parseInt(mode, 16)).length, 0);
  }
});
