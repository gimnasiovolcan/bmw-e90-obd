// Capa de comandos ELM327. Solo conoce la interfaz de transporte (write, onData, onDisconnect).
import { ObdError } from './obd/parse.js';

export class Elm {
  constructor(transport, { timeout = 5000, resyncTimeout = 1500, onTraffic } = {}) {
    this.transport = transport;
    this.timeout = timeout;
    this.resyncTimeout = resyncTimeout;
    this.onTraffic = onTraffic ?? (() => {});
    this.buffer = '';
    this.waiter = null;
    this.tail = Promise.resolve();
    this.closed = false;
    transport.onData((text) => this.#receive(text));
    transport.onDisconnect(() => this.close());
  }

  /** Envía un comando y devuelve el texto de la respuesta (sin el '>'). Uno cada vez. */
  command(text, { timeout } = {}) {
    const cmd = String(text).replace(/[\r\n>]/g, '').trim();
    // Un retorno de carro solo haría que el ELM327 repitiese el último comando (p. ej. un borrado).
    if (!cmd) return Promise.reject(new ObdError('EMPTY', 'Comando vacío.'));
    const run = this.tail.then(() => this.#execute(cmd, timeout ?? this.timeout));
    this.tail = run.catch(() => {});
    return run;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.waiter?.reject(new ObdError('DISCONNECTED', 'Se ha perdido la conexión con el adaptador.'));
  }

  #receive(chunk) {
    this.buffer += chunk.replace(/\0/g, '');
    if (!this.waiter) {
      this.buffer = ''; // restos tardíos de una respuesta ya abandonada
      return;
    }
    const end = this.buffer.indexOf('>');
    if (end === -1) return;
    const reply = this.buffer.slice(0, end);
    this.buffer = '';
    this.waiter.resolve(reply);
  }

  #waitPrompt(timeout) {
    return new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); this.waiter = null; };
      const timer = setTimeout(() => {
        done();
        reject(new ObdError('TIMEOUT', 'El adaptador no ha respondido a tiempo.'));
      }, timeout);
      this.waiter = {
        resolve: (v) => { done(); resolve(v); },
        reject: (e) => { done(); reject(e); },
      };
    });
  }

  async #execute(cmd, timeout) {
    if (this.closed) throw new ObdError('DISCONNECTED', 'No hay conexión con el adaptador.');
    this.buffer = '';
    const prompt = this.#waitPrompt(timeout);
    prompt.catch(() => {});
    this.onTraffic('tx', cmd);
    // Sin await: si la escritura se queda colgada, el tiempo de espera sigue mandando.
    Promise.resolve()
      .then(() => this.transport.write(`${cmd}\r`))
      .catch((error) => {
        this.waiter?.reject(new ObdError('WRITE', `No se ha podido enviar al adaptador: ${error.message}`));
      });
    let reply;
    try {
      reply = await prompt;
    } catch (error) {
      if (error.code === 'TIMEOUT') {
        this.onTraffic('info', `Sin respuesta a ${cmd}`);
        await this.#resync();
      }
      throw error;
    }
    // Con el eco activado (antes de ATE0) la primera línea repite el comando.
    const lines = reply.split(/[\r\n]+/).filter((l) => l.trim());
    if (lines[0]?.replace(/\s/g, '').toUpperCase().endsWith(cmd.replace(/\s/g, '').toUpperCase())) lines.shift();
    const clean = lines.join('\r');
    this.onTraffic('rx', clean);
    return clean;
  }

  // Un carácter cualquiera interrumpe al ELM327 si está ocupado. Nunca se manda un CR suelto.
  async #resync() {
    if (this.closed) return;
    const prompt = this.#waitPrompt(this.resyncTimeout);
    prompt.catch(() => {});
    Promise.resolve().then(() => this.transport.write(' ')).catch(() => {});
    await prompt.catch(() => {});
    this.buffer = '';
  }
}
