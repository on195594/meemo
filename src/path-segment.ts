import path from 'node:path';

// A single local attachment segment, not a complete path.
export default function isSafePathSegment(segment: unknown): segment is string {
    return typeof segment === 'string' && segment.length > 0 &&
        path.basename(segment) === segment && segment !== '.' && segment !== '..' &&
        !segment.includes('\0');
}
