import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  threadFolderCollapsed,
  type ThreadFolderTreeNode,
} from "@t3tools/client-runtime/state/thread-folders";
import type { ThreadFolder, ThreadFolderId } from "@t3tools/contracts";
import { useDroppable } from "@dnd-kit/core";
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotDashedIcon,
  EllipsisIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MessageCircleQuestionIcon,
  PencilIcon,
  PlusIcon,
  ShieldQuestionIcon,
  SquarePenIcon,
  Trash2Icon,
  Undo2Icon,
  UngroupIcon,
  UserRoundIcon,
} from "lucide-react";
import { type ReactNode, memo } from "react";

import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "../../projectIconColors";
import { useUiStateStore } from "../../uiStateStore";
import {
  hasUnseenCompletion,
  resolveSidebarThreadStatus,
  resolveThreadLastVisitedAt,
  type SidebarSection,
} from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const THREAD_FOLDER_DROP_PREFIX = "thread-folder:";

export function threadFolderDropId(section: SidebarSection, folderId: ThreadFolderId): string {
  return `${THREAD_FOLDER_DROP_PREFIX}${section}:${folderId}`;
}

export function parseThreadFolderDropId(
  id: string,
): { readonly section: SidebarSection; readonly folderId: ThreadFolderId } | null {
  if (!id.startsWith(THREAD_FOLDER_DROP_PREFIX)) return null;
  const rest = id.slice(THREAD_FOLDER_DROP_PREFIX.length);
  const colon = rest.indexOf(":");
  if (colon <= 0) return null;
  const section = rest.slice(0, colon) as SidebarSection;
  const folderId = rest.slice(colon + 1) as ThreadFolderId;
  if (!folderId) return null;
  return { section, folderId };
}

export type FolderAggregateStatusKind =
  | "input"
  | "approval"
  | "request"
  | "limited"
  | "failed"
  | "working"
  | "waiting"
  | "unread";

export interface FolderAggregateStatus {
  readonly kind: FolderAggregateStatusKind;
  readonly label: string;
  readonly tooltip: string;
  readonly className: string;
  readonly spin?: boolean;
}

const AGGREGATE_PRIORITY: Record<FolderAggregateStatusKind, number> = {
  input: 0,
  approval: 1,
  request: 2,
  limited: 2,
  failed: 3,
  working: 4,
  waiting: 5,
  unread: 6,
};

const AGGREGATE_PRESENTATION: Record<
  FolderAggregateStatusKind,
  { readonly label: string; readonly className: string; readonly spin?: boolean }
> = {
  input: { label: "Needs input", className: "text-warning" },
  approval: { label: "Needs approval", className: "text-warning" },
  request: { label: "Guest waiting", className: "text-warning" },
  limited: { label: "Usage limited", className: "text-warning" },
  failed: { label: "Failed", className: "text-error" },
  working: { label: "Working", className: "text-info", spin: true },
  waiting: { label: "Waiting", className: "text-info" },
  unread: { label: "Unread result", className: "text-success" },
};

/**
 * Computes the single most urgent aggregate status across all descendant threads in a folder
 * subtree, plus a human-readable tooltip summary of counts.
 */
export function resolveFolderAggregateStatus(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  localLastVisitedAtById: Readonly<Record<string, string>>,
): FolderAggregateStatus | null {
  if (threads.length === 0) return null;
  let bestKind: FolderAggregateStatusKind | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  let attentionCount = 0;
  let failedCount = 0;
  let workingCount = 0;
  let waitingCount = 0;
  let unreadCount = 0;

  for (const thread of threads) {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[threadKey],
    );
    const status = resolveSidebarThreadStatus(thread);
    let kind: FolderAggregateStatusKind | null = null;
    if (
      status === "input" ||
      status === "approval" ||
      status === "request" ||
      status === "limited"
    ) {
      kind = status;
      attentionCount += 1;
    } else if (status === "failed") {
      kind = "failed";
      failedCount += 1;
    } else if (status === "working") {
      kind = "working";
      workingCount += 1;
    } else if (status === "waiting") {
      kind = "waiting";
      waitingCount += 1;
    } else if (status === "ready" && hasUnseenCompletion({ ...thread, lastVisitedAt })) {
      kind = "unread";
      unreadCount += 1;
    }
    if (kind !== null) {
      const rank = AGGREGATE_PRIORITY[kind];
      if (rank < bestRank) {
        bestRank = rank;
        bestKind = kind;
      }
    }
  }

  if (bestKind === null) return null;
  const parts: string[] = [];
  if (attentionCount > 0) parts.push(`${attentionCount} needs attention`);
  if (failedCount > 0) parts.push(`${failedCount} failed`);
  if (workingCount > 0) parts.push(`${workingCount} working`);
  if (waitingCount > 0) parts.push(`${waitingCount} waiting`);
  if (unreadCount > 0) parts.push(`${unreadCount} unread`);
  const presentation = AGGREGATE_PRESENTATION[bestKind];
  return {
    kind: bestKind,
    label: presentation.label,
    tooltip: parts.join(" · "),
    className: presentation.className,
    ...(presentation.spin ? { spin: true } : {}),
  };
}

function FolderAggregateIcon(props: { readonly status: FolderAggregateStatus }) {
  const { status } = props;
  const className = cn("size-3.5 shrink-0", status.className, status.spin && "animate-spin");
  switch (status.kind) {
    case "input":
      return <MessageCircleQuestionIcon aria-hidden className={className} />;
    case "approval":
      return <ShieldQuestionIcon aria-hidden className={className} />;
    case "request":
      return <UserRoundIcon aria-hidden className={className} />;
    case "limited":
    case "failed":
      return <CircleAlertIcon aria-hidden className={className} />;
    case "working":
      return <CircleDashedIcon aria-hidden className={className} />;
    case "waiting":
      return <CircleDotDashedIcon aria-hidden className={className} />;
    case "unread":
      return <CircleCheckIcon aria-hidden className={className} />;
  }
}

export function FolderGlyph(props: {
  readonly folder: ThreadFolder;
  readonly open?: boolean;
  readonly className?: string;
}) {
  const { folder, open = false, className } = props;
  if (folder.icon?.kind === "emoji") {
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex size-4 shrink-0 items-center justify-center text-sm leading-none",
          className,
        )}
      >
        {folder.icon.emoji}
      </span>
    );
  }
  const colorClass = folder.icon
    ? projectIconColorClassName(folder.icon.color)
    : "text-sidebar-muted-foreground";
  const Icon = open ? FolderOpenIcon : FolderIcon;
  return <Icon aria-hidden className={cn("size-3.5 shrink-0", colorClass, className)} />;
}

export interface SidebarThreadFolderNodeProps {
  readonly node: ThreadFolderTreeNode<EnvironmentThreadShell>;
  readonly section: SidebarSection;
  readonly toggledFolderKeys: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly onToggleCollapse: (section: SidebarSection, folderId: ThreadFolderId) => void;
  readonly onNewThreadInFolder: (
    folder: ThreadFolder,
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) => void;
  readonly onCreateSubfolder: (parentId: ThreadFolderId) => void;
  readonly onEditFolder: (folder: ThreadFolder) => void;
  readonly onDeleteFolder: (folder: ThreadFolder) => void;
  readonly onUngroupFolder: (
    folder: ThreadFolder,
    threads: ReadonlyArray<EnvironmentThreadShell>,
  ) => void;
  readonly onSettleFolder: (threads: ReadonlyArray<EnvironmentThreadShell>) => void;
  readonly onUnsettleFolder: (threads: ReadonlyArray<EnvironmentThreadShell>) => void;
  readonly renderThread: (thread: EnvironmentThreadShell, section: SidebarSection) => ReactNode;
}

export const SidebarThreadFolderNode = memo(function SidebarThreadFolderNode(
  props: SidebarThreadFolderNodeProps,
) {
  const {
    node,
    section,
    toggledFolderKeys,
    routeRowThreadKey,
    onToggleCollapse,
    onNewThreadInFolder,
    onCreateSubfolder,
    onEditFolder,
    onDeleteFolder,
    onUngroupFolder,
    onSettleFolder,
    onUnsettleFolder,
    renderThread,
  } = props;
  const collapsed = threadFolderCollapsed(section, node.folder.id, toggledFolderKeys);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const aggregateStatus = resolveFolderAggregateStatus(node.allThreads, localLastVisitedAtById);
  const dropId = threadFolderDropId(section, node.folder.id);
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: dropId });

  // When a folder is collapsed, keep the currently open thread visible underneath so the user
  // never loses sight of where they are.
  const activeRouteThread =
    collapsed && routeRowThreadKey !== null
      ? (node.allThreads.find(
          (thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeRowThreadKey,
        ) ?? null)
      : null;

  return (
    <li
      data-testid="sidebar-thread-folder"
      data-folder-id={node.folder.id}
      data-folder-section={section}
      className={cn("list-none", node.depth === 0 ? "mt-1 first:mt-0" : "mt-0.5")}
    >
      <div
        ref={setDropRef}
        className={cn(
          "group/thread-folder relative flex h-8 items-center rounded-(--control-radius) transition-colors",
          isOver && "bg-primary/15 text-foreground ring-2 ring-inset ring-primary",
        )}
      >
        <button
          type="button"
          role="treeitem"
          tabIndex={-1}
          aria-expanded={!collapsed}
          onClick={() => onToggleCollapse(section, node.folder.id)}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) pr-12 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
          />
          <FolderGlyph folder={node.folder} open={!collapsed} />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground/90">
            {node.folder.name}
          </span>
          {isOver ? (
            <span className="shrink-0 rounded-sm bg-primary/15 px-1.5 py-0.5 text-2xs font-medium text-primary">
              Drop here
            </span>
          ) : null}
          {!isOver && collapsed && aggregateStatus !== null ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    data-testid="folder-aggregate-status"
                    data-status={aggregateStatus.kind}
                    aria-label={aggregateStatus.tooltip}
                    className="inline-flex shrink-0 items-center gap-1"
                  />
                }
              >
                <FolderAggregateIcon status={aggregateStatus} />
              </TooltipTrigger>
              <TooltipPopup side="right">{aggregateStatus.tooltip}</TooltipPopup>
            </Tooltip>
          ) : null}
          <span
            data-testid="folder-thread-count"
            className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground group-hover/thread-folder:invisible"
          >
            {node.totalCount}
          </span>
        </button>

        <div className="absolute inset-y-0 right-1 flex items-center gap-0.5 opacity-0 focus-within:opacity-100 group-hover/thread-folder:opacity-100 pointer-coarse:opacity-100">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  data-testid="folder-new-thread-button"
                  aria-label={`New thread in ${node.folder.name}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onNewThreadInFolder(node.folder, node.allThreads);
                  }}
                />
              }
            >
              <PlusIcon aria-hidden className="size-3.5" />
            </TooltipTrigger>
            <TooltipPopup side="top">New thread in {node.folder.name}</TooltipPopup>
          </Tooltip>
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={`Folder actions for ${node.folder.name}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                />
              }
            >
              <EllipsisIcon aria-hidden className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => onNewThreadInFolder(node.folder, node.allThreads)}>
                <SquarePenIcon className="size-3.5" />
                New thread in folder
              </MenuItem>
              <MenuSeparator />
              <MenuItem onClick={() => onCreateSubfolder(node.folder.id)}>
                <FolderPlusIcon className="size-3.5" />
                New subfolder…
              </MenuItem>
              <MenuItem onClick={() => onEditFolder(node.folder)}>
                <PencilIcon className="size-3.5" />
                Edit folder…
              </MenuItem>
              {node.allThreads.length > 0 && (section === "active" || section === "pinned") ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => onSettleFolder(node.allThreads)}>
                    <CircleCheckIcon className="size-3.5" />
                    Settle all ({node.allThreads.length})
                  </MenuItem>
                </>
              ) : null}
              {node.allThreads.length > 0 && section === "settled" ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => onUnsettleFolder(node.allThreads)}>
                    <Undo2Icon className="size-3.5" />
                    Reopen all ({node.allThreads.length})
                  </MenuItem>
                </>
              ) : null}
              {node.allThreads.length > 0 ? (
                <MenuItem onClick={() => onUngroupFolder(node.folder, node.allThreads)}>
                  <UngroupIcon className="size-3.5" />
                  Remove threads from folder
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem variant="destructive" onClick={() => onDeleteFolder(node.folder)}>
                <Trash2Icon className="size-3.5" />
                Delete folder
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {!collapsed ? (
        <ul
          role="group"
          className="ml-3 flex flex-col gap-px border-l border-sidebar-border/60 pl-1.5"
        >
          {node.children.map((child) => (
            <SidebarThreadFolderNode
              key={`${section}:${child.folder.id}`}
              node={child}
              section={section}
              toggledFolderKeys={toggledFolderKeys}
              routeRowThreadKey={routeRowThreadKey}
              onToggleCollapse={onToggleCollapse}
              onNewThreadInFolder={onNewThreadInFolder}
              onCreateSubfolder={onCreateSubfolder}
              onEditFolder={onEditFolder}
              onDeleteFolder={onDeleteFolder}
              onUngroupFolder={onUngroupFolder}
              onSettleFolder={onSettleFolder}
              onUnsettleFolder={onUnsettleFolder}
              renderThread={renderThread}
            />
          ))}
          {node.directThreads.map((thread) => renderThread(thread, section))}
          {node.children.length === 0 && node.directThreads.length === 0 ? (
            <li className="list-none px-2 py-1 text-2xs text-sidebar-muted-foreground/70">
              Drop threads here
            </li>
          ) : null}
        </ul>
      ) : activeRouteThread !== null ? (
        <ul
          role="group"
          className="ml-3 flex flex-col gap-px border-l border-sidebar-border/60 pl-1.5"
        >
          {renderThread(activeRouteThread, section)}
        </ul>
      ) : null}
    </li>
  );
});
