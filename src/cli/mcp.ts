// The Model Context Protocol server of the command line (phase P8): `repackshot-cli mcp` speaks MCP over stdio
// (JSON-RPC 2.0, one message per line), so an assistant (Claude Desktop, Claude Code, any MCP client) can look into
// projects and render them. Own implementation of the few methods a tools server needs (initialize, ping,
// tools/list, tools/call), from the public specification (modelcontextprotocol.io): no SDK dependency.
//
// The tools only describe and call; what they do is the caller's (src/cli/main.ts gives the file system and `rt`),
// so the protocol is tested here without either.

export const MCP_PROTOCOL = '2025-06-18';
/** Versions this server answers in; a client asking for another gets the newest. */
const SUPPORTED = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);

export interface ToolContent {
  type: 'text' | 'image';
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolResult {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call(args: Record<string, unknown>): Promise<ToolResult>;
}

interface Message {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const INSTRUCTIONS =
  'Repackshot renders product images. Use project_info to see the cameras of a .repack project, then render_project to render it (one camera, or "all") to an image file. export_scene writes the engine scene (.rsb) and render_scene renders an .rsb. Paths are on the machine running this server.';

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export interface McpOptions {
  /**
   * A short notice for the assistant (a newer Repackshot exists), or null. Asked at `initialize`: it goes at the end of
   * the instructions. It is text inside the protocol: nothing is ever written to stdout outside of it.
   */
  notice?: () => string | null;
}

/** The log notification (`notifications/message`) that carries a notice to the client, as one line of the protocol. */
export function logNotification(text: string, logger = 'repackshot-cli'): string {
  return JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'notice', logger, data: text } });
}

/** A JSON-RPC answer, or null for a notification (which is never answered). */
export type Reply = Record<string, unknown> | null;

/** The server: `handle` takes one line of the client and gives the line to send back, if any. */
export function createMcpServer(info: { name: string; version: string }, tools: readonly Tool[], opts: McpOptions = {}) {
  const readyHandlers: Array<() => void> = [];
  const byName = new Map(tools.map((t) => [t.name, t]));
  const ok = (id: Message['id'], result: unknown): Reply => ({ jsonrpc: '2.0', id: id ?? null, result });
  const fail = (id: Message['id'], code: number, message: string): Reply => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  async function dispatch(msg: Message): Promise<Reply> {
    if (typeof msg !== 'object' || msg === null || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id, INVALID_REQUEST, 'not a JSON-RPC 2.0 request');
    const notification = !('id' in msg);
    const method = msg.method;
    const answer = async (): Promise<Reply> => {
      switch (method) {
        case 'initialize': {
          const asked = typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : MCP_PROTOCOL;
          return ok(msg.id, {
            protocolVersion: SUPPORTED.has(asked) ? asked : MCP_PROTOCOL,
            capabilities: { tools: { listChanged: false }, logging: {} },
            serverInfo: info,
            instructions: INSTRUCTIONS + (opts.notice?.() ? ` Note for the user: ${opts.notice()}` : ''),
          });
        }
        case 'logging/setLevel':
          return ok(msg.id, {});
        case 'ping':
          return ok(msg.id, {});
        case 'tools/list':
          return ok(msg.id, { tools: tools.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })) });
        case 'tools/call': {
          const name = msg.params?.name;
          const tool = typeof name === 'string' ? byName.get(name) : undefined;
          if (!tool) return fail(msg.id, INVALID_PARAMS, `unknown tool: ${String(name)}`);
          const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
          const missing = ((tool.inputSchema.required as string[] | undefined) ?? []).filter((k) => args[k] === undefined);
          if (missing.length > 0) return fail(msg.id, INVALID_PARAMS, `missing arguments: ${missing.join(', ')}`);
          try {
            return ok(msg.id, await tool.call(args));
          } catch (err) {
            // A tool that fails tells the model why, as a result (the protocol's way), not as a protocol error.
            return ok(msg.id, { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true } satisfies ToolResult);
          }
        }
        default:
          if (method === 'notifications/initialized') for (const h of readyHandlers.splice(0)) h();
          if (method.startsWith('notifications/')) return null;
          return fail(msg.id, METHOD_NOT_FOUND, `method not found: ${method}`);
      }
    };
    const reply = await answer();
    return notification ? null : reply;
  }

  return {
    /** Runs `fn` once, when the client says it is initialized (a log notification may be sent from then on). */
    whenReady(fn: () => void) {
      readyHandlers.push(fn);
    },
    /** One line in, the line to write back (without its newline), or null. */
    async handle(line: string): Promise<string | null> {
      if (line.trim() === '') return null;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return JSON.stringify(fail(null, PARSE_ERROR, 'not JSON'));
      }
      // A batch (2025-03-26 allows them): every request answered, in one array.
      if (Array.isArray(msg)) {
        const replies = (await Promise.all(msg.map((m) => dispatch(m as Message)))).filter((r) => r !== null);
        return replies.length > 0 ? JSON.stringify(replies) : null;
      }
      const reply = await dispatch(msg as Message);
      return reply ? JSON.stringify(reply) : null;
    },
  };
}

/** A JSON schema object of string, number and boolean properties. */
export function objectSchema(properties: Record<string, { type: 'string' | 'number' | 'integer' | 'boolean'; description: string; enum?: string[] }>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}
