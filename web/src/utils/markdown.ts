import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import type { AttachmentDescriptor } from '../api/client';

const md = new MarkdownIt({
  breaks: true,
  html: true,
  linkify: true,
  typographer: false,
});

// Open external links in a new tab
const defaultRender =
  md.renderer.rules.link_open ||
  function (tokens, idx, options, _env, self) {
    return self.renderToken(tokens, idx, options);
  };

md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
  const href = tokens[idx].attrs?.[tokens[idx].attrIndex('href')]?.[1] || '';
  if (href.startsWith('http://') || href.startsWith('https://')) {
    const targetIndex = tokens[idx].attrIndex('target');
    if (targetIndex < 0) {
      tokens[idx].attrPush(['target', '_blank']);
      tokens[idx].attrPush(['rel', 'noopener noreferrer']);
    } else if (tokens[idx].attrs) {
      tokens[idx].attrs[targetIndex][1] = '_blank';
    }
  }
  return defaultRender(tokens, idx, options, env, self);
};

// Add lazy loading and async decoding to images
const defaultImageRender =
  md.renderer.rules.image ||
  function (tokens, idx, options, _env, self) {
    return self.renderToken(tokens, idx, options);
  };

md.renderer.rules.image = function (tokens, idx, options, env, self) {
  const token = tokens[idx];
  token.attrSet('loading', 'lazy');
  token.attrSet('decoding', 'async');
  return defaultImageRender(tokens, idx, options, env, self);
};

// Parse WikiLinks: [[Target]] or [[Target|Custom Label]]
function wikilinkRule(state: any, silent: boolean): boolean {
  if (
    state.src.charCodeAt(state.pos) !== 0x5b /* [ */ ||
    state.src.charCodeAt(state.pos + 1) !== 0x5b /* [ */
  ) {
    return false;
  }
  const start = state.pos + 2;
  const matchEnd = state.src.indexOf(']]', start);
  if (matchEnd === -1) return false;

  const inner = state.src.slice(start, matchEnd);
  if (inner.includes('\n') || !inner.trim()) return false;

  const parts = inner.split('|');
  const target = parts[0].trim();
  if (!target) return false;

  if (!silent) {
    const label = (parts.length > 1 ? parts.slice(1).join('|') : parts[0]).trim() || target;

    const token = state.push('wikilink', 'a', 0);
    token.attrs = [
      ['class', 'wikilink'],
      ['href', `/?q=${encodeURIComponent(target)}`],
      ['data-wikilink', target],
      ['title', `Filter notes by "${target}"`],
    ];
    token.content = label;
  }

  state.pos = matchEnd + 2;
  return true;
}

md.inline.ruler.before('link', 'wikilink', wikilinkRule);

md.renderer.rules.wikilink = function (tokens, idx, _options, _env, self) {
  const token = tokens[idx];
  const attrs = self.renderAttrs(token);
  return `<a${attrs}>${md.utils.escapeHtml(token.content)}</a>`;
};

// Task list support: parses "- [ ] " or "- [x] " in list items into interactive checkboxes
function taskListRule(state: any): void {
  const tokens = state.tokens;
  let taskIndex = 0;
  let liToken: any = null;
  let listToken: any = null;
  let precedingList: any = null;
  // Track the same open/close boundaries as the former backward scans, once.
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      precedingList = token;
    } else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      precedingList = null;
    } else if (token.type === 'list_item_open') {
      liToken = token;
      listToken = precedingList;
    } else if (token.type === 'list_item_close') {
      liToken = null;
    }
    if (token.type !== 'inline' || !liToken) continue;

    const children = tokens[i].children;
    if (!children || children.length === 0 || children[0].type !== 'text') continue;
    const text = children[0].content;
    const match = text.match(/^\[([ xX])\]\s+/);
    if (!match) continue;

    const checked = match[1].toLowerCase() === 'x';
    const currentClass = liToken.attrGet('class') || '';
    liToken.attrSet('class', (currentClass ? currentClass + ' ' : '') + 'task-list-item' + (checked ? ' is-completed' : ''));

    if (listToken) {
      const listClass = listToken.attrGet('class') || '';
      if (!listClass.includes('task-list')) {
        listToken.attrSet('class', (listClass ? listClass + ' ' : '') + 'task-list');
      }
    }

    const checkbox = new state.Token('html_inline', '', 0);
    checkbox.content = `<input type="checkbox" class="task-list-item-checkbox" data-task-index="${taskIndex++}"${checked ? ' checked' : ''} aria-label="${checked ? 'Mark uncompleted' : 'Mark completed'}" /> `;
    children[0].content = text.slice(match[0].length);
    children.unshift(checkbox);
  }
}

md.core.ruler.after('inline', 'task_lists', taskListRule);

const markdownCache = new Map<string, string>();
const MAX_MARKDOWN_CACHE_SIZE = 500;
const MAX_CACHEABLE_CHARS = 16384; // 16K chars (~16-48 KB max across UTF-8/CJK), prevents caching huge notes

function lruSet(cache: Map<string, string>, maxSize: number, key: string, value: string): void {
  if (cache.size >= maxSize) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

export function renderMarkdown(content: string): string {
  if (!content) return '';
  const shouldCache = content.length <= MAX_CACHEABLE_CHARS;
  if (shouldCache) {
    const cached = markdownCache.get(content);
    if (cached !== undefined) {
      markdownCache.delete(content);
      markdownCache.set(content, cached);
      return cached;
    }
  }

  const rawHtml = md.render(content);
  // DOMPurify already keeps input, class, rel, loading, decoding, data-* and aria-*; only target needs opting in.
  const sanitized = DOMPurify.sanitize(rawHtml, { ADD_ATTR: ['target'] });

  if (shouldCache) {
    lruSet(markdownCache, MAX_MARKDOWN_CACHE_SIZE, content, sanitized);
  }
  return sanitized;
}

// Toggles the checked state of the Nth task item in markdown text
export function toggleTaskItem(content: string, targetIndex: number, forceChecked?: boolean): string {
  if (!content) return '';
  let inFence = false;
  let inList = false;
  let currentIndex = 0;
  const taskRegex = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])\s*\[)([ xX])(\]\s+)/;
  const lines = content.split('\n');
  const newLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    if (!trimmed) {
      inList = false;
      return line;
    }

    // Indented code blocks (4+ spaces after non-list context)
    if (!inList && /^ {4,}\S/.test(line)) {
      return line;
    }

    const match = line.match(taskRegex);
    if (match) {
      inList = true;
      return line.replace(taskRegex, (m, prefix, status, suffix) => {
        if (currentIndex === targetIndex) {
          currentIndex++;
          const nextStatus = forceChecked !== undefined ? (forceChecked ? 'x' : ' ') : (status === ' ' ? 'x' : ' ');
          return prefix + nextStatus + suffix;
        }
        currentIndex++;
        return m;
      });
    }

    if (/^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      inList = true;
    } else if (!line.startsWith(' ') && !line.startsWith('\t')) {
      inList = false;
    }

    return line;
  });
  return newLines.join('\n');
}

const highlightCache = new Map<string, string>();
const MAX_HIGHLIGHT_CACHE_SIZE = 200;
// Skip caching very large notes so the cache's worst-case memory stays bounded.
const MAX_HIGHLIGHT_CACHE_HTML_LENGTH = 20000;

// Highlight search terms in already-sanitized HTML, touching only text nodes.
// Splits on HTML tags (<...>) so attributes (href, src, …) are never touched.
// Multi-word queries highlight each word independently.
export function highlightKeyword(html: string, keyword: string): string {
  if (!keyword || !html) return html;
  const cacheable = html.length <= MAX_HIGHLIGHT_CACHE_HTML_LENGTH;
  const cacheKey = `${keyword}\0${html}`;
  if (cacheable) {
    const cached = highlightCache.get(cacheKey);
    if (cached !== undefined) {
      highlightCache.delete(cacheKey);
      highlightCache.set(cacheKey, cached);
      return cached;
    }
  }

  // Collect individual terms: "#tag word" → ["tag", "word"]
  // Match backend query parsing: unwrap quotes/wikilinks first, then normalize tag prefixes.
  const tagWordChar = '\\u00C0-\\u017Fa-zA-Z0-9\\u4e00-\\u9fa5\\u3040-\\u309f\\u30a0-\\u30ff\\uac00-\\ud7af_';
  const tagTokenRe = new RegExp(`[#\uff03]([${tagWordChar}]+(?:[-/][${tagWordChar}]+)*)`, 'g');
  const tagPrefixRe = /^[#\uff03]+/;
  const tokens = keyword.trim().match(/"[^"]+"|\[\[[^\]\n]+\]\]|[^\s,，、；;]+/g) || [];
  const terms: string[] = [];
  for (const raw of tokens) {
    let term = raw.trim();
    if (term.startsWith('[[') && term.endsWith(']]')) {
      term = term.slice(2, -2).trim();
      if (term.includes('|')) {
        term = term.split('|')[0].trim();
      }
    } else if (term.startsWith('"') && term.endsWith('"') && term.length >= 2) {
      term = term.slice(1, -1).trim();
    }
    if (tagPrefixRe.test(term)) {
      tagTokenRe.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = tagTokenRe.exec(term)) !== null) {
        terms.push(match[1]);
      }
    } else if (term) {
      terms.push(term);
    }
  }
  if (!terms.length) return html;
  // Sort longer terms first so alternation prioritizes longer matches
  terms.sort((a, b) => b.length - a.length);
  // ponytail: simple tag-boundary split, not a full HTML parser — sufficient
  //   for our DOMPurify-sanitized markdown output; swap to TreeWalker if needed.
  const re = new RegExp(terms.map(escapeRegExp).join('|'), 'gi');
  const result = html.split(/(<[^>]*>)/).map((chunk) =>
    chunk.startsWith('<') ? chunk : chunk.replace(re, '<mark>$&</mark>')
  ).join('');

  if (cacheable) {
    lruSet(highlightCache, MAX_HIGHLIGHT_CACHE_SIZE, cacheKey, result);
  }
  return result;
}

export function isImageAttachment(att?: Partial<AttachmentDescriptor> | null): boolean {
  if (!att) return false;
  if (att.type === 'image') return true;
  if (att.mime?.startsWith('image/')) return true;
  const name = att.fileName?.toLowerCase() || '';
  return /\.(png|jpe?g|gif|webp|svg)$/.test(name);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips image attachment references from markdown text so that attachments rendered
 * as edge-to-edge card/modal banners are not duplicated inside the markdown body.
 */
export function stripImageAttachmentReferences(
  content: string,
  attachments?: AttachmentDescriptor[],
): string {
  if (!content || !attachments || attachments.length === 0) {
    return content || '';
  }

  const imageAttachments = attachments.filter(isImageAttachment);
  if (imageAttachments.length === 0) return content;
  if (!content.includes('[') && !/<img\b/i.test(content)) {
    return content;
  }

  let result = content;

  for (const att of imageAttachments) {
    if (att.identifier && att.identifier.trim()) {
      const idRaw = att.identifier.trim();
      const idEscaped = escapeRegExp(idRaw);
      const idEncoded = escapeRegExp(encodeURIComponent(idRaw));
      const idPattern = idEscaped === idEncoded ? idEscaped : `(?:${idEscaped}|${idEncoded})`;

      // Strip markdown image: ![...](...identifier...)
      result = result.replace(new RegExp(`!\\[[^\\]]*\\]\\([^)]*${idPattern}[^)]*\\)`, 'gi'), '');

      // Strip raw html img: <img ... src="...identifier..." ...>
      result = result.replace(new RegExp(`<img\\b[^>]*src=["'][^"']*${idPattern}[^"']*["'][^>]*\\/?>`, 'gi'), '');
    }

    if (att.fileName && att.fileName.trim()) {
      const nameRaw = att.fileName.trim();
      const nameEscaped = escapeRegExp(nameRaw);
      const nameEncoded = escapeRegExp(encodeURIComponent(nameRaw));
      const namePattern = nameEscaped === nameEncoded ? nameEscaped : `(?:${nameEscaped}|${nameEncoded})`;

      // Strip markdown image referencing the filename: ![...](...fileName...) or ![fileName](...)
      result = result.replace(new RegExp(`!\\[[^\\]]*\\]\\([^)]*${namePattern}[^)]*\\)`, 'gi'), '');

      // Strip bracket filename reference: [fileName.jpg] (not an image, not a markdown link)
      result = result.replace(new RegExp(`(?<!!)\\[${nameEscaped}\\](?!\\()`, 'gi'), '');
    }
  }

  // Clean up residual whitespace caused by stripped references
  result = result.replace(/^[ \t]+$/gm, '');
  result = result.replace(/\n{3,}/g, '\n\n');
  return result.trim();
}
