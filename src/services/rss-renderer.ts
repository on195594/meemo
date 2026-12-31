import MarkdownIt from 'markdown-it';
import type { MarkdownIt as MarkdownParser, RendererRule } from 'markdown-it';

function markdownTargetBlank(md: MarkdownParser) {
    const defaultRender: RendererRule = md.renderer.rules.link_open || function (tokens, idx, options, env, self) {
        return self.renderToken(tokens, idx, options);
    };

    md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
        const href = tokens[idx].attrGet('href');
        if (typeof href === 'string' && /^https?:\/\//.test(href)) tokens[idx].attrSet('target', '_blank');
        return defaultRender(tokens, idx, options, env, self);
    };
}

function wikilinks(md: MarkdownParser) {
    md.inline.ruler.before('link', 'wikilink', function (state, silent) {
        if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) return false;
        const start = state.pos + 2;
        const matchEnd = state.src.indexOf(']]', start);
        if (matchEnd === -1) return false;
        const inner = state.src.slice(start, matchEnd);
        if (inner.indexOf('\n') !== -1 || !inner.trim()) return false;
        const parts = inner.split('|');
        const target = parts[0].trim();
        if (!target) return false;

        if (!silent) {
            const label = (parts.length > 1 ? parts.slice(1).join('|') : parts[0]).trim() || target;
            const token = state.push('wikilink', 'a', 0);
            token.meta = { target, label };
        }
        state.pos = matchEnd + 2;
        return true;
    });

    md.renderer.rules.wikilink = function (tokens, idx, options, env) {
        const meta = tokens[idx].meta;
        if (typeof meta?.target !== 'string' || typeof meta.label !== 'string') throw new Error('Invalid WikiLink token');
        const prefix = typeof env?.baseUrl === 'string' ? env.baseUrl.replace(/\/+$/, '') : '';
        const href = prefix + '/?q=' + encodeURIComponent(meta.target);
        return '<a class="wikilink" href="' + md.utils.escapeHtml(href) + '" data-wikilink="' + md.utils.escapeHtml(meta.target) + '">' + md.utils.escapeHtml(meta.label) + '</a>';
    };
}

const markdown = new MarkdownIt({ breaks: true, html: true, linkify: true })
    .use(wikilinks)
    .use(markdownTargetBlank);

export function renderFeedHtml(source: string, webServer: string) {
    return markdown.render(source, { baseUrl: webServer })
        .replace(/(src|href)="\/api\//g, '$1="' + webServer + '/api/');
}
