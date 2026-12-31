import { MongoClient } from 'mongodb';
import { ConnectionString } from 'mongodb-connection-string-url';

const namespace = /^meemo_test(?:_[a-z0-9]{1,12})?$/;
const runId = /^[a-f0-9]{32}$/;

// Never authorize cleanup from a host, query string, or application configuration.
export function testDatabaseUrl(url = process.env.MEEMO_TEST_TARGET, id = process.env.MEEMO_TEST_RUN_ID) {
    if (url && id && runId.test(id)) {
        const name = new MongoClient(url).db().databaseName;
        const suffix = '_' + id;
        if (name.endsWith(suffix) && namespace.test(name.slice(0, -suffix.length))) return url;
    }
    throw new Error('Refusing unverified test database; run npm test');
}

// Treat an explicit test database as a namespace, never as a cleanup target.
export function testTarget(url: string, id: string) {
    const prefix = new MongoClient(url).db().databaseName;
    if (!namespace.test(prefix)) throw new Error('Refusing unsafe test database; use /meemo_test or /meemo_test_<name>');
    const target = new ConnectionString(url);
    target.pathname = '/' + prefix + '_' + id;
    return testDatabaseUrl(target.toString(), id);
}

if (import.meta.main) {
    const { MEEMO_TEST_MONGODB_URL: url, MEEMO_TEST_RUN_ID: id } = process.env;
    if (!url || !id) throw new Error('Missing database namespace or run ID');
    const target = testTarget(url, id);
    // Wait for the verified endpoint before starting Mocha's per-test timeout.
    const client = new MongoClient(target);
    try {
        await client.db().command({ ping: 1 }, { timeoutMS: 30_000 });
    } finally {
        await client.close();
    }
    process.stdout.write(target);
}
