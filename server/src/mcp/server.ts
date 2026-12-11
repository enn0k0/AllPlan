/**
 * MCP-Server (Streamable HTTP, JSON-RPC 2.0) unter /mcp.
 *
 * - Nur POST. Antworten kommen direkt als `application/json` (die Spezifikation erlaubt das statt SSE);
 *   GET (Server-zu-Client-Stream) und DELETE (Sitzungsende) gibt es nicht → 405.
 * - Zustandslos: keine Mcp-Session-Id; die Protokollversion wird bei initialize ausgehandelt und danach vom Client
 *   im Header MCP-Protocol-Version mitgeschickt (unbekannte Version → 400).
 * - Notifications und Responses des Clients → 202 ohne Body.
 */
import { callTool, hasTool, ToolError, toolList } from './tools';
import type { ToolCtx } from './tools';

/** Neueste zuerst. */
export const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_VERSION = SUPPORTED_VERSIONS[0];
export const MAX_MCP_BYTES = 256_000;

export const SERVER_INFO = { name: 'allplan', title: 'AllPlan', version: '1.0.0' };

const INSTRUCTIONS = `AllPlan project manager (Kanban-style). Projects have free status columns; exactly one column per project is the "done" column.
Tasks can have one level of subtasks, priority (none/low/medium/high), due date (YYYY-MM-DD, optional time HH:MM), estimate in minutes, tags, Markdown notes and a checklist.
Use list_projects first to learn project and column ids. Mark a task complete with move_task {done: true}. Only project data is accessible.`;

type Id = string | number | null;
interface RpcError { code: number; message: string; data?: unknown }

const E = {
  parse: (m = 'Parse error') => ({ code: -32700, message: m }),
  invalidRequest: (m = 'Invalid Request') => ({ code: -32600, message: m }),
  methodNotFound: (m: string) => ({ code: -32601, message: `Method not found: ${m.slice(0, 80)}` }),
  invalidParams: (m: string) => ({ code: -32602, message: m }),
  internal: () => ({ code: -32603, message: 'Internal error' }),
};

const rpcError = (id: Id, error: RpcError) => ({ jsonrpc: '2.0' as const, id, error });
const rpcResult = (id: Id, result: unknown) => ({ jsonrpc: '2.0' as const, id, result });

const validId = (id: unknown): id is string | number => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

export interface McpCall {
  /** Protokollversion aus dem Header (für Folgeanfragen), falls vorhanden */
  headerVersion: string | null;
  ctx: ToolCtx;
}

async function handleRequest(msg: Record<string, unknown>, call: McpCall): Promise<unknown> {
  const id = msg.id as string | number;
  const method = msg.method as string;
  const params = msg.params;
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
    return rpcError(id, E.invalidParams('params must be an object'));
  }
  const p = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    case 'initialize': {
      const requested = p.protocolVersion;
      if (typeof requested !== 'string') return rpcError(id, E.invalidParams('protocolVersion is required'));
      const version = SUPPORTED_VERSIONS.includes(requested) ? requested : LATEST_VERSION;
      return rpcResult(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: toolList() });
    case 'tools/call': {
      const name = p.name;
      if (!hasTool(name)) return rpcError(id, E.invalidParams(`Unknown tool: ${String(name).slice(0, 80)}`));
      const args = p.arguments ?? {};
      if (typeof args !== 'object' || args === null || Array.isArray(args)) return rpcError(id, E.invalidParams('arguments must be an object'));
      const structured = (call.headerVersion ?? '') >= '2025-06-18';
      try {
        const out = await callTool(name as string, args as Record<string, unknown>, call.ctx);
        return rpcResult(id, {
          content: [{ type: 'text', text: JSON.stringify(out) }],
          ...(structured ? { structuredContent: out } : {}),
          isError: false,
        });
      } catch (e) {
        // Fehler bei der Ausführung (Eingabe ungültig, nicht gefunden …) als Tool-Ergebnis, damit das Modell reagieren kann
        if (e instanceof ToolError) return rpcResult(id, { content: [{ type: 'text', text: e.message }], isError: true });
        throw e;
      }
    }
    default:
      return rpcError(id, E.methodNotFound(String(method)));
  }
}

/**
 * Verarbeitet einen bereits geparsten Body. Liefert null, wenn nur Notifications/Responses enthalten waren (→ 202).
 */
export async function handleMcpBody(body: unknown, call: McpCall): Promise<unknown | null> {
  const batch = Array.isArray(body);
  const msgs = batch ? (body as unknown[]) : [body];
  if (batch && (!msgs.length || msgs.length > 20)) return rpcError(null, E.invalidRequest('Batch must contain 1–20 messages'));
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== 'object' || Array.isArray(m) || (m as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
      out.push(rpcError(null, E.invalidRequest()));
      continue;
    }
    const msg = m as Record<string, unknown>;
    if (typeof msg.method !== 'string') {
      // Response des Clients (result/error) – wir stellen keine Anfragen, also ignorieren
      if ('result' in msg || 'error' in msg) continue;
      out.push(rpcError(validId(msg.id) ? msg.id : null, E.invalidRequest()));
      continue;
    }
    if (!('id' in msg)) continue; // Notification (z. B. notifications/initialized, notifications/cancelled)
    if (!validId(msg.id)) { out.push(rpcError(null, E.invalidRequest('Invalid id'))); continue; }
    try {
      out.push(await handleRequest(msg, call));
    } catch (e) {
      console.error('mcp', e instanceof Error ? e.message : 'error');
      out.push(rpcError(msg.id, E.internal()));
    }
  }
  if (!out.length) return null;
  return batch ? out : out[0];
}

export const parseErrorBody = () => rpcError(null, E.parse());
