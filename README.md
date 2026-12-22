# Diagnosis E90

Aplicación web de diagnosis OBD2 para BMW Serie 3 E90 (2005-2011) con un adaptador tipo ELM327 por Bluetooth LE. Lee y borra averías genéricas, muestra los monitores de preparación (los que mira la ITV) y los datos congelados de la avería, muestra datos en vivo, graba un registro exportable a CSV y tiene un terminal.

- **Monitores de preparación**: al leer averías, lista los monitores que declara cada centralita (completado o pendiente). Solo probado con el simulador; la decodificación se comprueba además con la respuesta `00 06 80 80` de un coche real, pero la pantalla no se ha probado en el coche.
- **Datos congelados** (modo 02): indica si el coche guardó las condiciones de una avería y las muestra bajo demanda. Solo probado con el simulador.

**Estado: probado en un coche real solo lo básico (BMW E90 de 2006 por línea K con el lector Carly CUA-V200: conexión, bastidor, testigo y lectura de averías con 0 códigos). El resto de funciones solo se ha probado con el simulador incluido. Ver [Probar con el adaptador](#probar-con-el-adaptador).**

## Ejecutar en el ordenador

Hace falta Node.js. La versión web no necesita instalar dependencias; `npm install` solo hace falta para preparar la app de iPhone.

```
node server.mjs          # http://localhost:5173  (otro puerto: node server.mjs 8080)
node --test              # pruebas
```

No funciona abriendo `index.html` como archivo: tiene que servirse por HTTP(S).

## iPhone: app nativa

La misma aplicación empaquetada como app de iOS (16 o posterior). Usa el Bluetooth del propio sistema (CoreBluetooth), así que lista **todos** los servicios del adaptador sin tener que saber sus UUID de antemano. **Este camino no se ha probado en ningún iPhone real ni con el adaptador Carly**: solo se ha comprobado que compila y las pruebas con un Bluetooth simulado.

Necesitas un PC con Windows, el iPhone, su cable USB y un Apple ID (sirve uno gratuito).

1. En el PC, abre la página [Releases](https://github.com/gimnasiovolcan/bmw-e90-obd/releases/latest) y descarga `DiagnosisE90.ipa`. Está **sin firmar**: no se instala tocándolo en el iPhone.
2. Instala [Sideloadly](https://sideloadly.io/). Necesita **iTunes e iCloud para Windows descargados de la web de Apple**, no las versiones de Microsoft Store; sigue las instrucciones de la propia web de Sideloadly para este paso.
3. Conecta el iPhone por USB, desbloquéalo y pulsa «Confiar» en este ordenador.
4. Abre Sideloadly, arrastra el `.ipa`, escribe tu Apple ID y pulsa *Start*. La contraseña la escribes tú; Sideloadly la envía a Apple para firmar la app. Es un programa de terceros: si prefieres no darle tu cuenta principal, crea un Apple ID aparte solo para esto (y si pide una contraseña específica de app, se genera en la web de tu cuenta de Apple).
5. En el iPhone, activa **Ajustes → Privacidad y seguridad → Modo de desarrollador** (iOS 16 o posterior; el iPhone se reinicia). Después, en **Ajustes → General → VPN y gestión de dispositivos**, confía en tu Apple ID como desarrollador.
6. Al abrir la app por primera vez, permite el uso de Bluetooth.

Con un Apple ID gratuito:

- La app **deja de abrirse a los 7 días**. Se reinstala igual (pasos 3 y 4); si la instalas encima, sin borrarla, conserva sus datos.
- Solo puede haber **3 apps** instaladas de esta forma a la vez.

Para probar con el coche, sigue [Probar con el adaptador](#probar-con-el-adaptador); en la app no hace falta tocar los UUID de **Ajustes**. La lista de dispositivos muestra todo lo que haya cerca (los que no anuncian nombre aparecen como «Unknown»). Si no conecta, copia el **Informe de conexión**: empieza por `[NATIVO]` y detalla cada servicio y característica.

Cada cambio en `main` (salvo los que solo tocan este README) compila una versión nueva con GitHub Actions (`.github/workflows/ios.yml`). El proyecto de iOS no se guarda en el repositorio.

## iPhone sin instalar nada: navegador Bluefy

Apple no permite usar Bluetooth desde Safari ni desde Chrome en iPhone o iPad. **Este camino no se ha probado en ningún dispositivo real.**

1. Instala desde la App Store el navegador gratuito **Bluefy** (o **WebBLE**).
2. Publica esta carpeta en un alojamiento con **HTTPS** (por ejemplo GitHub Pages, Netlify o Cloudflare Pages). Son archivos estáticos, sin compilación. El iPhone no puede abrir el `localhost` del ordenador.
3. Abre la dirección HTTPS **dentro de Bluefy/WebBLE** y pulsa «Conectar por Bluetooth LE».

El modo sin conexión (service worker) puede no estar disponible en esos navegadores; en ese caso hace falta cobertura para cargar la página. El navegador debe quedar en primer plano mientras se usa.

## Android y Windows

Chrome (Android o Windows) o Edge (Windows), por HTTPS o desde `localhost`.

Para probar en un Android sin publicar la app: activa la depuración USB, conecta el móvil, ejecuta `adb reverse tcp:5173 tcp:5173` y abre `http://localhost:5173` en el móvil.

## Probar con el adaptador

Hace falta un adaptador que hable ELM327. El lector **Carly CUA-V200** (firmware `carly-universal v200`, servicio Bluetooth `ffe0`) funciona para OBD2 genérico: en un E90 de 2006 conectó por línea K (KWP2000, inicialización rápida) y respondió a los modos 01, 03, 07 y 09. No da acceso a los módulos BMW: el motor no contesta a las peticiones propias de BMW por ese canal, no hay D-CAN en ese coche y el lector rechaza las órdenes de inicialización manual (`ATFI`, `ATSI`).

Ese mismo lector respondió una vez el texto fijo `Health360` a todas las órdenes menos `ATI`; minutos después, sin cambiar nada en la app, funcionó. No se sabe qué lo provoca (quizá el contacto quitado o la app de Carly abierta). La app lo detecta, lo dice y no muestra averías ni datos en vivo.

1. Enchufa el lector al puerto OBD (bajo el salpicadero, lado del conductor) y pon el contacto.
2. Cierra la app de Carly: el adaptador solo admite una conexión a la vez. No lo emparejes desde los ajustes de Bluetooth del teléfono.
3. Pulsa «Conectar por Bluetooth LE» y elige el adaptador.
4. Si no conecta, abre **Informe de conexión**, pulsa **Copiar informe** y guarda el texto. Indica qué servicios y características ofrece tu adaptador, que es lo que se necesita para adaptar la app.
5. Si tu adaptador usa un servicio que no está en la lista, añade su UUID en **Ajustes** y vuelve a conectar. El navegador solo ve los servicios declarados de antemano; un informe sin ningún servicio suele significar que falta ese UUID (se puede averiguar con una app como nRF Connect).

Antes de borrar averías, léelas y apúntalas. Borra con el motor parado y el contacto puesto.

## Prueba de compatibilidad BMW

En **Terminal**, el botón «Prueba de compatibilidad BMW» sirve para averiguar qué chip lleva el adaptador y qué buses y peticiones de BMW acepta el coche, antes de implementar la diagnosis por módulos. Es **solo lectura**: identifica el adaptador, repite las lecturas genéricas y pide identificación y averías a la centralita del motor (y a otras direcciones por D-CAN) por línea K y por CAN. No borra, no escribe ni cambia de sesión de diagnóstico.

Con el contacto puesto tarda 1–2 minutos; no bloquees la pantalla. Se puede cancelar, y en cualquier caso al terminar se vuelve a la configuración normal. El resultado se puede copiar o compartir. **El informe incluye el número de bastidor (VIN)**: ten cuidado con dónde lo pegas.

## Simulador

En «Conexión», elige perfil y pulsa «Usar simulador»:

- **CAN 500 kbit** (E90 desde 03/2007): motor y caja de cambios responden.
- **Línea K** (E90 anteriores): respuestas más lentas y sin modo 0A.

Los datos, las averías y el VIN del simulador son inventados.

## Límites

- Solo OBD2 genérico (emisiones): motor y, a veces, caja de cambios. **No** lee ABS, airbag, confort, códigos hexadecimales propios de BMW, ni hace codificación o registro de batería.
- Los códigos P1xxx y P3xxx aparecen como «específico del fabricante» sin descripción.
- La única escritura que hace la app es el borrado de averías (modo 04), con confirmación. El **terminal** envía lo que escribas, sin filtros.
- Borrar averías reinicia los monitores de diagnóstico y no elimina los códigos permanentes.
- El consumo instantáneo es una estimación a partir del caudalímetro; en diésel puede desviarse muchísimo.
- La velocidad de refresco depende del protocolo y del número de datos marcados: en línea K es lenta.
- Con el lector Carly CUA-V200 solo hay OBD2 genérico (motor); los demás módulos BMW no son accesibles. No se sabe cómo se comportan otras versiones de Carly.
- La grabación se pausa al salir de «En vivo»/«Registro», al ocultar la app o al apagarse la pantalla, y se pierde al cerrar la página.

## Cambios y caché

Tras modificar cualquier archivo publicado, sube `VERSION` en `sw.js` (y añade a `SHELL` los archivos nuevos). En local, abre `http://localhost:5173/?nosw` para no registrar el service worker.

## Estructura

```
src/transport/  ble, native (app iOS), serial y simulador (interfaz común)
src/elm.js      cola de comandos ELM327
src/bmw/        prueba de compatibilidad BMW (solo lectura, sin DOM)
src/obd/        analizador, PIDs, DTC, CSV y sesión (sin DOM)
src/ui/         pantallas
test/           pruebas con node:test
scripts/        build-native.mjs prepara www/ para la app (npm run build:native)
resources/      icono de la app de iPhone
```
