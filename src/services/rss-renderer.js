'use strict';

var twemoji = require('twemoji');

function markdownTargetBlank(md) {
    var defaultRender = md.renderer.rules.link_open || function (tokens, idx, options, env, self) {
        return self.renderToken(tokens, idx, options);
    };

    md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
        var href = tokens[idx].attrs[tokens[idx].attrIndex('href')][1];
        if (href.indexOf('https://') === 0 || href.indexOf('http://') === 0) {
            var targetIndex = tokens[idx].attrIndex('target');
            if (targetIndex < 0) tokens[idx].attrPush(['target', '_blank']);
            else tokens[idx].attrs[targetIndex][1] = '_blank';
        }
        return defaultRender(tokens, idx, options, env, self);
    };
}

function wikilinks(md) {
    md.inline.ruler.before('link', 'wikilink', function (state, silent) {
        if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5b) return false;
        var start = state.pos + 2;
        var matchEnd = state.src.indexOf(']]', start);
        if (matchEnd === -1) return false;
        var inner = state.src.slice(start, matchEnd);
        if (inner.indexOf('\n') !== -1 || !inner.trim()) return false;
        var parts = inner.split('|');
        var target = parts[0].trim();
        if (!target) return false;

        if (!silent) {
            var label = (parts.length > 1 ? parts.slice(1).join('|') : parts[0]).trim() || target;
            var token = state.push('wikilink', 'a', 0);
            token.meta = { target: target, label: label };
        }
        state.pos = matchEnd + 2;
        return true;
    });

    md.renderer.rules.wikilink = function (tokens, idx, options, env) {
        var meta = tokens[idx].meta;
        var prefix = env && env.baseUrl ? env.baseUrl.replace(/\/+$/, '') : '';
        var href = prefix + '/?q=' + encodeURIComponent(meta.target);
        return '<a class="wikilink" href="' + md.utils.escapeHtml(href) + '" data-wikilink="' + md.utils.escapeHtml(meta.target) + '">' + md.utils.escapeHtml(meta.label) + '</a>';
    };
}

var markdown = require('markdown-it')({ breaks: true, html: true, linkify: true })
    .use(require('markdown-it-emoji').full)
    .use(wikilinks)
    .use(require('markdown-it-checkbox'))
    .use(markdownTargetBlank);

markdown.renderer.rules.emoji = function (token, idx) {
    return twemoji.parse(token[idx].content);
};

function renderFeedHtml(source, webServer) {
    return markdown.render(source, { baseUrl: webServer })
        .replace(/(src|href)="\/api\//g, '$1="' + webServer + '/api/');
}

module.exports = {
    renderFeedHtml: renderFeedHtml
};
