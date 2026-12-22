# Diagnosis E90

Aplicación web de diagnosis OBD2 para BMW Serie 3 E90 (2005-2011) con un adaptador tipo ELM327 por Bluetooth LE. Lee y borra averías genéricas, muestra datos en vivo, graba un registro exportable a CSV y tiene un terminal.

**Estado: probada solo con el simulador incluido. No se ha probado en un coche real ni con el adaptador Carly.**

## Ejecutar en el ordenador

Hace falta Node.js. No hay que instalar dependencias.

```
node server.mjs          # http://localhost:5173  (otro puerto: node server.mjs 8080)
node --test              # pruebas
```

No funciona abriendo `index.html` como archivo: tiene que servirse por HTTP(S).

## iPhone

Apple no permite usar Bluetooth desde Safari ni desde Chrome en iPhone o iPad. **Este camino no se ha probado en ningún dispositivo real.**

1. Instala desde la App Store el navegador gratuito **Bluefy** (o **WebBLE**).
2. Publica esta carpeta en un alojamiento con **HTTPS** (por ejemplo GitHub Pages, Netlify o Cloudflare Pages). Son archivos estáticos, sin compilación. El iPhone no puede abrir el `localhost` del ordenador.
3. Abre la dirección HTTPS **dentro de Bluefy/WebBLE** y pulsa «Conectar por Bluetooth LE».

El modo sin conexión (service worker) puede no estar disponible en esos navegadores; en ese caso hace falta cobertura para cargar la página. El navegador debe quedar en primer plano mientras se usa.

## Android y Windows

Chrome (Android o Windows) o Edge (Windows), por HTTPS o desde `localhost`.

Para probar en un Android sin publicar la app: activa la depuración USB, conecta el móvil, ejecuta `adb reverse tcp:5173 tcp:5173` y abre `http://localhost:5173` en el móvil.

## Probar con el adaptador

1. Enchufa el lector al puerto OBD (bajo el salpicadero, lado del conductor) y pon el contacto.
2. Cierra la app de Carly: el adaptador solo admite una conexión a la vez. No lo emparejes desde los ajustes de Bluetooth del teléfono.
3. Pulsa «Conectar por Bluetooth LE» y elige el adaptador.
4. Si no conecta, abre **Informe de conexión**, pulsa **Copiar informe** y guarda el texto. Indica qué servicios y características ofrece tu adaptador, que es lo que se necesita para adaptar la app.
5. Si tu adaptador usa un servicio que no está en la lista, añade su UUID en **Ajustes** y vuelve a conectar. El navegador solo ve los servicios declarados de antemano; un informe sin ningún servicio suele significar que falta ese UUID (se puede averiguar con una app como nRF Connect).

Antes de borrar averías, léelas y apúntalas. Borra con el motor parado y el contacto puesto.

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
- No se sabe si el adaptador Carly acepta comandos ELM327 en todas sus versiones ni qué servicios Bluetooth usa.
- La grabación se pausa al salir de «En vivo»/«Registro», al ocultar la app o al apagarse la pantalla, y se pierde al cerrar la página.

## Cambios y caché

Tras modificar cualquier archivo publicado, sube `VERSION` en `sw.js` (y añade a `SHELL` los archivos nuevos). En local, abre `http://localhost:5173/?nosw` para no registrar el service worker.

## Estructura

```
src/transport/  ble, serial y simulador (interfaz común)
src/elm.js      cola de comandos ELM327
src/obd/        analizador, PIDs, DTC, CSV y sesión (sin DOM)
src/ui/         pantallas
test/           pruebas con node:test
```
