// Decodificación de códigos de avería (DTC) y descripciones genéricas SAE. Lógica pura.

export function decodeDtc(a, b) {
  const letter = 'PCBU'[a >> 6];
  const digits = [(a >> 4) & 0x3, a & 0x0f, b >> 4, b & 0x0f];
  return letter + digits.map((d) => d.toString(16).toUpperCase()).join('');
}

/**
 * Respuestas de los modos 03/07/0A agrupadas por centralita.
 * En CAN el byte tras el SID es el número de códigos; en línea K no existe.
 */
export function decodeDtcMessages(messages, { can, service }) {
  const byEcu = new Map();
  for (const { ecu, bytes } of messages) {
    if (bytes[0] !== service + 0x40) continue;
    if (!byEcu.has(ecu)) byEcu.set(ecu, new Set());
    const codes = byEcu.get(ecu);
    const start = can ? 2 : 1;
    const end = can ? Math.min(bytes.length, start + (bytes[1] ?? 0) * 2) : bytes.length;
    for (let i = start; i + 1 < end; i += 2) {
      if (bytes[i] || bytes[i + 1]) codes.add(decodeDtc(bytes[i], bytes[i + 1]));
    }
  }
  return [...byEcu]
    .map(([ecu, codes]) => ({ ecu, codes: [...codes] }))
    .sort((x, y) => x.ecu.localeCompare(y.ecu));
}

const T = Object.create(null);

/** Añade códigos consecutivos a partir de `first` (parte numérica en decimal). */
function seq(first, texts) {
  const prefix = first[0];
  const start = Number(first.slice(1));
  texts.forEach((text, i) => { T[prefix + String(start + i).padStart(4, '0')] = text; });
}

const circuit = (what) => [
  `${what}: fallo de circuito`,
  `${what}: valor fuera de rango o rendimiento incorrecto`,
  `${what}: señal baja`,
  `${what}: señal alta`,
  `${what}: señal intermitente`,
];

seq('P0010', [
  'Actuador del árbol de levas de admisión (banco 1): fallo de circuito',
  'Árbol de levas de admisión (banco 1): avance excesivo o rendimiento del sistema',
  'Árbol de levas de admisión (banco 1): retraso excesivo',
  'Actuador del árbol de levas de escape (banco 1): fallo de circuito',
  'Árbol de levas de escape (banco 1): avance excesivo o rendimiento del sistema',
  'Árbol de levas de escape (banco 1): retraso excesivo',
  'Correlación cigüeñal / árbol de levas (banco 1, sensor A)',
  'Correlación cigüeñal / árbol de levas (banco 1, sensor B)',
]);
seq('P0030', [
  'Calefactor de la sonda lambda B1S1: circuito de control',
  'Calefactor de la sonda lambda B1S1: circuito bajo',
  'Calefactor de la sonda lambda B1S1: circuito alto',
]);
seq('P0036', [
  'Calefactor de la sonda lambda B1S2: circuito de control',
  'Calefactor de la sonda lambda B1S2: circuito bajo',
  'Calefactor de la sonda lambda B1S2: circuito alto',
]);
seq('P0087', [
  'Presión del rail / sistema de combustible demasiado baja',
  'Presión del rail / sistema de combustible demasiado alta',
  'Regulador de presión de combustible 1: rendimiento incorrecto',
]);
seq('P0100', circuit('Caudalímetro de aire (MAF)'));
seq('P0105', circuit('Sensor de presión de colector / barométrica (MAP)'));
seq('P0110', circuit('Sensor de temperatura del aire de admisión'));
seq('P0115', circuit('Sensor de temperatura del refrigerante'));
seq('P0120', circuit('Sensor de posición de mariposa / pedal A'));
seq('P0125', [
  'Temperatura del refrigerante insuficiente para el control en bucle cerrado',
  'Temperatura del refrigerante insuficiente para un funcionamiento estable',
  'Temperatura del aire de admisión demasiado alta',
  'Termostato: el refrigerante no alcanza la temperatura de regulación',
]);

const lambda = (s) => [
  `Sonda lambda ${s}: fallo de circuito`,
  `Sonda lambda ${s}: tensión baja`,
  `Sonda lambda ${s}: tensión alta`,
  `Sonda lambda ${s}: respuesta lenta`,
  `Sonda lambda ${s}: sin actividad`,
  `Sonda lambda ${s}: fallo del circuito del calefactor`,
];
seq('P0130', lambda('B1S1 (antes del catalizador, banco 1)'));
seq('P0136', lambda('B1S2 (después del catalizador, banco 1)'));
seq('P0150', lambda('B2S1 (antes del catalizador, banco 2)'));
seq('P0156', lambda('B2S2 (después del catalizador, banco 2)'));
seq('P0170', [
  'Ajuste de combustible incorrecto (banco 1)',
  'Mezcla demasiado pobre (banco 1)',
  'Mezcla demasiado rica (banco 1)',
  'Ajuste de combustible incorrecto (banco 2)',
  'Mezcla demasiado pobre (banco 2)',
  'Mezcla demasiado rica (banco 2)',
]);
seq('P0190', circuit('Sensor de presión del rail de combustible').slice(0, 4));
T.P0200 = 'Circuito de inyectores: fallo';
for (let c = 1; c <= 6; c++) {
  T[`P020${c}`] = `Inyector del cilindro ${c}: fallo de circuito`;
  seq(`P0${261 + (c - 1) * 3}`, [
    `Inyector del cilindro ${c}: circuito bajo`,
    `Inyector del cilindro ${c}: circuito alto`,
    `Cilindro ${c}: fallo de contribución / equilibrado`,
  ]);
}
T.P0217 = 'Sobrecalentamiento del motor';
T.P0219 = 'Motor pasado de vueltas (sobrerrégimen)';
seq('P0220', circuit('Sensor de posición de mariposa / pedal B').slice(0, 4));
T.P0230 = 'Bomba de combustible: fallo del circuito primario';
T.P0234 = 'Turbo / compresor: sobrepresión';
seq('P0235', circuit('Sensor de presión de sobrealimentación A').slice(0, 4));
T.P0243 = 'Electroválvula de descarga del turbo (wastegate) A: fallo de circuito';
T.P0245 = 'Electroválvula de descarga del turbo (wastegate) A: circuito bajo';
T.P0246 = 'Electroválvula de descarga del turbo (wastegate) A: circuito alto';
T.P0299 = 'Turbo / compresor: presión de sobrealimentación insuficiente';

T.P0300 = 'Fallos de encendido aleatorios o en varios cilindros';
for (let c = 1; c <= 12; c++) T[`P03${String(c).padStart(2, '0')}`] = `Fallo de encendido en el cilindro ${c}`;
T.P0313 = 'Fallo de encendido detectado con poco combustible';
T.P0316 = 'Fallo de encendido durante el arranque (primeras 1000 vueltas)';
T.P0324 = 'Sistema de control de picado: error';
seq('P0325', circuit('Sensor de picado 1'));
seq('P0330', circuit('Sensor de picado 2'));
seq('P0335', circuit('Sensor de posición del cigüeñal A'));
seq('P0340', circuit('Sensor del árbol de levas A (banco 1)'));
seq('P0365', circuit('Sensor del árbol de levas B (banco 1)'));
['A', 'B', 'C', 'D', 'E', 'F'].forEach((l, i) => {
  T[`P035${i + 1}`] = `Bobina de encendido ${l}: fallo del circuito primario/secundario`;
});
seq('P0380', [
  'Bujías de precalentamiento / calentador, circuito A: fallo',
  'Testigo de precalentamiento: fallo de circuito',
  'Bujías de precalentamiento / calentador, circuito B: fallo',
]);
seq('P0400', [
  'Recirculación de gases (EGR): fallo de caudal',
  'Recirculación de gases (EGR): caudal insuficiente',
  'Recirculación de gases (EGR): caudal excesivo',
  'Recirculación de gases (EGR): fallo del circuito de control',
  'Recirculación de gases (EGR): control fuera de rango o rendimiento incorrecto',
  'Sensor de la válvula EGR A: señal baja',
  'Sensor de la válvula EGR A: señal alta',
]);
seq('P0410', [
  'Sistema de aire secundario: fallo',
  'Sistema de aire secundario: caudal incorrecto',
  'Aire secundario, válvula de conmutación A: fallo de circuito',
  'Aire secundario, válvula de conmutación A: circuito abierto',
  'Aire secundario, válvula de conmutación A: cortocircuito',
]);
T.P0418 = 'Aire secundario: fallo del circuito del relé A';
T.P0420 = 'Eficiencia del catalizador por debajo del umbral (banco 1)';
T.P0421 = 'Eficiencia del precatalizador por debajo del umbral (banco 1)';
T.P0430 = 'Eficiencia del catalizador por debajo del umbral (banco 2)';
seq('P0440', [
  'Sistema de vapores de combustible (EVAP): fallo',
  'EVAP: caudal de purga incorrecto',
  'EVAP: fuga pequeña detectada',
  'EVAP: fallo del circuito de la válvula de purga',
  'EVAP: circuito de la válvula de purga abierto',
  'EVAP: cortocircuito en la válvula de purga',
  'EVAP: fallo del circuito de control de ventilación',
  'EVAP: circuito de ventilación abierto',
  'EVAP: cortocircuito en el circuito de ventilación',
  'EVAP: fallo de la válvula de ventilación',
  'EVAP: fallo del sensor de presión',
  'EVAP: sensor de presión fuera de rango',
  'EVAP: señal baja del sensor de presión',
  'EVAP: señal alta del sensor de presión',
  'EVAP: señal intermitente del sensor de presión',
  'EVAP: fuga grande detectada',
  'EVAP: fuga muy pequeña detectada',
  'EVAP: fuga detectada (tapón de combustible flojo o sin poner)',
]);
seq('P0460', circuit('Sensor de nivel de combustible').slice(0, 4));
T.P0480 = 'Ventilador de refrigeración 1: fallo del circuito de control';
T.P0481 = 'Ventilador de refrigeración 2: fallo del circuito de control';
T.P0491 = 'Aire secundario: caudal insuficiente (banco 1)';
T.P0492 = 'Aire secundario: caudal insuficiente (banco 2)';
T.P0500 = 'Sensor de velocidad del vehículo A: fallo';
T.P0501 = 'Sensor de velocidad del vehículo A: rango o rendimiento incorrecto';
seq('P0505', [
  'Control de ralentí: fallo del sistema',
  'Control de ralentí: régimen inferior al esperado',
  'Control de ralentí: régimen superior al esperado',
]);
seq('P0520', circuit('Sensor / interruptor de presión de aceite').slice(0, 4));
T.P0560 = 'Tensión del sistema: fallo';
T.P0562 = 'Tensión del sistema baja';
T.P0563 = 'Tensión del sistema alta';
seq('P0597', [
  'Calefactor del termostato: circuito de control abierto',
  'Calefactor del termostato: circuito de control bajo',
  'Calefactor del termostato: circuito de control alto',
]);
seq('P0600', [
  'Enlace de comunicación serie: fallo',
  'Centralita: error de suma de comprobación de la memoria',
  'Centralita: error de programación',
  'Centralita: error de la memoria permanente (KAM)',
  'Centralita: error de memoria RAM',
  'Centralita: error de memoria ROM',
  'Centralita: fallo del procesador',
]);
T.P0620 = 'Alternador: fallo del circuito de control';
T.P0670 = 'Módulo de precalentamiento: fallo del circuito de control';
for (let c = 1; c <= 6; c++) T[`P067${c}`] = `Bujía de precalentamiento del cilindro ${c}: fallo de circuito`;
T.P0700 = 'Control de la caja de cambios: avería registrada (petición de testigo)';
T.P0705 = 'Sensor de posición del selector de marchas: fallo de circuito';
T.P0715 = 'Sensor de velocidad de entrada / turbina: fallo de circuito';
T.P0720 = 'Sensor de velocidad de salida: fallo de circuito';
T.P0729 = 'Relación incorrecta en 6ª marcha';
seq('P0730', [
  'Relación de marcha incorrecta',
  'Relación incorrecta en 1ª marcha',
  'Relación incorrecta en 2ª marcha',
  'Relación incorrecta en 3ª marcha',
  'Relación incorrecta en 4ª marcha',
  'Relación incorrecta en 5ª marcha',
  'Relación incorrecta en marcha atrás',
]);
T.P0740 = 'Embrague del convertidor de par: fallo de circuito';
T.P0741 = 'Embrague del convertidor de par: no cierra o rendimiento incorrecto';

T.P2002 = 'Filtro de partículas (DPF): eficiencia por debajo del umbral (banco 1)';
T.P2004 = 'Mariposas de admisión variable atascadas abiertas (banco 1)';
T.P2005 = 'Mariposas de admisión variable atascadas abiertas (banco 2)';
T.P2006 = 'Mariposas de admisión variable atascadas cerradas (banco 1)';
T.P2008 = 'Mariposas de admisión variable: circuito de control abierto (banco 1)';
T.P2015 = 'Sensor de posición de las mariposas de admisión: fuera de rango (banco 1)';
seq('P2096', [
  'Ajuste de combustible tras el catalizador demasiado pobre (banco 1)',
  'Ajuste de combustible tras el catalizador demasiado rico (banco 1)',
  'Ajuste de combustible tras el catalizador demasiado pobre (banco 2)',
  'Ajuste de combustible tras el catalizador demasiado rico (banco 2)',
  'Motor de la mariposa: circuito abierto',
  'Motor de la mariposa: rango o rendimiento incorrecto',
  'Motor de la mariposa: circuito bajo',
  'Motor de la mariposa: circuito alto',
]);
T.P2111 = 'Actuador de la mariposa atascado abierto';
T.P2112 = 'Actuador de la mariposa atascado cerrado';
T.P2119 = 'Cuerpo de mariposa: rango o rendimiento incorrecto';
T.P2122 = 'Sensor de posición de mariposa / pedal D: señal baja';
T.P2123 = 'Sensor de posición de mariposa / pedal D: señal alta';
T.P2127 = 'Sensor de posición de mariposa / pedal E: señal baja';
T.P2128 = 'Sensor de posición de mariposa / pedal E: señal alta';
T.P2135 = 'Sensores de posición de mariposa / pedal A y B: señales incoherentes';
T.P2138 = 'Sensores de posición de mariposa / pedal D y E: señales incoherentes';
T.P2183 = 'Sensor de temperatura del refrigerante 2: rango o rendimiento incorrecto';
T.P2184 = 'Sensor de temperatura del refrigerante 2: señal baja';
T.P2185 = 'Sensor de temperatura del refrigerante 2: señal alta';
seq('P2187', [
  'Mezcla demasiado pobre al ralentí (banco 1)',
  'Mezcla demasiado rica al ralentí (banco 1)',
  'Mezcla demasiado pobre al ralentí (banco 2)',
  'Mezcla demasiado rica al ralentí (banco 2)',
  'Mezcla demasiado pobre con carga alta (banco 1)',
  'Mezcla demasiado rica con carga alta (banco 1)',
]);
T.P2195 = 'Sonda lambda B1S1: señal atascada en pobre';
T.P2196 = 'Sonda lambda B1S1: señal atascada en rico';
seq('P2226', circuit('Sensor de presión barométrica').slice(0, 4));
T.P2263 = 'Turbo / compresor: rendimiento incorrecto del sistema de sobrealimentación';
T.P2270 = 'Sonda lambda B1S2: señal atascada en pobre';
T.P2271 = 'Sonda lambda B1S2: señal atascada en rico';
T.P2279 = 'Fuga en el sistema de admisión de aire';
T.P2299 = 'Señales incompatibles entre pedal de freno y acelerador';
T.P242F = 'Filtro de partículas (DPF): obstruido por acumulación de ceniza';
seq('P2452', circuit('Sensor de presión diferencial del filtro de partículas'));
T.P2457 = 'Refrigeración de los gases EGR: rendimiento incorrecto';
T.P2458 = 'Filtro de partículas (DPF): duración de la regeneración incorrecta';
T.P2459 = 'Filtro de partículas (DPF): frecuencia de regeneración incorrecta';
T.P2463 = 'Filtro de partículas (DPF): acumulación excesiva de hollín';

T.U0001 = 'Bus CAN de alta velocidad: fallo de comunicación';
T.U0073 = 'Bus de comunicación de las centralitas desactivado';
T.U0100 = 'Sin comunicación con la centralita del motor';
T.U0101 = 'Sin comunicación con la centralita de la caja de cambios';
T.U0121 = 'Sin comunicación con la centralita del ABS';
T.U0140 = 'Sin comunicación con el módulo de carrocería';
T.U0155 = 'Sin comunicación con el cuadro de instrumentos';
T.U0401 = 'Datos no válidos recibidos de la centralita del motor';
T.U0415 = 'Datos no válidos recibidos de la centralita del ABS';

export const DTC_TABLE = T;

const P0_AREAS = {
  0: 'medición de combustible/aire y distribución variable',
  1: 'medición de combustible y aire',
  2: 'medición de combustible y aire (inyección)',
  3: 'encendido o fallos de combustión',
  4: 'control de emisiones',
  5: 'velocidad, ralentí y entradas auxiliares',
  6: 'centralita y salidas auxiliares',
  7: 'caja de cambios',
  8: 'caja de cambios',
  9: 'caja de cambios',
  A: 'propulsión híbrida',
  B: 'propulsión híbrida',
  C: 'propulsión híbrida',
};
const LETTERS = { P: 'motor y transmisión', C: 'chasis', B: 'carrocería', U: 'red de comunicación' };

/** @returns {{text: string, source: 'tabla'|'rango'|'fabricante'}} */
export function describeDtc(code) {
  if (T[code]) return { text: T[code], source: 'tabla' };
  const [letter, d1, d2] = code;
  const manufacturer = letter === 'P'
    ? d1 === '1' || (d1 === '3' && '0123'.includes(d2))
    : d1 === '1' || d1 === '2';
  if (manufacturer) {
    return { text: 'Código específico del fabricante (BMW)', source: 'fabricante' };
  }
  const area = letter === 'P' && d1 === '0' ? P0_AREAS[d2] : null;
  return {
    text: `Código genérico sin descripción en la app (${area ?? LETTERS[letter] ?? 'sistema desconocido'})`,
    source: 'rango',
  };
}
