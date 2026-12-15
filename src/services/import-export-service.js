'use strict';

var fs = require('fs'),
    files = fs.promises,
    os = require('os'),
    path = require('path'),
    isSafePathSegment = require('../path-segment.js'),
    noteColors = require('../note-colors.js'),
    storage = require('../storage/local-storage.js'),
    tar = require('tar-fs'),
    thingService = require('./thing-service.js'),
    things = require('../database/things.js');

var MAX_ARCHIVE_ENTRIES = 1000;
var MAX_ARCHIVE_ENTRY_SIZE = 25 * 1024 * 1024;
var MAX_ARCHIVE_TOTAL_SIZE = 100 * 1024 * 1024;
var IMPORT_BATCH_SIZE = 500;

function attachmentIdentifier(attachment) {
    return typeof attachment === 'string' ? attachment : (attachment && attachment.identifier);
}

function normalizeAttachment(attachment) {
    if (typeof attachment === 'string') {
        return { identifier: attachment, fileName: attachment, type: thingService.TYPE_UNKNOWN };
    }
    return attachment;
}

function validateThingsData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'Archive data must be an object';
    if (!Array.isArray(data.things)) return 'Archive data must have a "things" array';

    for (var i = 0; i < data.things.length; i++) {
        var thing = data.things[i];
        if (!thing || typeof thing !== 'object' || Array.isArray(thing)) return 'Thing at index ' + i + ' must be an object';
        if (typeof thing.content !== 'string') return 'Thing at index ' + i + ' must have a string content';
        if (thing.createdAt !== undefined && typeof thing.createdAt !== 'number' && typeof thing.createdAt !== 'string') {
            return 'Thing at index ' + i + ' has invalid createdAt';
        }
        if (thing.modifiedAt !== undefined && typeof thing.modifiedAt !== 'number' && typeof thing.modifiedAt !== 'string') {
            return 'Thing at index ' + i + ' has invalid modifiedAt';
        }
        if (thing.revision !== undefined && (!Number.isSafeInteger(thing.revision) || thing.revision < 1)) {
            return 'Thing at index ' + i + ' has invalid revision';
        }
        if (thing.color !== undefined && !noteColors.isValidNoteColor(thing.color)) {
            return 'Thing at index ' + i + ' has invalid color';
        }
        if (thing.attachments === undefined) continue;
        if (!Array.isArray(thing.attachments)) return 'Thing at index ' + i + ' attachments must be an array';

        for (var j = 0; j < thing.attachments.length; j++) {
            var attachment = thing.attachments[j];
            if (!isSafePathSegment(attachmentIdentifier(attachment))) return 'Thing at index ' + i + ' has invalid attachment identifier';
        }
    }
    return null;
}

async function buildAttachmentManifest(tempExtractDir, data) {
    var rootEntries = await files.readdir(tempExtractDir, { withFileTypes: true });
    rootEntries.sort(function (left, right) { return left.name.localeCompare(right.name); });
    var attachmentDirectory = null;

    for (var rootEntry of rootEntries) {
        if (rootEntry.name === 'things.json' && rootEntry.isFile()) continue;
        if (rootEntry.name === 'attachments' && rootEntry.isDirectory()) {
            attachmentDirectory = path.join(tempExtractDir, rootEntry.name);
            continue;
        }
        throw new Error('Archive contains unsupported root entry: ' + rootEntry.name);
    }

    var manifest = [];
    if (attachmentDirectory) {
        var entries = await files.readdir(attachmentDirectory, { withFileTypes: true });
        entries.sort(function (left, right) { return left.name.localeCompare(right.name); });
        for (var entry of entries) {
            if (!entry.isFile() || !isSafePathSegment(entry.name)) {
                throw new Error('Archive contains nested or unsupported attachment entry: ' + entry.name);
            }
            manifest.push({ identifier: entry.name, sourcePath: path.join(attachmentDirectory, entry.name) });
        }
    }

    var referenced = new Set();
    for (var thing of data.things) {
        for (var attachment of thing.attachments || []) {
            referenced.add(attachmentIdentifier(attachment));
        }
    }

    var staged = new Set(manifest.map(function (entry) { return entry.identifier; }));
    for (var identifier of referenced) {
        if (!staged.has(identifier)) throw new Error('Archive missing referenced attachment: ' + identifier);
    }
    for (var stagedIdentifier of staged) {
        if (!referenced.has(stagedIdentifier)) throw new Error('Archive contains unreferenced attachment: ' + stagedIdentifier);
    }
    return manifest;
}

async function exportData(userId) {
    var rows = await things.getExportRows(userId);
    return {
        things: rows.map(function (thing) {
            return {
                createdAt: thing.createdAt,
                modifiedAt: thing.modifiedAt,
                revision: thing.revision,
                content: thing.content,
                externalContent: Array.isArray(thing.externalContent) ? thing.externalContent : [],
                attachments: (Array.isArray(thing.attachments) ? thing.attachments : []).map(normalizeAttachment),
                color: noteColors.normalizeNoteColor(thing.color)
            };
        })
    };
}

async function createExport(userId, username) {
    var primaryDir = await storage.ensureUserDirectory(userId);
    var legacyDir = username && username !== userId && isSafePathSegment(username)
        ? storage.userDirectory(username)
        : null;
    var result = await exportData(userId);

    var identifierSet = new Set();
    for (var t = 0; t < result.things.length; t++) {
        var attachments = result.things[t].attachments;
        for (var a = 0; a < attachments.length; a++) {
            identifierSet.add(attachments[a] && attachments[a].identifier);
        }
    }
    var attachmentIdentifiers = Array.from(identifierSet);
    var primaryEntries = [];
    var legacyEntries = [];

    for (var start = 0; start < attachmentIdentifiers.length; start += 16) {
        var chunk = attachmentIdentifiers.slice(start, start + 16);
        var resolved = await Promise.all(chunk.map(async function (identifier) {
            if (!isSafePathSegment(identifier)) throw new Error('Cannot export invalid attachment identifier: ' + identifier);
            var root = await storage.resolveAttachmentRoot(userId, username, identifier);
            var attachmentStat;
            try {
                attachmentStat = await files.lstat(path.join(root, identifier));
            } catch (error) {
                if (error.code === 'ENOENT') throw new Error('Cannot export missing attachment: ' + identifier);
                throw error;
            }
            if (!attachmentStat.isFile()) throw new Error('Cannot export unsupported attachment: ' + identifier);
            return { identifier: identifier, legacy: Boolean(legacyDir && root === legacyDir) };
        }));
        for (var r = 0; r < resolved.length; r++) {
            if (resolved[r].legacy) legacyEntries.push(resolved[r].identifier);
            else primaryEntries.push(resolved[r].identifier);
        }
    }

    function mapHeader(header) {
        header.name = 'attachments/' + header.name;
        return header;
    }

    function finalizeExport(pack) {
        pack.entry({ name: 'things.json' }, JSON.stringify(result));
        pack.finalize();
    }

    return tar.pack(primaryDir, {
        entries: primaryEntries,
        finalize: false,
        map: mapHeader,
        finish: function (pack) {
            if (!legacyEntries.length) {
                finalizeExport(pack);
                return;
            }
            tar.pack(legacyDir, {
                pack: pack,
                entries: legacyEntries,
                finalize: false,
                map: mapHeader,
                finish: finalizeExport
            });
        }
    });
}

async function insertImportedData(userId, data, state) {
    var prepared = data.things.map(function (thing) {
        var createdAt = thing.createdAt;
        if (typeof createdAt === 'string') createdAt = (new Date(createdAt)).getTime();
        if (typeof createdAt !== 'number' || isNaN(createdAt)) createdAt = Date.now();

        var modifiedAt = thing.modifiedAt;
        if (typeof modifiedAt === 'string') modifiedAt = (new Date(modifiedAt)).getTime();
        if (typeof modifiedAt !== 'number' || isNaN(modifiedAt)) modifiedAt = createdAt;

        return {
            content: thing.content,
            tags: thingService.deriveContentFields(thing.content).tags,
            attachments: (thing.attachments || []).map(normalizeAttachment),
            externalContent: Array.isArray(thing.externalContent) ? thing.externalContent : [],
            createdAt: createdAt,
            modifiedAt: modifiedAt,
            color: thing.color === undefined ? 'default' : thing.color
        };
    });

    for (var start = 0; start < prepared.length; start += IMPORT_BATCH_SIZE) {
        var chunk = prepared.slice(start, start + IMPORT_BATCH_SIZE);
        var inserted = await things.insertManyFull(userId, chunk, function (docs) {
            for (var d = 0; d < docs.length; d++) {
                state.thingIds.push(String(docs[d]._id));
            }
        });
        if (!Array.isArray(inserted) || inserted.length !== chunk.length) {
            throw new Error('no result returned');
        }
    }
}

async function rollbackImportedData(userId, state) {
    if (!state.thingIds.length) return [];
    var failures = [];
    for (var start = 0; start < state.thingIds.length; start += IMPORT_BATCH_SIZE) {
        var chunk = state.thingIds.slice(start, start + IMPORT_BATCH_SIZE);
        try {
            await things.purgeImported(userId, chunk);
        } catch (error) {
            failures.push({ operation: 'remove imported things', target: chunk.length + ' things', error: error });
        }
    }
    return failures;
}

function addCleanupFailures(error, failures) {
    if (!failures.length) return error;
    if (!error || typeof error !== 'object') {
        var original = error;
        error = new Error(String(original));
        error.cause = original;
    }
    error.cleanupErrors = (error.cleanupErrors || []).concat(failures);
    error.message += '; rollback/cleanup incomplete: ' + failures.map(function (failure) {
        return failure.operation + ' ' + failure.target + ': ' + failure.error.message;
    }).join('; ');
    return error;
}

function addCleanupWarning(result, failure) {
    result.cleanupWarnings = (result.cleanupWarnings || []).concat([{
        operation: failure.operation,
        target: failure.target,
        message: failure.error.message
    }]);
}

function extractArchive(filePath, tempExtractDir) {
    return new Promise(function (resolve, reject) {
        var finished = false;
        var entryCount = 0;
        var totalSize = 0;
        var seenEntries = new Set();
        var input = fs.createReadStream(filePath);
        var extract = tar.extract(tempExtractDir, {
            ignore: function (name, header) {
                var error;
                if (header.type !== 'file' && header.type !== 'directory') {
                    error = new Error('Dangerous or unsupported entry type in archive: ' + header.type);
                } else if (typeof header.name !== 'string' || header.name.indexOf('\0') !== -1) {
                    error = new Error('Invalid archive entry name');
                } else if (header.linkname) {
                    error = new Error('Archive entries with links are not allowed');
                } else if (path.isAbsolute(header.name) || header.name.startsWith('/') || header.name.startsWith('\\')) {
                    error = new Error('Archive entry must not have an absolute path: ' + header.name);
                } else if (header.name.split(/[/\\]/).indexOf('..') !== -1) {
                    error = new Error('Path traversal detected in archive entry: ' + header.name);
                } else {
                    var relative = path.relative(tempExtractDir, name);
                    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
                        error = new Error('Archive entry path escapes extraction directory: ' + header.name);
                    }
                }

                var normalizedName = typeof header.name === 'string' ? path.posix.normalize(header.name.replace(/\\/g, '/')) : '';
                if (!error && seenEntries.has(normalizedName)) {
                    if (header.type === 'file' && normalizedName.indexOf('attachments/') === 0) {
                        error = new Error('Archive contains duplicate mapped attachment identifier: ' + normalizedName.slice('attachments/'.length));
                    } else {
                        error = new Error('Archive contains duplicate entry: ' + header.name);
                    }
                }
                seenEntries.add(normalizedName);

                entryCount++;
                totalSize += header.size || 0;
                if (!error && entryCount > MAX_ARCHIVE_ENTRIES) error = new Error('Archive entry count limit exceeded (max: ' + MAX_ARCHIVE_ENTRIES + ')');
                if (!error && header.size > MAX_ARCHIVE_ENTRY_SIZE) error = new Error('Archive entry size limit exceeded (max: 25MB)');
                if (!error && totalSize > MAX_ARCHIVE_TOTAL_SIZE) error = new Error('Archive cumulative size limit exceeded (max: 100MB)');
                if (!error) return false;

                extract.destroy(error);
                input.destroy(error);
                return true;
            }
        });

        function done(error) {
            if (finished) return;
            finished = true;
            if (error) reject(error);
            else resolve();
        }

        input.on('error', done);
        extract.on('error', done);
        extract.on('finish', function () { done(); });
        input.pipe(extract);
    });
}

async function importArchive(userId, filePath) {
    var tempExtractDir = await files.mkdtemp(path.join(os.tmpdir(), 'meemo-import-'));
    var copiedFiles = [];
    var state = { thingIds: [] };
    var result;
    var primaryError;

    try {
        await extractArchive(filePath, tempExtractDir);
        var thingsJsonPath = path.join(tempExtractDir, 'things.json');
        var rawContent;
        try {
            rawContent = await files.readFile(thingsJsonPath, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') throw new Error('Archive missing things.json');
            throw error;
        }

        var data;
        try {
            data = JSON.parse(rawContent);
        } catch (error) {
            throw new Error('things.json is not valid JSON: ' + error.message);
        }
        var schemaError = validateThingsData(data);
        if (schemaError) throw new Error('Schema validation failed: ' + schemaError);
        var manifest = await buildAttachmentManifest(tempExtractDir, data);

        await insertImportedData(userId, data, state);

        for (var entry of manifest) {
            var copied = await storage.copyAttachment(userId, entry.sourcePath, entry.identifier);
            copiedFiles.push(copied.path);
        }

        result = { total: data.things.length, imported: state.thingIds.length, failed: 0 };
    } catch (error) {
        var failures = await rollbackImportedData(userId, state);
        try {
            var fileFailures = await storage.removeFiles(copiedFiles);
            failures = failures.concat(fileFailures.map(function (failure) {
                return { operation: 'remove imported attachment', target: path.basename(failure.file), error: failure.error };
            }));
        } catch (cleanupError) {
            failures.push({ operation: 'remove imported attachments', target: '<all>', error: cleanupError });
        }
        primaryError = addCleanupFailures(error, failures);
    }

    try {
        await files.rm(tempExtractDir, { recursive: true, force: true });
    } catch (cleanupError) {
        var failure = {
            operation: 'remove temporary extraction directory',
            target: path.basename(tempExtractDir),
            error: cleanupError
        };
        if (primaryError) primaryError = addCleanupFailures(primaryError, [failure]);
        else addCleanupWarning(result, failure);
    }
    if (primaryError) throw primaryError;
    return result;
}

async function importUploadedArchive(userId, filePath) {
    var result;
    var primaryError;
    try {
        result = await importArchive(userId, filePath);
    } catch (error) {
        primaryError = error;
    }
    try {
        await storage.removeFile(filePath);
    } catch (cleanupError) {
        var failure = {
            operation: 'remove uploaded archive', target: path.basename(filePath), error: cleanupError
        };
        if (primaryError) primaryError = addCleanupFailures(primaryError, [failure]);
        else addCleanupWarning(result, failure);
    }
    if (primaryError) throw primaryError;
    return result;
}

module.exports = {
    createExport: createExport,
    importUploadedArchive: importUploadedArchive,
    importArchive: importArchive,
    validateThingsData: validateThingsData
};
