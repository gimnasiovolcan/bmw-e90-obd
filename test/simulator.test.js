import test from 'node:test';
import assert from 'node:assert/strict';
import { Elm } from '../src/elm.js';
import { ObdSession } from '../src/obd/session.js';
import { SIM_VIN, SimulatorTransport } from '../src/transport/simulator.js';
import { Transport } from '../src/transport/base.js';

// Generador determinista para que el troceado aleatorio sea reproducible.
function seeded(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

async function open(profile, seed = 1) {
  const transport = new SimulatorTransport({ profile, delayScale: 0, chunking: true, random: seeded(seed) });
  await transport.connect();
  const elm = new Elm(transport);
  return { transport, elm, session: new ObdSession(elm) };
}

const codes = (mode) => Object.fromEntries(mode.ecus.map((e) => [e.ecu, e.codes]));

for (const [profile, expected] of Object.entries({
  can: {
    protocol: '6', family: 'can',
    stored: { '7E8': ['P0301', 'P0171', 'P0128', 'P1083'], '7E9': ['P0715'] },
    pending: { '7E8': ['P0302'], '7E9': [] },
    empty: { '7E8': [], '7E9': [] },
  },
  kline: {
    protocol: '3', family: 'legacy',
    stored: { 12: ['P0301', 'P0171', 'P0128', 'P1083'] },
    pending: { 12: ['P0302'] },
    empty: { 12: [] },
  },
})) {
  test(`extremo a extremo (${profile}): iniciar, leer, borrar, releer y leer un PID`, async () => {
    const { transport, session } = await open(profile);
    const info = await session.init();
    assert.equal(info.protocol, expected.protocol);
    assert.equal(info.family, expected.family);
    assert.equal(info.adapter, 'ELM327 v1.5');
    assert.match(info.voltage, /^\d+\.\dV$/);

    const supported = await session.readSupported();
    assert.ok(supported.has(0x0c) && supported.has(0x21));
    assert.equal(supported.has(0x42), profile === 'can');
    assert.equal(await session.readVin(), SIM_VIN);
    assert.equal((await session.readStatus()).mil, true);

    let dtcs = await session.readDtcs();
    assert.deepEqual(codes(dtcs.stored), expected.stored);
    assert.deepEqual(codes(dtcs.pending), expected.pending);
    assert.equal(dtcs.permanent.noData, profile !== 'can');

    assert.equal((await session.clearDtcs()).ok, true);
    dtcs = await session.readDtcs();
    assert.deepEqual(codes(dtcs.stored), expected.empty);
    assert.deepEqual(codes(dtcs.pending), expected.empty);
    assert.equal((await session.readStatus()).mil, false);

    const rpm = await session.readPid(0x0c);
    assert.ok(rpm > 500 && rpm < 3500, `rpm ${rpm}`);
    assert.equal(await session.readPid(0x5e), null);
    await transport.disconnect();
  });
}

test('la cola procesa comandos lanzados a la vez, en orden', async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { elm, transport } = await open('can', seed);
    await elm.command('ATE0');
    const replies = await Promise.all(['ATI', 'ATDPN', 'ATFOO', '0100'].map((c) => elm.command(c)));
    assert.equal(replies[0], 'ELM327 v1.5');
    assert.equal(replies[1], 'A0');
    assert.equal(replies[2], '?');
    assert.match(replies[3], /41 00/);
    await transport.disconnect();
  }
});

test('el simulador respeta eco, espacios y cabeceras', async () => {
  const { elm, transport } = await open('can');
  await elm.command('0100');
  assert.doesNotMatch(await elm.command('010D'), /7E8/);
  await elm.command('ATH1');
  assert.match(await elm.command('010D'), /^7E8 03 41 0D/);
  await elm.command('ATS0');
  assert.match(await elm.command('010D'), /^7E803410D/);
  await transport.disconnect();
});

class Silent extends Transport {
  sent = [];
  async write(text) { this.sent.push(text); }
}

test('tiempo de espera: rechaza, resincroniza sin CR suelto y sigue', async () => {
  const transport = new Silent();
  const elm = new Elm(transport, { timeout: 20, resyncTimeout: 20 });
  await assert.rejects(elm.command('04'), { code: 'TIMEOUT' });
  assert.deepEqual(transport.sent, ['04\r', ' ']);
  const next = elm.command('ATI', { timeout: 500 });
  setTimeout(() => transport.emitData('ELM327 v1.5\r\r>'), 60);
  assert.equal(await next, 'ELM327 v1.5');
  await assert.rejects(elm.command('  \r'), { code: 'EMPTY' });
});

test('la desconexión rechaza el comando en curso y los siguientes', async () => {
  const transport = new Silent();
  const elm = new Elm(transport);
  const running = assert.rejects(elm.command('0100'), { code: 'DISCONNECTED' });
  const queued = assert.rejects(elm.command('010C'), { code: 'DISCONNECTED' });
  setTimeout(() => transport.emitDisconnect(), 10);
  await Promise.all([running, queued]);
});
