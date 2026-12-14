import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { duplicateWindowsInstallError, installDownloadedWindowsUpdate, isPortableWindowsBuild, usesNsisAutoUpdate } from '../windowsInstaller';

// Instalador de Windows: una sola instalación, un solo acceso directo y actualización silenciosa.
const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const build = pkg.build;

// 1. La ruta de actualización existente no cambia: mismo appId, productName y nombre de acceso directo.
assert.equal(build.appId, 'com.solarsim.pro', 'cambiar appId cambia el GUID de NSIS y crea una segunda instalación');
assert.equal(build.productName, 'SolarSim Pro');
assert.equal(build.nsis.shortcutName, 'SolarSim Pro', 'el nombre del acceso directo es fijo');
assert.equal(build.nsis.guid, undefined, 'un GUID explícito distinto del derivado de appId rompería la detección de la instalación previa');
assert.equal(build.nsis.oneClick, false);
assert.equal(build.nsis.perMachine, false, 'instalación por usuario, como todas las versiones publicadas');
assert.equal(build.nsis.createDesktopShortcut, true, 'el valor «always» recrearía el acceso directo que el usuario borró');
assert.notEqual(build.nsis.deleteAppDataOnUninstall, true, 'desinstalar una copia duplicada no debe borrar los datos locales');

// 1b. Icono propio: sin él electron-builder incrusta el de Electron en el .exe, y el acceso directo lo toma de ahí.
assert.equal(build.nsis.installerIcon, build.win.icon);
assert.equal(build.nsis.uninstallerIcon, build.win.icon);
const ico = fs.readFileSync(path.join(root, build.win.icon));
assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'cabecera ICO');
const iconSizes = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
  const entry = 6 + i * 16;
  const [length, offset] = [ico.readUInt32LE(entry + 8), ico.readUInt32LE(entry + 12)];
  assert.ok(length > 0 && offset + length <= ico.length, 'cada imagen está dentro del archivo');
  assert.equal(ico.readUInt16LE(entry + 6), 32, 'con transparencia');
  return ico[entry] || 256;
});
assert.deepEqual(iconSizes.sort((a, b) => a - b), [16, 24, 32, 48, 64, 128, 256], 'tamaños que piden Windows y NSIS');
// Linux: el mismo isotipo, cuadrado y de 512 px, del que salen los iconos de los paquetes.
const png = fs.readFileSync(path.join(root, build.linux.icon));
assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 512, 512]);
// Bordes limpios: solo el contorno suavizado es semitransparente. El PNG de origen trae restos de compresión casi blancos
// alrededor del dibujo, que se notan sobre un lanzador gris u oscuro.
assert.deepEqual([...png.subarray(24, 29)], [8, 6, 0, 0, 0], 'RGBA de 8 bits sin entrelazar');
const chunks: Buffer[] = [];
for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
const scan = inflateSync(Buffer.concat(chunks));
const [side, stride] = [512, 512 * 4];
const pixels = Buffer.alloc(side * stride);
for (let y = 0; y < side; y++) for (let x = 0; x < stride; x++) {
  const filter = scan[y * (stride + 1)];
  const [left, up, corner] = [x >= 4 ? pixels[y * stride + x - 4] : 0, y ? pixels[(y - 1) * stride + x] : 0, x >= 4 && y ? pixels[(y - 1) * stride + x - 4] : 0];
  const [toLeft, toUp, toCorner] = [left, up, corner].map((value) => Math.abs(left + up - corner - value));
  const paeth = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
  pixels[y * stride + x] = scan[y * (stride + 1) + 1 + x] + [0, left, up, (left + up) >> 1, paeth][filter];
}
let [translucent, whitish] = [0, 0];
for (let at = 0; at < pixels.length; at += 4) {
  if (pixels[at + 3] > 0 && pixels[at + 3] < 255) translucent++;
  if (pixels[at + 3] > 0 && Math.min(pixels[at], pixels[at + 1], pixels[at + 2]) > 200) whitish++;
}
assert.ok(translucent / (side * side) < 0.06, `semitransparente: ${(100 * translucent / (side * side)).toFixed(1)} %`);
assert.equal(whitish, 0, 'sin halo blanco');
assert.equal(build.extraResources.find((item: { to: string }) => item.to === 'electsun-emblem-transparent.png').from, build.linux.icon, 'la ventana usa el mismo icono');
for (const icon of [build.win.icon, build.linux.icon]) assert.ok(!icon.startsWith('build/'), '`build/` está en .gitignore: no llegaría a CI');

// 2. El script NSIS propio existe, está enlazado y fija el ámbito de la instalación.
assert.equal(typeof build.nsis.include, 'string');
const includePath = path.join(root, build.nsis.include);
assert.ok(!build.nsis.include.startsWith('build/'), '`build/` está en .gitignore: el script no llegaría a CI');
assert.ok(fs.existsSync(includePath), `falta ${build.nsis.include}`);
const nsh = fs.readFileSync(includePath, 'utf8');
const macroBody = (name: string) => {
  const match = nsh.match(new RegExp(`!macro ${name}\\b([\\s\\S]*?)!macroend`));
  assert.ok(match, `falta la macro ${name}`);
  return match[1];
};
const installMode = macroBody('customInstallMode');
assert.match(installMode, /!ifndef BUILD_UNINSTALLER/, 'el desinstalador conserva la elección cuando hay dos copias');
assert.match(installMode, /\$hasPerMachineInstallation == "1"/);
assert.match(installMode, /StrCpy \$isForceMachineInstall "1"/, 'una instalación previa para todos los usuarios se sigue actualizando ahí');
assert.match(installMode, /StrCpy \$isForceCurrentInstall "1"/, 'sin instalación para todos, siempre por usuario');
const init = macroBody('customInit');
// En la instancia elevada HKCU es el del administrador: no debe decidir el ámbito con sus claves.
assert.ok(init.indexOf('UAC_IsInnerInstance') < init.indexOf('$hasPerMachineInstallation'), 'customInit no actúa en la instancia UAC interna');
assert.match(init, /\$hasPerMachineInstallation == "1"/);
assert.match(init, /\$hasPerUserInstallation == "1"/);
assert.match(init, /\$\{IfNot\} \$\{Silent\}/i, 'el aviso de copias duplicadas nunca bloquea una actualización silenciosa');
assert.match(init, /MessageBox/);
// El script no crea accesos directos por su cuenta: eso lo hace la plantilla, que respeta si el usuario lo borró.
assert.doesNotMatch(nsh, /CreateShortCut/i);
assert.doesNotMatch(nsh, /Delete\s+"?\$DESKTOP/i, 'no se borran accesos directos que el instalador no puede atribuir con certeza');

// 3. Versión portátil: no instala el NSIS encima (crearía una instalación y un acceso directo más).
assert.equal(isPortableWindowsBuild('win32', { PORTABLE_EXECUTABLE_FILE: 'C:\\x\\SolarSim-Pro-2.11.1.exe' }), true);
assert.equal(isPortableWindowsBuild('win32', {}), false);
assert.equal(isPortableWindowsBuild('win32', { PORTABLE_EXECUTABLE_FILE: '' }), false);
assert.equal(isPortableWindowsBuild('linux', { PORTABLE_EXECUTABLE_FILE: 'x' }), false);
assert.equal(usesNsisAutoUpdate('win32', {}, true), true);
assert.equal(usesNsisAutoUpdate('win32', { PORTABLE_EXECUTABLE_FILE: 'x' }, true), false);
assert.equal(usesNsisAutoUpdate('win32', {}, false), false, 'en desarrollo no hay instalador');
assert.equal(usesNsisAutoUpdate('linux', {}, true), false);

// 4. Dos copias: si se ejecuta la de «todos los usuarios», el instalador silencioso actualizaría la otra y
// el acceso directo público seguiría abriendo la antigua para siempre. Se avisa en lugar de descargar.
const env = { LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
const perUserExe = 'C:\\Users\\ana\\AppData\\Local\\Programs\\SolarSim Pro\\SolarSim Pro.exe';
const machineExe = 'C:\\Program Files\\SolarSim Pro\\SolarSim Pro.exe';
const exists = (file: string) => file.toLowerCase() === perUserExe.toLowerCase();
assert.match(duplicateWindowsInstallError('win32', machineExe, env, exists) ?? '', /dos veces[\s\S]*todos los usuarios/);
assert.match(duplicateWindowsInstallError('win32', machineExe.toUpperCase(), env, exists) ?? '', /dos veces/, 'Windows no distingue mayúsculas en rutas');
assert.equal(duplicateWindowsInstallError('win32', perUserExe, env, exists), null, 'la copia por usuario se actualiza normalmente');
assert.equal(duplicateWindowsInstallError('win32', machineExe, env, () => false), null, 'solo «para todos»: se actualiza esa');
assert.equal(duplicateWindowsInstallError('win32', machineExe, {}, exists), null, 'sin variables de entorno no se adivina');
assert.equal(duplicateWindowsInstallError('linux', machineExe, env, exists), null);

// 5. Instalar la actualización: silenciosa (sin asistente ni página «para quién») y reabre la app.
const calls: unknown[][] = [];
const updater = Object.assign(new EventEmitter(), { quitAndInstall: (...args: unknown[]) => { calls.push(args); } });
assert.deepEqual(installDownloadedWindowsUpdate(updater), { success: true });
assert.deepEqual(calls, [[true, true]]);
// Sin instalador que lanzar, la app no se cierra: la interfaz tiene que saberlo.
updater.on('error', () => {});
updater.quitAndInstall = () => { updater.emit('error', new Error('Sin instalador')); };
assert.deepEqual(installDownloadedWindowsUpdate(updater), { success: false, error: 'Sin instalador' });
assert.equal(updater.listenerCount('error'), 1, 'no deja escuchas');

console.log('Windows installer: scope, fixed shortcut, portable and silent update passed.');
