// Interfaz común: connect(), disconnect(), write(texto), onData(cb), onDisconnect(cb), info.
export class Transport {
  #data = [];
  #gone = [];
  info = { name: '', service: '', characteristic: '' };

  onData(cb) { this.#data.push(cb); }
  onDisconnect(cb) { this.#gone.push(cb); }
  emitData(text) { this.#data.forEach((cb) => cb(text)); }
  emitDisconnect() { this.#gone.forEach((cb) => cb()); }
}
