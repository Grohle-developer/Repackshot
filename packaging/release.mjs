#!/usr/bin/env node
// `npm run release`: the desktop release, built locally (phase P2; P1 uses it).
//
//   out/release/Repackshot-<v>-windows-x64-portable.zip
//   out/release/Repackshot-<v>-linux-x64-portable.tar.gz
//   out/release/repackshot_<v>_amd64.deb          (Debian, Ubuntu, Mint, Pop!_OS…)
//   out/release/Repackshot-<v>-android-tablet.apk  (P9: Android 10+ tablets; with an Android SDK)
//   out/release/Repackshot-<v>-windows-x64-setup.exe
//   out/release/Repackshot-<v>-windows-arm64-portable.zip   (P12: Windows on ARM, with llvm-mingw)
//   out/release/Repackshot-<v>-windows-arm64-setup.exe
//   out/release/SHA256SUMS.txt
//
// Steps: check the tools; build the engine for the browser (npm run
// engine:build) and the interface (npm run build); render the icon from
// docs/media/logo.svg with the local Chromium; build `repackshot` for
// x86_64-pc-windows-gnu (mingw-w64, icon and version embedded by its build.rs)
// and x86_64-unknown-linux-musl (static); take Microsoft's WebView2Loader.dll
// for the Windows window from the pinned NuGet package (lib/webview2.mjs,
// cached in out/cache/); assemble the two portable folders
// and archive them; build the installer with makensis (warnings are errors);
// write the checksums. Archives use one fixed time (SOURCE_DATE_EPOCH, else the
// last commit's), so the same tree gives the same bytes.
//
// Every package also carries `rt`, the command line renderer (RSB scene →
// image), and `repackshot-cli` (P8: renders .repack projects and serves them as
// MCP tools; needs Node.js 22), for automated renders without a window.
//
// Options: --skip-build (reuse dist/ and the engine builds), --no-installer,
// --linux-only (the Linux portable and the .deb, without mingw-w64 or NSIS),
// --no-windows-arm (no Windows on ARM packages, P12: they need llvm-mingw),
// --no-android, --android-debug (the bench's debuggable APK). The APK is built when ANDROID_HOME (or ANDROID_SDK_ROOT) names
// an Android SDK and `gradle` is on the PATH (packaging/android/README.md); it
// is signed with REPACKSHOT_ANDROID_KEYSTORE and its passwords when they are
// set, else with Android's debug key.
//
// AppImage: opt-in, only when APPIMAGETOOL points at appimagetool (MIT). It is
// not part of the default release: appimagetool embeds the type-2 AppImage
// runtime, fetched unpinned from GitHub while building, which links libfuse
// (LGPL-2.1) statically, and the project admits no LGPL code besides
// occt-import-js without a new decision (ARCHITECTURE §1).

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, targz, zip } from './lib/archive.mjs';
import { DEB_CLI_SHIM, cliFiles } from './lib/cli-layout.mjs';
import { deb } from './lib/deb.mjs';
import { ico, isAchromatic, renderIcon } from './lib/icon.mjs';
import { thirdPartyNotices } from './lib/notices.mjs';
import { webview2Loader, webview2Notice } from './lib/webview2.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE = join(ROOT, 'engine');
const OUT = join(ROOT, 'out', 'release');
const BUILD = join(OUT, 'build');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const NAME = `Repackshot-${VERSION}`;
/** The command line (P8), built by `npm run cli:build`. */
const CLI = join(ROOT, 'dist-cli', 'repackshot-cli.mjs');
/** Y12: the Blender add-on's folder (tools/blender/repackshot_link), zipped into every package under addons/blender/. */
const BLENDER_ADDON = join(ROOT, 'tools', 'blender', 'repackshot_link');
const WIN = 'x86_64-pc-windows-gnu';
const LINUX = 'x86_64-unknown-linux-musl';
/** P11: the launcher inside the Android app, for ARM tablets: static (musl), linked by Rust's own linker (no NDK). */
const ANDROID_ARM = 'aarch64-unknown-linux-musl';
const args = new Set(process.argv.slice(2));
const linuxOnly = args.has('--linux-only');
/**
 * P12: Windows on ARM, cross-built with llvm-mingw (clang, lld and mingw-w64's ARM64 libraries), static CRT. Its
 * tools by absolute path when LLVM_MINGW names the toolchain's folder: llvm-mingw has its own x86_64-w64-mingw32-*
 * too, and the x64 build keeps the system's mingw-w64.
 */
const WIN_ARM = 'aarch64-pc-windows-gnullvm';
const winArm = !linuxOnly && !args.has('--no-windows-arm');
const llvmMingw = (tool) => (process.env.LLVM_MINGW ? join(process.env.LLVM_MINGW, 'bin', `aarch64-w64-mingw32-${tool}`) : `aarch64-w64-mingw32-${tool}`);
/**
 * The Windows packages: x64, and ARM64 for Windows on ARM (P12), each with its own build, loader, names and
 * installer stub. NSIS has no ARM64 stub: ARM64's installer is an x86 program, which every Windows on ARM runs.
 */
const WINDOWS = [
  { arch: 'x64', target: WIN, env: {}, portable: 'windows-x64-portable.zip', setup: 'windows-x64-setup.exe', nsis: 'amd64-unicode' },
  ...(winArm
    ? [
        {
          arch: 'arm64',
          target: WIN_ARM,
          env: {
            CARGO_TARGET_AARCH64_PC_WINDOWS_GNULLVM_LINKER: llvmMingw('clang'),
            CARGO_TARGET_AARCH64_PC_WINDOWS_GNULLVM_RUSTFLAGS: '-C target-feature=+crt-static',
            // rt-app's build.rs: the icon and version information.
            WINDRES: llvmMingw('windres'),
          },
          portable: 'windows-arm64-portable.zip',
          setup: 'windows-arm64-setup.exe',
          nsis: 'x86-unicode',
        },
      ]
    : []),
];

function run(cmd, argv, opts = {}) {
  console.log(`$ ${cmd} ${argv.join(' ')}`);
  const r = spawnSync(cmd, argv, { stdio: 'inherit', cwd: ROOT, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} exited with ${r.status}`);
}

function output(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: 'utf8', cwd: ROOT });
  return r.status === 0 ? r.stdout : null;
}

function checkTools() {
  const missing = [];
  if (output('cargo', ['--version']) === null) missing.push('cargo (Rust)');
  const targets = output('rustup', ['target', 'list', '--installed']) ?? '';
  for (const t of [...(linuxOnly ? [] : [WIN]), ...(winArm ? [WIN_ARM] : []), LINUX, 'wasm32-unknown-unknown']) if (!targets.split(/\r?\n/).includes(t)) missing.push(`rustup target ${t}`);
  if (!linuxOnly && output('x86_64-w64-mingw32-gcc', ['--version']) === null) missing.push('x86_64-w64-mingw32-gcc (mingw-w64)');
  if (winArm && output(llvmMingw('clang'), ['--version']) === null) missing.push('aarch64-w64-mingw32-clang (llvm-mingw: set LLVM_MINGW to its folder; or --no-windows-arm)');
  if (!linuxOnly && !args.has('--no-installer') && output('makensis', ['-VERSION']) === null) missing.push('makensis (NSIS 3)');
  if (missing.length) throw new Error(`missing tools:\n  ${missing.join('\n  ')}`);
  if (!linuxOnly && output('x86_64-w64-mingw32-windres', ['--version']) === null) console.warn('warning: x86_64-w64-mingw32-windres not found: repackshot.exe gets no icon or version information');
}

function sourceDate() {
  const fromEnv = Number(process.env.SOURCE_DATE_EPOCH);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return new Date(fromEnv * 1000);
  const git = Number(output('git', ['log', '-1', '--format=%ct'])?.trim());
  return new Date((Number.isFinite(git) && git > 0 ? git : 1767225600) * 1000);
}

async function makeIcon() {
  const dir = join(BUILD, 'icon');
  mkdirSync(dir, { recursive: true });
  const images = await renderIcon(readFileSync(join(ROOT, 'docs', 'media', 'logo.svg'), 'utf8'));
  for (const img of images) {
    if (!isAchromatic(img.rgba)) throw new Error(`the ${img.size} px icon is not black and white`);
    writeFileSync(join(dir, `repackshot-${img.size}.png`), img.png);
  }
  writeFileSync(join(dir, 'repackshot.ico'), ico(images));
  copyFileSync(join(dir, 'repackshot-256.png'), join(dir, 'icon.png'));
  // The icon of a project file (.repack): the white sheet with the sphere on it, for the installer's file type.
  const sheets = await renderIcon(readFileSync(join(ROOT, 'docs', 'media', 'file.svg'), 'utf8'));
  for (const img of sheets) if (!isAchromatic(img.rgba)) throw new Error(`the ${img.size} px project file icon is not black and white`);
  writeFileSync(join(dir, 'repack-file.ico'), ico(sheets));
  writeFileSync(join(dir, 'project-icon.png'), sheets.find((i) => i.size === 256).png);
  return { ico: join(dir, 'repackshot.ico'), png: join(dir, 'icon.png'), fileIco: join(dir, 'repack-file.ico'), filePng: join(dir, 'project-icon.png') };
}

function cargoBuild(target, env = {}) {
  run('cargo', ['build', '--manifest-path', join(ENGINE, 'Cargo.toml'), '--release', '-p', 'rt-app', '--target', target], { env: { ...process.env, ...env } });
  return join(ENGINE, 'target', target, 'release', target.includes('windows') ? 'repackshot.exe' : 'repackshot');
}

/** `rt`, the command line renderer, for a target. */
function cargoBuildRt(target, env = {}) {
  run('cargo', ['build', '--manifest-path', join(ENGINE, 'Cargo.toml'), '--release', '-p', 'rt-cli', '--bin', 'rt', '--target', target], { env: { ...process.env, ...env } });
  return join(ENGINE, 'target', target, 'release', target.includes('windows') ? 'rt.exe' : 'rt');
}

const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

function readme(os, portable = true) {
  const win = os === 'windows';
  const exe = win ? 'repackshot.exe' : './repackshot';
  const browser = win ? 'Microsoft Edge (it comes with Windows; Google Chrome when Edge is missing)' : 'Chromium, Google Chrome, Microsoft Edge or Brave (the first one found; REPACKSHOT_BROWSER names another)';
  const navegador = win ? 'Microsoft Edge (viene con Windows; Google Chrome si falta Edge)' : 'Chromium, Google Chrome, Microsoft Edge o Brave (el primero que encuentre; REPACKSHOT_BROWSER indica otro)';
  const opens = win
    ? 'It opens Repackshot in its own window, drawn by the Microsoft Edge\nWebView2 Runtime that Windows 10 and 11 keep up to date (without it, in an\napp window of Microsoft Edge or Google Chrome),'
    : `It opens Repackshot in an app window of ${browser}`;
  const abre = win
    ? 'Abre Repackshot en su propia ventana, dibujada por el Microsoft Edge\nWebView2 Runtime que Windows 10 y 11 mantienen al día (sin él, en una\nventana de aplicación de Microsoft Edge o Google Chrome),'
    : `Abre Repackshot en una ventana de aplicación de ${navegador}`;
  const data = win ? '%LOCALAPPDATA%\\Repackshot' : '~/.local/share/repackshot';
  const cliName = win ? 'repackshot-cli' : portable ? './repackshot-cli' : 'repackshot-cli';
  const rtName = win ? 'rt.exe' : portable ? './rt' : 'repackshot-rt';
  const text = `Repackshot ${VERSION} (${win ? 'Windows x64' : 'Linux x86_64'}${portable ? ', portable' : ''})
https://github.com/Grohle-developer/Repackshot

Run ${exe}. ${opens} and renders with
every core of the computer. Close the window to quit.
${win ? '\nThe program is not signed: the first time, Windows SmartScreen may warn\n("More info", then "Run anyway").\n' : portable ? `\nTo add it to the applications menu: ./install-desktop-entry.sh
(it installs icon.png and a copy of repackshot.desktop pointing here).\n` : '\nIt is in the applications menu; from a terminal: repackshot.\n'}
${`Automated renders, with no window: ${cliName} render project.repack -o out.png
renders a project with its own settings (--camera all, --size, --samples...);
${cliName} mcp serves it to an assistant as MCP tools (needs Node.js 22).
${rtName} renders a scene exported from Repackshot (.rsb). Each has --help.
The command line and the MCP server are part of the app: updating Repackshot
updates them, and ${cliName} stays where it is (so does an MCP registration
that points at it). It says in one line on stderr when a newer Repackshot
exists; --no-update-check turns that off.
`}
${portable ? `Portable: settings, AI models and logs stay in the "data" folder next to the
program, because portable.txt is here. Delete portable.txt to keep them in
${data} instead.` : win ? `Settings, AI models and logs: ${data}. Uninstall from Settings > Apps.` : `Settings, AI models and logs: ${data}. Uninstall with the package manager
(sudo apt remove repackshot); new versions: install the new .deb.`}

Requirements: ${win ? 'Windows 10 or 11, x64, with the WebView2 Runtime (or Edge or Chrome)' : 'Linux x86_64 (any distribution: the program is static), and one of those browsers'}.
Licence: PolyForm Noncommercial 1.0.0 (LICENSE): free for noncommercial use.
Third-party licences: THIRD-PARTY-NOTICES.txt.

--

Ejecuta ${exe}. ${abre}
y renderiza con todos los núcleos del equipo. Cierra la ventana para salir.
${win ? '\nEl programa no está firmado: la primera vez, Windows SmartScreen puede\navisar ("Más información" y luego "Ejecutar de todas formas").\n' : portable ? '\nPara añadirlo al menú de aplicaciones: ./install-desktop-entry.sh\n' : '\nEstá en el menú de aplicaciones; desde un terminal: repackshot.\n'}
${`Renders automáticos, sin ventana: ${cliName} render proyecto.repack -o salida.png
renderiza un proyecto con sus ajustes (--camera all, --size, --samples...);
${cliName} mcp lo sirve a un asistente como herramientas MCP (necesita Node.js 22).
${rtName} renderiza una escena exportada desde Repackshot (.rsb). Cada uno tiene --help.
La línea de comandos y el servidor MCP forman parte de la aplicación: al
actualizar Repackshot se actualizan, y ${cliName} sigue donde estaba (y también
un registro MCP que apunte a él). Avisa en una línea por stderr cuando hay un
Repackshot más nuevo; --no-update-check lo desactiva.
`}
${portable ? `Portable: los ajustes, los modelos de IA y los registros se quedan en la carpeta
"data" junto al programa, porque está portable.txt. Bórralo para guardarlos en
${data}.` : win ? `Ajustes, modelos de IA y registros: ${data}. Se desinstala desde Configuración > Aplicaciones.` : `Ajustes, modelos de IA y registros: ${data}. Se desinstala con el gestor de paquetes
(sudo apt remove repackshot); versiones nuevas: instala el nuevo .deb.`}

Licencia: PolyForm Noncommercial 1.0.0 (LICENSE): gratis para uso no comercial.
`;
  return win ? crlf(text) : text;
}

/** Gives every file and folder under `dir` the time `t` (NSIS stores file times). */
function touchAll(dir, t) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) touchAll(p, t);
    utimesSync(p, t, t);
  }
  utimesSync(dir, t, t);
}

function stage(dir, files, mtime, withCli = true) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, from] of Object.entries(files)) {
    if (typeof from === 'string') copyFileSync(from, join(dir, name));
    else writeFileSync(join(dir, name), from.text);
  }
  cpSync(join(ROOT, 'dist'), join(dir, 'app'), { recursive: true });
  if (withCli) {
    mkdirSync(join(dir, 'cli'), { recursive: true });
    copyFileSync(CLI, join(dir, 'cli', 'repackshot-cli.mjs'));
  }
  // Y12: the Blender add-on (and the watch-a-file script inside it), as the zip Blender installs from disk.
  mkdirSync(join(dir, 'addons', 'blender'), { recursive: true });
  const link = collect(BLENDER_ADDON, 'repackshot_link').filter((e) => !e.name.includes('__pycache__'));
  writeFileSync(join(dir, 'addons', 'blender', 'repackshot_link.zip'), zip(link, mtime));
  touchAll(dir, mtime);
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function mib(path) {
  return `${(statSync(path).size / 1048576).toFixed(1)} MiB`;
}

/** The Windows portables and installers, x64 and (P12) ARM64; returns the packages written. */
function windows(icon, notices, licence, mtime) {
  const artifacts = [];
  for (const w of WINDOWS) {
    // The loader of the Windows window (WebView2) for this processor, pinned by SHA-256, and its licence.
    const webview2 = webview2Loader(join(ROOT, 'out', 'cache'), w.arch);
    const loaderDll = join(BUILD, `webview2-${w.arch}`, 'WebView2Loader.dll');
    mkdirSync(join(BUILD, `webview2-${w.arch}`), { recursive: true });
    writeFileSync(loaderDll, webview2.dll);
    const exe = cargoBuild(w.target, { ...w.env, REPACKSHOT_ICON: icon.ico });
    const rtExe = cargoBuildRt(w.target, w.env);
    const winNotices = { text: notices.text + crlf(`\n${webview2Notice(webview2.licence, w.arch)}`) };

    // Windows portable.
    const winDir = join(BUILD, `windows-${w.arch}`, NAME);
    stage(winDir, {
      'repackshot.exe': exe,
      'rt.exe': rtExe,
      ...cliFiles(true),
      'WebView2Loader.dll': loaderDll,
      'portable.txt': { text: crlf('Portable mode: Repackshot keeps its data in the "data" folder next to repackshot.exe.\nDelete this file to keep it in %LOCALAPPDATA%\\Repackshot instead.\n') },
      LICENSE: licence,
      'THIRD-PARTY-NOTICES.txt': winNotices,
      'README.txt': { text: readme('windows') },
    }, mtime);
    const winZip = join(OUT, `${NAME}-${w.portable}`);
    writeFileSync(winZip, zip(collect(winDir, NAME), mtime));
    artifacts.push(winZip);

    // Windows installer.
    if (!args.has('--no-installer')) {
      const instDir = join(BUILD, `installer-${w.arch}`);
      stage(instDir, {
        'repackshot.exe': exe,
        // Y17: the command line and the MCP server are installed (and replaced by every update) beside the program, at
        // paths that hold no version: see packaging/lib/cli-layout.mjs.
        'rt.exe': rtExe,
        ...cliFiles(true),
        'WebView2Loader.dll': loaderDll,
        'repack-file.ico': icon.fileIco,
        LICENSE: licence,
        'THIRD-PARTY-NOTICES.txt': winNotices,
        'README.txt': { text: readme('windows', false) },
        'licence.txt': { text: `﻿${crlf(readFileSync(licence, 'utf8'))}` },
      }, mtime);
      const setup = join(OUT, `${NAME}-${w.setup}`);
      const v4 = [...VERSION.split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0), 0].join('.');
      run('makensis', [
        '-V2',
        '-WX',
        '-INPUTCHARSET',
        'UTF8',
        `-DVERSION=${VERSION}`,
        `-DVERSION4=${v4}`,
        `-DSTAGE=${instDir}`,
        `-DOUTFILE=${setup}`,
        `-DICON=${icon.ico}`,
        `-DLICENSE_TXT=${join(instDir, 'licence.txt')}`,
        `-DTARGET=${w.nsis}`,
        `-DARCH=${w.arch}`,
        join(ROOT, 'packaging', 'windows', 'installer.nsi'),
      ]);
      artifacts.push(setup);
    }
  }
  return artifacts;
}

/** A program in /usr/bin that runs the one in /opt/repackshot (the launcher finds `app/` beside its real path). */
const wrapper = (target) => `#!/bin/sh\nexec /opt/repackshot/${target} "$@"\n`;

/**
 * The Debian package: the program in /opt/repackshot (with `package.txt`, so the launcher leaves updates to the
 * package manager), `repackshot` and `repackshot-rt` in /usr/bin, the menu entry and the icon. Static binaries:
 * no dependency; a Chromium-family browser draws the window and zenity or kdialog the file dialogs.
 */
function debian({ bin, rt, icon, notices, licence, mtime }) {
  const root = join(BUILD, 'deb');
  const opt = join(root, 'opt', 'repackshot');
  stage(opt, {
    repackshot: bin,
    rt,
    'package.txt': { text: 'deb\nInstalled by the system\'s package manager: updates come as a new .deb.\n' },
    LICENSE: licence,
    'THIRD-PARTY-NOTICES.txt': { text: notices.text.replace(/\r\n/g, '\n') },
    'README.txt': { text: readme('linux', false) },
  }, mtime);
  const put = (rel, from) => {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    if (typeof from === 'string') copyFileSync(from, p);
    else writeFileSync(p, from.text);
  };
  put('usr/bin/repackshot', { text: wrapper('repackshot') });
  put('usr/bin/repackshot-rt', { text: wrapper('rt') });
  put('usr/bin/repackshot-cli', { text: DEB_CLI_SHIM });
  put('usr/share/applications/repackshot.desktop', join(ROOT, 'packaging', 'linux', 'repackshot.desktop'));
  put('usr/share/icons/hicolor/256x256/apps/repackshot.png', icon.png);
  // The project file type (.repack): dpkg's triggers refresh the MIME and desktop caches.
  put('usr/share/mime/packages/repackshot.xml', join(ROOT, 'packaging', 'linux', 'repackshot-mime.xml'));
  put('usr/share/icons/hicolor/256x256/mimetypes/application-x-repackshot-project.png', icon.filePng);
  put('usr/share/doc/repackshot/copyright', {
    text: `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\nUpstream-Name: Repackshot\nSource: https://github.com/Grohle-developer/Repackshot\n\nFiles: *\nCopyright: 2026 Grohle\nLicense: PolyForm-Noncommercial-1.0.0\n See /opt/repackshot/LICENSE; third-party licences in /opt/repackshot/THIRD-PARTY-NOTICES.txt.\n`,
  });
  touchAll(root, mtime);
  const exec = new Set(['./opt/repackshot/repackshot', './opt/repackshot/rt', './usr/bin/repackshot', './usr/bin/repackshot-rt', './usr/bin/repackshot-cli']);
  const pkg = join(OUT, `repackshot_${VERSION}_amd64.deb`);
  writeFileSync(
    pkg,
    deb({
      root,
      mtime,
      modeOf: (rel) => (exec.has(rel) ? 0o755 : 0o644),
      control: {
        Package: 'repackshot',
        Version: VERSION,
        Architecture: 'amd64',
        Maintainer: 'Grohle <https://github.com/Grohle-developer/Repackshot>',
        Section: 'graphics',
        Priority: 'optional',
        Homepage: 'https://github.com/Grohle-developer/Repackshot',
        Recommends: 'chromium | chromium-browser | google-chrome-stable | microsoft-edge-stable | brave-browser, zenity | kdialog',
        Suggests: 'nodejs (>= 22)',
        Description: 'Product renderer: product type, materials, light setup, render\nRepackshot imports a model, assigns materials, lights it with a studio and\nrenders it with its own path tracer, on every core of the computer.\nIncludes repackshot-rt (renders an exported scene) and repackshot-cli\n(renders .repack projects and serves them as MCP tools; needs Node.js 22).\nFree for noncommercial use (PolyForm Noncommercial 1.0.0).',
      },
    }),
  );
  return pkg;
}

/**
 * The Android tablet app (P9): the interface in a WebView, built with Gradle when an SDK is at hand; or null. P11: with
 * the launcher beside it as the native engine (Android installs it as `librepackshot.so` among the app's native
 * libraries, the one place an app may run a program from): the static ARM64 build for tablets, and `x64` (the Linux
 * build) for x86 ones.
 */
function android(x64) {
  if (args.has('--no-android')) return null;
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk || output('gradle', ['--version']) === null) {
    console.log('Android: skipped (set ANDROID_HOME to an Android SDK and put gradle on the PATH; see packaging/android/README.md)');
    return null;
  }
  const project = join(ROOT, 'packaging', 'android');
  const assets = join(project, 'build-assets');
  rmSync(assets, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });
  cpSync(join(ROOT, 'dist'), join(assets, 'app'), { recursive: true });
  const installed = (output('rustup', ['target', 'list', '--installed']) ?? '').split(/\r?\n/);
  if (!installed.includes(ANDROID_ARM)) throw new Error(`missing tools: rustup target ${ANDROID_ARM} (the Android app's engine)`);
  const arm = cargoBuild(ANDROID_ARM, {
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER: 'rust-lld',
    CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_RUSTFLAGS: '-C link-self-contained=yes -C target-feature=+crt-static',
  });
  const jni = join(project, 'build-jni');
  rmSync(jni, { recursive: true, force: true });
  for (const [abi, bin] of [['arm64-v8a', arm], ['x86_64', x64]]) {
    mkdirSync(join(jni, abi), { recursive: true });
    copyFileSync(bin, join(jni, abi, 'librepackshot.so'));
  }
  // --android-debug: the debuggable build the Android test bench inspects (tools/android-bench); never published.
  const variant = args.has('--android-debug') ? 'debug' : 'release';
  run('gradle', ['--no-daemon', '-p', project, variant === 'debug' ? 'assembleDebug' : 'assembleRelease', `-PrepackshotVersion=${VERSION}`, `-PrepackshotAssets=${assets}`, `-PrepackshotJni=${jni}`]);
  const apk = join(OUT, `${NAME}-android-tablet${variant === 'debug' ? '-debug' : ''}.apk`);
  copyFileSync(join(project, 'app', 'build', 'outputs', 'apk', variant, `app-${variant}.apk`), apk);
  return apk;
}

async function main() {
  checkTools();
  if (!args.has('--skip-build')) {
    run('npm', ['run', 'engine:build']);
    run('npm', ['run', 'build']);
    run('npm', ['run', 'cli:build']);
  }
  for (const f of ['index.html', 'engine/rt.wasm', 'engine/rt-simd.wasm']) {
    if (!existsSync(join(ROOT, 'dist', f))) throw new Error(`dist/${f} is missing: run npm run engine:build and npm run build`);
  }
  if (!existsSync(CLI)) throw new Error('dist-cli/repackshot-cli.mjs is missing: run npm run cli:build');
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(BUILD, { recursive: true });
  const icon = await makeIcon();
  const bin = cargoBuild(LINUX);
  const rt = cargoBuildRt(LINUX);
  const notices = { text: thirdPartyNotices(ROOT, VERSION) };
  const licence = join(ROOT, 'LICENSE');
  const mtime = sourceDate();
  const artifacts = linuxOnly ? [] : windows(icon, notices, licence, mtime);

  // Linux portable.
  const linDir = join(BUILD, 'linux', NAME);
  stage(linDir, {
    repackshot: bin,
    rt,
    ...cliFiles(false),
    'portable.txt': { text: 'Portable mode: Repackshot keeps its data in the "data" folder next to repackshot.\nDelete this file to keep it in ~/.local/share/repackshot instead.\n' },
    LICENSE: licence,
    'THIRD-PARTY-NOTICES.txt': { text: notices.text.replace(/\r\n/g, '\n') },
    'README.txt': { text: readme('linux') },
    'repackshot.desktop': join(ROOT, 'packaging', 'linux', 'repackshot.desktop'),
    'repackshot-mime.xml': join(ROOT, 'packaging', 'linux', 'repackshot-mime.xml'),
    'project-icon.png': icon.filePng,
    'install-desktop-entry.sh': join(ROOT, 'packaging', 'linux', 'install-desktop-entry.sh'),
    'icon.png': icon.png,
  }, mtime);
  chmodSync(join(linDir, 'repackshot'), 0o755);
  chmodSync(join(linDir, 'rt'), 0o755);
  chmodSync(join(linDir, 'repackshot-cli'), 0o755);
  chmodSync(join(linDir, 'install-desktop-entry.sh'), 0o755);
  const exec = new Set([`${NAME}/repackshot`, `${NAME}/rt`, `${NAME}/repackshot-cli`, `${NAME}/install-desktop-entry.sh`]);
  const linTar = join(OUT, `${NAME}-linux-x64-portable.tar.gz`);
  writeFileSync(linTar, targz(collect(linDir, NAME, (rel) => (exec.has(rel) ? 0o755 : 0o644)), mtime));
  artifacts.push(linTar);

  // Debian and Ubuntu.
  artifacts.push(debian({ bin, rt, icon, notices, licence, mtime }));

  // Android tablets.
  const apk = android(bin);
  if (apk) artifacts.push(apk);

  // AppImage, when the tool is at hand.
  const appimagetool = process.env.APPIMAGETOOL;
  if (appimagetool && existsSync(appimagetool)) {
    const appDir = join(BUILD, 'Repackshot.AppDir');
    rmSync(appDir, { recursive: true, force: true });
    cpSync(linDir, appDir, { recursive: true });
    rmSync(join(appDir, 'portable.txt'));
    rmSync(join(appDir, 'install-desktop-entry.sh'));
    copyFileSync(icon.png, join(appDir, 'repackshot.png'));
    writeFileSync(join(appDir, 'AppRun'), '#!/bin/sh\nexec "$(dirname "$(readlink -f "$0")")/repackshot" "$@"\n');
    chmodSync(join(appDir, 'AppRun'), 0o755);
    const image = join(OUT, `${NAME}-linux-x64.AppImage`);
    run(appimagetool, ['--appimage-extract-and-run', appDir, image], { env: { ...process.env, ARCH: 'x86_64', SOURCE_DATE_EPOCH: String(Math.floor(mtime.getTime() / 1000)) } });
    artifacts.push(image);
  } else console.log('AppImage: skipped (opt-in with APPIMAGETOOL; see the note at the top of this file)');

  const sums = artifacts.map((p) => `${sha256(p)}  ${p.slice(OUT.length + 1)}`).join('\n');
  writeFileSync(join(OUT, 'SHA256SUMS.txt'), `${sums}\n`);
  console.log(`\nout/release (version ${VERSION}):`);
  for (const p of artifacts) console.log(`  ${p.slice(OUT.length + 1)}  ${mib(p)}`);
  console.log('  SHA256SUMS.txt');
  // The staging folders stay in out/release/build for inspection.
}

main().catch((err) => {
  console.error(`release: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
