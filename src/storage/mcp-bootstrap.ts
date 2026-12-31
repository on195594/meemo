import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export default function createCaptureStore(until: number) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'meemo-mcp-bootstrap-'));
    const filename = path.join(directory, 'callbacks.json');
    const entries: { receivedAt: string; redirectUris: string[] }[] = [];
    let saving = Promise.resolve();
    const cleanup = setTimeout(function () {
        saving = saving.catch(function () {}).then(function () {
            return fs.promises.rm(directory, { recursive: true, force: true });
        }).catch(function () {});
    }, Math.max(0, until - Date.now()));
    cleanup.unref();

    return async function capture(redirectUris: string[]) {
        if (Date.now() >= until) throw new Error('Bootstrap expired');
        entries.push({ receivedAt: new Date().toISOString(), redirectUris });
        if (entries.length > 10) entries.shift();
        saving = saving.catch(function () {}).then(async function () {
            if (Date.now() >= until) return;
            const file = await fs.promises.open(filename,
                fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
            try {
                await file.writeFile(JSON.stringify({ expiresAt: new Date(until).toISOString(), entries }));
            } finally { await file.close(); }
        });
        await saving;
    };
}
