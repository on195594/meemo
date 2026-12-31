import { extractTagsFromText, SEARCH_TOKEN_RE, TAG_PREFIX_RE, WORD_CHAR_PATTERN } from '../../shared/tags.ts';

export type SearchMode = 'regex' | 'text';
export type SearchTerms =
    | { mode: 'regex'; tags: string[]; words: string[] }
    | { mode: 'text'; tags: string[]; text: string };
export type ListQuery = {
    scope: 'active' | 'archived' | 'trash' | 'public';
    sticky?: boolean;
    search?: SearchTerms;
};

function parseTokens(filter: string) {
    const tokens = filter.match(SEARCH_TOKEN_RE) || [];
    return tokens.map(token => {
        const word = token.trim();
        return word.startsWith('[[') && word.endsWith(']]') ? word.slice(2, -2).split('|')[0].trim() : word;
    });
}

export function parseSearch(filter?: string | null, mode: SearchMode = 'regex'): SearchTerms {
    const tags = new Set<string>();
    const words: string[] = [];
    for (const word of parseTokens(filter || '')) {
        if (!WORD_CHAR_PATTERN.test(word)) continue;
        if (TAG_PREFIX_RE.test(word)) {
            const extracted = extractTagsFromText(word);
            // Invalid tags containing word characters (#-foo) must not broaden the search.
            if (!extracted.length) tags.add(word.replace(TAG_PREFIX_RE, '').toLowerCase());
            for (const tag of extracted) tags.add(tag);
        } else if (mode === 'text') {
            words.push(word);
        } else {
            words.push(word.startsWith('"') && word.endsWith('"') ? word.slice(1, -1) : word.replace(/^"+|"+$/g, ''));
        }
    }
    if (mode === 'regex') return { mode, tags: [...tags], words };
    // Keep quoted phrases and negation intact unless a quote was left open.
    let text = words.join(' ');
    if ((text.match(/"/g) || []).length % 2 !== 0) text = text.replace(/"/g, ' ').replace(/\s+/g, ' ').trim();
    return { mode, tags: [...tags], text };
}

export function buildQuery(options: {
    filter?: string;
    mode?: SearchMode;
    archived?: boolean;
    deleted?: boolean;
    sticky?: boolean;
}): ListQuery {
    return {
        scope: options.deleted ? 'trash' : options.archived ? 'archived' : 'active',
        sticky: options.sticky,
        search: parseSearch(options.filter, options.mode)
    };
}
