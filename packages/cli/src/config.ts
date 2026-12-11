import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export interface CliConfig {
  origin: string;
  token: string;
}

export function resolveOrigin(raw?: string): string {
  const value = (raw ?? process.env.NOTE360_URL ?? 'https://360note.com').trim();
  const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  return withProtocol.replace(/\/+$/, '');
}

function configFile(): string {
  const dir = process.env.NOTE360_CONFIG_DIR ?? path.join(os.homedir(), '.config', '360note');
  return path.join(dir, 'config.json');
}

export function readConfig(): CliConfig | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile(), 'utf8')) as Partial<CliConfig>;
    if (!parsed.origin || !parsed.token) return null;
    return { origin: resolveOrigin(parsed.origin), token: parsed.token };
  } catch {
    return null;
  }
}

export function writeConfig(config: CliConfig): void {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify({ origin: resolveOrigin(config.origin), token: config.token }, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function clearConfig(): void {
  fs.rmSync(configFile(), { force: true });
}

export function requireConfig(): CliConfig {
  const config = readConfig();
  if (!config) {
    throw new Error('尚未登录。先运行：360note login --token nh_...（令牌可在 设置 → API 创建）');
  }
  return config;
}
