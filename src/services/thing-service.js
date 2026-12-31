'use strict';

var search = require('./search-service.js'),
    things = require('../database/things.js'),
    tagsUtil = require('../tags.js');

var TYPE_IMAGE = 'image';
var TYPE_UNKNOWN = 'unknown';
var PRETTY_URL_LENGTH = 40;
var markdown = require('markdown-it')({ breaks: true, html: true, linkify: true });
var URL_FEATURE_PATTERN = /([a-z][a-z0-9+.-]*:\/\/|mailto:)/i;

function buildLineStarts(content) {
    var starts = [0];
    for (var i = 0; i < content.length; i++) {
        if (content.charCodeAt(i) === 10) {
            starts.push(i + 1);
        }
    }
    starts.push(content.length);
    return starts;
}

function collectEditableLineRanges(tokens) {
    var ranges = [];
    var activeTrMap = null;
    for (var i = 0; i < tokens.length; i++) {
        var token = tokens[i];
        if (token.type === 'tr_open') {
            activeTrMap = token.map;
        } else if (token.type === 'tr_close') {
            activeTrMap = null;
        } else if (token.type === 'inline') {
            var map = token.map || activeTrMap;
            if (map && map[1] > map[0]) {
                ranges.push([map[0], map[1]]);
            }
        }
    }
    if (ranges.length <= 1) return ranges;
    ranges.sort(function (a, b) {
        return a[0] - b[0] || a[1] - b[1];
    });
    var merged = [ranges[0]];
    for (var j = 1; j < ranges.length; j++) {
        var prev = merged[merged.length - 1];
        var curr = ranges[j];
        if (curr[0] <= prev[1]) {
            if (curr[1] > prev[1]) prev[1] = curr[1];
        } else {
            merged.push(curr);
        }
    }
    return merged;
}

function countRun(str, pos, ch) {
    var end = pos;
    while (end < str.length && str.charCodeAt(end) === ch) end++;
    return end - pos;
}

function findBacktickClose(str, start, runLen, unmatchedLens) {
    if (unmatchedLens.has(runLen)) return -1;
    var pos = start;
    while (pos < str.length) {
        var next = str.indexOf('`', pos);
        if (next === -1) break;
        var count = countRun(str, next, 96);
        if (count === runLen) return next + count;
        pos = next + count;
    }
    unmatchedLens.add(runLen);
    return -1;
}

function prepassDelimiters(slice) {
    var matchBracket = new Map();
    var matchParen = new Map();
    var bracketStack = [];
    var parenStack = [];
    var unmatchedLens = new Set();

    for (var i = 0; i < slice.length; i++) {
        var ch = slice.charCodeAt(i);
        if (ch === 92 /* \ */) {
            i++;
        } else if (ch === 96 /* ` */) {
            var runLen = countRun(slice, i, 96);
            var closeEnd = findBacktickClose(slice, i + runLen, runLen, unmatchedLens);
            if (closeEnd !== -1) {
                i = closeEnd - 1;
            } else {
                i += runLen - 1;
            }
        } else if (ch === 91 /* [ */) {
            bracketStack.push(i);
        } else if (ch === 93 /* ] */) {
            if (bracketStack.length) {
                matchBracket.set(bracketStack.pop(), i);
            }
        } else if (ch === 40 /* ( */) {
            parenStack.push(i);
        } else if (ch === 41 /* ) */) {
            if (parenStack.length) {
                matchParen.set(parenStack.pop(), i);
            }
        }
    }

    return {
        matchBracket: matchBracket,
        matchParen: matchParen
    };
}

function buildAttachmentsByFirstChar(attachments) {
    if (!Array.isArray(attachments) || !attachments.length) return null;
    var map = new Map();
    for (var i = 0; i < attachments.length; i++) {
        var att = attachments[i];
        if (!att || typeof att.fileName !== 'string' || !att.fileName) continue;
        var entry = {
            lowerToken: '[' + att.fileName.toLowerCase() + ']',
            len: att.fileName.length + 2,
            attachment: att
        };
        var key = att.fileName.charAt(0).toLowerCase();
        var list = map.get(key);
        if (!list) {
            list = [];
            map.set(key, list);
        }
        list.push(entry);
    }
    if (map.size === 0) return null;
    map.forEach(function (list) {
        if (list.length > 1) {
            list.sort(function (a, b) { return b.len - a.len; });
        }
    });
    return map;
}

function findHtmlTagEnd(slice, start) {
    var quote = 0;
    for (var i = start; i < slice.length; i++) {
        var ch = slice.charCodeAt(i);
        if (quote) {
            if (ch === quote) quote = 0;
        } else if (ch === 34 /* " */ || ch === 39 /* ' */) {
            quote = ch;
        } else if (ch === 62 /* > */) {
            return i;
        }
    }
    return -1;
}

function isHtmlTagStart(ch) {
    return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 47 /* / */ || ch === 33 /* ! */;
}

function pushPlainTextSegments(segments, chunk, htmlLinkDepth) {
    if (!chunk) return;
    if (htmlLinkDepth > 0) {
        segments.push({ type: 'protected', raw: chunk });
        return;
    }
    if (!URL_FEATURE_PATTERN.test(chunk)) {
        segments.push({ type: 'text', raw: chunk });
        return;
    }
    var matches = markdown.linkify.match(chunk);
    if (!matches || !matches.length) {
        segments.push({ type: 'text', raw: chunk });
        return;
    }
    var cursor = 0;
    for (var i = 0; i < matches.length; i++) {
        var m = matches[i];
        if (m.index > cursor) {
            segments.push({ type: 'text', raw: chunk.slice(cursor, m.index) });
        }
        segments.push({ type: 'url', raw: m.raw, url: markdown.normalizeLink(m.url) });
        cursor = m.lastIndex;
    }
    if (cursor < chunk.length) {
        segments.push({ type: 'text', raw: chunk.slice(cursor) });
    }
}

function scanInlineSegments(segments, slice, env, attachmentsByFirstChar) {
    var len = slice.length;
    if (!len) return;

    var hasBracketOrParen = slice.indexOf('[') !== -1 || slice.indexOf('(') !== -1;
    var delims = hasBracketOrParen ? prepassDelimiters(slice) : null;
    var refs = env && env.references ? env.references : null;

    var unmatchedBacktickLens = new Set();
    var noHtmlCommentClose = false;
    var noGtAfter = false;
    var nextDoubleBracketClose = -2; // -2 = uninitialized, -1 = none left
    var htmlLinkDepth = 0;

    var textStart = 0;
    var pos = 0;

    function flushPlain(end) {
        if (end > textStart) {
            pushPlainTextSegments(segments, slice.slice(textStart, end), htmlLinkDepth);
        }
    }

    while (pos < len) {
        var ch = slice.charCodeAt(pos);

        // Inline code span
        if (ch === 96 /* ` */) {
            var runLen = countRun(slice, pos, 96);
            var codeEnd = findBacktickClose(slice, pos + runLen, runLen, unmatchedBacktickLens);
            if (codeEnd !== -1) {
                flushPlain(pos);
                segments.push({ type: 'protected', raw: slice.slice(pos, codeEnd) });
                pos = codeEnd;
                textStart = pos;
                continue;
            }
            pos += runLen;
            continue;
        }

        // HTML comment, tag, or autolink
        if (ch === 60 /* < */ && pos + 1 < len) {
            if (slice.charCodeAt(pos + 1) === 33 /* ! */ && slice.slice(pos, pos + 4) === '<!--') {
                if (!noHtmlCommentClose) {
                    var commentEnd = slice.indexOf('-->', pos + 4);
                    if (commentEnd !== -1) {
                        var endAfterComment = commentEnd + 3;
                        flushPlain(pos);
                        segments.push({ type: 'protected', raw: slice.slice(pos, endAfterComment) });
                        pos = endAfterComment;
                        textStart = pos;
                        continue;
                    }
                    noHtmlCommentClose = true;
                }
            } else if (!noGtAfter && isHtmlTagStart(slice.charCodeAt(pos + 1))) {
                var gt = findHtmlTagEnd(slice, pos + 2);
                if (gt !== -1) {
                    var tagRaw = slice.slice(pos, gt + 1);
                    flushPlain(pos);
                    segments.push({ type: 'protected', raw: tagRaw });
                    if (/^<a(?:\s|>)/i.test(tagRaw) && !/\/\s*>$/.test(tagRaw)) {
                        htmlLinkDepth++;
                    } else if (/^<\/a\s*>/i.test(tagRaw) && htmlLinkDepth > 0) {
                        htmlLinkDepth--;
                    }
                    pos = gt + 1;
                    textStart = pos;
                    continue;
                }
                noGtAfter = true;
            }
        }

        // WikiLink [[Target]] or [[Target|Label]]
        if (ch === 91 /* [ */ && pos + 1 < len && slice.charCodeAt(pos + 1) === 91 /* [ */) {
            if (nextDoubleBracketClose !== -1 && (nextDoubleBracketClose === -2 || nextDoubleBracketClose < pos + 2)) {
                nextDoubleBracketClose = slice.indexOf(']]', pos + 2);
            }
            if (nextDoubleBracketClose !== -1) {
                var inner = slice.slice(pos + 2, nextDoubleBracketClose);
                if (inner.indexOf('\n') === -1) {
                    var target = inner.split('|')[0].trim();
                    if (target) {
                        flushPlain(pos);
                        segments.push({ type: 'protected', raw: slice.slice(pos, nextDoubleBracketClose + 2) });
                        pos = nextDoubleBracketClose + 2;
                        textStart = pos;
                        continue;
                    }
                }
            }
        }

        // Attachment reference [fileName] (not preceded by !, not followed by '(')
        if (
            htmlLinkDepth === 0 &&
            attachmentsByFirstChar &&
            ch === 91 /* [ */ &&
            (pos === 0 || slice.charCodeAt(pos - 1) !== 33 /* ! */) &&
            pos + 1 < len
        ) {
            var candidates = attachmentsByFirstChar.get(slice.charAt(pos + 1).toLowerCase());
            if (candidates) {
                var matchedAtt = null;
                for (var c = 0; c < candidates.length; c++) {
                    var cand = candidates[c];
                    if (
                        pos + cand.len <= len &&
                        slice.charCodeAt(pos + cand.len) !== 40 /* ( */ &&
                        slice.slice(pos, pos + cand.len).toLowerCase() === cand.lowerToken
                    ) {
                        matchedAtt = cand;
                        break;
                    }
                }
                if (matchedAtt) {
                    flushPlain(pos);
                    segments.push({
                        type: 'attachment',
                        raw: slice.slice(pos, pos + matchedAtt.len),
                        attachment: matchedAtt.attachment
                    });
                    pos += matchedAtt.len;
                    textStart = pos;
                    continue;
                }
            }
        }

        // Markdown inline or reference link / image: [text](url), ![alt](url), [text][ref], [ref]
        if (delims && (ch === 91 /* [ */ || (ch === 33 /* ! */ && pos + 1 < len && slice.charCodeAt(pos + 1) === 91 /* [ */))) {
            var bracketPos = ch === 33 ? pos + 1 : pos;
            var closeIdx = delims.matchBracket.get(bracketPos);
            if (closeIdx !== undefined) {
                var afterClose = closeIdx + 1;
                if (afterClose < len && slice.charCodeAt(afterClose) === 40 /* ( */) {
                    var parenClose = -1;
                    if (afterClose + 1 < len && slice.charCodeAt(afterClose + 1) === 60 /* < */) {
                        var angleEnd = slice.indexOf('>)', afterClose + 2);
                        var lineEnd = slice.indexOf('\n', afterClose + 2);
                        if (angleEnd !== -1 && (lineEnd === -1 || angleEnd < lineEnd)) {
                            parenClose = angleEnd + 1;
                        }
                    } else {
                        var matchedParen = delims.matchParen.get(afterClose);
                        if (matchedParen !== undefined) parenClose = matchedParen;
                    }
                    if (parenClose !== -1) {
                        flushPlain(pos);
                        segments.push({ type: 'protected', raw: slice.slice(pos, parenClose + 1) });
                        pos = parenClose + 1;
                        textStart = pos;
                        continue;
                    }
                } else if (refs && afterClose < len && slice.charCodeAt(afterClose) === 91 /* [ */) {
                    var refClose = delims.matchBracket.get(afterClose);
                    if (refClose !== undefined) {
                        var refLabel = refClose === afterClose + 1
                            ? slice.slice(bracketPos + 1, closeIdx)
                            : slice.slice(afterClose + 1, refClose);
                        if (refs[markdown.utils.normalizeReference(refLabel)]) {
                            flushPlain(pos);
                            segments.push({ type: 'protected', raw: slice.slice(pos, refClose + 1) });
                            pos = refClose + 1;
                            textStart = pos;
                            continue;
                        }
                    }
                } else if (refs) {
                    var shortcutLabel = slice.slice(bracketPos + 1, closeIdx);
                    if (refs[markdown.utils.normalizeReference(shortcutLabel)]) {
                        flushPlain(pos);
                        segments.push({ type: 'protected', raw: slice.slice(pos, closeIdx + 1) });
                        pos = closeIdx + 1;
                        textStart = pos;
                        continue;
                    }
                }
            }
        }

        pos++;
    }

    flushPlain(len);
}

/**
 * Parses Markdown once (without mutating content) and splits it into linear-time
 * context segments shared by both tag/URL extraction and facelift rendering.
 */
function scanNoteSegments(content, attachments) {
    var segments = [];
    if (!content || typeof content !== 'string') return segments;

    var env = {};
    var tokens = [];
    // Parse block structure only: our inline scanner handles inline contexts in linear time.
    var blockInput = content.indexOf('\r') === -1 ? content : content.replace(/\r\n/g, '\n');
    markdown.block.parse(blockInput, markdown, env, tokens);
    var lineRanges = collectEditableLineRanges(tokens);
    if (!lineRanges.length) {
        segments.push({ type: 'protected', raw: content });
        return segments;
    }

    var lineStarts = buildLineStarts(content);
    var maxLine = lineStarts.length - 1;
    var attachmentsByFirstChar = buildAttachmentsByFirstChar(attachments);
    var cursor = 0;

    for (var i = 0; i < lineRanges.length; i++) {
        var startOffset = lineStarts[Math.min(lineRanges[i][0], maxLine)];
        var endOffset = lineStarts[Math.min(lineRanges[i][1], maxLine)];
        if (startOffset > cursor) {
            segments.push({ type: 'protected', raw: content.slice(cursor, startOffset) });
        }
        if (endOffset > startOffset) {
            scanInlineSegments(segments, content.slice(startOffset, endOffset), env, attachmentsByFirstChar);
        }
        cursor = endOffset;
    }

    if (cursor < content.length) {
        segments.push({ type: 'protected', raw: content.slice(cursor) });
    }

    return segments;
}

/** Derives the persisted tags and link list from note content. */
function deriveContentFields(content, attachments) {
    if (!content || typeof content !== 'string') return { tags: [], externalContent: [] };
    if (content.indexOf('#') === -1 && content.indexOf('\uff03') === -1 && !URL_FEATURE_PATTERN.test(content)) {
        return { tags: [], externalContent: [] };
    }
    var segments = scanNoteSegments(content, attachments);
    var tags = [];
    var urlSet = new Set();
    for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        if (seg.type === 'text') {
            var extracted = tagsUtil.extractTagsFromText(seg.raw);
            for (var t = 0; t < extracted.length; t++) {
                tags.push(extracted[t]);
            }
        } else if (seg.type === 'url') {
            urlSet.add(seg.url);
        }
    }
    return {
        tags: tags,
        externalContent: Array.from(urlSet).map(function (url) { return { url: url, type: TYPE_UNKNOWN }; })
    };
}

function formatExternalLink(item) {
    if (item.type === TYPE_IMAGE) {
        return '![' + item.url + '](' + item.url + ')';
    }
    var pretty = item.url;
    try {
        var parsed = new URL(item.url);
        if (parsed.protocol) {
            pretty = item.url.slice(parsed.protocol.length + 2);
            if (pretty.length > PRETTY_URL_LENGTH) pretty = pretty.slice(0, PRETTY_URL_LENGTH) + '...';
        }
    } catch (error) {}
    return '[' + pretty + '](' + item.url + ')';
}

function facelift(userId, thing) {
    if (!thing || !thing.content) return '';
    var data = thing.content;
    var tagObjects = thing.tags || [];
    var externalContent = Array.isArray(thing.externalContent) ? thing.externalContent : [];
    var attachments = thing.attachments || [];
    thing.externalContent = externalContent;

    // Fast path: notes without tags, links, or attachments require no transformation
    if (!tagObjects.length && !externalContent.length && !attachments.length) {
        return data;
    }

    var tagByLower = new Map();
    for (var i = 0; i < tagObjects.length; i++) {
        var tag = tagObjects[i];
        if (!tag) continue;
        var tagStr = String(tag);
        var tagKey = tagStr.toLowerCase();
        if (!tagByLower.has(tagKey)) {
            tagByLower.set(tagKey, tagStr);
        }
    }

    var externalByUrl = new Map();
    for (var j = 0; j < externalContent.length; j++) {
        var item = externalContent[j];
        if (!item || typeof item.url !== 'string' || !item.url) continue;
        var rawKey = item.url.toLowerCase();
        if (!externalByUrl.has(rawKey)) externalByUrl.set(rawKey, item);
        var normalizedKey = markdown.normalizeLink(item.url).toLowerCase();
        if (!externalByUrl.has(normalizedKey)) externalByUrl.set(normalizedKey, item);
    }

    var segments = scanNoteSegments(data, attachments);
    var tagTokenRe = new RegExp(tagsUtil.TAG_TOKEN_RE.source, 'g');
    var out = '';

    for (var s = 0; s < segments.length; s++) {
        var seg = segments[s];
        if (seg.type === 'protected') {
            out += seg.raw;
        } else if (seg.type === 'attachment') {
            var att = seg.attachment;
            var filePath = '/api/files/' + userId + '/' + thing._id + '/' + att.identifier;
            if (att.type === TYPE_IMAGE) {
                out += '![' + filePath + '](' + filePath + ')';
            } else {
                out += '[' + att.identifier + '](' + filePath + ')';
            }
        } else if (seg.type === 'url') {
            var extItem = externalByUrl.get(seg.url.toLowerCase()) || externalByUrl.get(seg.raw.toLowerCase());
            out += extItem ? formatExternalLink(extItem) : seg.raw;
        } else if (tagByLower.size > 0) {
            out += seg.raw.replace(tagTokenRe, function (match, body) {
                if (body.length > tagsUtil.MAX_TAG_LENGTH) return match;
                var canonical = tagByLower.get(body.toLowerCase());
                if (!canonical) return match;
                return '[#' + canonical + '](#search?#' + canonical + ')';
            });
        } else {
            out += seg.raw;
        }
    }

    return tagByLower.size > 0 ? out.trim() : out;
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
    var fields = deriveContentFields(content, attachments);
    var result = await things.add(userId, content, fields.tags, attachments, fields.externalContent, color, assistant);
    return attachRichContent(userId, result);
}

async function put(userId, thingId, content, attachments, isPublic, isShared, isArchived, isSticky, color, expectedRevision, assistant) {
    var fields = deriveContentFields(content, attachments);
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

async function reindexTags() {
    return things.reindexTags(function (content, attachments) {
        return deriveContentFields(content, attachments).tags;
    });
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
    reindexTags: reindexTags,
    deriveContentFields: deriveContentFields,
    facelift: facelift,
    buildSearchFilter: search.buildSearchFilter,
    encodeCursor: things.encodeCursor,
    isValidCursor: things.isValidCursor,
    TYPE_IMAGE: TYPE_IMAGE,
    TYPE_UNKNOWN: TYPE_UNKNOWN
};
