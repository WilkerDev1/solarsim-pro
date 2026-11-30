import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { installDownloadedWindowsUpdate, isPortableWindowsBuild, usesNsisAutoUpdate } from '../windowsInstaller';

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

// 4. Instalar la actualización: silenciosa (sin asistente ni página «para quién») y reabre la app.
const calls: unknown[][] = [];
installDownloadedWindowsUpdate({ quitAndInstall: (...args: unknown[]) => { calls.push(args); } });
assert.deepEqual(calls, [[true, true]]);

console.log('Windows installer: scope, fixed shortcut, portable and silent update passed.');
