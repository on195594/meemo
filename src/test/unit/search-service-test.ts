import assert from 'node:assert/strict';
import { buildQuery, parseSearch } from '../../services/search-service.ts';

describe('search-service query building', function () {
    it('builds text search terms for plain terms, tags, and mixed queries', function () {
        assert.deepEqual(parseSearch('benchmark project', 'text'), { mode: 'text', tags: [], text: 'benchmark project' });
        assert.deepEqual(parseSearch('#dev', 'text'), { mode: 'text', tags: ['dev'], text: '' });
        assert.deepEqual(parseSearch('#dev benchmark project', 'text'), { mode: 'text', tags: ['dev'], text: 'benchmark project' });
        assert.deepEqual(parseSearch('[[Architecture|Arch]]', 'text'), { mode: 'text', tags: [], text: 'Architecture' });
        for (const filter of ['', '   ', null]) {
            assert.deepEqual(parseSearch(filter, 'text'), { mode: 'text', tags: [], text: '' });
        }
    });

    it('preserves regex mode behavior by default', function () {
        const regex = { mode: 'regex', tags: [], words: ['benchmark'] };
        assert.deepEqual(parseSearch('benchmark'), regex);
        assert.deepEqual(parseSearch('benchmark', 'regex'), regex);
        const query = buildQuery({ filter: 'benchmark' });
        assert.equal(query.scope, 'active');
        assert.deepEqual(query.search, regex);
        const text = buildQuery({ filter: 'benchmark', mode: 'text' });
        assert.equal(text.scope, 'active');
        assert.deepEqual(text.search, { mode: 'text', tags: [], text: 'benchmark' });
    });

    it('handles punctuation-only and invalid negation tokens gracefully', function () {
        for (const filter of ['#', '###', '!!!', '-', '--', '＃', '#，']) {
            assert.deepEqual(parseSearch(filter, 'text'), { mode: 'text', tags: [], text: '' });
            assert.deepEqual(parseSearch(filter), { mode: 'regex', tags: [], words: [] });
        }
        assert.deepEqual(parseSearch('hello !!!', 'text'), { mode: 'text', tags: [], text: 'hello' });
        assert.deepEqual(parseSearch('-negation hello', 'text'), { mode: 'text', tags: [], text: '-negation hello' });
        assert.deepEqual(parseSearch('"hello world', 'text'), { mode: 'text', tags: [], text: 'hello world' });
        assert.deepEqual(parseSearch('"hello world"', 'text'), { mode: 'text', tags: [], text: '"hello world"' });
    });

    it('supports full-width hash prefix, extended Latin, compound tags, and punctuation normalization in both modes', function () {
        const cases: [string, string[]][] = [
            ['＃工作', ['工作']], ['＃é', ['é']], ['＃Ü-Ö', ['ü-ö']], ['#工作-计划', ['工作-计划']],
            ['#工作/周报', ['工作/周报']], ['＃工作。', ['工作']], ['＃工作-', ['工作']],
            ['[[＃工作|计划]]', ['工作']], ['#工作#学习', ['工作', '学习']]
        ];
        for (const [filter, tags] of cases) {
            assert.deepEqual(parseSearch(filter), { mode: 'regex', tags, words: [] });
            assert.deepEqual(parseSearch(filter, 'text'), { mode: 'text', tags, text: '' });
        }
    });

    it('keeps invalid tag tokens with word characters as non-matching filters instead of dropping them', function () {
        const encoded = '%E7%86%B5%E5%A2%9E';
        for (const tag of [encoded, '-foo', 'a'.repeat(201)]) {
            const tags = [tag.toLowerCase()];
            assert.deepEqual(parseSearch('#' + tag), { mode: 'regex', tags, words: [] });
            assert.deepEqual(parseSearch('#' + tag, 'text'), { mode: 'text', tags, text: '' });
            assert.deepEqual(parseSearch('#' + tag + ' work'), { mode: 'regex', tags, words: ['work'] });
            assert.deepEqual(parseSearch('#' + tag + ' work', 'text'), { mode: 'text', tags, text: 'work' });
        }
    });

    it('splits regex search by multi-delimiters, wikilinks, and preserves literal metacharacters', function () {
        assert.deepEqual(buildQuery({ filter: 'Roadmap #Work', archived: false, sticky: true }), {
            scope: 'active', sticky: true, search: { mode: 'regex', words: ['Roadmap'], tags: ['work'] }
        });
        assert.deepEqual(buildQuery({ filter: '  ', archived: true, sticky: false }), {
            scope: 'archived', sticky: false, search: { mode: 'regex', words: [], tags: [] }
        });
        assert.deepEqual(parseSearch('文档，架构；#Dev、计划'), { mode: 'regex', words: ['文档', '架构', '计划'], tags: ['dev'] });
        assert.deepEqual(parseSearch('[[Hello World]] #dev, [[Target Note|Custom Label]]'), {
            mode: 'regex', words: ['Hello World', 'Target Note'], tags: ['dev']
        });
        assert.deepEqual(parseSearch('c++ (v2.0) [test]?'), { mode: 'regex', words: ['c++', '(v2.0)', '[test]?'], tags: [] });
    });
});
