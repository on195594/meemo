import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

if (import.meta.main) {
    const root = path.resolve(import.meta.dirname, '..');
    const web = path.join(root, 'web');
    const output = path.join(root, 'public');
    if (!fs.existsSync(path.join(web, 'node_modules'))) {
        execSync('npm ci', { cwd: web, stdio: 'inherit' });
    }
    execSync('npm run build', { cwd: web, stdio: 'inherit' });
    fs.rmSync(output, { recursive: true, force: true });
    fs.cpSync(path.join(web, 'dist'), output, { recursive: true });
}
