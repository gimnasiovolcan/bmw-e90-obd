import test from 'node:test';
import assert from 'node:assert/strict';
import { isNativeApp, NativeBleTransport } from '../src/transport/native.js';

const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;
const CUSTOM = '12345678-1234-1234-1234-1234567890ab';
const CUSTOM_CHAR = '12345678-1234-1234-1234-1234567890ac';

const service = (id, ...characteristics) => ({
  uuid: id,
  characteristics: characteristics.map(([charId, ...props]) => ({
    uuid: charId, properties: Object.fromEntries(props.map((p) => [p, true])),
  })),
});

function fakeClient(services, overrides = {}) {
  const calls = [];
  const client = {
    calls,
    async initialize() { calls.push(['initialize']); },
    async isEnabled() { return true; },
    async requestDevice(options) { calls.push(['requestDevice', options]); return { deviceId: 'ID-1', name: 'Carly' }; },
    async connect(id, onDisconnect) { calls.push(['connect', id]); client.drop = () => onDisconnect(id); },
    async getServices() { return services; },
    async startNotifications(id, s, c, callback) { calls.push(['notify', s, c]); client.push = callback; },
    async write(id, s, c, value) { calls.push(['write', s, c, value]); },
    async writeWithoutResponse(id, s, c, value) { calls.push(['writeWithoutResponse', s, c, value]); },
    async disconnect(id) { calls.push(['disconnect', id]); client.drop?.(); },
    ...overrides,
  };
  return client;
}

const only = (client, name) => client.calls.filter(([n]) => n === name);
const view = (text) => new DataView(new TextEncoder().encode(text).buffer);

test('isNativeApp: solo dentro de la app de Capacitor', () => {
  assert.equal(isNativeApp(), false);
  globalThis.window = { Capacitor: { isNativePlatform: () => true } };
  assert.equal(isNativeApp(), true);
  delete globalThis.window;
});

test('nativo: un único servicio desconocido con notificación y escritura', async () => {
  const client = fakeClient([
    service(uuid('180a'), [uuid('2a29'), 'read']),
    service(CUSTOM, [CUSTOM_CHAR, 'notify', 'write']),
  ]);
  const transport = new NativeBleTransport({ client });
  await transport.connect();

  // Sin filtro de servicios ni de nombre.
  assert.deepEqual(only(client, 'requestDevice')[0][1], { displayMode: 'list' });
  assert.deepEqual(only(client, 'notify')[0], ['notify', CUSTOM, CUSTOM_CHAR]);
  assert.equal(transport.info.name, 'Carly');
  assert.equal(transport.info.service, CUSTOM);

  for (const expected of [
    '[NATIVO]', 'Carly', 'ID-1', `Servicio ${uuid('180a')}`, `Característica ${uuid('2a29')} [read]`,
    `Característica ${CUSTOM_CHAR} [write, notify]`, `Elegida recepción: ${CUSTOM_CHAR}`,
    `Elegido envío: ${CUSTOM_CHAR}`, 'con respuesta',
  ]) assert.ok(transport.reportText.includes(expected), expected);

  await transport.write('03\r');
  assert.equal(only(client, 'write').length, 1);
  assert.equal(only(client, 'writeWithoutResponse').length, 0);
});

test('nativo: par conocido, escritura troceada sin respuesta y recepción como texto', async () => {
  const client = fakeClient([
    service(CUSTOM, [CUSTOM_CHAR, 'notify', 'write']),
    service(uuid('fff0'), [uuid('fff1'), 'notify'], [uuid('fff2'), 'write', 'writeWithoutResponse']),
  ]);
  const transport = new NativeBleTransport({ client });
  const received = [];
  transport.onData((t) => received.push(t));
  await transport.connect();
  assert.deepEqual(only(client, 'notify')[0], ['notify', uuid('fff0'), uuid('fff1')]);

  const text = `${'ABCDEFGHIJ'.repeat(4)}12345\r`;
  await transport.write(text);
  const writes = only(client, 'writeWithoutResponse');
  assert.deepEqual(writes.map(([, , , v]) => v.byteLength), [20, 20, 6]);
  assert.ok(writes.every(([, s, c, v]) => s === uuid('fff0') && c === uuid('fff2') && v instanceof DataView));
  assert.equal(writes.map(([, , , v]) => new TextDecoder().decode(v)).join(''), text);
  assert.equal(only(client, 'write').length, 0);

  client.push(view('ELM327 v1.5\r'));
  client.push(view('>'));
  assert.deepEqual(received, ['ELM327 v1.5\r', '>']);
});

test('nativo: avisa si se corta la conexión y no dos veces al desconectar a propósito', async () => {
  const client = fakeClient([service(uuid('ffe0'), [uuid('ffe1'), 'notify', 'write'])]);
  const transport = new NativeBleTransport({ client });
  let gone = 0;
  transport.onDisconnect(() => { gone++; });
  await transport.connect();
  client.drop();
  assert.equal(gone, 1);
  await transport.disconnect();
  assert.equal(gone, 2);
  assert.deepEqual(only(client, 'disconnect'), [['disconnect', 'ID-1']]);
});

test('nativo: sin características utilizables falla, desconecta y lo deja en el informe', async () => {
  const client = fakeClient([service(uuid('180a'), [uuid('2a29'), 'read'])]);
  const transport = new NativeBleTransport({ client });
  await assert.rejects(transport.connect(), /ninguna característica utilizable/);
  assert.equal(only(client, 'disconnect').length, 1);
  assert.match(transport.reportText, /Característica .*2a29.*\[read\]/);
  assert.match(transport.reportText, /ERROR: Error: No se ha encontrado/);
});

test('nativo: initialize una sola vez, y se reintenta si el permiso fue denegado', async () => {
  let fail = true;
  const client = fakeClient([service(uuid('ffe0'), [uuid('ffe1'), 'notify', 'write'])]);
  client.initialize = async () => {
    client.calls.push(['initialize']);
    if (fail) throw new Error('BLE permission denied');
  };
  await assert.rejects(new NativeBleTransport({ client }).connect(), /No hay permiso/);
  fail = false;
  await new NativeBleTransport({ client }).connect();
  await new NativeBleTransport({ client }).connect();
  assert.equal(only(client, 'initialize').length, 2);
});

test('nativo: Bluetooth apagado y selección cancelada', async () => {
  const off = fakeClient([], { isEnabled: async () => false });
  await assert.rejects(new NativeBleTransport({ client: off }).connect(), /apagado/);
  const cancelled = fakeClient([], { requestDevice: async () => { throw new Error('requestDevice cancelled.'); } });
  await assert.rejects(new NativeBleTransport({ client: cancelled }).connect(), /cancelled/);
  assert.equal(only(cancelled, 'disconnect').length, 0);
});
