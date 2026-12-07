import { describe, expect, it } from 'vitest';
import { normalizeHardBreaks, normalizeMarkdownSource, trimTrailingBlankLines } from './markdown.js';

describe('trimTrailingBlankLines', () => {
  it('removes trailing blank lines without touching the body', () => {
    expect(trimTrailingBlankLines('# Title\n\nBody\n\n\n')).toBe('# Title\n\nBody');
    expect(trimTrailingBlankLines('Body\r\n')).toBe('Body');
    expect(trimTrailingBlankLines('Body')).toBe('Body');
  });
});

describe('normalizeMarkdownSource', () => {
  it('turns a setext-looking rule into a real horizontal rule', () => {
    expect(normalizeMarkdownSource('重要提示\n----------')).toBe('重要提示\n\n----------');
    expect(normalizeMarkdownSource('Para one\n---\nPara two')).toBe('Para one\n\n---\nPara two');
  });

  it('leaves rules that are already separated alone', () => {
    expect(normalizeMarkdownSource('Para one\n\n---\n\nPara two')).toBe('Para one\n\n---\n\nPara two');
    expect(normalizeMarkdownSource('---\nPara two')).toBe('---\nPara two');
  });

  it('never touches fences, tables, lists, quotes or headings', () => {
    const fenced = 'text\n```\nkeep\n---\nthis\n```\nafter';
    expect(normalizeMarkdownSource(fenced)).toBe(fenced);
    const table = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    expect(normalizeMarkdownSource(table)).toBe(table);
    const list = '- item\n---';
    expect(normalizeMarkdownSource(list)).toBe(list);
    const quote = '> quoted\n---';
    expect(normalizeMarkdownSource(quote)).toBe(quote);
    const heading = '# Title\n---';
    expect(normalizeMarkdownSource(heading)).toBe(heading);
  });

  it('keeps the standard setext H1 underline intact', () => {
    const source = 'Title line\n===';
    expect(normalizeMarkdownSource(source)).toBe(source);
  });

  it('normalizes CRLF while it runs', () => {
    expect(normalizeMarkdownSource('a\r\n---')).toBe('a\n\n---');
  });
});

describe('normalizeHardBreaks', () => {
  it('drops redundant hard-break markers outside code', () => {
    expect(normalizeHardBreaks('a\\\nb')).toBe('a\nb');
    expect(normalizeHardBreaks('a  \nb')).toBe('a\nb');
    expect(normalizeHardBreaks('keep\n\n---\n\na\\\nb')).toBe('keep\n\n---\n\na\nb');
  });

  it('keeps literal backslashes and spacing inside fenced code', () => {
    const fenced = '```sh\nfoo \\\nbar\n```';
    expect(normalizeHardBreaks(fenced)).toBe(fenced);
    const spaced = '```\ntext  \nmore\n```';
    expect(normalizeHardBreaks(spaced)).toBe(spaced);
  });
});
