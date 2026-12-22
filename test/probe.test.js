import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Elm } from '../src/elm.js';
import { ObdSession } from '../src/obd/session.js';
import { SimulatorTransport } from '../src/transport/simulator.js';
import { ALL_COMMANDS, APP_VERSION, classify, reinitSession, RESTORE_COMMANDS, runProbe } from '../src/bmw/probe.js';
import { dtcNotes } from '../src/ui/faults.js';

const BLOCKS = ['== A.', '== B.', '== C1.', '== C2.', '== C3.', '== D.', '== E.', '== Resumen automático =='];

const forbidden = (command) => {
  const c = command.replace(/\s/g, '').toUpperCase();
  if (c.startsWith('AT')) return /^ATPP.*(SV|ON)/.test(c);
  return c === '04' || /^(14|2E|3B|31|27|10)/.test(c);
};

async function open(profile) {
  const transport = new SimulatorTransport({ profile, delayScale: 0, chunking: false });
  await transport.connect();
  const elm = new Elm(transport);
  const session = new ObdSession(elm);
  await session.init();
  const sent = [];
  const send = (command, options) => {
    sent.push(command);
    return elm.command(command, options);
  };
  return { transport, elm, session, sent, send };
}

for (const profile of ['can', 'kline']) {
  test(`prueba BMW (${profile}): termina, lleva todos los bloques y deja la sesión usable`, async () => {
    const { transport, session, sent, send } = await open(profile);
    const progress = [];
    const result = await runProbe(send, {
      reinit: (protocol) => reinitSession(session, protocol),
      onProgress: (step, total) => progress.push([step, total]),
      adapter: transport.info.name,
    });
    for (const block of BLOCKS) assert.ok(result.text.includes(block), block);
    assert.ok(result.restored && !result.cancelled);
    assert.match(result.text, /Chip: ATI = ELM327 V1\.5; STI = \?/);
    assert.match(result.text, new RegExp(`Protocolo OBD genérico: ${profile === 'can' ? 6 : 3} `));
    assert.match(result.text, profile === 'can' ? /C1: omitido/ : /C1: identificación: sin respuesta o error \(NO DATA\)/);
    assert.deepEqual(sent.slice(-RESTORE_COMMANDS.length), RESTORE_COMMANDS);
    const [last, total] = progress.at(-1);
    assert.equal(last, total);
    assert.ok(progress.every(([step], i) => step <= total && (!i || step >= progress[i - 1][0])));
    assert.deepEqual(sent.filter(forbidden), []);
    assert.ok((await session.readDtcs()).stored.ecus.length);
    assert.ok((await session.readPid(0x0c)) > 500);
    await transport.disconnect();
  });
}

test('prueba BMW: al cancelar se restaura igualmente', async () => {
  for (const stopAt of ['ATI', 'ATIIA 12', 'ATCEA 12']) {
    const { transport, session, sent, send } = await open('can');
    const controller = new AbortController();
    const result = await runProbe((command, options) => {
      if (command === stopAt) controller.abort();
      return send(command, options);
    }, { signal: controller.signal, reinit: (protocol) => reinitSession(session, protocol) });
    assert.ok(result.cancelled && result.restored);
    assert.match(result.text, /PRUEBA CANCELADA/);
    assert.ok(!sent.includes('ATCAF0'));
    assert.deepEqual(sent.slice(-RESTORE_COMMANDS.length), RESTORE_COMMANDS);
    assert.equal(sent.includes('ATIIA 33'), stopAt !== 'ATI'); // si se tocó ATIIA, se deshace
    assert.equal((await session.readStatus()).mil, true);
    await transport.disconnect();
  }
});

test('prueba BMW: los fallos se anotan y se continúa; si el CAN no responde se omiten direcciones', async () => {
  const sent = [];
  const result = await runProbe(async (command) => {
    sent.push(command);
    if (command === 'STI') throw Object.assign(new Error('El adaptador no ha respondido a tiempo.'), { code: 'TIMEOUT' });
    if (command === '1A 80') return 'CAN ERROR';
    return command === 'ATDPN' ? 'A5' : '?';
  });
  assert.match(result.text, /ERROR: El adaptador no ha respondido a tiempo\./);
  assert.ok(sent.includes('18 02 FF FF') && sent.includes('ATCAF0'));
  assert.ok(sent.includes('ATCEA 12') && !sent.includes('ATCEA 00'));
});

test('prueba BMW: ningún comando de la lista escribe ni borra', () => {
  assert.ok(ALL_COMMANDS.length > 40);
  assert.deepEqual(ALL_COMMANDS.filter(forbidden), []);
});

test('prueba BMW: reconoce respuestas positivas y negativas', () => {
  const positive = 'respuesta positiva';
  assert.equal(classify('BUS INIT: OK\r80 F1 12 04 5A 80 00 00 61', 0x1a), positive);
  assert.equal(classify('B8 F1 12 58 00 13', 0x18), positive);
  assert.equal(classify('612 F1 10 3B 5A 80 00 00', 0x1a), positive);
  assert.equal(classify('612 F1 02 58 00', 0x18), positive);
  assert.equal(classify('83 F1 12 7F 1A 11 30', 0x1a), 'respuesta negativa (7F)');
  assert.equal(classify('NO DATA', 0x1a), 'sin respuesta o error (NO DATA)');
});

test('la versión del informe coincide con la del service worker', async () => {
  const sw = await readFile(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, new RegExp(`VERSION = '${APP_VERSION}'`));
});

test('averías: el modo 0A rechazado solo deja una nota discreta', () => {
  const empty = { ecus: [], negative: [], noData: false };
  const rejected = { ecus: [], negative: [{ ecu: '12', message: 'servicio no soportado' }], noData: false };
  const silent = { ecus: [], negative: [], noData: true };
  const note = 'Este coche no guarda averías permanentes (modo 0A); es normal en coches anteriores a 2010.';
  for (const permanent of [rejected, silent]) {
    assert.deepEqual(dtcNotes({ stored: empty, pending: empty, permanent }), [note]);
  }
  const notes = dtcNotes({ stored: rejected, pending: silent, permanent: empty });
  assert.equal(notes.length, 2);
  assert.match(notes[0], /rechaza la lectura de averías confirmadas/);
  assert.match(notes[1], /Sin respuesta para las averías pendientes/);
});
