import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, RequestHandler } from 'express';
import multer from 'multer';
import { HttpError } from './responses.ts';

function createUploadMiddleware(dest: string, fileSize: number): RequestHandler {
    const limits = {
        fileSize, files: 1, fields: 10, parts: 12,
        fieldNameSize: 100, fieldSize: 1024 * 1024, fieldNestingDepth: 0
    };
    const upload = multer({ dest, limits }).any();
    return (req, res, next) => {
        upload(req, res, (error?: unknown) => {
            if (!error) return next();
            if (error instanceof multer.MulterError && (error.code === 'LIMIT_FILE_SIZE' || error.code === 'LIMIT_FILE_COUNT')) {
                return next(new HttpError(413, error.message || 'File limit exceeded'));
            }
            next(new HttpError(400, error instanceof Error && error.message || 'Upload failed'));
        });
    };
}

export function uploadedFile(req: Request) {
    const file = Array.isArray(req.files) && req.files[0];
    if (!file || !file.path) throw new HttpError(400, 'missing file');
    return file;
}

export function createUploads() {
    const maxAttachmentSize = parseInt(process.env.MAX_ATTACHMENT_SIZE || '', 10) || (10 * 1024 * 1024);
    const maxImportSize = parseInt(process.env.MAX_IMPORT_SIZE || '', 10) || (50 * 1024 * 1024);
    const owner = process.geteuid?.() ?? process.pid;
    const dir = path.join(os.tmpdir(), 'meemo-uploads-' + owner);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    return {
        attachmentUpload: createUploadMiddleware(dir, maxAttachmentSize),
        importUpload: createUploadMiddleware(dir, maxImportSize)
    };
}
