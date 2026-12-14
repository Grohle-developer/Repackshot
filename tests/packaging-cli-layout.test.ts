// Y17: where the command line and the MCP server sit in every package, and that no path a person or an assistant
// would write down holds a version, so an update (the installer, the in-place update of a portable, the next .deb)
// leaves what is registered pointing at the new version. packaging/release.mjs and installer.nsi are read as text
// (they build packages: they cannot run here); the layout itself is packaging/lib/cli-layout.mjs.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEB_CLI_SHIM, VERSION_IN_PATH, WINDOWS_INSTALLER_CLI_FILES, WINDOWS_INSTALL_DIR, cliFiles } from '../packaging/lib/cli-layout.mjs';

const release = readFileSync('packaging/release.mjs', 'utf8');
const nsi = readFileSync('packaging/windows/installer.nsi', 'utf8');

describe('the launchers beside the program', () => {
  it('Windows: one .cmd that runs the script of its own folder, with no version in it', () => {
    const files = cliFiles(true) as unknown as Record<string, { text: string }>;
    expect(Object.keys(files)).toEqual(['repackshot-cli.cmd']);
    const text = files['repackshot-cli.cmd'].text;
    expect(text).toContain('%~dp0cli\\repackshot-cli.mjs');
    expect(text).not.toMatch(VERSION_IN_PATH);
  });

  it('Linux: a script that follows its own link to the script of its folder, with no version in it', () => {
    const files = cliFiles(false) as unknown as Record<string, { text: string }>;
    expect(Object.keys(files)).toEqual(['repackshot-cli']);
    const text = files['repackshot-cli'].text;
    expect(text).toContain('readlink -f "$0"');
    expect(text).toContain('/cli/repackshot-cli.mjs');
    expect(text).not.toMatch(VERSION_IN_PATH);
  });

  it('the .deb: /usr/bin/repackshot-cli runs the script of /opt/repackshot, whichever version is installed', () => {
    expect(DEB_CLI_SHIM).toContain('/opt/repackshot/cli/repackshot-cli.mjs');
    expect(DEB_CLI_SHIM).not.toMatch(VERSION_IN_PATH);
    expect(release).toContain("put('usr/bin/repackshot-cli', { text: DEB_CLI_SHIM })");
  });
});

describe('the Windows installer carries the command line and the MCP server', () => {
  it('installs them in the install folder, whose default path has no version', () => {
    expect(WINDOWS_INSTALL_DIR).not.toMatch(VERSION_IN_PATH);
    expect(nsi).toContain('InstallDir "$LOCALAPPDATA\\Programs\\Repackshot"');
    expect(nsi).toMatch(/InstallDirRegKey HKCU "\$\{APP_KEY\}" "InstallDir"/);
    // The installer stages them, from the same list the layout names.
    expect(release).toMatch(/'rt\.exe': rtExe,\s*\.\.\.cliFiles\(true\),\s*'WebView2Loader\.dll'/);
    expect(release).not.toMatch(/mtime, false\)/);
  });

  it('puts every file of the layout in, and takes it out again on uninstall', () => {
    const [install, uninstall] = nsi.split('Section "Uninstall"');
    for (const rel of WINDOWS_INSTALLER_CLI_FILES) {
      if (rel.includes('/')) continue; // the script is in the folder below
      expect(install, `install ${rel}`).toContain(`File "\${STAGE}/${rel}"`);
      expect(uninstall, `uninstall ${rel}`).toContain(`Delete "$INSTDIR\\${rel}"`);
    }
    expect(install).toContain('SetOutPath "$INSTDIR\\cli"\n  File /r "${STAGE}/cli/*.*"');
    expect(uninstall).toContain('RMDir /r "$INSTDIR\\cli"');
  });

  it('replaces the script whole on an update (no file of an older version is left in cli/)', () => {
    const rmdir = nsi.indexOf('RMDir /r "$INSTDIR\\cli"');
    const copy = nsi.indexOf('File /r "${STAGE}/cli/*.*"');
    expect(rmdir).toBeGreaterThan(-1);
    expect(rmdir).toBeLessThan(copy);
  });
});

describe('every package carries the script', () => {
  it('stages cli/repackshot-cli.mjs in the portables and the .deb, and in the installer (stage copies it by default)', () => {
    expect(release).toMatch(/function stage\(dir, files, mtime, withCli = true\)/);
    expect(release).toContain("copyFileSync(CLI, join(dir, 'cli', 'repackshot-cli.mjs'))");
    // The Windows portables, the Linux portable and the .deb call stage() with the default.
    expect(release.match(/\}, mtime\);/g)?.length).toBeGreaterThanOrEqual(4);
    expect(WINDOWS_INSTALLER_CLI_FILES).toContain('cli/repackshot-cli.mjs');
  });

  it('writes the README of each package with the command line and says it is updated with the app', () => {
    expect(release).not.toContain("win && !portable ? '' :");
    expect(release).toContain('updating Repackshot\nupdates them');
    expect(release).toContain('al\nactualizar Repackshot se actualizan');
  });
});
