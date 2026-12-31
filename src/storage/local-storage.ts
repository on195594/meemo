import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import isSafePathSegment from '../path-segment.ts';

async function removeFile(file: string) {
    await fs.rm(file, { force: true });
}

async function copyExclusive(source: string, target: string) {
    // A failed exclusive open means we do not own the target and must not remove it.
    const output = await fs.open(target, 'wx', 0o600);
    try {
        await pipeline(createReadStream(source), output.createWriteStream());
    } catch (error) {
        await removeFile(target).catch(cleanupError => {
            console.error('Removing incomplete attachment failed:', cleanupError);
        });
        throw error;
    }
}

async function removeDirectory(directory: string) {
    await fs.rm(directory, { recursive: true, force: true });
}

async function listAttachments(root: string) {
    let rootStat;
    try {
        rootStat = await fs.lstat(root);
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Unsafe attachment root: ' + root);

    const result = [];
    const userEntries = await fs.readdir(root, { withFileTypes: true });
    userEntries.sort((left, right) => left.name.localeCompare(right.name));
    for (const userEntry of userEntries) {
        if (!isSafePathSegment(userEntry.name) || !userEntry.isDirectory() || userEntry.isSymbolicLink()) {
            throw new Error('Unsafe attachment path: ' + userEntry.name);
        }
        const userRoot = path.join(root, userEntry.name);
        const fileEntries = await fs.readdir(userRoot, { withFileTypes: true });
        fileEntries.sort((left, right) => left.name.localeCompare(right.name));
        for (const fileEntry of fileEntries) {
            if (!isSafePathSegment(fileEntry.name) || !fileEntry.isFile() || fileEntry.isSymbolicLink()) {
                throw new Error('Unsafe attachment path: ' + userEntry.name + '/' + fileEntry.name);
            }
            const filePath = path.join(userRoot, fileEntry.name);
            const stat = await fs.lstat(filePath);
            if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe attachment path: ' + userEntry.name + '/' + fileEntry.name);
            result.push({ root: userEntry.name, identifier: fileEntry.name, path: filePath, mtimeMs: stat.mtimeMs });
        }
    }
    return result;
}

export function createStorage(attachmentDir: string) {
    const root = path.resolve(attachmentDir);

    function userDirectory(userId: string) {
        return path.join(root, userId);
    }

    async function ensureUserDirectory(userId: string) {
        const directory = userDirectory(userId);
        await fs.mkdir(directory, { recursive: true });
        return directory;
    }

    async function saveAttachmentFromPath(userId: string, storageKey: string, sourcePath: string) {
        const target = path.join(await ensureUserDirectory(userId), storageKey);
        try {
            await fs.rename(sourcePath, target);
        } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'EXDEV')) throw error;
            await copyExclusive(sourcePath, target);
        }
    }

    async function copyAttachment(userId: string, sourcePath: string, storageKey: string) {
        const target = path.join(await ensureUserDirectory(userId), storageKey);
        await copyExclusive(sourcePath, target);
        return { path: target };
    }

    async function checkAccess() {
        await fs.mkdir(root, { recursive: true });
        await fs.access(root, fs.constants.R_OK | fs.constants.W_OK);
    }

    return {
        userDirectory, ensureUserDirectory, saveAttachmentFromPath, copyAttachment, removeFile, removeDirectory,
        checkAccess, listAttachments: () => listAttachments(root)
    };
}

export type Storage = ReturnType<typeof createStorage>;
