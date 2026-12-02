// Settings ▸ CLI and MCP (P8): the commands and the MCP configuration from the paths the launcher gives, so what the
// person copies runs on that computer as it is; the names on the PATH in the browser.

import { describe, expect, it } from 'vitest';
import { claudeCodeCommand, cliCommand, mcpConfig, nodeIsRecent, renderCommand, shellArg } from '../src/core/automation';
import { SECTIONS, SETTING_ROWS } from '../src/core/settings';
import { STRINGS } from '../src/ui/strings';

const win = { cli: 'C:\\Users\\Ana\\Repackshot 0.1.29\\repackshot-cli.cmd', script: 'C:\\Users\\Ana\\Repackshot 0.1.29\\cli\\repackshot-cli.mjs' };
const deb = { cli: '/usr/bin/repackshot-cli', script: '/opt/repackshot/cli/repackshot-cli.mjs' };

describe('the commands of CLI and MCP', () => {
  it('quote only what needs it, keeping Windows backslashes', () => {
    expect(shellArg('/usr/bin/repackshot-cli')).toBe('/usr/bin/repackshot-cli');
    expect(shellArg(win.cli)).toBe('"C:\\Users\\Ana\\Repackshot 0.1.29\\repackshot-cli.cmd"');
    expect(shellArg('my $file.repack')).toBe('"my \\$file.repack"');
  });

  it('use this copy’s paths, or the names on the PATH', () => {
    expect(cliCommand(deb)).toBe('/usr/bin/repackshot-cli');
    expect(cliCommand(null)).toBe('repackshot-cli');
    expect(renderCommand(win, 'Bottle shoot')).toBe('"C:\\Users\\Ana\\Repackshot 0.1.29\\repackshot-cli.cmd" render "Bottle shoot.repack" -o renders --camera all');
    expect(renderCommand(null, '')).toBe('repackshot-cli render project.repack -o renders --camera all');
  });

  it('start the MCP server with node and the script when it is known (no shell, any system)', () => {
    expect(claudeCodeCommand(deb)).toBe('claude mcp add repackshot -- node /opt/repackshot/cli/repackshot-cli.mjs mcp');
    expect(claudeCodeCommand(null)).toBe('claude mcp add repackshot -- repackshot-cli mcp');
    expect(JSON.parse(mcpConfig(win))).toEqual({ mcpServers: { repackshot: { command: 'node', args: [win.script, 'mcp'] } } });
    expect(JSON.parse(mcpConfig({ cli: null, script: null }))).toEqual({ mcpServers: { repackshot: { command: 'repackshot-cli', args: ['mcp'] } } });
  });

  it('know which Node.js runs it', () => {
    expect(nodeIsRecent('22.11.0')).toBe(true);
    expect(nodeIsRecent('24.0.0')).toBe(true);
    expect(nodeIsRecent('20.18.1')).toBe(false);
    expect(nodeIsRecent('x')).toBe(false);
  });

  it('have their section, rows and words in both languages', () => {
    expect(SECTIONS.some((s) => s.id === 'automation')).toBe(true);
    const rows = SETTING_ROWS.filter((r) => r.section === 'automation').map((r) => r.id);
    expect(rows).toEqual(['automation.where', 'automation.node', 'automation.render', 'automation.claudeCode', 'automation.mcpConfig', 'automation.docs']);
    for (const lang of ['en', 'es'] as const) {
      const s = STRINGS[lang] as Record<string, string>;
      for (const key of ['set.sec.automation', 'set.sec.automation.desc', 'set.block.cli', 'set.block.mcp', ...rows.map((r) => `set.${r}`)]) expect(s[key], `${lang} ${key}`).toBeTruthy();
    }
  });
});
