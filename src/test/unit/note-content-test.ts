import expect from 'expect.js';
import { deriveContentFields, facelift, TYPE_IMAGE, TYPE_UNKNOWN } from '../../note-content.ts';

function extractURLs(content: string) {
    return deriveContentFields({ content, attachments: [] }).externalContent.map(function (item) { return item.url; });
}

function extractTags(content: string) {
    return deriveContentFields({ content, attachments: [] }).tags;
}

describe('Things', function () {
    describe('link extraction',  function () {
        it('succeeds with multiple urls on multiple lines', function () {
            const test = 'Some content with a url https://example.com/ and https://example.com/timestwo with \n even more https://example.com/cheerio.html bar';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(3);
            expect(urls[0]).to.equal('https://example.com/');
            expect(urls[1]).to.equal('https://example.com/timestwo');
            expect(urls[2]).to.equal('https://example.com/cheerio.html');
        });

        it('filters out duplicate links', function () {
            const test = 'Some content with a url https://example.com/cheerio.html and https://example.com/timestwo with \n even more https://example.com/cheerio.html bar';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(2);
            expect(urls[0]).to.equal('https://example.com/cheerio.html');
            expect(urls[1]).to.equal('https://example.com/timestwo');
        });

        it('succeeds with multiple urls and #', function () {
            const test = 'Some content with a url https://example.com/#/ and https://example.com/time#stwo with even more https://example.com/cheerio.html#11 https://example.com/cheerio.html#11/give_me_more bar';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(4);
            expect(urls[0]).to.equal('https://example.com/#/');
            expect(urls[1]).to.equal('https://example.com/time#stwo');
            expect(urls[2]).to.equal('https://example.com/cheerio.html#11');
            expect(urls[3]).to.equal('https://example.com/cheerio.html#11/give_me_more');
        });

        it('does not extract urls from inline code blocks', function () {
            const test = 'Some code `content with a url https://example.com/` end';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(0);
        });

        it('does not extract urls from code blocks', function () {
            const test = 'Some code \n ```content with a url https://example.com/``` \n end';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(0);
        });

        it('does not extract markdown links', function () {
            const test = 'Test https://example.com/#/ spacer [Emphasis](#Emphasis) foobar [some link](https://example.com/#/)';

            const urls = extractURLs(test);
            expect(urls.length).to.equal(1);
        });
    });

    describe('tag extraction', function () {
        it('recognizes a file reference only while its attachment is present', function () {
            const content = 'see [plan#123.txt] #real';
            const attachments = [{ fileName: 'plan#123.txt', identifier: 'id-1' }];
            expect(deriveContentFields({ content, attachments }).tags).to.eql(['real']);
            expect(deriveContentFields({ content, attachments: [] }).tags).to.eql(['123', 'real']);
        });

        it('succeeds with an umlaut tag', function () {
            const test = 'Kochen in der #küche!';

            const tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('küche');
        });

        it('succeeds with Chinese tags', function () {
            const test = '这是工作笔记 #工作 #学习_重点 #深度学习 结束';

            const tags = extractTags(test);
            expect(tags.length).to.equal(3);
            expect(tags[0]).to.equal('工作');
            expect(tags[1]).to.equal('学习_重点');
            expect(tags[2]).to.equal('深度学习');
        });

        it('extracts full-width hash, hyphenated, slash, and punctuated Chinese tags while ignoring code blocks', function () {
            expect(extractTags('全角 ＃工作 ＃工作-计划 ＃项目/2026，测试')).to.eql(['工作', '工作-计划', '项目/2026']);
            expect(extractTags('测试 #工作，还有 #学习。(#项目) #工作-计划 #工作/周报 #工作- 结束')).to.eql([
                '工作', '学习', '项目', '工作-计划', '工作/周报', '工作'
            ]);
            expect(extractTags('Some code `#工作 ＃测试 #a-b` end')).to.eql([]);
            expect(extractTags('```\n＃工作 #工作-计划\n```')).to.eql([]);
        });

        it('succeeds with a tag starting with numbers', function () {
            const test = 'Hello #1337tag there!';

            const tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('1337tag');
        });

        it('succeeds with multiple tags on multiple lines', function () {
            const test = 'Hello #tag there! more #foobar #house tags \n #other tags in #second line';

            const tags = extractTags(test);
            expect(tags.length).to.equal(5);
            expect(tags[0]).to.equal('tag');
            expect(tags[1]).to.equal('foobar');
            expect(tags[2]).to.equal('house');
            expect(tags[3]).to.equal('other');
            expect(tags[4]).to.equal('second');
        });

        it('ignores # in urls', function () {
            const test = 'Hello #tag there! more https://example.com/#11/52.5194/13.3456 tags';

            const tags = extractTags(test);
            expect(tags.length).to.equal(1);
            expect(tags[0]).to.equal('tag');
        });

        it('ignores # fragments inside urls including multiple hashes and Chinese fragments', function () {
            const test = 'Hello #tag there! more https://example.com/#11/52.5194/13.3456 tags foo https://example.com/#11/52.5194/13.3456#bar https://example.com/#工作-计划';

            const tags = extractTags(test);
            expect(tags).to.eql(['tag']);
        });

        it('handles all Codex Markdown context counterexamples without corrupting tags or structure', function () {
            expect(extractTags('＃ 标题\n    #工作')).to.eql(['工作']);
            expect(extractTags('＃work\n\n    ＃work')).to.eql(['work']);
            expect(extractTags('#work https://example.com/x#work?y=1')).to.eql(['work']);
            expect(extractTags('https://example.com/#工作-计划')).to.eql([]);
            expect(extractTags('#work [doc](url(foo)#work)')).to.eql(['work']);
            expect(extractTags('<a href="#工作">查看</a> #工作')).to.eql(['工作']);
            expect(extractTags('[[笔记 ＃工作]]')).to.eql([]);
            expect(extractTags('# Heading #t1\r\n\r\n> Quote #t2\r\n\r\n    #code\r\n\r\n#t3')).to.eql(['t1', 't2', 't3']);
            expect(deriveContentFields({ content: '[plan#123.txt]', attachments: [
                { fileName: 'plan#123.txt', identifier: 'id-1', type: TYPE_UNKNOWN }
            ] }).tags).to.eql([]);
            expect(extractTags('#1' + '/1'.repeat(35000))).to.eql([]);
        });

        it('succeeds for tags starting with other tags', function () {
            const test = '#nad #and #we #do #this#more #often #so #we #can #produce#a#hell #of #a #lot #schlagworte';

            const tags = extractTags(test);
            expect(tags.length).to.equal(17);
            expect(tags).to.eql(['nad', 'and', 'we', 'do', 'this', 'more', 'often', 'so', 'we', 'can', 'produce', 'a', 'hell', 'of', 'a', 'lot', 'schlagworte' ]);
        });

        it('does not extract tags from inline code blocks', function () {
            const test = 'Some code `content with a #toggly tag` end';

            const tags = extractTags(test);
            expect(tags.length).to.equal(0);
        });

        it('does not extract tags from code blocks', function () {
            const test = 'Some code \n ```content with a #taggly tag``` \n end';

            const tags = extractTags(test);
            expect(tags.length).to.equal(0);
        });

        it('persists extracted links as unknown external content without enrichment', function () {
            expect(deriveContentFields({ content: 'See https://example.com/a.png and #Work', attachments: [] })).to.eql({
                tags: ['work'],
                externalContent: [{ url: 'https://example.com/a.png', type: TYPE_UNKNOWN }]
            });
        });
    });

    describe('richContent',  function () {
        const USER_ID = 'testUserId';

        it('shortens long URLs', async function () {
            const longUrl = 'https://example.com/nebulade/status/761263459120115716/761263459120115716/761263459120115716/?bar=bazhashsometihg=foo#more=so';
            const content = 'Hello this is a too long url ' + longUrl + ' yeah';
            const thing = {
                tags: extractTags(content),
                externalContent: [{ type: TYPE_UNKNOWN, url: longUrl }],
                attachments: [],
                content: content,
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.equal('Hello this is a too long url [example.com/nebulade/status/761263459120...](' + longUrl + ') yeah');
        });

        it('renders persisted image external content inline', function () {
            const url = 'https://example.com/a.png';
            const result = facelift(USER_ID, {
                tags: [],
                externalContent: [{ type: TYPE_IMAGE, url: url }],
                attachments: [],
                content: 'pic ' + url
            });
            expect(result).to.equal('pic ![' + url + '](' + url + ')');
        });

        it('succeeds for tags starting at the beginning', async function () {
            const content = '#nad #and #we #do #this #more #often #So #we #can #produce #a #hell #of #a #lot #schlagworte';
            const thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.equal('[#nad](#search?#nad) [#and](#search?#and) [#we](#search?#we) [#do](#search?#do) [#this](#search?#this) [#more](#search?#more) [#often](#search?#often) [#so](#search?#so) [#we](#search?#we) [#can](#search?#can) [#produce](#search?#produce) [#a](#search?#a) [#hell](#search?#hell) [#of](#search?#of) [#a](#search?#a) [#lot](#search?#lot) [#schlagworte](#search?#schlagworte)');
        });

        it('succeeds for tags starting with other tags', async function () {
            const content = '#nad #more#often#so #we';
            const thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.equal('[#nad](#search?#nad) [#more](#search?#more)[#often](#search?#often)[#so](#search?#so) [#we](#search?#we)');
        });

        it('deduplicates repeated and adjacent identical tags cleanly', async function () {
            const content = '#a#a #work #Work';
            const thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content,
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.equal('[#a](#search?#a)[#a](#search?#a) [#work](#search?#work) [#work](#search?#work)');
        });

        it('succeeds for attachments with special regex characters in fileName', async function () {
            const fileName = 'file [1] (test) + foo*.png';
            const thing = {
                _id: '507f1f77bcf86cd799439011',
                tags: [],
                externalContent: [],
                attachments: [{
                    fileName: fileName,
                    identifier: 'ident-123.png',
                    type: TYPE_IMAGE
                }],
                content: 'Here is an image: [' + fileName + ']'
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.contain('![/api/files/' + USER_ID + '/' + thing._id + '/ident-123.png](/api/files/' + USER_ID + '/' + thing._id + '/ident-123.png)');
        });

        it('preserves WikiLink spans without rewriting attachment names or tags inside brackets', async function () {
            const fileName = 'diagram.png';
            const thing = {
                _id: '507f1f77bcf86cd799439011',
                tags: ['work'],
                externalContent: [],
                attachments: [{
                    fileName: fileName,
                    identifier: 'ident-diagram.png',
                    type: TYPE_IMAGE
                }],
                content: 'See [[diagram.png]] and [[Note #work]] alongside [' + fileName + '] and #work'
            };
            const result = await facelift(USER_ID, thing);
            expect(result).to.contain('[[diagram.png]]');
            expect(result).to.contain('[[Note #work]]');
            expect(result).to.contain('![/api/files/' + USER_ID + '/' + thing._id + '/ident-diagram.png]');
            expect(result).to.contain('[#work](#search?#work)');
        });

        it('renders Chinese tags followed by punctuation, full-width hash, hyphen, and slash without corrupting overlapping tags or protected spans', function () {
            const content = '测试 #工作，还有 #学习。＃全角 #工作-计划 #工作/周报 #work #search #工作计划 `#工作` [link](#工作)';
            const thing = {
                tags: extractTags(content),
                externalContent: [],
                attachments: [],
                content: content
            };
            const result = facelift(USER_ID, thing);
            expect(result).to.equal(
                '测试 [#工作](#search?#工作)，还有 [#学习](#search?#学习)。[#全角](#search?#全角) [#工作-计划](#search?#工作-计划) [#工作/周报](#search?#工作/周报) [#work](#search?#work) [#search](#search?#search) [#工作计划](#search?#工作计划) `#工作` [link](#工作)'
            );
        });

        it('preserves URLs, attachments, HTML attrs, indented code, nested parens, WikiLinks, and placeholder text in facelift', function () {
            const noteWithUrl = '＃ 标题\n    #工作\n\n    ＃工作\n#work https://example.com/x#work?y=1\nhttps://example.com/#工作-计划\n#work [doc](url(foo)#work)\n<a href="#工作">查看</a>\n[[笔记 ＃工作]]\n#foo @@PROTECTED_SPAN_0@@ `text`';
            const derived = deriveContentFields({ content: noteWithUrl, attachments: [] });
            const rendered = facelift(USER_ID, {
                _id: 'note-ctx',
                content: noteWithUrl,
                tags: derived.tags,
                externalContent: derived.externalContent,
                attachments: []
            });
            expect(rendered).to.contain('＃ 标题\n    [#工作](#search?#工作)');
            expect(rendered).to.contain('\n    ＃工作\n');
            expect(rendered).to.contain('(https://example.com/x#work?y=1)');
            expect(rendered).to.contain('https://example.com/#%E5%B7%A5%E4%BD%9C-%E8%AE%A1%E5%88%92');
            expect(rendered).to.contain('[doc](url(foo)#work)');
            expect(rendered).to.contain('<a href="#工作">查看</a>');
            expect(rendered).to.contain('[[笔记 ＃工作]]');
            expect(rendered).to.contain('[#foo](#search?#foo) @@PROTECTED_SPAN_0@@ `text`');

            const attContent = '[plan#123.txt]';
            const attRendered = facelift(USER_ID, {
                _id: 'note-att',
                content: attContent,
                tags: deriveContentFields({ content: attContent, attachments: [
                    { fileName: 'plan#123.txt', identifier: 'id-1', type: TYPE_UNKNOWN }
                ] }).tags,
                externalContent: [],
                attachments: [{ fileName: 'plan#123.txt', identifier: 'id-1', type: TYPE_UNKNOWN }]
            });
            expect(attRendered).to.equal('[id-1](/api/files/' + USER_ID + '/note-att/id-1)');
        });

        it('handles overlong tags and adversarial unclosed brackets in linear time without throwing', function () {
            const overlong = '#1' + '/1'.repeat(35000);
            const overlongDerived = deriveContentFields({ content: overlong, attachments: [] });
            expect(overlongDerived.tags).to.eql([]);
            expect(facelift(USER_ID, {
                _id: 'note-long',
                content: overlong,
                tags: overlongDerived.tags,
                externalContent: [],
                attachments: []
            })).to.equal(overlong);

            const adversarial = '#work ' + '[x'.repeat(24000);
            const start = Date.now();
            const advRendered = facelift(USER_ID, {
                _id: 'note-adv',
                content: adversarial,
                tags: ['work'],
                externalContent: [],
                attachments: []
            });
            expect(Date.now() - start).to.be.below(200);
            expect(advRendered).to.contain('[#work](#search?#work) [x');
        });
    });

    describe('facelift', function () {
        it('ignores null or URL-less externalContent entries', function () {
            const rendered = facelift('user-1', {
                _id: 'note-1',
                content: 'hello https://example.com/',
                externalContent: [null, {}, { type: 'link' }, { type: 'link', url: '' }]
            });
            expect(rendered).to.equal('hello https://example.com/');
        });
    });

    describe('deriveContentFields', function () {
        it('extracts tags and links across large multi-paragraph notes linearly', function () {
            const paragraphs = Array.from({ length: 2000 }, function (_, i) {
                return 'Paragraph ' + i + ' content';
            });
            paragraphs.push('Tail with #alpha https://example.com/a and #beta https://example.com/b');
            const derived = deriveContentFields({ content: paragraphs.join('\n\n'), attachments: [] });
            expect(derived.tags).to.eql(['alpha', 'beta']);
            expect(derived.externalContent).to.eql([
                { url: 'https://example.com/a', type: 'unknown' },
                { url: 'https://example.com/b', type: 'unknown' }
            ]);
        });
    });
});
