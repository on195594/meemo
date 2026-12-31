import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

describe('Native ESM entry points', () => {
    it('imports the application and GC without starting a listener or collecting attachments', async () => {
        const { stdout } = await promisify(execFile)(process.execPath, [
            '--input-type=module', '--eval', "import './app.ts'; import './scripts/gc-attachments.ts';"
        ], {
            // Fail immediately before I/O if either command runs during import.
            env: { NODE_ENV: 'production', MONGODB_URL: 'not-a-connection-string' },
            timeout: 5000
        });
        assert.equal(stdout, '');
    });
});
