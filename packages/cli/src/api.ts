import type { CliConfig } from './config.js';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  rawBody?: FormData;
  headers?: Record<string, string>;
}

export async function request<T>(config: CliConfig, apiPath: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.token}`,
    Accept: 'application/json',
    ...(options.headers ?? {}),
  };
  let body: FormData | string | undefined = options.rawBody;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const url = new URL(apiPath, config.origin);
  let response: Response;
  try {
    response = await fetch(url, { method: options.method ?? 'GET', headers, body, redirect: 'error' });
  } catch (error) {
    throw new ApiError(0, 'NETWORK', `无法连接 ${config.origin}：${(error as Error).message}`);
  }
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const error = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(response.status, error?.code ?? `HTTP_${response.status}`, error?.message ?? `请求失败（HTTP ${response.status}）`);
  }
  return payload as T;
}

let rpcId = 1;

export async function mcpCall<T>(config: CliConfig, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const id = rpcId++;
  const payload = await request<{ result?: T; error?: { code: number; message: string } }>(config, '/api/mcp', {
    method: 'POST',
    body: { jsonrpc: '2.0', id, method, params },
  });
  if (payload.error) throw new ApiError(0, `MCP_${payload.error.code}`, payload.error.message);
  return payload.result as T;
}

interface McpToolResult {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export async function mcpTool<T = Record<string, unknown>>(config: CliConfig, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await mcpCall<McpToolResult>(config, 'tools/call', { name, arguments: args });
  const text = result?.content?.find((item) => item.type === 'text')?.text ?? '';
  if (result?.isError) throw new ApiError(0, 'MCP_TOOL', text || `MCP 工具 ${name} 执行失败`);
  if (result?.structuredContent) return result.structuredContent as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}

export async function uploadFile<T>(config: CliConfig, noteId: string, filename: string, bytes: Uint8Array, mime: string): Promise<T> {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mime }), filename);
  return request<T>(config, `/api/notes/${encodeURIComponent(noteId)}/attachments`, {
    method: 'POST',
    rawBody: form,
  });
}
