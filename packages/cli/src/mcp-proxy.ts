import readline from 'node:readline';
import type { CliConfig } from './config.js';

/**
 * stdio → HTTP MCP bridge.
 *
 * Lets a local MCP client start `360note mcp` instead of requiring the client
 * to support remote HTTP servers. Messages are forwarded verbatim to /api/mcp.
 */
export async function runMcpProxy(config: CliConfig): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let parsed: { id?: string | number | null } | null = null;
    try {
      parsed = JSON.parse(line) as { id?: string | number | null };
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      continue;
    }
    let response: Response;
    try {
      response = await fetch(new URL('/api/mcp', config.origin), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: line,
      });
    } catch (error) {
      if (parsed?.id !== undefined && parsed?.id !== null) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: `无法连接 ${config.origin}: ${(error as Error).message}` } })}\n`,
        );
      }
      continue;
    }
    if (response.status === 202) continue;
    const text = await response.text();
    if (!text) continue;
    try {
      JSON.parse(text);
      process.stdout.write(`${text.trim()}\n`);
    } catch {
      if (parsed?.id !== undefined && parsed?.id !== null) {
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: parsed.id, error: { code: -32603, message: `MCP 返回了非 JSON 内容（HTTP ${response.status}）` } })}\n`,
        );
      }
    }
  }
}
