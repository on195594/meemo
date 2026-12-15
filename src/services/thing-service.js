'use strict';

var search = require('./search-service.js'),
    things = require('../database/things.js');

var TYPE_IMAGE = 'image';
var TYPE_UNKNOWN = 'unknown';
var PRETTY_URL_LENGTH = 40;
var markdown = require('markdown-it')({ breaks: true, html: true, linkify: true });
var tagMarkdown = require('markdown-it')().use(require('markdown-it-hashtag'), {
    hashtagRegExp: '[\\u00C0-\\u017Fa-zA-Z0-9\\u4e00-\\u9fa5\\u3040-\\u309f\\u30a0-\\u30ff\\uac00-\\ud7af_]+',
    preceding: ''
});

var escapeRegExp = search.escapeRegExp;
var URL_FEATURE_PATTERN = /([a-z][a-z0-9+.-]*:\/\/|mailto:)/i;

function forEachInlineToken(md, content, visit) {
    var tokens = md.parse(content, {});
    for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (token.type !== 'inline' || !token.children) continue;
        var children = token.children;
        for (var j = 0; j < children.length; j++) {
            visit(children[j]);
        }
    }
}

function extractURLs(content) {
    if (!URL_FEATURE_PATTERN.test(content)) return [];
    var urls = new Set();
    forEachInlineToken(markdown, content, function (token) {
        if (token.type === 'link_open' && token.markup === 'linkify') {
            var href = token.attrGet('href');
            if (href) urls.add(href);
        }
    });
    return Array.from(urls);
}

function extractTags(content, urls) {
    if (content.indexOf('#') === -1) return [];
    for (var u = 0; u < urls.length; u++) {
        content = content.replace(new RegExp(escapeRegExp(urls[u]), 'gmi'), ' --URL_PLACEHOLDER-- ');
    }
    var tags = [];
    forEachInlineToken(tagMarkdown, content, function (token) {
        if (token.type === 'hashtag_open') tags.push(token.content.toLowerCase());
    });
    return tags;
}

/** Derives the persisted tags and link list from note content. */
function deriveContentFields(content) {
    if (!content || typeof content !== 'string') return { tags: [], externalContent: [] };
    var urls = extractURLs(content);
    return {
        tags: extractTags(content, urls),
        externalContent: urls.map(function (url) { return { url: url, type: TYPE_UNKNOWN }; })
    };
}

function facelift(userId, thing) {
    if (!thing || !thing.content) return '';
    var data = thing.content;
    var tagObjects = thing.tags || [];
    var externalContent = Array.isArray(thing.externalContent) ? thing.externalContent : [];
    var attachments = thing.attachments || [];
    thing.externalContent = externalContent;

    // Fast path: notes without tags, links, attachments, or placeholders require no string replacement
    if (!tagObjects.length && !externalContent.length && !attachments.length &&
        data.indexOf('[[') === -1 && data.indexOf('#') === -1) {
        return data;
    }

    var wikilinks = [];
    if (data.indexOf('[[') !== -1) {
        data = data.replace(/\[\[[^\]\n]+\]\]/g, function (match) {
            wikilinks.push(match);
            return '@@WIKILINK_PLACEHOLDER_' + (wikilinks.length - 1) + '@@';
        });
    }

    if (tagObjects.length) {
        var seenTags = new Set();
        for (var i = 0; i < tagObjects.length; i++) {
            var tag = tagObjects[i];
            if (!tag) continue;
            var tagKey = String(tag).toLowerCase();
            if (seenTags.has(tagKey)) continue;
            seenTags.add(tagKey);
            data = data.replace(new RegExp('#' + escapeRegExp(tag) + '(?=#|\\s|$)', 'gmi'), '[#' + tag + '](#search?#' + tag + ')');
        }
        data = data.trim();
    }

    for (var j = 0; j < externalContent.length; j++) {
        var item = externalContent[j];
        if (!item || typeof item.url !== 'string' || !item.url) continue;
        if (item.type === TYPE_IMAGE) {
            data = data.replace(new RegExp(escapeRegExp(item.url), 'gmi'), '![' + item.url + '](' + item.url + ')');
            continue;
        }

        var pretty = item.url;
        try {
            var parsed = new URL(item.url);
            if (parsed.protocol) {
                pretty = item.url.slice(parsed.protocol.length + 2);
                if (pretty.length > PRETTY_URL_LENGTH) pretty = pretty.slice(0, PRETTY_URL_LENGTH) + '...';
            }
        } catch (error) {}
        data = data.replace(new RegExp(escapeRegExp(item.url), 'gmi'), '[' + pretty + '](' + item.url + ')');
    }

    for (var k = 0; k < attachments.length; k++) {
        var attachment = attachments[k];
        if (!attachment || !attachment.fileName) continue;
        var escapedName = escapeRegExp(attachment.fileName);
        if (attachment.type === TYPE_IMAGE) {
            data = data.replace(new RegExp('\\[' + escapedName + '\\]', 'gmi'), '![/api/files/' + userId + '/' + thing._id + '/' + attachment.identifier + '](/api/files/' + userId + '/' + thing._id + '/' + attachment.identifier + ')');
        } else {
            data = data.replace(new RegExp('\\[' + escapedName + '\\]', 'gmi'), '[' + attachment.identifier + '](/api/files/' + userId + '/' + thing._id + '/' + attachment.identifier + ')');
        }
    }

    if (wikilinks.length) {
        data = data.replace(/@@WIKILINK_PLACEHOLDER_(\d+)@@/g, function (match, index) {
            return wikilinks[Number(index)] || match;
        });
    }
    return data;
}

function attachRichContent(userId, thing) {
    thing.richContent = facelift(userId, thing);
    thing.attachments = thing.attachments || [];
    return thing;
}

function addRichContent(userId, result) {
    if (!result) return [];
    for (var i = 0; i < result.length; i++) {
        attachRichContent(userId, result[i]);
    }
    return result;
}

async function getAll(userId, query, skip, limit, cursor) {
    return addRichContent(userId, await things.getAll(userId, query, skip, limit, cursor));
}

async function getAllPublic(userId, query, skip, limit) {
    query.public = true;
    return getAll(userId, query, skip, limit);
}

async function get(userId, thingId) {
    return attachRichContent(userId, await things.get(userId, thingId));
}

function requireVisible(thing) {
    if (!thing.public && !thing.shared) {
        var error = new Error('not allowed');
        error.code = 'forbidden';
        throw error;
    }
    return thing;
}

async function getPublic(userId, thingId) {
    return requireVisible(await get(userId, thingId));
}

async function getPublicShared(thingId) {
    var doc = await things.getById(thingId);
    return attachRichContent(doc.ownerId, requireVisible(doc));
}

async function add(userId, content, attachments, color = 'default', assistant) {
    var fields = deriveContentFields(content);
    var result = await things.add(userId, content, fields.tags, attachments, fields.externalContent, color, assistant);
    return attachRichContent(userId, result);
}

async function put(userId, thingId, content, attachments, isPublic, isShared, isArchived, isSticky, color, expectedRevision, assistant) {
    var fields = deriveContentFields(content);
    // The repository still checks owner, deletion state and expectedRevision atomically.
    var updated = await things.put(userId, thingId, content, fields.tags, attachments, fields.externalContent,
        isPublic, isShared, isArchived, isSticky, color, expectedRevision, assistant);
    return attachRichContent(userId, updated);
}

async function del(userId, thingId, expectedRevision, assistant) {
    return things.del(userId, thingId, expectedRevision, assistant);
}

async function restore(userId, thingId, expectedRevision) {
    return attachRichContent(userId, await things.restore(userId, thingId, expectedRevision));
}

async function getTags(userId, options) {
    return things.getTagUsage(userId, options);
}

module.exports = {
    getAll: getAll,
    getAllPublic: getAllPublic,
    get: get,
    getPublic: getPublic,
    getPublicShared: getPublicShared,
    add: add,
    put: put,
    del: del,
    restore: restore,
    getTags: getTags,
    deriveContentFields: deriveContentFields,
    facelift: facelift,
    buildSearchFilter: search.buildSearchFilter,
    encodeCursor: things.encodeCursor,
    isValidCursor: things.isValidCursor,
    TYPE_IMAGE: TYPE_IMAGE,
    TYPE_UNKNOWN: TYPE_UNKNOWN
};
