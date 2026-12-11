import { describe, expect, it } from 'vitest';
import { parseArgs, flag, boolFlag, numberFlag } from './args.js';
import { extractNoteId } from './util.js';

describe('cli args', () => {
  it('parses --key value, --key=value and bare flags', () => {
    const args = parseArgs(['note', '--workspace', 'abc', '--title=Hello', '--json']);
    expect(args.positionals).toEqual(['note']);
    expect(flag(args, 'workspace')).toBe('abc');
    expect(flag(args, 'title')).toBe('Hello');
    expect(boolFlag(args, 'json')).toBe(true);
  });

  it('does not consume the next flag as a value', () => {
    const args = parseArgs(['--folder', '--limit', '5']);
    expect(args.flags.get('folder')).toBe(true);
    expect(numberFlag(args, 'limit')).toBe(5);
  });

  it('rejects non-numeric numbers', () => {
    expect(() => numberFlag(parseArgs(['--limit', 'many']), 'limit')).toThrow();
  });
});

describe('note id extraction', () => {
  it('accepts a raw id and a note URL', () => {
    const id = '73a34175-595d-4b58-9c69-b961fd926eac';
    expect(extractNoteId(id)).toBe(id);
    expect(extractNoteId(`https://360note.com/app/note/${id}?panel=comments`)).toBe(id);
  });

  it('rejects text without a uuid', () => {
    expect(() => extractNoteId('my-note')).toThrow();
  });
});
