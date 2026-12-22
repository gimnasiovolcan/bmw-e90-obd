// Prepara www/ para la app nativa (Capacitor): copia la web y empaqueta el complemento Bluetooth.
// La versión web no necesita este paso.
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const www = fileURLToPath(new URL('../www/', import.meta.url));

await rm(www, { recursive: true, force: true });
await mkdir(www, { recursive: true });
for (const name of ['index.html', 'styles.css', 'icon.svg', 'manifest.webmanifest', 'src']) {
  await cp(`${root}${name}`, `${www}${name}`, { recursive: true });
}
await build({
  stdin: { contents: "export { BleClient } from '@capacitor-community/bluetooth-le';", resolveDir: root },
  bundle: true,
  format: 'esm',
  target: 'safari16',
  outfile: `${www}vendor/capacitor-ble.js`,
});
console.log('www/ preparada para la app nativa.');
