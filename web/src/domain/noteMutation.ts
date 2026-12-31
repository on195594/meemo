import type { Thing, UpdateThingRequest } from '../api/types';

export type NoteChanges = Partial<Omit<UpdateThingRequest, 'expectedRevision'>>;
export type NoteEdit = NoteChanges | { taskIndex: number; checked: boolean };

function setTaskChecked(content: string, targetIndex: number, checked: boolean): string {
  if (!content) return '';
  let inFence = false;
  let inList = false;
  let currentIndex = 0;
  const taskRegex = /^([ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])\s*\[)([ xX])(\]\s+)/;
  const lines = content.split('\n');
  const newLines = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inFence = !inFence;
      return line;
    }
    if (inFence) return line;

    if (!trimmed) {
      inList = false;
      return line;
    }

    // Indented code blocks (4+ spaces after non-list context)
    if (!inList && /^ {4,}\S/.test(line)) {
      return line;
    }

    const match = line.match(taskRegex);
    if (match) {
      inList = true;
      if (currentIndex++ !== targetIndex) return line;
      return line.replace(taskRegex, (_, prefix, _status, suffix) => prefix + (checked ? 'x' : ' ') + suffix);
    }

    if (/^[ \t]*(?:>[ \t]*)*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      inList = true;
    } else if (!line.startsWith(' ') && !line.startsWith('\t')) {
      inList = false;
    }

    return line;
  });
  return newLines.join('\n');
}

// REST replaces these fields, but an omitted color leaves the stored color alone.
export function buildNoteUpdate(base: Thing, edit: NoteEdit): UpdateThingRequest {
  const changes = 'taskIndex' in edit
    ? { content: setTaskChecked(base.content, edit.taskIndex, edit.checked) }
    : edit;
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
