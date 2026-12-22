import test from 'node:test';
import assert from 'node:assert/strict';
import { Elm } from '../src/elm.js';
import { ObdSession } from '../src/obd/session.js';
import { decodeMonitors } from '../src/obd/pids.js';
import { Transport } from '../src/transport/base.js';
import { SimulatorTransport } from '../src/transport/simulator.js';

const list = (data) => decodeMonitors(data).monitors.map((m) => [m.name, m.complete]);

test('monitores: el caso real 00 06 80 80', () => {
  assert.equal(decodeMonitors([0x00, 0x06, 0x80, 0x80]).ignition, 'spark');
  assert.deepEqual(list([0x00, 0x06, 0x80, 0x80]), [
    ['Sistema de combustible', true], ['Componentes', true], ['EGR', false],
  ]);
});

test('monitores: gasolina con varios, sin contar el bit reservado', () => {
  // B: los tres continuos, «componentes» pendiente. C incluye el bit 4 (reservado).
  assert.deepEqual(list([0x81, 0x47, 0x75, 0x24]), [
    ['Fallos de encendido', true], ['Sistema de combustible', true], ['Componentes', false],
    ['Catalizador', true], ['Sistema evaporativo (EVAP)', false], ['Sonda de oxígeno', false],
    ['Calefacción de la sonda de oxígeno', true],
  ]);
});

test('monitores: diésel (B bit 3) e incompletos sin cuatro bytes', () => {
  assert.equal(decodeMonitors([0x00, 0x0f, 0xff, 0x42]).ignition, 'compression');
  assert.deepEqual(list([0x00, 0x0f, 0xff, 0x42]).slice(3), [
    ['Catalizador NMHC', true], ['Tratamiento de NOx (SCR)', false], ['Presión de sobrealimentación', true],
    ['Sensor de gases de escape', true], ['Filtro de partículas', false], ['EGR/VVT', true],
  ]);
  assert.equal(decodeMonitors([0x00, 0x06, 0x80]), null);
});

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

const kline = (answer) => {
  const transport = new Scripted(answer);
  const session = new ObdSession(new Elm(transport));
  session.family = 'legacy';
  return { transport, session };
};

for (const reply of ['86 F1 12 42 02 00 00 00 CD', 'NO DATA', '83 F1 12 7F 02 12 19', 'ERROR 1002']) {
  test(`datos congelados: «${reply}» es «no hay captura», con una sola petición`, async () => {
    const { transport, session } = kline(() => reply);
    assert.equal(await session.readFreezeDtc(), null);
    assert.deepEqual(transport.sent, ['020200']);
  });
}

test('datos congelados: una respuesta no reconocida sí es un error', async () => {
  for (const reply of ['Health360', '84 F1 12 42 02 00 03 CE', '86 F1 12 41 02 00 03 01 00']) {
    const { session } = kline(() => reply);
    await assert.rejects(session.readFreezeDtc(), { code: 'UNRECOGNIZED' }, reply);
  }
});

test('datos congelados: un PID que falla se omite sin abortar el resto', async () => {
  const { session } = kline((c) => ({
    '020000': '87 F1 12 42 00 00 58 18 00 00 00', // 02, 04, 05, 0C, 0D
    '020400': 'Health360',
    '020500': 'NO DATA',
    '020C00': '86 F1 12 42 0C 00 21 98 00',
    '020D00': '85 F1 12 42 0D 00 48 00',
  }[c] ?? 'NO DATA'));
  const progress = [];
  const values = await session.readFreezeFrame('12', { onProgress: (n, total) => progress.push(`${n}/${total}`) });
  assert.deepEqual(values, [{ pid: 0x0c, value: 2150 }, { pid: 0x0d, value: 72 }]);
  assert.deepEqual(progress, ['1/4', '2/4', '3/4', '4/4']);
});

for (const [profile, ecu] of [['can', '7E8'], ['kline', '12']]) {
  test(`datos congelados y monitores contra el simulador (${profile}), y tras borrar`, async () => {
    const transport = new SimulatorTransport({ profile, delayScale: 0, random: () => 0.5 });
    await transport.connect();
    const session = new ObdSession(new Elm(transport));
    await session.init();

    assert.deepEqual(await session.readFreezeDtc(), { ecu, code: 'P0301' });
    const values = await session.readFreezeFrame(ecu);
    assert.deepEqual(values.map((v) => v.pid), [0x04, 0x05, 0x0c, 0x0d, 0x11]);
    const [load, coolant, rpm, speed, throttle] = values.map((v) => v.value);
    assert.deepEqual([Math.round(load), coolant, rpm, speed, Math.round(throttle)], [45, 85, 2150, 72, 22]);

    const engine = async () => (await session.readStatus()).ecus.find((e) => e.ecu === ecu).monitors.monitors;
    assert.deepEqual((await engine()).filter((m) => !m.complete).map((m) => m.name), ['Sistema evaporativo (EVAP)']);

    assert.equal((await session.clearDtcs()).ok, true);
    assert.equal(await session.readFreezeDtc(), null);
    assert.deepEqual(await session.readFreezeFrame(ecu), []);
    assert.deepEqual((await engine()).map((m) => m.complete), [true, true, true, false, false, false, false]);
    await transport.disconnect();
  });
}
