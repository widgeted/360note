export interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | true>;
}

/** Tiny argv parser: supports `--key value`, `--key=value` and bare `--flag`. */
export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags = new Map<string, string | true>();
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]!;
    if (!value.startsWith('--') || value === '--') {
      positionals.push(value);
      continue;
    }
    const withoutPrefix = value.slice(2);
    const equals = withoutPrefix.indexOf('=');
    if (equals >= 0) {
      flags.set(withoutPrefix.slice(0, equals), withoutPrefix.slice(equals + 1));
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(withoutPrefix, next);
      index += 1;
    } else {
      flags.set(withoutPrefix, true);
    }
  }
  return { positionals, flags };
}

export function flag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags.get(name);
  return typeof value === 'string' ? value : undefined;
}

export function boolFlag(args: ParsedArgs, name: string): boolean {
  return args.flags.has(name);
}

export function requireFlag(args: ParsedArgs, name: string, hint?: string): string {
  const value = flag(args, name);
  if (!value) throw new Error(`缺少 --${name}${hint ? `（${hint}）` : ''}`);
  return value;
}

export function numberFlag(args: ParsedArgs, name: string): number | undefined {
  const value = flag(args, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`--${name} 必须是数字`);
  return parsed;
}
