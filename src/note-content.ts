import MarkdownIt from 'markdown-it';
import type { Env, Token } from 'markdown-it';
import { extractTagsFromText, MAX_TAG_LENGTH, TAG_TOKEN_RE } from '../shared/tags.ts';

export type Attachment = { identifier: string; fileName?: string; type?: string };
export type ExternalContent = { url: string; type: string };
export type NoteContent = { content: string; attachments: Attachment[] };
type Segment =
    | { type: 'protected' | 'text'; raw: string }
    | { type: 'url'; raw: string; url: string }
    | { type: 'attachment'; raw: string; attachment: Attachment };
type AttachmentToken = { lowerToken: string; len: number; attachment: Attachment };

export const TYPE_IMAGE = 'image';
export const TYPE_UNKNOWN = 'unknown';
const PRETTY_URL_LENGTH = 40;
const markdown = new MarkdownIt({ breaks: true, html: true, linkify: true });
const URL_FEATURE_PATTERN = /([a-z][a-z0-9+.-]*:\/\/|mailto:)/i;

function buildLineStarts(content: string) {
    const starts = [0];
    for (let i = 0; i < content.length; i++) {
        if (content.charCodeAt(i) === 10) {
            starts.push(i + 1);
        }
    }
    starts.push(content.length);
    return starts;
}

function collectEditableLineRanges(tokens: Token[]) {
    const ranges: [number, number][] = [];
    let activeTrMap = null;
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (token.type === 'tr_open') {
            activeTrMap = token.map;
        } else if (token.type === 'tr_close') {
            activeTrMap = null;
        } else if (token.type === 'inline') {
            const map = token.map || activeTrMap;
            if (map && map[1] > map[0]) {
                ranges.push([map[0], map[1]]);
            }
        }
    }
    if (ranges.length <= 1) return ranges;
    ranges.sort(function (a, b) {
        return a[0] - b[0] || a[1] - b[1];
    });
    const merged = [ranges[0]];
    for (let j = 1; j < ranges.length; j++) {
        const prev = merged[merged.length - 1];
        const curr = ranges[j];
        if (curr[0] <= prev[1]) {
            if (curr[1] > prev[1]) prev[1] = curr[1];
        } else {
            merged.push(curr);
        }
    }
    return merged;
}

function countRun(str: string, pos: number, ch: number) {
    let end = pos;
    while (end < str.length && str.charCodeAt(end) === ch) end++;
    return end - pos;
}

function findBacktickClose(str: string, start: number, runLen: number, unmatchedLens: Set<number>) {
    if (unmatchedLens.has(runLen)) return -1;
    let pos = start;
    while (pos < str.length) {
        const next = str.indexOf('`', pos);
        if (next === -1) break;
        const count = countRun(str, next, 96);
        if (count === runLen) return next + count;
        pos = next + count;
    }
    unmatchedLens.add(runLen);
    return -1;
}

function prepassDelimiters(slice: string) {
    const matchBracket = new Map<number, number>();
    const matchParen = new Map<number, number>();
    const bracketStack: number[] = [];
    const parenStack: number[] = [];
    const unmatchedLens = new Set<number>();

    for (let i = 0; i < slice.length; i++) {
        const ch = slice.charCodeAt(i);
        if (ch === 92 /* \ */) {
            i++;
        } else if (ch === 96 /* ` */) {
            const runLen = countRun(slice, i, 96);
            const closeEnd = findBacktickClose(slice, i + runLen, runLen, unmatchedLens);
            if (closeEnd !== -1) {
                i = closeEnd - 1;
            } else {
                i += runLen - 1;
            }
        } else if (ch === 91 /* [ */) {
            bracketStack.push(i);
        } else if (ch === 93 /* ] */) {
            const open = bracketStack.pop();
            if (open !== undefined) matchBracket.set(open, i);
        } else if (ch === 40 /* ( */) {
            parenStack.push(i);
        } else if (ch === 41 /* ) */) {
            const open = parenStack.pop();
            if (open !== undefined) matchParen.set(open, i);
        }
    }

    return {
        matchBracket: matchBracket,
        matchParen: matchParen
    };
}

function buildAttachmentsByFirstChar(attachments: Attachment[]) {
    if (!Array.isArray(attachments) || !attachments.length) return null;
    const map = new Map<string, AttachmentToken[]>();
    for (let i = 0; i < attachments.length; i++) {
        const att = attachments[i];
        if (!att || typeof att.fileName !== 'string' || !att.fileName) continue;
        const entry = {
            lowerToken: '[' + att.fileName.toLowerCase() + ']',
            len: att.fileName.length + 2,
            attachment: att
        };
        const key = att.fileName.charAt(0).toLowerCase();
        let list = map.get(key);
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

function findHtmlTagEnd(slice: string, start: number) {
    let quote = 0;
    for (let i = start; i < slice.length; i++) {
        const ch = slice.charCodeAt(i);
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

function isHtmlTagStart(ch: number) {
    return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 47 /* / */ || ch === 33 /* ! */;
}

function pushPlainTextSegments(segments: Segment[], chunk: string, htmlLinkDepth: number) {
    if (!chunk) return;
    if (htmlLinkDepth > 0) {
        segments.push({ type: 'protected', raw: chunk });
        return;
    }
    if (!URL_FEATURE_PATTERN.test(chunk)) {
        segments.push({ type: 'text', raw: chunk });
        return;
    }
    const matches = markdown.linkify.match(chunk);
    if (!matches || !matches.length) {
        segments.push({ type: 'text', raw: chunk });
        return;
    }
    let cursor = 0;
    for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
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

function scanInlineSegments(segments: Segment[], slice: string, env: Env, attachmentsByFirstChar: Map<string, AttachmentToken[]> | null) {
    const len = slice.length;
    if (!len) return;

    const hasBracketOrParen = slice.indexOf('[') !== -1 || slice.indexOf('(') !== -1;
    const delims = hasBracketOrParen ? prepassDelimiters(slice) : null;
    const refs = env.references;

    const unmatchedBacktickLens = new Set<number>();
    let noHtmlCommentClose = false;
    let noGtAfter = false;
    let nextDoubleBracketClose = -2; // -2 = uninitialized, -1 = none left
    let htmlLinkDepth = 0;

    let textStart = 0;
    let pos = 0;

    function flushPlain(end: number) {
        if (end > textStart) {
            pushPlainTextSegments(segments, slice.slice(textStart, end), htmlLinkDepth);
        }
    }

    while (pos < len) {
        const ch = slice.charCodeAt(pos);

        // Inline code span
        if (ch === 96 /* ` */) {
            const runLen = countRun(slice, pos, 96);
            const codeEnd = findBacktickClose(slice, pos + runLen, runLen, unmatchedBacktickLens);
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
                    const commentEnd = slice.indexOf('-->', pos + 4);
                    if (commentEnd !== -1) {
                        const endAfterComment = commentEnd + 3;
                        flushPlain(pos);
                        segments.push({ type: 'protected', raw: slice.slice(pos, endAfterComment) });
                        pos = endAfterComment;
                        textStart = pos;
                        continue;
                    }
                    noHtmlCommentClose = true;
                }
            } else if (!noGtAfter && isHtmlTagStart(slice.charCodeAt(pos + 1))) {
                const gt = findHtmlTagEnd(slice, pos + 2);
                if (gt !== -1) {
                    const tagRaw = slice.slice(pos, gt + 1);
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
                const inner = slice.slice(pos + 2, nextDoubleBracketClose);
                if (inner.indexOf('\n') === -1) {
                    const target = inner.split('|')[0].trim();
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
            const candidates = attachmentsByFirstChar.get(slice.charAt(pos + 1).toLowerCase());
            if (candidates) {
                let matchedAtt = null;
                for (let c = 0; c < candidates.length; c++) {
                    const cand = candidates[c];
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
            const bracketPos = ch === 33 ? pos + 1 : pos;
            const closeIdx = delims.matchBracket.get(bracketPos);
            if (closeIdx !== undefined) {
                const afterClose = closeIdx + 1;
                if (afterClose < len && slice.charCodeAt(afterClose) === 40 /* ( */) {
                    let parenClose = -1;
                    if (afterClose + 1 < len && slice.charCodeAt(afterClose + 1) === 60 /* < */) {
                        const angleEnd = slice.indexOf('>)', afterClose + 2);
                        const lineEnd = slice.indexOf('\n', afterClose + 2);
                        if (angleEnd !== -1 && (lineEnd === -1 || angleEnd < lineEnd)) {
                            parenClose = angleEnd + 1;
                        }
                    } else {
                        const matchedParen = delims.matchParen.get(afterClose);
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
                    const refClose = delims.matchBracket.get(afterClose);
                    if (refClose !== undefined) {
                        const refLabel = refClose === afterClose + 1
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
                    const shortcutLabel = slice.slice(bracketPos + 1, closeIdx);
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
function scanNoteSegments(content: string, attachments: Attachment[]) {
    const segments: Segment[] = [];
    if (!content || typeof content !== 'string') return segments;

    const env: Env = {};
    const tokens: Token[] = [];
    // Parse block structure only: our inline scanner handles inline contexts in linear time.
    const blockInput = content.indexOf('\r') === -1 ? content : content.replace(/\r\n/g, '\n');
    markdown.block.parse(blockInput, markdown, env, tokens);
    const lineRanges = collectEditableLineRanges(tokens);
    if (!lineRanges.length) {
        segments.push({ type: 'protected', raw: content });
        return segments;
    }

    const lineStarts = buildLineStarts(content);
    const maxLine = lineStarts.length - 1;
    const attachmentsByFirstChar = buildAttachmentsByFirstChar(attachments);
    let cursor = 0;

    for (let i = 0; i < lineRanges.length; i++) {
        const startOffset = lineStarts[Math.min(lineRanges[i][0], maxLine)];
        const endOffset = lineStarts[Math.min(lineRanges[i][1], maxLine)];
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
export function deriveContentFields({ content, attachments }: NoteContent) {
    if (!content || typeof content !== 'string') return { tags: [], externalContent: [] };
    if (content.indexOf('#') === -1 && content.indexOf('\uff03') === -1 && !URL_FEATURE_PATTERN.test(content)) {
        return { tags: [], externalContent: [] };
    }
    const segments = scanNoteSegments(content, attachments);
    const tags: string[] = [];
    const urlSet = new Set<string>();
    for (const seg of segments) {
        if (seg.type === 'text') {
            for (const tag of extractTagsFromText(seg.raw)) tags.push(tag);
        } else if (seg.type === 'url') {
            urlSet.add(seg.url);
        }
    }
    return {
        tags,
        externalContent: Array.from(urlSet, url => ({ url, type: TYPE_UNKNOWN }))
    };
}

type ExternalLink = { url: string; type?: string };

function formatExternalLink(item: ExternalLink) {
    if (item.type === TYPE_IMAGE) {
        return '![' + item.url + '](' + item.url + ')';
    }
    let pretty = item.url;
    const parsed = URL.parse(item.url);
    if (parsed?.protocol) {
        pretty = item.url.slice(parsed.protocol.length + 2);
        if (pretty.length > PRETTY_URL_LENGTH) pretty = pretty.slice(0, PRETTY_URL_LENGTH) + '...';
    }
    return '[' + pretty + '](' + item.url + ')';
}

type RenderableNote = {
    _id?: string;
    content: string;
    tags?: string[];
    attachments?: Attachment[];
    externalContent?: (Partial<ExternalContent> | null)[];
};

export function facelift(userId: string, thing: RenderableNote) {
    if (!thing || !thing.content) return '';
    const data = thing.content;
    const tagObjects = thing.tags || [];
    const externalContent = Array.isArray(thing.externalContent) ? thing.externalContent : [];
    const attachments = thing.attachments || [];

    // Fast path: notes without tags, links, or attachments require no transformation
    if (!tagObjects.length && !externalContent.length && !attachments.length) {
        return data;
    }

    const tagByLower = new Map<string, string>();
    for (let i = 0; i < tagObjects.length; i++) {
        const tag = tagObjects[i];
        if (!tag) continue;
        const tagStr = String(tag);
        const tagKey = tagStr.toLowerCase();
        if (!tagByLower.has(tagKey)) {
            tagByLower.set(tagKey, tagStr);
        }
    }

    const externalByUrl = new Map<string, ExternalLink>();
    for (let j = 0; j < externalContent.length; j++) {
        const item = externalContent[j];
        if (!item || typeof item.url !== 'string' || !item.url) continue;
        const link = { url: item.url, type: item.type };
        const rawKey = item.url.toLowerCase();
        if (!externalByUrl.has(rawKey)) externalByUrl.set(rawKey, link);
        const normalizedKey = markdown.normalizeLink(item.url).toLowerCase();
        if (!externalByUrl.has(normalizedKey)) externalByUrl.set(normalizedKey, link);
    }

    const segments = scanNoteSegments(data, attachments);
    const tagTokenRe = new RegExp(TAG_TOKEN_RE.source, 'g');
    let out = '';

    for (const seg of segments) {
        if (seg.type === 'protected') {
            out += seg.raw;
        } else if (seg.type === 'attachment') {
            const att = seg.attachment;
            const filePath = '/api/files/' + userId + '/' + thing._id + '/' + att.identifier;
            if (att.type === TYPE_IMAGE) {
                out += '![' + filePath + '](' + filePath + ')';
            } else {
                out += '[' + att.identifier + '](' + filePath + ')';
            }
        } else if (seg.type === 'url') {
            const extItem = externalByUrl.get(seg.url.toLowerCase()) || externalByUrl.get(seg.raw.toLowerCase());
            out += extItem ? formatExternalLink(extItem) : seg.raw;
        } else if (tagByLower.size > 0) {
            out += seg.raw.replace(tagTokenRe, function (match, body: string) {
                if (body.length > MAX_TAG_LENGTH) return match;
                const canonical = tagByLower.get(body.toLowerCase());
                if (!canonical) return match;
                return '[#' + canonical + '](#search?#' + canonical + ')';
            });
        } else {
            out += seg.raw;
        }
    }

    return tagByLower.size > 0 ? out.trim() : out;
}
