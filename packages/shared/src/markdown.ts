/**
 * Markdown source normalization shared by the web editor and the server-side
 * renderer (HTML export). Both surfaces must agree: a note that shows a
 * horizontal rule in the editor must not export as a heading.
 */

/** Editor bodies do not need trailing blank lines; imports and Markdown-mode
 * saves can carry them and they become a visible extra empty line when another
 * tab receives the note through cross-tab sync. */
export function trimTrailingBlankLines(markdown: string): string {
  return markdown.replace(/\r\n/g, '\n').replace(/\n+$/, '');
}

/**
 * CommonMark treats a line of dashes directly under a text line as a setext
 * heading underline, so typing a divider under a sentence silently turns that
 * sentence into an H2 (`重要提示\n---` → `<h2>重要提示</h2>`). Note authors
 * almost always mean "text, then a horizontal rule", and headings are written
 * with `#` in this app, so insert the blank line that makes it a real `<hr>`.
 *
 * Fenced code blocks are left untouched, table separators start with `|`, and
 * block/list/quote/heading lines are never setext candidates.
 */
export function normalizeMarkdownSource(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  let fence: string | null = null;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    if (!/^-{3,}\s*$/.test(line)) continue;
    const previous = lines[index - 1];
    if (!previous || !previous.trim()) continue;
    // Paragraph text only: never split headings, list items, quotes, code,
    // tables or another rule away from their own syntax.
    if (/^\s{0,3}(#{1,6}\s|>|[-*+]\s|\d+[.)]\s|`{3,}|\|)/.test(previous)) continue;
    if (/^\s*(-{3,}|={3,})\s*$/.test(previous)) continue;
    lines.splice(index, 0, '');
    index += 1;
  }
  return lines.join('\n');
}

/**
 * Turndown writes a Markdown hard break as a trailing backslash or as two
 * trailing spaces. After soft line breaks render as `<br>` (marked
 * `breaks: true`), both forms are redundant in source and would otherwise
 * change the author's text (`a\nb` → `a  \nb`) on every rich↔Markdown round
 * trip. Code fences keep their literal content.
 */
export function normalizeHardBreaks(markdown: string): string {
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  return parts
    .map((part, index) => (index % 2 === 1 ? part : part.replace(/(\\|[ \t]{2,})\n/g, '\n')))
    .join('');
}

/**
 * One parse configuration for every surface (editor seed, preview, share page,
 * print, HTML export): `breaks: true` keeps a note typed as plain lines in
 * Markdown mode from collapsing into a single paragraph — in Chinese text the
 * lines merged with no space at all, which read as corrupted formatting.
 */
export const MARKDOWN_PARSE_OPTIONS = { gfm: true, breaks: true, async: false } as const;
