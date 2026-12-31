'use strict';

var MAX_TAG_LENGTH = 200;
var TAG_WORD_CHAR = '\\u00C0-\\u017Fa-zA-Z0-9\\u4e00-\\u9fa5\\u3040-\\u309f\\u30a0-\\u30ff\\uac00-\\ud7af_';
var WORD_CHAR_PATTERN = new RegExp('[' + TAG_WORD_CHAR + ']');
var TAG_BODY_PATTERN = '[' + TAG_WORD_CHAR + ']+(?:[-/][' + TAG_WORD_CHAR + ']+)*';
var TAG_PREFIX_RE = /^[#\uff03]+/;
var TAG_TOKEN_RE = new RegExp('[#\\uff03](' + TAG_BODY_PATTERN + ')', 'g');
var TAG_EXACT_RE = new RegExp('^' + TAG_BODY_PATTERN + '$');

function isValidTagName(name) {
    return typeof name === 'string' &&
        name.length > 0 &&
        name.length <= MAX_TAG_LENGTH &&
        TAG_EXACT_RE.test(name);
}

function extractTagsFromText(text) {
    if (!text || typeof text !== 'string') return [];
    if (text.indexOf('#') === -1 && text.indexOf('\uff03') === -1) return [];
    var re = new RegExp(TAG_TOKEN_RE.source, 'g');
    var tags = [];
    var match;
    while ((match = re.exec(text)) !== null) {
        var body = match[1];
        if (body.length <= MAX_TAG_LENGTH) {
            tags.push(body.toLowerCase());
        }
    }
    return tags;
}

module.exports = {
    MAX_TAG_LENGTH: MAX_TAG_LENGTH,
    TAG_WORD_CHAR: TAG_WORD_CHAR,
    WORD_CHAR_PATTERN: WORD_CHAR_PATTERN,
    TAG_BODY_PATTERN: TAG_BODY_PATTERN,
    TAG_PREFIX_RE: TAG_PREFIX_RE,
    TAG_TOKEN_RE: TAG_TOKEN_RE,
    isValidTagName: isValidTagName,
    extractTagsFromText: extractTagsFromText
};
