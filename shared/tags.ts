// Search and highlighting recognize the same token boundaries; interpretation differs by mode.
export const SEARCH_TOKEN_RE = /"[^"]+"|\[\[[^\]\n]+\]\]|[^\s,，、；;]+/g;
export const MAX_TAG_LENGTH = 200;
const TAG_WORD_CHAR = '\\u00C0-\\u017Fa-zA-Z0-9\\u4e00-\\u9fa5\\u3040-\\u309f\\u30a0-\\u30ff\\uac00-\\ud7af_';
export const WORD_CHAR_PATTERN = new RegExp('[' + TAG_WORD_CHAR + ']');
const TAG_BODY_PATTERN = '[' + TAG_WORD_CHAR + ']+(?:[-/][' + TAG_WORD_CHAR + ']+)*';
export const TAG_PREFIX_RE = /^[#\uff03]+/;
export const TAG_TOKEN_RE = new RegExp('[#\\uff03](' + TAG_BODY_PATTERN + ')', 'g');

export function extractTagsFromText(text: string): string[] {
    const tags: string[] = [];
    for (const [, body] of text.matchAll(TAG_TOKEN_RE)) {
        if (body.length <= MAX_TAG_LENGTH) tags.push(body.toLowerCase());
    }
    return tags;
}
