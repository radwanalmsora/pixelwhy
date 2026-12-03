/**
 * A small Model Context Protocol server over newline-delimited JSON-RPC 2.0
 * (the MCP stdio transport) exposing one tool.
 */
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { errorMessage } from '../core/util';

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface ToolRequest {
  workspace?: string;
  routes?: string[];
  explain?: boolean;
  maxExplanations?: number;
  includeImages?: boolean;
}

export type ToolRunner = (
  request: ToolRequest,
  context: { signal: AbortSignal; progress: (message: string) => void },
) => Promise<ToolContent[]>;

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL = '2025-06-18';

export const CHECK_TOOL = {
  name: 'check_visual_changes',
  title: 'Check visual changes',
  description:
    'Render the web app in a project before (git base ref) and after (working copy) the uncommitted changes, ' +
    'report every visually changed area per page and screen size, and trace the largest areas to the exact file ' +
    'and line that caused them. Use after editing UI code, before saying the task is done.',
  inputSchema: {
    type: 'object',
    properties: {
      workspace: { type: 'string', description: 'Absolute path of the project. Defaults to the current project.' },
      routes: { type: 'array', items: { type: 'string' }, description: 'Page paths to check, such as /pricing.' },
      explain: { type: 'boolean', description: 'Trace changed areas to lines of code. Default true.' },
      maxExplanations: { type: 'integer', minimum: 0, maximum: 10, description: 'Areas to trace. Default 3.' },
      includeImages: { type: 'boolean', description: 'Attach before/after close-ups. Default true.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function parseRequest(args: Record<string, unknown>): ToolRequest {
  const request: ToolRequest = {};
  if (typeof args.workspace === 'string' && args.workspace) request.workspace = args.workspace;
  if (Array.isArray(args.routes)) request.routes = args.routes.filter((r): r is string => typeof r === 'string');
  if (typeof args.explain === 'boolean') request.explain = args.explain;
  if (typeof args.maxExplanations === 'number') {
    request.maxExplanations = Math.min(10, Math.max(0, Math.round(args.maxExplanations)));
  }
  if (typeof args.includeImages === 'boolean') request.includeImages = args.includeImages;
  return request;
}

export function serveStdio(options: {
  version: string;
  run: ToolRunner;
  input: Readable;
  output: Writable;
}): Promise<void> {
  const { version, run, input, output } = options;
  const active = new Map<string, AbortController>();
  const pending = new Set<Promise<void>>();
  let queue: Promise<unknown> = Promise.resolve();

  const send = (message: object) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const reply = (id: JsonRpcMessage['id'], result: object) => send({ id, result });
  const fail = (id: JsonRpcMessage['id'], code: number, message: string) => send({ id, error: { code, message } });

  const callTool = async (id: string | number, params: Record<string, unknown>) => {
    const abort = new AbortController();
    active.set(String(id), abort);
    const meta = params._meta as { progressToken?: string | number } | undefined;
    let steps = 0;
    const progress = (message: string) => {
      if (meta?.progressToken === undefined) return;
      send({ method: 'notifications/progress', params: { progressToken: meta.progressToken, progress: ++steps, message } });
    };
    // One scan at a time: scans share the machine's browser and ports.
    const task = queue.then(() => {
      if (abort.signal.aborted) throw new Error('The request was cancelled.');
      return run(parseRequest((params.arguments ?? {}) as Record<string, unknown>), { signal: abort.signal, progress });
    });
    queue = task.catch(() => undefined);
    try {
      const content = await task;
      if (!abort.signal.aborted) reply(id, { content });
    } catch (error) {
      if (!abort.signal.aborted) {
        reply(id, { content: [{ type: 'text', text: `PixelWhy failed: ${errorMessage(error)}` }], isError: true });
      }
    } finally {
      active.delete(String(id));
    }
  };

  const handle = (line: string) => {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      fail(null, -32700, 'Parse error');
      return;
    }
    const { id, method, params = {} } = message;
    if (typeof method !== 'string') return;
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') active.get(String(params.requestId))?.abort();
      return;
    }
    switch (method) {
      case 'initialize':
        reply(id, {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : SUPPORTED_PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: 'pixelwhy', title: 'PixelWhy', version },
          instructions: 'After changing UI code, call check_visual_changes to confirm that only intended things changed.',
        });
        break;
      case 'ping':
        reply(id, {});
        break;
      case 'tools/list':
        reply(id, { tools: [CHECK_TOOL] });
        break;
      case 'tools/call': {
        if (params.name !== CHECK_TOOL.name) {
          fail(id, -32602, `Unknown tool: ${String(params.name)}`);
          break;
        }
        const call = callTool(id, params);
        pending.add(call);
        void call.finally(() => pending.delete(call));
        break;
      }
      default:
        fail(id, -32601, `Method not found: ${method}`);
    }
  };

  return new Promise((resolve) => {
    const lines = createInterface({ input, crlfDelay: Infinity });
    lines.on('line', handle);
    lines.on('close', () => {
      // The client disconnected: stop running scans and clean up before exiting.
      for (const abort of active.values()) abort.abort();
      void Promise.allSettled(pending).then(() => resolve());
    });
  });
}
