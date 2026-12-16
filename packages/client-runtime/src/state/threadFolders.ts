import { sanitizeThreadFolders, type ThreadFolder, type ThreadFolderId } from "@t3tools/contracts";

export type ThreadFolderSection = "pinned" | "active" | "working" | "snoozed" | "settled";

export interface ThreadWithFolder {
  readonly folderId?: ThreadFolderId | null | undefined;
}

export interface ThreadFolderTreeNode<T extends ThreadWithFolder> {
  readonly folder: ThreadFolder;
  readonly depth: number;
  readonly pathLabel: string;
  readonly directThreads: ReadonlyArray<T>;
  readonly children: ReadonlyArray<ThreadFolderTreeNode<T>>;
  /** Every direct and descendant thread belonging to this folder subtree in the current section. */
  readonly allThreads: ReadonlyArray<T>;
  readonly totalCount: number;
}

export interface SectionFolderLayout<T extends ThreadWithFolder> {
  readonly roots: ReadonlyArray<ThreadFolderTreeNode<T>>;
  readonly ungrouped: ReadonlyArray<T>;
}

export interface ThreadFolderPathOption {
  readonly folder: ThreadFolder;
  readonly depth: number;
  readonly pathLabel: string;
}

/**
 * Merges thread folders across connected environments by id (earlier lists win on id collision,
 * so the primary environment's folder definition takes precedence), then sanitizes parent links.
 */
export function mergeEnvironmentThreadFolders(
  folderLists: ReadonlyArray<ReadonlyArray<ThreadFolder>>,
): ReadonlyArray<ThreadFolder> {
  const byId = new Map<ThreadFolderId, ThreadFolder>();
  for (const list of folderLists) {
    for (const folder of list) {
      if (!byId.has(folder.id)) {
        byId.set(folder.id, folder);
      }
    }
  }
  return sanitizeThreadFolders([...byId.values()]);
}

/** Returns all strict descendant folder IDs under `folderId`. */
export function folderDescendantIds(
  folders: ReadonlyArray<ThreadFolder>,
  folderId: ThreadFolderId,
): Set<ThreadFolderId> {
  const childrenByParent = new Map<ThreadFolderId, ThreadFolderId[]>();
  for (const folder of folders) {
    const parentId = folder.parentId ?? null;
    if (parentId === null) continue;
    const list = childrenByParent.get(parentId);
    if (list) list.push(folder.id);
    else childrenByParent.set(parentId, [folder.id]);
  }
  const descendants = new Set<ThreadFolderId>();
  const stack = [...(childrenByParent.get(folderId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === folderId || descendants.has(current)) continue;
    descendants.add(current);
    const children = childrenByParent.get(current);
    if (children) stack.push(...children);
  }
  return descendants;
}

/**
 * Flattens folders into depth-first tree order for pickers and menus, optionally excluding
 * `excludeSubtreeOf` and all of its descendants (e.g. when selecting a new parent folder).
 */
export function folderPathOptions(
  rawFolders: ReadonlyArray<ThreadFolder>,
  excludeSubtreeOf?: ThreadFolderId,
): ReadonlyArray<ThreadFolderPathOption> {
  const folders = sanitizeThreadFolders(rawFolders);
  const excluded =
    excludeSubtreeOf === undefined
      ? null
      : new Set<ThreadFolderId>([
          excludeSubtreeOf,
          ...folderDescendantIds(folders, excludeSubtreeOf),
        ]);
  const childrenByParent = new Map<ThreadFolderId | null, ThreadFolder[]>();
  for (const folder of folders) {
    if (excluded?.has(folder.id)) continue;
    const parentId = folder.parentId ?? null;
    const key = parentId !== null && !excluded?.has(parentId) ? parentId : null;
    const list = childrenByParent.get(key);
    if (list) list.push(folder);
    else childrenByParent.set(key, [folder]);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }
  const options: ThreadFolderPathOption[] = [];
  const visit = (parentId: ThreadFolderId | null, depth: number, prefix: string) => {
    const children = childrenByParent.get(parentId);
    if (!children) return;
    for (const folder of children) {
      const pathLabel = prefix ? `${prefix} / ${folder.name}` : folder.name;
      options.push({ folder, depth, pathLabel });
      visit(folder.id, depth + 1, pathLabel);
    }
  };
  visit(null, 0, "");
  return options;
}

/**
 * Builds the nested folder tree and ungrouped list for one sidebar section.
 * Non-active shelves keep only folders with members in that shelf; Active also keeps empty folders.
 */
export function buildSectionFolderLayout<T extends ThreadWithFolder>(input: {
  readonly section: ThreadFolderSection;
  readonly folders: ReadonlyArray<ThreadFolder>;
  readonly threads: ReadonlyArray<T>;
  readonly allThreadsAcrossSections?: ReadonlyArray<ThreadWithFolder>;
  readonly includeEmptyInActive?: boolean;
}): SectionFolderLayout<T> {
  const folders = sanitizeThreadFolders(input.folders);
  if (folders.length === 0) {
    return { roots: [], ungrouped: input.threads };
  }
  const folderById = new Map(folders.map((folder) => [folder.id, folder] as const));
  const childrenByParent = new Map<ThreadFolderId | null, ThreadFolder[]>();
  for (const folder of folders) {
    const parentId = folder.parentId && folderById.has(folder.parentId) ? folder.parentId : null;
    const list = childrenByParent.get(parentId);
    if (list) list.push(folder);
    else childrenByParent.set(parentId, [folder]);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const directByFolderId = new Map<ThreadFolderId, T[]>();
  const ungrouped: T[] = [];
  for (const thread of input.threads) {
    const folderId = thread.folderId ?? null;
    if (folderId !== null && folderById.has(folderId)) {
      const list = directByFolderId.get(folderId);
      if (list) list.push(thread);
      else directByFolderId.set(folderId, [thread]);
    } else {
      ungrouped.push(thread);
    }
  }

  // Track which folders have ANY thread anywhere (so empty folders show in Active, while folders
  // whose threads have all settled/snoozed/pinned don't leave ghost shells behind in Active).
  const populatedAnywhere = new Set<ThreadFolderId>();
  if (input.section === "active" && input.includeEmptyInActive !== false) {
    const allThreads = input.allThreadsAcrossSections ?? input.threads;
    for (const thread of allThreads) {
      let cursor = thread.folderId ?? null;
      while (cursor !== null && folderById.has(cursor) && !populatedAnywhere.has(cursor)) {
        populatedAnywhere.add(cursor);
        cursor = folderById.get(cursor)?.parentId ?? null;
      }
    }
  }

  const keepEmpty = input.section === "active" && input.includeEmptyInActive !== false;

  const buildNode = (
    folder: ThreadFolder,
    depth: number,
    prefix: string,
  ): ThreadFolderTreeNode<T> | null => {
    const pathLabel = prefix ? `${prefix} / ${folder.name}` : folder.name;
    const directThreads = directByFolderId.get(folder.id) ?? [];
    const childFolders = childrenByParent.get(folder.id) ?? [];
    const children: ThreadFolderTreeNode<T>[] = [];
    for (const child of childFolders) {
      const built = buildNode(child, depth + 1, pathLabel);
      if (built !== null) children.push(built);
    }
    const allThreads: T[] = [...directThreads];
    for (const child of children) {
      allThreads.push(...child.allThreads);
    }
    if (allThreads.length === 0) {
      if (!keepEmpty) return null;
      // Keep an empty folder in Active only if neither it nor its descendants hold threads
      // in another section (e.g. Settled/Snoozed/Pinned), or it has an empty child folder kept.
      if (populatedAnywhere.has(folder.id) && children.length === 0) {
        return null;
      }
    }
    return {
      folder,
      depth,
      pathLabel,
      directThreads,
      children,
      allThreads,
      totalCount: allThreads.length,
    };
  };

  const roots: ThreadFolderTreeNode<T>[] = [];
  for (const rootFolder of childrenByParent.get(null) ?? []) {
    const built = buildNode(rootFolder, 0, "");
    if (built !== null) roots.push(built);
  }
  return { roots, ungrouped };
}

export function upsertThreadFolder(
  folders: ReadonlyArray<ThreadFolder>,
  nextFolder: ThreadFolder,
): ReadonlyArray<ThreadFolder> {
  const exists = folders.some((folder) => folder.id === nextFolder.id);
  const updated = exists
    ? folders.map((folder) => (folder.id === nextFolder.id ? nextFolder : folder))
    : [...folders, nextFolder];
  return sanitizeThreadFolders(updated);
}

export function deleteThreadFolderPatch(
  folders: ReadonlyArray<ThreadFolder>,
  folderId: ThreadFolderId,
): {
  readonly nextFolders: ReadonlyArray<ThreadFolder>;
  readonly reparentedParentId: ThreadFolderId | null;
} {
  const target = folders.find((folder) => folder.id === folderId);
  const reparentedParentId = target?.parentId ?? null;
  const nextFolders = folders
    .filter((folder) => folder.id !== folderId)
    .map((folder) =>
      (folder.parentId ?? null) === folderId ? { ...folder, parentId: reparentedParentId } : folder,
    );
  return {
    nextFolders: sanitizeThreadFolders(nextFolders),
    reparentedParentId,
  };
}

/** Snoozed and Settled folders start collapsed; Active and Pinned start expanded. */
function threadFolderStartsCollapsed(section: ThreadFolderSection): boolean {
  return section === "snoozed" || section === "settled";
}

function threadFolderCollapseKey(section: ThreadFolderSection, folderId: string): string {
  return threadFolderStartsCollapsed(section) ? `${section}:${folderId}` : folderId;
}

export function threadFolderCollapsed(
  section: ThreadFolderSection,
  folderId: string,
  toggled: ReadonlySet<string> | undefined,
): boolean {
  return (
    (toggled?.has(threadFolderCollapseKey(section, folderId)) ?? false) !==
    threadFolderStartsCollapsed(section)
  );
}

const MAX_TOGGLED_THREAD_FOLDERS = 300;

export function toggleThreadFolderCollapse(
  toggled: readonly string[],
  section: ThreadFolderSection,
  folderId: string,
): string[] {
  const key = threadFolderCollapseKey(section, folderId);
  return toggled.includes(key)
    ? toggled.filter((entry) => entry !== key)
    : [...toggled, key].slice(-MAX_TOGGLED_THREAD_FOLDERS);
}
