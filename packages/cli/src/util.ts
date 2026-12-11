import fs from 'node:fs';

export const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

/** Accept a raw note id, a note URL, or any string containing a UUID. */
export function extractNoteId(value: string): string {
  const match = UUID_PATTERN.exec(value);
  if (!match) throw new Error(`无法识别笔记 ID：${value}。请传入笔记 ID 或完整笔记链接。`);
  return match[0];
}

export function readInputFile(file: string): string {
  if (file === '-') return fs.readFileSync(0, 'utf8');
  return fs.readFileSync(file, 'utf8');
}
