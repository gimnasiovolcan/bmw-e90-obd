// Bluetooth LE nativo (app iOS con Capacitor, CoreBluetooth). Solo se usa dentro de la app:
// a diferencia de Web Bluetooth, enumera todos los servicios sin declarar sus UUID de antemano.
import { Transport } from './base.js';
import { selectCharacteristics } from './ble.js';

export const isNativeApp = () => Boolean(globalThis.window?.Capacitor?.isNativePlatform?.());

// Lo genera `npm run build:native` y solo existe en la app: la web nunca lo pide.
async function loadClient() {
  const module = await import(new URL('../../vendor/capacitor-ble.js', import.meta.url).href);
  return module.BleClient;
}

// initialize() crea un gestor CoreBluetooth nuevo en cada llamada: solo se llama una vez.
const initialised = new WeakMap();

function initialise(client) {
  let pending = initialised.get(client);
  if (!pending) {
    pending = client.initialize();
    initialised.set(client, pending);
    pending.catch(() => initialised.delete(client)); // p. ej. permiso denegado: se puede reintentar
  }
  return pending;
}

const PROPERTIES = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'];

export class NativeBleTransport extends Transport {
  constructor({ client = null } = {}) {
    super();
    this.client = client;
    this.report = [];
  }

  get reportText() {
    return this.report.join('\n');
  }

  async connect() {
    this.report = [
      '[NATIVO] Informe de conexión Bluetooth LE (app iOS, CoreBluetooth)',
      `Fecha: ${new Date().toISOString()}`,
      `Sistema: ${globalThis.navigator?.userAgent ?? 'desconocido'}`,
    ];
    this.closing = false;
    try {
      await this.#open();
    } catch (error) {
      const message = error?.message ?? String(error);
      this.report.push(`ERROR: ${error?.name ?? ''}: ${message}`);
      this.closing = true;
      if (this.deviceId) await this.client.disconnect(this.deviceId).catch(() => {});
      if (/permission denied/i.test(message)) {
        throw new Error('No hay permiso para usar Bluetooth. Actívalo en Ajustes > Diagnosis E90 > Bluetooth.');
      }
      throw error instanceof Error ? error : new Error(message);
    }
  }

  async #open() {
    this.client ??= await loadClient();
    await initialise(this.client);
    if (!(await this.client.isEnabled())) {
      throw new Error('El Bluetooth está apagado. Actívalo y vuelve a conectar.');
    }

    // Sin filtro de servicios ni de nombre: se listan todos los dispositivos cercanos.
    const device = await this.client.requestDevice({ displayMode: 'list' });
    this.deviceId = device.deviceId;
    this.info.name = device.name ?? 'Adaptador BLE';
    this.report.push(`Dispositivo: ${device.name ?? '(sin nombre)'}`);
    this.report.push(`Identificador: ${device.deviceId}`);

    await this.client.connect(
      device.deviceId,
      () => { if (!this.closing) this.emitDisconnect(); },
      { timeout: 20000, skipDescriptorDiscovery: true },
    );

    const chars = [];
    const services = await this.client.getServices(device.deviceId);
    this.report.push(`Servicios encontrados: ${services.length}`);
    for (const service of services) {
      const serviceUuid = service.uuid.toLowerCase();
      this.report.push(`Servicio ${serviceUuid}`);
      for (const { uuid, properties } of service.characteristics) {
        const id = uuid.toLowerCase();
        chars.push({ uuid: id, serviceUuid, properties });
        this.report.push(`  Característica ${id} [${PROPERTIES.filter((p) => properties[p]).join(', ')}]`);
      }
    }

    const selected = selectCharacteristics(chars);
    if (!selected) {
      throw new Error('No se ha encontrado ninguna característica utilizable (notificación + escritura). '
        + 'Copia el informe: indica qué expone tu adaptador.');
    }
    const { rx, tx } = selected;
    this.tx = tx;
    this.info.service = tx.serviceUuid;
    this.info.characteristic = `RX ${rx.uuid} · TX ${tx.uuid}`;
    this.report.push(`Elegida recepción: ${rx.uuid} (servicio ${rx.serviceUuid})`);
    this.report.push(`Elegido envío: ${tx.uuid} (servicio ${tx.serviceUuid})`);
    this.report.push(`Escritura: ${tx.properties.writeWithoutResponse ? 'sin respuesta' : 'con respuesta'}`);

    const decoder = new TextDecoder();
    await this.client.startNotifications(device.deviceId, rx.serviceUuid, rx.uuid, (value) => {
      this.emitData(decoder.decode(value));
    });
  }

  async write(text) {
    const bytes = new TextEncoder().encode(text);
    const method = this.tx.properties.writeWithoutResponse ? 'writeWithoutResponse' : 'write';
    for (let i = 0; i < bytes.length; i += 20) {
      const chunk = new DataView(bytes.slice(i, i + 20).buffer);
      await this.client[method](this.deviceId, this.tx.serviceUuid, this.tx.uuid, chunk);
    }
  }

  async disconnect() {
    this.closing = true;
    if (this.deviceId) await this.client.disconnect(this.deviceId).catch(() => {});
    this.emitDisconnect();
  }
}
