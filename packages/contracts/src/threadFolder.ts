import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectIconOverride } from "./project.ts";

export const ThreadFolderId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9_-]+$/),
).pipe(Schema.brand("ThreadFolderId"));
export type ThreadFolderId = typeof ThreadFolderId.Type;

export const ThreadFolderName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[^\p{Cc}]+$/u),
);

export const ThreadFolder = Schema.Struct({
  id: ThreadFolderId,
  name: ThreadFolderName,
  parentId: Schema.optional(Schema.NullOr(ThreadFolderId)),
  icon: Schema.optional(ProjectIconOverride),
});
export type ThreadFolder = typeof ThreadFolder.Type;

export const EXTERNAL_THREAD_FOLDER_ID = ThreadFolderId.make("external");
export const EXTERNAL_THREAD_FOLDER_NAME = "External";

export const EXTERNAL_THREAD_FOLDER: ThreadFolder = {
  id: EXTERNAL_THREAD_FOLDER_ID,
  name: EXTERNAL_THREAD_FOLDER_NAME,
  parentId: null,
  icon: { kind: "lucide", name: "folder", color: "cyan" },
};

/** Normalizes user-typed folder text to a schema-safe name, or null when empty. */
export function normalizeThreadFolderName(raw: string): string | null {
  const cleaned = raw
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** True when setting `folderId`'s parent to `nextParentId` would create a cycle. */
export function wouldCreateThreadFolderCycle(
  folders: ReadonlyArray<Pick<ThreadFolder, "id" | "parentId">>,
  folderId: ThreadFolderId,
  nextParentId: ThreadFolderId | null | undefined,
): boolean {
  if (!nextParentId) return false;
  if (nextParentId === folderId) return true;
  const byId = new Map(folders.map((folder) => [folder.id, folder] as const));
  const seen = new Set<ThreadFolderId>([folderId]);
  let cursor: ThreadFolderId | null | undefined = nextParentId;
  while (cursor) {
    if (seen.has(cursor)) return true;
    seen.add(cursor);
    cursor = byId.get(cursor)?.parentId ?? null;
  }
  return false;
}

/**
 * Deduplicates folders by id and breaks any missing-parent or cyclic parentId links
 * by promoting offending folders to top level (`parentId: null`).
 */
export function sanitizeThreadFolders(
  folders: ReadonlyArray<ThreadFolder>,
): ReadonlyArray<ThreadFolder> {
  const byId = new Map<ThreadFolderId, ThreadFolder>();
  for (const folder of folders) {
    byId.set(folder.id, folder);
  }
  const unique = [...byId.values()];
  const result: ThreadFolder[] = [];
  for (const folder of unique) {
    const rawParent = folder.parentId ?? null;
    if (rawParent === null || !byId.has(rawParent)) {
      result.push(rawParent === null ? folder : { ...folder, parentId: null });
      continue;
    }
    // Walk upward from rawParent; if we revisit any node or hit folder.id, break the link.
    const visited = new Set<ThreadFolderId>([folder.id]);
    let cursor: ThreadFolderId | null = rawParent;
    let cyclic = false;
    while (cursor !== null) {
      if (visited.has(cursor)) {
        cyclic = true;
        break;
      }
      visited.add(cursor);
      const nextParent: ThreadFolderId | null = byId.get(cursor)?.parentId ?? null;
      cursor = nextParent !== null && byId.has(nextParent) ? nextParent : null;
    }
    result.push(cyclic ? { ...folder, parentId: null } : folder);
  }
  return result;
}
