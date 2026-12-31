import path from 'node:path';

export const databaseUrl = process.env.MONGODB_URL || 'mongodb://127.0.0.1:27017/meemo';
export const attachmentDir = process.env.ATTACHMENT_DIR || path.resolve(import.meta.dirname, '../storage');
