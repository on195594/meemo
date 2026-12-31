import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import type { Things } from '../database/things.ts';
import { TYPE_IMAGE, TYPE_UNKNOWN } from '../note-content.ts';
import isSafePathSegment from '../path-segment.ts';
import type { Storage } from '../storage/local-storage.ts';
import { UserError } from '../users.ts';
import type { Users } from '../users.ts';

const DEFAULT_GC_GRACE_MS = 24 * 60 * 60 * 1000;

function imageExtension(buffer: Buffer) {
    if (buffer.length < 12) return null;
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return '.png';
    if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return '.gif';
    if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
        buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return '.webp';
    return null;
}

async function readFileHeader(filePath: string) {
    const handle = await fs.open(filePath, 'r');
    try {
        const header = Buffer.alloc(12);
        const { bytesRead } = await handle.read(header, 0, 12, 0);
        return header.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
}

export async function save(storage: Storage, userId: string, file: { path: string; mimetype: string; originalname: string }) {
    try {
        const extension = imageExtension(await readFileHeader(file.path));
        const identifier = randomUUID() + (extension ?? '.bin');
        await storage.saveAttachmentFromPath(userId, identifier, file.path);
        return {
            identifier,
            fileName: path.basename(file.originalname || 'attachment'),
            type: extension && file.mimetype?.startsWith('image/') ? TYPE_IMAGE : TYPE_UNKNOWN
        };
    } finally {
        await storage.removeFile(file.path).catch(() => {});
    }
}

function serviceError(code: string, message: string) {
    return Object.assign(new Error(message), { code });
}

export async function authorize(
    things: Things, users: Users, rawUserId: string, thingId: string, identifier: string,
    session: { userId?: string; username?: string }
) {
    if (!ObjectId.isValid(thingId)) throw serviceError('not_found', 'not found');
    let targetUserId;
    let thing;
    try {
        targetUserId = session.userId && (session.userId === rawUserId || session.username === rawUserId)
            ? session.userId : (await users.resolveUser(rawUserId)).id;
        thing = await things.getAttachmentTarget(targetUserId, thingId);
    } catch (error) {
        if ((error instanceof UserError && error.code === UserError.NOT_FOUND) || (error instanceof Error && error.message === 'not found')) {
            throw serviceError('not_found', 'not found');
        }
        throw error;
    }
    const attachment = Array.isArray(thing.attachments) && thing.attachments.find(candidate => candidate?.identifier === identifier);
    if (!attachment) throw serviceError('not_found', 'attachment not found');
    const visible = Boolean(thing.public || thing.shared);
    if (session.userId !== targetUserId && !visible) throw serviceError('forbidden', 'not allowed');
    return { attachment, visible, targetUserId };
}

async function scanReferences(things: Things) {
    // Identifiers are UUID storage keys. Keep any referenced key live across user
    // directories so incomplete stable-ID/username mappings cannot cause loss.
    const references = new Set<string>();
    const cursor = things.attachmentReferences();
    try {
        for await (const document of cursor) {
            if (document.attachments == null) continue;
            if (!Array.isArray(document.attachments)) throw new Error('Invalid attachments in database collection: things');
            if (!document.attachments.length) continue;
            const root = String(document.ownerId ?? '');
            if (!root) throw new Error('Missing attachment owner in database collection: things');
            if (!isSafePathSegment(root)) throw new Error('Unsafe attachment root in database: ' + root);
            for (const attachment of document.attachments) {
                const identifier = attachment?.identifier;
                if (!isSafePathSegment(identifier)) throw new Error('Unsafe attachment identifier in database: ' + identifier);
                references.add(identifier);
            }
        }
    } finally {
        await cursor.close();
    }
    return references;
}

export async function garbageCollect(things: Things, storage: Storage, options: { graceMs?: number; now?: number; apply?: boolean } = {}) {
    const { graceMs = DEFAULT_GC_GRACE_MS, now = Date.now() } = options;
    const apply = options.apply === true;
    if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error('graceMs must be a non-negative number');
    if (!Number.isFinite(now)) throw new Error('now must be a number');

    // Finish both scans before any deletion so scan errors always fail closed.
    const references = await scanReferences(things);
    const files = await storage.listAttachments();
    const orphans = files.filter(file => !references.has(file.identifier)).map(file => {
        const ageMs = now - file.mtimeMs;
        return { ...file, ageMs, eligible: ageMs > graceMs };
    });
    const eligible = orphans.filter(file => file.eligible);
    let deleted = 0;
    if (apply) {
        for (const file of eligible) {
            // Recheck new references; this check and deletion aren't atomic with concurrent note writes.
            if (await things.hasReference(file.identifier)) continue;
            await storage.removeFile(file.path);
            deleted++;
        }
    }
    return {
        mode: apply ? 'apply' : 'dry-run', gracePeriodMs: graceMs, filesScanned: files.length,
        orphansFound: orphans.length, eligibleForDeletion: eligible.length, deleted,
        orphans: orphans.map(({ root, identifier, ageMs, eligible }) => ({ root, identifier, ageMs, eligible }))
    };
}
