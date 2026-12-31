import { createReadStream } from 'node:fs';
import files from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import tar from 'tar-fs';
import { z } from 'zod';
import { NOTE_COLORS } from '../../shared/note-colors.ts';
import type { Things } from '../database/things.ts';
import { normalizeNoteColor } from '../note-colors.ts';
import { deriveContentFields, TYPE_IMAGE, TYPE_UNKNOWN } from '../note-content.ts';
import isSafePathSegment from '../path-segment.ts';
import type { Storage } from '../storage/local-storage.ts';

const MAX_ARCHIVE_ENTRIES = 1000;
const MAX_ARCHIVE_ENTRY_SIZE = 25 * 1024 * 1024;
const MAX_ARCHIVE_TOTAL_SIZE = 100 * 1024 * 1024;
const IMPORT_BATCH_SIZE = 500;

export class ArchiveError extends Error {}

const invalidIdentifier = 'has invalid attachment identifier';
const archivedAttachment = z.looseObject({
    identifier: z.custom<string>(isSafePathSegment, invalidIdentifier),
    fileName: z.string().nullish().transform(value => value ?? undefined),
    type: z.string().nullish().transform(value => value ?? undefined)
}, invalidIdentifier);
const archivedThing = z.object({
    content: z.string('must have a string content'),
    createdAt: z.union([z.number(), z.string()], 'has invalid createdAt').optional(),
    modifiedAt: z.union([z.number(), z.string()], 'has invalid modifiedAt').optional(),
    revision: z.int('has invalid revision').positive('has invalid revision').optional(),
    color: z.enum(NOTE_COLORS, 'has invalid color').optional(),
    attachments: z.array(archivedAttachment, 'attachments must be an array').default([]),
    externalContent: z.unknown().optional()
}, 'must be an object');

type ArchivedThing = z.infer<typeof archivedThing>;

function parseThingsData(data: unknown) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'Archive data must be an object';
    if (!('things' in data) || !Array.isArray(data.things)) return 'Archive data must have a "things" array';
    const rows: ArchivedThing[] = [];
    for (const row of data.things) {
        const result = archivedThing.safeParse(row);
        if (!result.success) return `Thing at index ${rows.length} ${result.error.issues[0].message}`;
        rows.push(result.data);
    }
    return rows;
}

async function readArchiveData(directory: string) {
    let rawContent;
    try {
        rawContent = await files.readFile(path.join(directory, 'things.json'), 'utf8');
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new ArchiveError('Archive missing things.json');
        throw error;
    }
    let data: unknown;
    try {
        data = JSON.parse(rawContent);
    } catch (error) {
        if (error instanceof SyntaxError) throw new ArchiveError('things.json is not valid JSON: ' + error.message);
        throw error;
    }
    const rows = parseThingsData(data);
    if (typeof rows === 'string') throw new ArchiveError('Schema validation failed: ' + rows);
    return rows;
}

async function buildAttachmentManifest(tempExtractDir: string, rows: ArchivedThing[]) {
    const rootEntries = await files.readdir(tempExtractDir, { withFileTypes: true });
    rootEntries.sort((left, right) => left.name.localeCompare(right.name));
    let attachmentDirectory;
    for (const rootEntry of rootEntries) {
        if (rootEntry.name === 'things.json' && rootEntry.isFile()) continue;
        if (rootEntry.name === 'attachments' && rootEntry.isDirectory()) {
            attachmentDirectory = path.join(tempExtractDir, rootEntry.name);
            continue;
        }
        throw new ArchiveError('Archive contains unsupported root entry: ' + rootEntry.name);
    }

    const manifest = new Map<string, string>();
    if (attachmentDirectory) {
        const entries = await files.readdir(attachmentDirectory, { withFileTypes: true });
        entries.sort((left, right) => left.name.localeCompare(right.name));
        for (const entry of entries) {
            if (!entry.isFile() || !isSafePathSegment(entry.name)) {
                throw new ArchiveError('Archive contains nested or unsupported attachment entry: ' + entry.name);
            }
            manifest.set(entry.name, path.join(attachmentDirectory, entry.name));
        }
    }

    const referenced = new Set<string>();
    for (const row of rows) {
        for (const { identifier } of row.attachments) {
            if (!manifest.has(identifier)) throw new ArchiveError('Archive missing referenced attachment: ' + identifier);
            referenced.add(identifier);
        }
    }
    for (const identifier of manifest.keys()) {
        if (!referenced.has(identifier)) throw new ArchiveError('Archive contains unreferenced attachment: ' + identifier);
    }
    return manifest;
}

export async function createExport(things: Things, storage: Storage, userId: string) {
    const primaryDir = await storage.ensureUserDirectory(userId);
    const rows = await things.getExportRows(userId);
    const result = {
        things: rows.map(thing => ({
            createdAt: thing.createdAt,
            modifiedAt: thing.modifiedAt,
            revision: thing.revision,
            content: thing.content,
            externalContent: Array.isArray(thing.externalContent) ? thing.externalContent : [],
            attachments: Array.isArray(thing.attachments) ? thing.attachments : [],
            color: normalizeNoteColor(thing.color)
        }))
    };
    const identifiers = new Set<string>();
    for (const row of result.things) {
        for (const attachment of row.attachments) {
            const identifier = attachment?.identifier;
            if (!isSafePathSegment(identifier)) throw new Error('Cannot export invalid attachment identifier: ' + identifier);
            identifiers.add(identifier);
        }
    }
    const entries = [...identifiers];
    for (let start = 0; start < entries.length; start += 16) {
        await Promise.all(entries.slice(start, start + 16).map(async identifier => {
            try {
                const stat = await files.lstat(path.join(primaryDir, identifier));
                if (!stat.isFile()) throw new Error('Cannot export unsupported attachment: ' + identifier);
            } catch (error) {
                if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error('Cannot export missing attachment: ' + identifier);
                throw error;
            }
        }));
    }
    return tar.pack(primaryDir, {
        entries, finalize: false,
        map(header) {
            header.name = 'attachments/' + header.name;
            return header;
        },
        finish(pack) {
            pack.entry({ name: 'things.json' }, JSON.stringify(result));
            pack.finalize();
        }
    });
}

function normalizeTimestamp(value: number | string | undefined, fallback: number) {
    const parsed = typeof value === 'string' ? Date.parse(value) : value;
    if (parsed === undefined) return fallback;
    const truncated = Math.trunc(parsed);
    return Number.isSafeInteger(truncated) ? truncated : fallback;
}

function prepareThing(row: ArchivedThing) {
    const { content, attachments, color } = row;
    const createdAt = normalizeTimestamp(row.createdAt, Date.now());
    const modifiedAt = normalizeTimestamp(row.modifiedAt, createdAt);
    const { tags, externalContent } = deriveContentFields({ content, attachments });
    // Restore classified links only when the exact URL still occurs in the note.
    if (Array.isArray(row.externalContent) && externalContent.length) {
        const types = new Map<string, string>();
        for (const link of row.externalContent) {
            if (typeof link?.url === 'string' && (link.type === TYPE_IMAGE || link.type === TYPE_UNKNOWN)) {
                types.set(link.url, link.type);
            }
        }
        for (const link of externalContent) link.type = types.get(link.url) ?? link.type;
    }
    return { content, attachments, tags, externalContent, createdAt, modifiedAt, color };
}

async function insertImportedData(things: Things, userId: string, rows: ArchivedThing[], ids: string[]) {
    for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
        const chunk = rows.slice(start, start + IMPORT_BATCH_SIZE).map(prepareThing);
        // Ordered inserts can fail after a committed prefix, so record IDs before each write.
        const inserted = await things.insertManyFull(userId, chunk, docs => {
            for (const doc of docs) ids.push(String(doc._id));
        });
        if (!Array.isArray(inserted) || inserted.length !== chunk.length) throw new Error('no result returned');
    }
}

type CleanupFailure = { operation: string; target: string; error: unknown };
type ImportResult = {
    total: number;
    imported: number;
    failed: number;
    cleanupWarnings?: { operation: string; target: string; message: string }[];
};

function message(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

function addCleanupFailures(error: unknown, failures: CleanupFailure[]) {
    if (!failures.length) return error;
    const primary = error instanceof Error ? error : new Error(String(error), { cause: error });
    const previous = 'cleanupErrors' in primary && Array.isArray(primary.cleanupErrors) ? primary.cleanupErrors : [];
    primary.message += '; rollback/cleanup incomplete: ' + failures.map(failure =>
        `${failure.operation} ${failure.target}: ${message(failure.error)}`
    ).join('; ');
    return Object.assign(primary, { cleanupErrors: previous.concat(failures) });
}

async function rollback(things: Things, storage: Storage, userId: string, ids: string[], copiedFiles: string[]) {
    const failures: CleanupFailure[] = [];
    for (let start = 0; start < ids.length; start += IMPORT_BATCH_SIZE) {
        const chunk = ids.slice(start, start + IMPORT_BATCH_SIZE);
        try {
            await things.purgeImported(userId, chunk);
        } catch (error) {
            failures.push({ operation: 'remove imported things', target: chunk.length + ' things', error });
        }
    }
    // Edited rows survive purgeImported. As in GC, recheck the storage key immediately before deletion.
    for (const file of copiedFiles) {
        const target = path.basename(file);
        try {
            if (await things.hasReference(target)) {
                failures.push({ operation: 'remove imported attachment', target, error: new Error('still referenced') });
                continue;
            }
        } catch (error) {
            failures.push({ operation: 'check references before further attachment cleanup', target, error });
            break;
        }
        try {
            await storage.removeFile(file);
        } catch (error) {
            failures.push({ operation: 'remove imported attachment', target, error });
        }
    }
    return failures;
}

async function withCleanup(
    operation: string, file: string, remove: (file: string) => Promise<void>, run: () => Promise<ImportResult>
) {
    let result: ImportResult | undefined;
    let primaryError: unknown;
    try {
        result = await run();
    } catch (error) {
        primaryError = error;
    }
    try {
        await remove(file);
    } catch (error) {
        const target = path.basename(file);
        if (!result) throw addCleanupFailures(primaryError, [{ operation, target, error }]);
        (result.cleanupWarnings ??= []).push({ operation, target, message: message(error) });
    }
    if (!result) throw primaryError;
    return result;
}

async function extractArchive(filePath: string, tempExtractDir: string) {
    let totalSize = 0;
    const seenEntries = new Set<string>();
    const extract = tar.extract(tempExtractDir, {
        ignore(name, header) {
            function reject(message: string) {
                extract.destroy(new ArchiveError(message));
                return true;
            }
            if (!header || (header.type !== 'file' && header.type !== 'directory')) {
                return reject('Dangerous or unsupported entry type in archive: ' + header?.type);
            }
            if (typeof header.name !== 'string' || header.name.includes('\0')) return reject('Invalid archive entry name');
            if ('linkname' in header && header.linkname) return reject('Archive entries with links are not allowed');
            if (path.isAbsolute(header.name) || header.name.startsWith('/') || header.name.startsWith('\\')) {
                return reject('Archive entry must not have an absolute path: ' + header.name);
            }
            if (header.name.split(/[/\\]/).includes('..')) return reject('Path traversal detected in archive entry: ' + header.name);
            const relative = path.relative(tempExtractDir, name);
            if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
                return reject('Archive entry path escapes extraction directory: ' + header.name);
            }
            const normalizedName = path.posix.normalize(header.name.replace(/\\/g, '/'));
            if (seenEntries.has(normalizedName)) {
                if (header.type === 'file' && normalizedName.startsWith('attachments/')) {
                    return reject('Archive contains duplicate mapped attachment identifier: ' + normalizedName.slice('attachments/'.length));
                }
                return reject('Archive contains duplicate entry: ' + header.name);
            }
            seenEntries.add(normalizedName);
            totalSize += header.size || 0;
            if (seenEntries.size > MAX_ARCHIVE_ENTRIES) return reject('Archive entry count limit exceeded (max: ' + MAX_ARCHIVE_ENTRIES + ')');
            if (header.size > MAX_ARCHIVE_ENTRY_SIZE) return reject('Archive entry size limit exceeded (max: 25MB)');
            if (totalSize > MAX_ARCHIVE_TOTAL_SIZE) return reject('Archive cumulative size limit exceeded (max: 100MB)');
            return false;
        }
    });
    await pipeline(createReadStream(filePath), extract);
}

export async function importArchive(things: Things, storage: Storage, userId: string, filePath: string) {
    const directory = await files.mkdtemp(path.join(os.tmpdir(), 'meemo-import-'));
    return withCleanup('remove temporary extraction directory', directory, storage.removeDirectory, async () => {
        await extractArchive(filePath, directory);
        const rows = await readArchiveData(directory);
        const manifest = await buildAttachmentManifest(directory, rows);
        const ids: string[] = [];
        const copiedFiles: string[] = [];
        try {
            await insertImportedData(things, userId, rows, ids);
            for (const [identifier, sourcePath] of manifest) {
                const copied = await storage.copyAttachment(userId, sourcePath, identifier);
                copiedFiles.push(copied.path);
            }
            return { total: rows.length, imported: ids.length, failed: 0 };
        } catch (error) {
            throw addCleanupFailures(error, await rollback(things, storage, userId, ids, copiedFiles));
        }
    });
}

export function importUploadedArchive(things: Things, storage: Storage, userId: string, filePath: string) {
    return withCleanup('remove uploaded archive', filePath, storage.removeFile, () => importArchive(things, storage, userId, filePath));
}
