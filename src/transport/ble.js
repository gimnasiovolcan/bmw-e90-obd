// Web Bluetooth (Bluetooth LE). No da nada por hecho: en iPhone lo aporta Bluefy/WebBLE
// mediante un complemento que puede no implementar todo lo que tiene Chrome.
import { Transport } from './base.js';

const uuid = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;
const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const ISSC = '49535343-fe7d-4ae5-8fa9-9fafd205e455';
const E781 = 'e7810a71-73ae-499d-8c15-faa9aef0c3f2';

export const SERVICES = [
  uuid('ffe0'), uuid('fff0'), uuid('18f0'), uuid('ffe5'), NUS, ISSC, E781, uuid('abf0'),
];

export const NAME_FILTERS = ['Carly', 'OBD', 'V-LINK', 'IOS-Vlink', 'vLinker', 'OBDLink', 'Veepeak', 'ELM']
  .map((namePrefix) => ({ namePrefix }));

// [característica de recepción, característica de envío]
const KNOWN_PAIRS = [
  [uuid('ffe1'), uuid('ffe1')],
  [uuid('fff1'), uuid('fff2')],
  [uuid('2af0'), uuid('2af1')],
  [uuid('ffe4'), uuid('ffe9')],
  ['6e400003-b5a3-f393-e0a9-e50e24dcca9e', '6e400002-b5a3-f393-e0a9-e50e24dcca9e'],
  ['49535343-1e4d-4bd9-ba61-23c647249616', '49535343-8841-43f4-a8d4-ecbe34729bb3'],
  ['bef8d6c9-9c21-4c9e-b632-bd58c1009f9f', 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'],
  [uuid('abf2'), uuid('abf1')],
];

/** Admite "FFE0", "0xFFE0" o un UUID completo. Devuelve null si no es válido. */
export function normalizeUuid(text) {
  const s = String(text).trim().toLowerCase();
  const short = /^(?:0x)?([0-9a-f]{4})$/.exec(s);
  if (short) return uuid(short[1]);
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s) ? s : null;
}

// Sin `properties` no se puede saber: solo valdrá para los pares conocidos.
const canReceive = (c) => !c.properties || Boolean(c.properties.notify || c.properties.indicate);
const canSend = (c) => !c.properties || Boolean(c.properties.write || c.properties.writeWithoutResponse);

/**
 * Elige RX/TX: primero un par conocido, después el primero del mismo servicio, y si no, de cualquiera.
 * @param {{uuid: string, serviceUuid: string, properties?: object}[]} chars
 */
export function selectCharacteristics(chars) {
  for (const [rxId, txId] of KNOWN_PAIRS) {
    const rx = chars.find((c) => c.uuid === rxId && canReceive(c));
    const tx = chars.find((c) => c.uuid === txId && canSend(c));
    if (rx && tx) return { rx, tx };
  }
  const known = chars.filter((c) => c.properties);
  for (const rx of known.filter(canReceive)) {
    const tx = canSend(rx) ? rx : known.find((c) => c.serviceUuid === rx.serviceUuid && canSend(c));
    if (tx) return { rx, tx };
  }
  const rx = known.find(canReceive);
  const tx = known.find(canSend);
  return rx && tx ? { rx, tx } : null;
}

/** Escribe con el método que exista en la característica. */
export async function writeChunk(characteristic, chunk) {
  const props = characteristic.properties;
  const methods = ['writeValueWithoutResponse', 'writeValueWithResponse', 'writeValue']
    .filter((name) => typeof characteristic[name] === 'function')
    .filter((name) => !(name === 'writeValueWithoutResponse' && props && !props.writeWithoutResponse));
  if (!methods.length) throw new Error('El navegador no ofrece ningún método de escritura Bluetooth.');
  await characteristic[methods[0]](chunk);
}

export class BleTransport extends Transport {
  constructor({ extraServices = [] } = {}) {
    super();
    this.extra = extraServices.map(normalizeUuid).filter(Boolean);
    this.report = [];
  }

  static available() {
    return typeof navigator !== 'undefined' && typeof navigator.bluetooth?.requestDevice === 'function';
  }

  get reportText() {
    return this.report.join('\n');
  }

  async connect() {
    const services = [...new Set([...SERVICES, ...this.extra])];
    this.report = [
      'Informe de conexión Bluetooth LE',
      `Fecha: ${new Date().toISOString()}`,
      `Navegador: ${navigator.userAgent}`,
      `Servicios solicitados: ${services.join(', ')}`,
    ];
    try {
      await this.#open(services);
    } catch (error) {
      this.report.push(`ERROR: ${error?.name ?? ''}: ${error?.message ?? error}`);
      this.device?.gatt?.disconnect?.();
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  async #request(services) {
    try {
      const device = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: services });
      this.report.push('Selección de dispositivo: todos los dispositivos (acceptAllDevices)');
      return device;
    } catch (error) {
      if (error?.name !== 'TypeError') throw error;
      this.report.push(`acceptAllDevices rechazado (${error.message}); se reintenta filtrando por nombre`);
      const device = await navigator.bluetooth.requestDevice({ filters: NAME_FILTERS, optionalServices: services });
      this.report.push('Selección de dispositivo: filtros por nombre');
      return device;
    }
  }

  async #services(server, wanted) {
    if (typeof server.getPrimaryServices === 'function') {
      try {
        const found = await server.getPrimaryServices();
        if (found?.length) {
          this.report.push('Servicios obtenidos con getPrimaryServices()');
          return found;
        }
        this.report.push('getPrimaryServices() no ha devuelto servicios');
      } catch (error) {
        this.report.push(`getPrimaryServices() ha fallado: ${error?.message ?? error}`);
      }
    }
    this.report.push('Servicios buscados uno a uno con getPrimaryService()');
    const found = [];
    for (const id of wanted) {
      try {
        const service = await server.getPrimaryService(id);
        if (service) found.push(service);
      } catch {
        // este adaptador no tiene ese servicio
      }
    }
    return found;
  }

  async #open(services) {
    this.device = await this.#request(services);
    this.report.push(`Dispositivo: ${this.device.name ?? '(sin nombre)'}`);
    this.info.name = this.device.name ?? 'Adaptador BLE';
    this.lost = () => this.emitDisconnect();
    this.device.addEventListener?.('gattserverdisconnected', this.lost);
    const server = await this.device.gatt.connect();

    const chars = [];
    for (const service of await this.#services(server, services)) {
      const serviceUuid = String(service.uuid).toLowerCase();
      this.report.push(`Servicio ${serviceUuid}`);
      try {
        for (const ref of await service.getCharacteristics()) {
          const id = String(ref.uuid).toLowerCase();
          chars.push({ uuid: id, serviceUuid, properties: ref.properties, ref });
          const props = ref.properties
            ? ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((p) => ref.properties[p]).join(', ')
            : 'propiedades no disponibles';
          this.report.push(`  Característica ${id} [${props}]`);
        }
      } catch (error) {
        this.report.push(`  Error al leer las características: ${error?.message ?? error}`);
      }
    }

    const selected = selectCharacteristics(chars);
    if (!selected) {
      throw new Error('No se ha encontrado ninguna característica utilizable (notificación + escritura). '
        + 'Copia el informe: indica qué expone tu adaptador.');
    }
    const { rx, tx } = selected;
    this.tx = tx.ref;
    this.info.service = tx.serviceUuid;
    this.info.characteristic = `RX ${rx.uuid} · TX ${tx.uuid}`;
    this.report.push(`Elegida recepción: ${rx.uuid} (servicio ${rx.serviceUuid})`);
    this.report.push(`Elegido envío: ${tx.uuid} (servicio ${tx.serviceUuid})`);

    const decoder = new TextDecoder();
    rx.ref.addEventListener('characteristicvaluechanged', (event) => {
      const value = event.target?.value ?? rx.ref.value;
      if (value) this.emitData(decoder.decode(value));
    });
    await rx.ref.startNotifications();
  }

  async write(text) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length; i += 20) await writeChunk(this.tx, bytes.slice(i, i + 20));
  }

  async disconnect() {
    this.device?.removeEventListener?.('gattserverdisconnected', this.lost);
    this.device?.gatt?.disconnect?.();
    this.emitDisconnect();
  }
}
