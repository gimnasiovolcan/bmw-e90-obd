// Web Serial: adaptadores USB o Bluetooth clásico (puerto COM) en ordenador.
import { Transport } from './base.js';

export class SerialTransport extends Transport {
  constructor({ baudRate = 38400 } = {}) {
    super();
    this.baudRate = baudRate;
  }

  static available() {
    return typeof navigator !== 'undefined' && Boolean(navigator.serial);
  }

  get reportText() {
    return `Puerto serie a ${this.baudRate} baudios\nFecha: ${new Date().toISOString()}`;
  }

  async connect() {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    this.open = true;
    this.info = { name: 'Puerto serie', service: 'Web Serial', characteristic: `${this.baudRate} baudios` };
    this.loop = this.#read();
  }

  async #read() {
    const decoder = new TextDecoder();
    this.reader = this.port.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.emitData(decoder.decode(value, { stream: true }));
      }
    } catch {
      // el puerto se ha desenchufado
    } finally {
      this.reader.releaseLock();
      if (this.open) setTimeout(() => this.disconnect(), 0);
    }
  }

  async write(text) {
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(text));
    } finally {
      writer.releaseLock();
    }
  }

  async disconnect() {
    if (!this.open) return;
    this.open = false;
    await this.reader?.cancel().catch(() => {});
    await this.loop;
    await this.port.close().catch(() => {});
    this.emitDisconnect();
  }
}
