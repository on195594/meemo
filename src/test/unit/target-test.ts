import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { testDatabaseUrl, testTarget } from '../target.ts';

describe('Disposable MongoDB targets', () => {
    const id = 'd'.repeat(32);

    it('rejects missing or misleading test names without connecting', () => {
        for (const url of ['mongodb://test/meemo', 'mongodb://db/meemo?appName=test',
            'mongodb://db/', 'mongodb://db/contest', 'mongodb://db/meemo_test%2Dprod']) {
            assert.throws(() => testTarget(url, id), /Refusing/);
        }
    });

    it('requires the runner id and a matching driver-selected database', () => {
        const url = testTarget('mongodb://test/meemo_test_ci?appName=unit', id);
        assert.equal(new MongoClient(url).db().databaseName, 'meemo_test_ci_' + id);
        assert.equal(testDatabaseUrl(url, id), url);
        assert.throws(() => testDatabaseUrl('', ''), /Refusing/);
        assert.throws(() => testDatabaseUrl(url, 'a'.repeat(32)), /Refusing/);
        assert.throws(() => testDatabaseUrl('mongodb://db/production?appName=test', id), /Refusing/);
    });
});
