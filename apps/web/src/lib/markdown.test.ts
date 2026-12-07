import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, markdownToEditorHtml } from './markdown';

describe('markdown round trip through the rich editor', () => {
  it('does not turn a divider under text into a heading', () => {
    const html = markdownToEditorHtml('重要提示\n----------\n下面是正文');
    expect(html).toContain('<hr');
    expect(html).not.toContain('<h2');
    expect(html).toContain('下面是正文');
  });

  it('keeps single line breaks as line breaks instead of merging lines', () => {
    const html = markdownToEditorHtml('Line one\nLine two');
    expect(html).toContain('Line one<br');
    expect(html).not.toMatch(/Line one\s+Line two/);
  });

  it('preserves Chinese lines that used to merge with no separator', () => {
    const html = markdownToEditorHtml('第一行\n第二行');
    expect(html).toContain('第一行<br');
    expect(html).toContain('第二行');
    expect(html).not.toContain('第一行第二行');
  });

  it('keeps real headings, lists, tables and task lists working', () => {
    expect(markdownToEditorHtml('## H2')).toContain('<h2');
    expect(markdownToEditorHtml('# H1')).toContain('<h1');
    expect(markdownToEditorHtml('- a\n- b')).toContain('<li');
    expect(markdownToEditorHtml('| a |\n| --- |\n| 1 |')).toContain('<table');
    expect(markdownToEditorHtml('- [ ] todo')).toContain('taskList');
  });

  it('round-trips a rule without changing its marker', () => {
    const source = 'Para one\n\n---\n\nPara two';
    expect(htmlToMarkdown(markdownToEditorHtml(source))).toBe(source);
  });

  it('does not change the source when rich <br> becomes Markdown', () => {
    expect(htmlToMarkdown('<p>a<br>b</p>')).toBe('a\nb');
    expect(htmlToMarkdown(markdownToEditorHtml('a\nb'))).toBe('a\nb');
  });

  it('round-trips a paragraph + rule + paragraph written in rich mode', () => {
    const html = '<p>Intro text</p><hr><p>After rule</p>';
    const markdown = htmlToMarkdown(html);
    expect(markdown).toBe('Intro text\n\n---\n\nAfter rule');
    expect(htmlToMarkdown(markdownToEditorHtml(markdown))).toBe(markdown);
  });
});
