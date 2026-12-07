import { describe, expect, it } from 'vitest';
import { renderMarkdownHtml } from './markdown.js';

describe('renderMarkdownHtml', () => {
  it('does not turn a divider under text into a heading', () => {
    const html = renderMarkdownHtml('重要提示\n----------\n下面是正文');
    expect(html).toContain('<hr');
    expect(html).not.toContain('<h2');
    expect(html).toContain('下面是正文');
  });

  it('keeps single line breaks as line breaks instead of merging lines', () => {
    const html = renderMarkdownHtml('Line one\nLine two');
    expect(html).toContain('Line one<br');
    expect(html).not.toMatch(/Line one\s+Line two/);
  });

  it('still renders real headings, lists and tables', () => {
    expect(renderMarkdownHtml('## H2')).toContain('<h2');
    expect(renderMarkdownHtml('# H1')).toContain('<h1');
    expect(renderMarkdownHtml('- a\n- b')).toContain('<li');
    expect(renderMarkdownHtml('| a |\n| --- |\n| 1 |')).toContain('<table');
  });
});
