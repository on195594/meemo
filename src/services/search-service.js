'use strict';

var tagsUtil = require('../tags.js');

function escapeRegExp(value) {
    return value.replace(/[\-\[\]\/\{\}\(\)\*\+\?\.\\\^\$\|]/g, '\\$&');
}

function parseTokens(filterStr) {
    if (!filterStr || typeof filterStr !== 'string') return [];
    var trimmed = filterStr.trim();
    if (!trimmed) return [];

    var tokens = trimmed.match(/"[^"]+"|\[\[[^\]\n]+\]\]|[^\s,，、；;]+/g) || [];
    return tokens.map(function (token) {
        var word = token.trim();
        if (word.startsWith('[[') && word.endsWith(']]')) {
            word = word.slice(2, -2).trim();
            if (word.indexOf('|') !== -1) {
                word = word.split('|')[0].trim();
            }
        }
        return word;
    }).filter(Boolean);
}

function sanitizeTextQuery(textWords) {
    var raw = textWords.join(' ');
    var quoteCount = (raw.match(/"/g) || []).length;
    if (quoteCount % 2 !== 0) {
        raw = raw.replace(/"/g, ' ').replace(/\s+/g, ' ').trim();
    }
    return raw;
}

function pushTagConditions(word, target) {
    var extracted = tagsUtil.extractTagsFromText(word);
    if (!extracted.length) {
        var remainder = word.replace(tagsUtil.TAG_PREFIX_RE, '');
        if (tagsUtil.WORD_CHAR_PATTERN.test(remainder)) {
            target.push({ tags: remainder.toLowerCase() });
        }
        return;
    }
    var seen = new Set();
    for (var i = 0; i < extracted.length; i++) {
        var tag = extracted[i];
        if (seen.has(tag)) continue;
        seen.add(tag);
        target.push({ tags: tag });
    }
}

/**
 * Builds a MongoDB query filter from a user query string.
 *
 * Search Mode Contracts:
 * - 'regex' (default):
 *   Conjunctive matching ($and). Each token must be present in either note content
 *   (case-insensitive regex) or tags. Quoted phrases ("phrase here") match literal continuous substrings.
 *
 * - 'text':
 *   Full-text index matching using MongoDB $text and English Porter stemming.
 *   Unquoted words are evaluated as relevance-ranked search terms (OR disjunction with TF-IDF weights,
 *   ranking notes with more match occurrences higher via textScore).
 *   Quoted phrases (e.g. "benchmark project") enforce exact phrase containment.
 *   Tags (#work) are conjunctive ($and) with the full-text search condition.
 */
function buildSearchFilter(filterStr, mode) {
    var words = parseTokens(filterStr);
    if (!words.length) return null;

    if (mode === 'text') {
        var tagConditions = [];
        var textWords = [];
        words.forEach(function (word) {
            if (tagsUtil.TAG_PREFIX_RE.test(word)) {
                pushTagConditions(word, tagConditions);
                return;
            }

            if (!tagsUtil.WORD_CHAR_PATTERN.test(word)) {
                return;
            }

            if (word.startsWith('-')) {
                var termAfterHyphen = word.replace(/^-+/, '');
                if (!tagsUtil.WORD_CHAR_PATTERN.test(termAfterHyphen)) {
                    return;
                }
            }

            textWords.push(word);
        });

        var conditions = tagConditions.slice();
        if (textWords.length > 0) {
            var searchStr = sanitizeTextQuery(textWords);
            if (searchStr && tagsUtil.WORD_CHAR_PATTERN.test(searchStr)) {
                conditions.push({ $text: { $search: searchStr } });
            }
        }
        if (!conditions.length) return null;
        return conditions.length === 1 ? conditions[0] : { $and: conditions };
    }

    var wordConditions = [];
    words.forEach(function (word) {
        if (tagsUtil.TAG_PREFIX_RE.test(word)) {
            pushTagConditions(word, wordConditions);
            return;
        }
        if (!tagsUtil.WORD_CHAR_PATTERN.test(word)) return;
        var pattern = word;
        if (pattern.startsWith('"') && pattern.endsWith('"') && pattern.length >= 2) {
            pattern = pattern.slice(1, -1);
        } else {
            pattern = pattern.replace(/^"+|"+$/g, '');
        }
        wordConditions.push({
            $or: [
                { content: { $regex: escapeRegExp(pattern), $options: 'i' } },
                { tags: pattern.toLowerCase() }
            ]
        });
    });

    if (!wordConditions.length) return null;
    return wordConditions.length === 1 ? wordConditions[0] : { $and: wordConditions };
}

function buildQuery(options) {
    options = options || {};
    var conditions = options.deleted ? [{ deletedAt: { $exists: true } }] : [];
    if (!options.deleted) conditions.push({ archived: !!options.archived });
    var searchCondition = buildSearchFilter(options.filter, options.mode);
    if (searchCondition) conditions.push(searchCondition);
    if (options.sticky) conditions.push({ sticky: true });
    return conditions.length === 1 ? conditions[0] : { $and: conditions };
}

module.exports = {
    buildQuery: buildQuery,
    buildSearchFilter: buildSearchFilter,
    escapeRegExp: escapeRegExp
};
