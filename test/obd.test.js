import test from 'node:test';
import assert from 'node:assert/strict';
import { detectError, parseResponse, splitResponses } from '../src/obd/parse.js';
import { decodeDtc, decodeDtcMessages, describeDtc, DTC_TABLE } from '../src/obd/dtc.js';
import { decodePid, decodeStatus, estimateConsumption, supportedFromBitmap } from '../src/obd/pids.js';
import { toCsv } from '../src/obd/csv.js';
import { normalizeUuid, selectCharacteristics, writeChunk } from '../src/transport/ble.js';

test('CAN: trama simple, con y sin espacios, 11 y 29 bits', () => {
  const expected = [0x41, 0x00, 0xbe, 0x3e, 0xb8, 0x13];
  assert.deepEqual(parseResponse('SEARCHING...\r7E8064100BE3EB813', 'can'), [{ ecu: '7E8', bytes: expected }]);
  assert.deepEqual(parseResponse('7E8 06 41 00 BE 3E B8 13 55\r\r>', 'can'), [{ ecu: '7E8', bytes: expected }]);
  assert.deepEqual(parseResponse('18DAF110064100BE3EB813', 'can'), [{ ecu: '18DAF110', bytes: expected }]);
  assert.deepEqual(parseResponse('18 DA F1 10 06 41 00 BE 3E B8 13', 'can'), [{ ecu: '18DAF110', bytes: expected }]);
});

test('CAN: multitrama de dos centralitas intercaladas', () => {
  const raw = [
    '7E8100A430403010171',
    '7E9100A430407150720',
    '7E82101281083555555',
    '7E92107300741555555',
  ].join('\r');
  const messages = parseResponse(raw, 'can');
  assert.deepEqual(messages.map((m) => [m.ecu, m.bytes.length]), [['7E8', 10], ['7E9', 10]]);
  assert.deepEqual(decodeDtcMessages(messages, { can: true, service: 3 }), [
    { ecu: '7E8', codes: ['P0301', 'P0171', 'P0128', 'P1083'] },
    { ecu: '7E9', codes: ['P0715', 'P0720', 'P0730', 'P0741'] },
  ]);
});

test('CAN: una trama perdida descarta el mensaje', () => {
  assert.deepEqual(parseResponse('7E81014490201574241\r7E82241414141414141', 'can'), []);
});

test('línea K: quita cabecera y checksum, sin concatenar mensajes', () => {
  const messages = parseResponse('BUS INIT: ...OK\r48 6B 12 43 03 01 01 71 01 28 A6\r486B12431083000000006B', 'legacy');
  assert.deepEqual(messages, [
    { ecu: '12', bytes: [0x43, 0x03, 0x01, 0x01, 0x71, 0x01, 0x28] },
    { ecu: '12', bytes: [0x43, 0x10, 0x83, 0, 0, 0, 0] },
  ]);
  assert.deepEqual(decodeDtcMessages(messages, { can: false, service: 3 }),
    [{ ecu: '12', codes: ['P0301', 'P0171', 'P0128', 'P1083'] }]);
});

test('DTC: letras, relleno 0000, recuento en CAN y duplicados', () => {
  assert.equal(decodeDtc(0x01, 0x33), 'P0133');
  assert.equal(decodeDtc(0x41, 0x23), 'C0123');
  assert.equal(decodeDtc(0x92, 0x34), 'B1234');
  assert.equal(decodeDtc(0xc1, 0x00), 'U0100');
  assert.equal(decodeDtc(0x24, 0x2f), 'P242F');
  const can = [{ ecu: '7E8', bytes: [0x43, 0x01, 0x04, 0x20, 0x55, 0x55] }];
  assert.deepEqual(decodeDtcMessages(can, { can: true, service: 3 })[0].codes, ['P0420']);
  assert.deepEqual(decodeDtcMessages([{ ecu: '7E8', bytes: [0x43, 0] }], { can: true, service: 3 })[0].codes, []);
  const legacy = [
    { ecu: '12', bytes: [0x47, 0x04, 0x20, 0, 0, 0, 0] },
    { ecu: '12', bytes: [0x47, 0x04, 0x20, 0, 0, 0, 0] },
  ];
  assert.deepEqual(decodeDtcMessages(legacy, { can: false, service: 7 })[0].codes, ['P0420']);
});

test('descripciones de DTC', () => {
  assert.equal(describeDtc('P0301').text, 'Fallo de encendido en el cilindro 1');
  assert.match(describeDtc('P0141').text, /B1S2.*calefactor/);
  assert.match(describeDtc('P0263').text, /Cilindro 1/);
  assert.equal(describeDtc('P1083').source, 'fabricante');
  assert.equal(describeDtc('P3100').source, 'fabricante');
  assert.equal(describeDtc('P0799').source, 'rango');
  assert.equal(describeDtc('P3400').source, 'rango');
  assert.ok(Object.keys(DTC_TABLE).length >= 150);
  assert.ok(Object.keys(DTC_TABLE).every((code) => /^[PCBU][0-3][0-9A-F]{3}$/.test(code)));
});

test('respuesta negativa', () => {
  const messages = parseResponse('7E8037F0422', 'can');
  const { positive, negative } = splitResponses(messages, 0x04);
  assert.equal(positive.length, 0);
  assert.equal(negative[0].nrc, 0x22);
  assert.match(negative[0].message, /condiciones/);
  assert.deepEqual(decodeDtcMessages(parseResponse('7E8037F0311', 'can'), { can: true, service: 3 }), []);
});

test('textos de error', () => {
  const cases = {
    'NO DATA': 'NO_DATA',
    'SEARCHING...\rUNABLE TO CONNECT': 'UNABLE_TO_CONNECT',
    'BUS INIT: ...ERROR': 'BUS_INIT',
    'BUS INIT: ERROR': 'BUS_INIT',
    'CAN ERROR': 'CAN_ERROR',
    'BUS ERROR': 'BUS_ERROR',
    STOPPED: 'STOPPED',
    'BUFFER FULL': 'BUFFER_FULL',
    '?': 'UNKNOWN_COMMAND',
    ERROR: 'ERROR',
  };
  for (const [raw, code] of Object.entries(cases)) assert.equal(detectError(raw), code, raw);
  assert.equal(detectError('SEARCHING...\r7E8064100BE3EB813'), null);
  assert.equal(detectError('BUS INIT: ...OK\r486B124100BE3EB813CC'), null);
});

test('fórmulas de PID', () => {
  assert.equal(decodePid(0x0c, [0x1a, 0xf8]), 1726);
  assert.equal(decodePid(0x05, [0x7b]), 83);
  assert.equal(decodePid(0x04, [0xff]), 100);
  assert.equal(decodePid(0x06, [0x80]), 0);
  assert.equal(decodePid(0x0e, [0x90]), 8);
  assert.equal(decodePid(0x10, [0x01, 0xf4]), 5);
  assert.equal(decodePid(0x42, [0x37, 0x14]), 14.1);
  assert.equal(decodePid(0x0c, [0x1a]), null);
  assert.deepEqual(supportedFromBitmap(0x20, [0x80, 0, 0, 0x01]), [0x21, 0x40]);
  assert.deepEqual(decodeStatus([0x83]), { mil: true, count: 3 });
});

test('consumo estimado', () => {
  const petrol = estimateConsumption(14.7 * 745 / 3600, 50, 'petrol');
  assert.ok(Math.abs(petrol.lh - 1) < 1e-9);
  assert.ok(Math.abs(petrol.l100 - 2) < 1e-9);
  assert.equal(estimateConsumption(3, 0).l100, null);
  assert.equal(estimateConsumption(undefined, 40), null);
});

test('CSV para Excel en español', () => {
  const out = toCsv(['a', 'b;c'], [[1.5, null], [-0.25, 'x"y']]);
  assert.equal(out, '\uFEFFa;"b;c"\r\n1,5;\r\n-0,25;"x""y"\r\n');
});

test('BLE: UUID y elección de características', () => {
  assert.equal(normalizeUuid('0xFFE0'), '0000ffe0-0000-1000-8000-00805f9b34fb');
  assert.equal(normalizeUuid('nada'), null);
  const make = (uuid, serviceUuid, properties) => ({ uuid, serviceUuid, properties });
  const a = make('aaaa', 's1', { notify: true });
  const b = make('bbbb', 's2', { write: true });
  const c = make('cccc', 's1', { writeWithoutResponse: true });
  assert.deepEqual(selectCharacteristics([a, b, c]), { rx: a, tx: c });
  assert.deepEqual(selectCharacteristics([a, b]), { rx: a, tx: b });
  assert.equal(selectCharacteristics([a]), null);
});

test('BLE sin `properties`: solo pares conocidos', () => {
  const known = { uuid: '0000ffe1-0000-1000-8000-00805f9b34fb', serviceUuid: 's' };
  assert.deepEqual(selectCharacteristics([known]), { rx: known, tx: known });
  assert.equal(selectCharacteristics([{ uuid: 'aaaa', serviceUuid: 's' }]), null);
});

test('BLE: usa el método de escritura que exista', async () => {
  const calls = [];
  const fake = (names, properties) => Object.fromEntries([
    ...names.map((n) => [n, async () => calls.push(n)]),
    ['properties', properties],
  ]);
  await writeChunk(fake(['writeValue']), new Uint8Array(1));
  await writeChunk(fake(['writeValueWithResponse', 'writeValue']), new Uint8Array(1));
  await writeChunk(fake(['writeValueWithoutResponse', 'writeValueWithResponse']), new Uint8Array(1));
  await writeChunk(fake(['writeValueWithoutResponse', 'writeValueWithResponse'], { write: true }), new Uint8Array(1));
  assert.deepEqual(calls, ['writeValue', 'writeValueWithResponse', 'writeValueWithoutResponse', 'writeValueWithResponse']);
});
