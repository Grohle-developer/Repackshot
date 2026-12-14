// Where the command line and the MCP server sit in every package (phase Y17), and how an assistant or a script
// reaches them. The rule: **a path that a person or an assistant writes down never holds a version**. The version
// lives in the file, not in the folder or the name, so an update that replaces the files (the installer, the
// in-place update of a portable, the next .deb) leaves every registered path pointing at the new version.
//
//   Windows installed   %LOCALAPPDATA%\Programs\Repackshot\repackshot-cli.cmd and cli\repackshot-cli.mjs
//   Windows portable    <folder>\repackshot-cli.cmd and <folder>\cli\repackshot-cli.mjs  (updated in place)
//   Linux portable      <folder>/repackshot-cli and <folder>/cli/repackshot-cli.mjs      (updated in place)
//   .deb                /usr/bin/repackshot-cli and /opt/repackshot/cli/repackshot-cli.mjs
//
// Pure data and text: packaging/release.mjs writes them; tests/packaging-cli-layout.test.ts checks them.

/** The folder the installer's default install goes to: no version in it (installer.nsi `InstallDir`). */
export const WINDOWS_INSTALL_DIR = '$LOCALAPPDATA\\Programs\\Repackshot';

/** The command line's launcher beside a portable's program: `cli/repackshot-cli.mjs` finds `rt` one folder up. */
export const cliFiles = (win) =>
  win
    ? { 'repackshot-cli.cmd': { text: '@echo off\r\nnode "%~dp0cli\\repackshot-cli.mjs" %*\r\n' } }
    : { 'repackshot-cli': { text: '#!/bin/sh\nexec node "$(dirname "$(readlink -f "$0")")/cli/repackshot-cli.mjs" "$@"\n' } };

/** The `.deb`'s `/usr/bin/repackshot-cli`: it runs the script of the package in /opt/repackshot. */
export const DEB_CLI_SHIM = '#!/bin/sh\nexec node /opt/repackshot/cli/repackshot-cli.mjs "$@"\n';

/**
 * What the Windows installer puts in the install folder for the command line (relative to it): the engine's renderer,
 * the launcher and the script. The installer deletes the same files on uninstall (installer.nsi).
 */
export const WINDOWS_INSTALLER_CLI_FILES = ['rt.exe', 'repackshot-cli.cmd', 'cli/repackshot-cli.mjs'];

/** The text of a path or file that would break the rule: a version number in it. */
export const VERSION_IN_PATH = /\d+\.\d+\.\d+/;
