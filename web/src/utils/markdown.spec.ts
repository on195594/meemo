import { describe, expect, it } from 'vitest';
import {
  highlightKeyword,
  isImageAttachment,
  renderMarkdown,
  stripImageAttachmentReferences,
  toggleTaskItem,
} from './markdown';

describe('renderMarkdown', () => {
  it('renders standard markdown elements', () => {
    const html = renderMarkdown('# Heading\n\nThis is **bold** and *italic*.');
    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
  });

  it('renders simple WikiLinks [[Note Title]] as internal links', () => {
    const html = renderMarkdown('Check out [[Architecture Design]] for details.');
    expect(html).toContain('<a class="wikilink" href="/?q=Architecture%20Design" data-wikilink="Architecture Design" title="Filter notes by &quot;Architecture Design&quot;">Architecture Design</a>');
  });

  it('renders aliased WikiLinks [[Target|Custom Label]] with custom text', () => {
    const html = renderMarkdown('Refer to [[Linux Kernel|内核实现]] here.');
    expect(html).toContain('<a class="wikilink" href="/?q=Linux%20Kernel" data-wikilink="Linux Kernel" title="Filter notes by &quot;Linux Kernel&quot;">内核实现</a>');
  });

  it('handles WikiLinks with Chinese characters and spaces safely', () => {
    const html = renderMarkdown('参考 [[分布式 存储 实践|分布式存储]] 章节。');
    expect(html).toContain('href="/?q=%E5%88%86%E5%B8%83%E5%BC%8F%20%E5%AD%98%E5%82%A8%20%E5%AE%9E%E8%B7%B5"');
    expect(html).toContain('data-wikilink="分布式 存储 实践"');
    expect(html).toContain('>分布式存储</a>');
  });

  it('ignores empty or newline WikiLinks', () => {
    expect(renderMarkdown('Empty [[]] brackets')).not.toContain('class="wikilink"');
    expect(renderMarkdown('Spaces [[   ]] only')).not.toContain('class="wikilink"');
    expect(renderMarkdown('Newline [[\nmultiline\n]]')).not.toContain('class="wikilink"');
    expect(renderMarkdown('Empty target [[|Custom Label]]')).not.toContain('class="wikilink"');
    expect(renderMarkdown('Whitespace target [[   | Custom ]]')).not.toContain('class="wikilink"');
  });

  it('does not parse inline code blocks as WikiLinks', () => {
    const html = renderMarkdown("Use `[[Don't Link Me]]` inside code.");
    expect(html).toContain("<code>[[Don't Link Me]]</code>");
    expect(html).not.toContain('class="wikilink"');
  });

  it('sanitizes malicious input in WikiLinks against XSS', () => {
    const html = renderMarkdown('Attack [[<script>alert(1)</script>|Safe Text]]');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('</script>');
    expect(html).toContain('Safe Text');
  });

  it('adds target="_blank" and rel to external links only', () => {
    const html = renderMarkdown('External: [Open](https://example.com) vs Internal: [[Target]]');
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">Open</a>');
    const wikilink = html.match(/<a class="wikilink"[^>]*>/)?.[0] || '';
    expect(wikilink).not.toContain('target="_blank"');
  });

  it('keeps nested, ordered, quoted and code-block task boundaries', () => {
    const html = renderMarkdown([
      '[ ] Not a list', '', '- [ ] Parent', '  1. [x] Child', '- [ ] Sibling',
      '', '> - [ ] Quoted', '', '```', '- [ ] Code', '```',
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;
    const checkboxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(Array.from(checkboxes, (input) => input.dataset.taskIndex)).toEqual(['0', '1', '2', '3']);
    expect(Array.from(checkboxes, (input) => input.checked)).toEqual([false, true, false, false]);
    expect(root.querySelector('ol')?.classList.contains('task-list')).toBe(true);
    expect(root.querySelector('pre input')).toBeNull();
  });

  it('renders interactive task lists with checkboxes', () => {
    const markdown = '- [ ] Todo item\n- [x] Done item';
    const html = renderMarkdown(markdown);
    expect(html).toContain('class="task-list"');
    expect(html).toContain('class="task-list-item"');
    expect(html).toContain('class="task-list-item is-completed"');
    expect(html).toContain('data-task-index="0"');
    expect(html).toContain('data-task-index="1"');
    expect(html).toContain('checked');
    expect(html).toContain('Todo item');
    expect(html).toContain('Done item');
    expect(html).toContain('aria-label="Mark completed"');
    expect(html).toContain('aria-label="Mark uncompleted"');
  });

  it('keeps generated wikilink and lazy image attributes through sanitization', () => {
    const html = renderMarkdown('[[Target]] ![alt](/api/files/x.png)');
    expect(html).toContain('data-wikilink="Target"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
  });
});

describe('toggleTaskItem', () => {
  it('toggles subsequent items correctly', () => {
    const input = '- [ ] First\n- [x] Second\n- [ ] Third';
    const output = toggleTaskItem(input, 1);
    expect(output).toBe('- [ ] First\n- [ ] Second\n- [ ] Third');

    const output2 = toggleTaskItem(output, 2);
    expect(output2).toBe('- [ ] First\n- [ ] Second\n- [x] Third');
  });

  it('ignores checkboxes inside fenced code blocks', () => {
    const input = '```markdown\n- [ ] In code block\n```\n- [ ] Real item';
    const output = toggleTaskItem(input, 0);
    expect(output).toBe('```markdown\n- [ ] In code block\n```\n- [x] Real item');
  });

  it('handles empty or non-task markdown gracefully', () => {
    expect(toggleTaskItem('', 0)).toBe('');
    expect(toggleTaskItem('Just plain text', 0)).toBe('Just plain text');
  });

  it('toggles task items inside blockquotes', () => {
    const input = '> - [ ] Blockquote task\n> - [x] Done in quote';
    const output = toggleTaskItem(input, 0);
    expect(output).toBe('> - [x] Blockquote task\n> - [x] Done in quote');

    const output2 = toggleTaskItem(output, 1);
    expect(output2).toBe('> - [x] Blockquote task\n> - [ ] Done in quote');
  });

  it('ignores tasks inside indented 4-space code blocks', () => {
    const input = 'Normal paragraph\n\n    - [ ] Indented code\n\n- [ ] Actual task';
    const output = toggleTaskItem(input, 0);
    expect(output).toBe('Normal paragraph\n\n    - [ ] Indented code\n\n- [x] Actual task');
  });
});

describe('highlightKeyword', () => {
  it('highlights single keyword in text nodes', () => {
    const html = '<p>Hello world from Meemo</p>';
    const highlighted = highlightKeyword(html, 'world');
    expect(highlighted).toBe('<p>Hello <mark>world</mark> from Meemo</p>');
  });

  it('highlights multiple terms separated by whitespace or Chinese punctuation', () => {
    const html = '<p>系统架构与性能优化实践</p>';
    const highlighted = highlightKeyword(html, '架构，优化');
    expect(highlighted).toBe('<p>系统<mark>架构</mark>与性能<mark>优化</mark>实践</p>');
  });

  it('strips hashtag and wikilink brackets from search terms when highlighting', () => {
    const html = '<p>Note about <a class="wikilink" href="/?q=Linux">Linux</a> and docker</p>';
    const highlighted = highlightKeyword(html, '[[Linux]] #docker');
    expect(highlighted).toContain('<a class="wikilink" href="/?q=Linux"><mark>Linux</mark></a>');
    expect(highlighted).toContain('<mark>docker</mark>');
  });

  it('strips full-width hash and normalizes compound, chained, punctuated, and wikilink tag terms when highlighting', () => {
    const html = '<p>记录 工作 与 工作-计划 的进展</p>';
    expect(highlightKeyword('<p>研发/Été-1 テスト</p>', '#研发/été-1＃テスト')).toBe('<p><mark>研发/Été-1</mark> <mark>テスト</mark></p>');
    expect(highlightKeyword(html, '＃工作 #工作-计划')).toBe('<p>记录 <mark>工作</mark> 与 <mark>工作-计划</mark> 的进展</p>');
    expect(highlightKeyword('<p>记录 工作 和 学习</p>', '#工作#学习')).toBe('<p>记录 <mark>工作</mark> 和 <mark>学习</mark></p>');
    expect(highlightKeyword('<p>这是 工作 内容</p>', '＃工作。')).toBe('<p>这是 <mark>工作</mark> 内容</p>');
    expect(highlightKeyword('<p>查看 <a class="wikilink">工作</a></p>', '[[＃工作|计划]]')).toBe('<p>查看 <a class="wikilink"><mark>工作</mark></a></p>');
  });

  it('highlights multi-word wikilinks and extracts target from aliased wikilinks', () => {
    const html = '<p>Check <a class="wikilink" href="/?q=Architecture%20Design">Architecture Design</a> and API Guide</p>';
    const highlighted = highlightKeyword(html, '[[Architecture Design]] [[API Guide|API 手册]]');
    expect(highlighted).toContain('<mark>Architecture Design</mark>');
    expect(highlighted).toContain('<mark>API Guide</mark>');
  });

  it('does not corrupt HTML attributes during highlighting', () => {
    const html = '<a class="wikilink" href="/?q=test" data-wikilink="test">test</a>';
    const highlighted = highlightKeyword(html, 'test');
    expect(highlighted).toBe('<a class="wikilink" href="/?q=test" data-wikilink="test"><mark>test</mark></a>');
  });

  it('returns identical output on repeated calls and for oversized html', () => {
    const html = '<p>Hello world</p>';
    expect(highlightKeyword(html, 'world')).toBe(highlightKeyword(html, 'world'));
    const big = `<p>${'world '.repeat(5000)}</p>`;
    const first = highlightKeyword(big, 'world');
    expect(first).toContain('<mark>world</mark>');
    expect(highlightKeyword(big, 'world')).toBe(first);
  });
});

describe('isImageAttachment', () => {
  it('identifies image attachments by type, mime, or extension', () => {
    expect(isImageAttachment({ identifier: '1', type: 'image' })).toBe(true);
    expect(isImageAttachment({ identifier: '2', mime: 'image/jpeg' })).toBe(true);
    expect(isImageAttachment({ identifier: '3', fileName: 'photo.PNG' })).toBe(true);
    expect(isImageAttachment({ identifier: '4', fileName: 'photo.webp' })).toBe(true);
    expect(isImageAttachment({ identifier: '5', fileName: 'doc.pdf' })).toBe(false);
    expect(isImageAttachment(null)).toBe(false);
  });
});

describe('stripImageAttachmentReferences', () => {
  const attachments = [
    { identifier: 'hash123.jpg', fileName: 'sunset.jpg', type: 'image' as const },
    { identifier: 'hash456.png', fileName: 'diagram.png', type: 'image' as const },
    { identifier: 'doc789.pdf', fileName: 'report.pdf', type: 'unknown' as const },
  ];

  it('strips markdown image syntax referencing image attachment identifier or filename', () => {
    const content = '# Holiday\n![sunset.jpg](/api/files/me/note1/hash123.jpg)\nGreat sunset!';
    const result = stripImageAttachmentReferences(content, attachments);
    expect(result).toBe('# Holiday\n\nGreat sunset!');
  });

  it('strips bracket filename token created during historical uploads', () => {
    const content = '# Photo\n [sunset.jpg] \n#tag';
    const result = stripImageAttachmentReferences(content, attachments);
    expect(result).toBe('# Photo\n\n#tag');
  });

  it('strips raw HTML img tags referencing image attachment identifier', () => {
    const content = 'Before <img src="/api/files/me/note1/hash123.jpg" alt="test" /> and <Img src="/api/files/me/note1/hash456.png"> After';
    const result = stripImageAttachmentReferences(content, attachments);
    expect(result).toBe('Before  and  After');
  });

  it('preserves non-image attachment references and external image markdown', () => {
    const content = '# Files\n[report.pdf]\n![External Cat](https://example.com/cat.jpg)';
    const result = stripImageAttachmentReferences(content, attachments);
    expect(result).toContain('[report.pdf]');
    expect(result).toContain('![External Cat](https://example.com/cat.jpg)');
  });

  it('preserves markdown links that use attachment fileName as label and strips images with fileName in alt', () => {
    const content = 'See [sunset.jpg](https://example.com/info) for details\n![sunset.jpg](https://other.com/sunset.jpg)';
    const result = stripImageAttachmentReferences(content, attachments);
    expect(result).toBe('See [sunset.jpg](https://example.com/info) for details');
  });

  it('returns empty string when note contains only an image attachment reference', () => {
    expect(stripImageAttachmentReferences('[sunset.jpg]', attachments)).toBe('');
    expect(stripImageAttachmentReferences('![/api/files/me/n/hash123.jpg](/api/files/me/n/hash123.jpg)', attachments)).toBe('');
  });
});
