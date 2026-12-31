import type { Thing, UpdateThingRequest } from '../api/types';

export type NoteChanges = Partial<Omit<UpdateThingRequest, 'expectedRevision'>>;

// REST replaces these fields, but an omitted color leaves the stored color alone.
export function buildNoteUpdate(base: Thing, changes: NoteChanges): UpdateThingRequest {
  return {
    content: changes.content ?? base.content,
    attachments: changes.attachments ?? base.attachments ?? [],
    public: changes.public ?? base.public ?? false,
    shared: changes.shared ?? base.shared ?? false,
    archived: changes.archived ?? base.archived ?? false,
    sticky: changes.sticky ?? base.sticky ?? false,
    ...(changes.color === undefined ? {} : { color: changes.color }),
    expectedRevision: base.revision,
  };
}

const fields = ['content', 'attachments', 'public', 'shared', 'archived', 'sticky', 'color'] as const;

function same(a: unknown, b: unknown): boolean {
  return a === b || (Array.isArray(a) && Array.isArray(b) && JSON.stringify(a) === JSON.stringify(b));
}

function comparableFields(thing: Thing) {
  return buildNoteUpdate(thing, { color: thing.color ?? 'default' });
}

export function mergeNoteUpdate(base: Thing, mine: UpdateThingRequest, latest: Thing): UpdateThingRequest | null {
  // A retry would clear the assistant marker before the owner could review it.
  if (latest.assistant) return null;

  const before = comparableFields(base);
  const remote = comparableFields(latest);
  const merged = { ...mine, expectedRevision: latest.revision };
  function mergeField<K extends keyof NoteChanges>(field: K): boolean {
    if (mine[field] === undefined) return true;
    if (same(mine[field], before[field])) merged[field] = remote[field];
    else if (!same(remote[field], before[field]) && !same(remote[field], mine[field])) return false;
    return true;
  }
  return fields.every(mergeField) ? merged : null;
}
