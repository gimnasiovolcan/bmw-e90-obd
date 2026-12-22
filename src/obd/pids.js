// Tabla de PIDs del modo 01 (SAE J1979). Lógica pura.

const word = (b) => b[0] * 256 + b[1];
const pct = (b) => (b[0] * 100) / 255;
const temp = (b) => b[0] - 40;
const trim = (b) => ((b[0] - 128) * 100) / 128;

const def = (pid, name, unit, bytes, formula, min, max, decimals = 0) =>
  ({ pid, name, unit, bytes, formula, min, max, decimals });

export const PIDS = [
  def(0x04, 'Carga del motor', '%', 1, pct, 0, 100),
  def(0x05, 'Temp. refrigerante', '°C', 1, temp, -40, 130),
  def(0x06, 'Ajuste combustible corto B1', '%', 1, trim, -25, 25, 1),
  def(0x07, 'Ajuste combustible largo B1', '%', 1, trim, -25, 25, 1),
  def(0x0a, 'Presión de combustible', 'kPa', 1, (b) => b[0] * 3, 0, 765),
  def(0x0b, 'Presión colector (MAP)', 'kPa', 1, (b) => b[0], 0, 255),
  def(0x0c, 'Régimen del motor', 'rpm', 2, (b) => word(b) / 4, 0, 7000),
  def(0x0d, 'Velocidad', 'km/h', 1, (b) => b[0], 0, 250),
  def(0x0e, 'Avance de encendido', '°', 1, (b) => b[0] / 2 - 64, -20, 50, 1),
  def(0x0f, 'Temp. aire de admisión', '°C', 1, temp, -40, 80),
  def(0x10, 'Caudal de aire (MAF)', 'g/s', 2, (b) => word(b) / 100, 0, 250, 1),
  def(0x11, 'Posición de la mariposa', '%', 1, pct, 0, 100),
  def(0x1f, 'Tiempo desde arranque', 's', 2, word, 0, 7200),
  def(0x21, 'Distancia con testigo motor', 'km', 2, word, 0, 1000),
  def(0x23, 'Presión del rail', 'kPa', 2, (b) => word(b) * 10, 0, 200000),
  def(0x2f, 'Nivel de combustible', '%', 1, pct, 0, 100),
  def(0x31, 'Distancia desde borrado', 'km', 2, word, 0, 10000),
  def(0x33, 'Presión barométrica', 'kPa', 1, (b) => b[0], 50, 110),
  def(0x42, 'Tensión módulo de control', 'V', 2, (b) => word(b) / 1000, 8, 16, 2),
  def(0x46, 'Temp. ambiente', '°C', 1, temp, -40, 60),
  def(0x5c, 'Temp. del aceite', '°C', 1, temp, -40, 160),
  def(0x5e, 'Consumo de combustible', 'L/h', 2, (b) => word(b) / 20, 0, 50, 1),
];

export const PID_MAP = new Map(PIDS.map((p) => [p.pid, p]));
export const DEFAULT_SELECTION = [0x0c, 0x0d, 0x05, 0x04, 0x0b, 0x0f];
export const BITMAP_PIDS = [0x00, 0x20, 0x40, 0x60];

export const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');

export function decodePid(pid, data) {
  const p = PID_MAP.get(pid);
  if (!p || data.length < p.bytes) return null;
  return p.formula(data);
}

/** Mapa de 4 bytes de PIDs soportados a partir de `base` (0x00, 0x20...). */
export function supportedFromBitmap(base, data) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    if (data[i >> 3] & (0x80 >> (i % 8))) out.push(base + i + 1);
  }
  return out;
}

/** PID 01: testigo de avería y número de códigos. */
export function decodeStatus(data) {
  return { mil: (data[0] & 0x80) !== 0, count: data[0] & 0x7f };
}

// Monitores de preparación (bytes B, C y D del PID 01). Bit 0 primero; null = reservado.
const CONTINUOUS = ['Fallos de encendido', 'Sistema de combustible', 'Componentes'];
const SPARK = [
  'Catalizador', 'Catalizador calefactado', 'Sistema evaporativo (EVAP)', 'Aire secundario',
  null, 'Sonda de oxígeno', 'Calefacción de la sonda de oxígeno', 'EGR',
];
const COMPRESSION = [
  'Catalizador NMHC', 'Tratamiento de NOx (SCR)', null, 'Presión de sobrealimentación',
  null, 'Sensor de gases de escape', 'Filtro de partículas', 'EGR/VVT',
];

/** Monitores soportados según los 4 bytes del PID 01, o null si no están los cuatro. */
export function decodeMonitors(data) {
  if (data.length < 4) return null;
  const [, b, c, d] = data;
  const ignition = b & 0x08 ? 'compression' : 'spark';
  const monitors = [];
  const add = (name, supported, incomplete) => {
    if (name && supported) monitors.push({ name, complete: !incomplete });
  };
  CONTINUOUS.forEach((name, i) => add(name, b & (1 << i), b & (0x10 << i)));
  (ignition === 'spark' ? SPARK : COMPRESSION).forEach((name, i) => add(name, c & (1 << i), d & (1 << i)));
  return { ignition, monitors };
}

export const FUELS = {
  petrol: { label: 'Gasolina', afr: 14.7, density: 745 },
  diesel: { label: 'Diésel', afr: 14.5, density: 832 },
};

/** Consumo estimado a partir del MAF (g/s) y la velocidad (km/h). */
export function estimateConsumption(maf, speed, fuel = 'petrol') {
  if (!Number.isFinite(maf) || !Number.isFinite(speed)) return null;
  const f = FUELS[fuel] ?? FUELS.petrol;
  const lh = (maf / (f.afr * f.density)) * 3600;
  return { lh, l100: speed >= 5 ? (lh / speed) * 100 : null };
}
