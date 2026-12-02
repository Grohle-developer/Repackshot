// The commands and MCP configurations of Settings ▸ CLI and MCP (phase P8), from what the desktop launcher says
// this copy has (`GET /api/automation`): the paths of this computer, so what the person copies runs as it is. In the
// browser, or a copy without the command line, the names the packages put on the PATH.

/** What the launcher says this copy keeps (ui/ports.ts AutomationInfo): null where it has none. */
export interface AutomationPaths {
  cli: string | null;
  script: string | null;
  rt?: string | null;
}

/** The oldest Node.js the command line runs on. */
export const MIN_NODE_MAJOR = 22;

/** A path or word as one shell argument: as it is when it is plain, else in double quotes (bash, cmd and PowerShell). */
export function shellArg(s: string): string {
  if (/^[A-Za-z0-9_./:=@%+,-]+$/.test(s)) return s;
  return `"${s.replace(/(["\\$`])/g, (m) => (m === '\\' && /^[A-Za-z]:\\/.test(s) ? m : `\\${m}`))}"`;
}

/** The command to type: the copy's own, else `repackshot-cli` on the PATH. */
export function cliCommand(p: AutomationPaths | null): string {
  return p?.cli ? shellArg(p.cli) : 'repackshot-cli';
}

/** A project's file name for the example: the project's name, else `project`. */
function projectFile(name: string): string {
  const base = name.trim().replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'project';
  return `${base}.repack`;
}

/** The example render: the project with its own settings, every camera, into a folder. */
export function renderCommand(p: AutomationPaths | null, projectName: string): string {
  return `${cliCommand(p)} render ${shellArg(projectFile(projectName))} -o renders --camera all`;
}

/** How an MCP client starts the server: `node <script> mcp` when the script is known (any system, no shell needed). */
function serverCommand(p: AutomationPaths | null): { command: string; args: string[] } {
  return p?.script ? { command: 'node', args: [p.script, 'mcp'] } : { command: 'repackshot-cli', args: ['mcp'] };
}

/** Claude Code's one-line registration of the server. */
export function claudeCodeCommand(p: AutomationPaths | null): string {
  const s = serverCommand(p);
  return `claude mcp add repackshot -- ${[s.command, ...s.args].map(shellArg).join(' ')}`;
}

/** The `mcpServers` entry of an MCP client's JSON configuration (Claude Desktop and others). */
export function mcpConfig(p: AutomationPaths | null): string {
  return JSON.stringify({ mcpServers: { repackshot: serverCommand(p) } }, null, 2);
}

/** Whether a Node.js version (`22.11.0`) runs the command line. */
export function nodeIsRecent(version: string): boolean {
  const major = Number.parseInt(version.split('.')[0] ?? '', 10);
  return Number.isFinite(major) && major >= MIN_NODE_MAJOR;
}
