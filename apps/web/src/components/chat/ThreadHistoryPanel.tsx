import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isCouncilPeerThreadId, MAX_THREAD_HISTORY_SOURCES } from "@t3tools/shared/council";
import { XIcon } from "lucide-react";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { ProjectId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadShellsForProjectRefs,
} from "~/state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function ThreadHistoryPanel({
  threadRef,
  projectId,
  canOperate,
  onFork,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly canOperate: boolean;
  readonly onFork?: ((ids: ReadonlyArray<ThreadId>) => Promise<void>) | undefined;
}) {
  const [dialog, setDialog] = useState<"merge" | "fork" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Merge threads");
  if (!thread) return null;
  const councilPeer =
    thread.collaboration?.mode === "council" ? thread.collaboration.peerThreadId : null;
  // The Council partner is managed by Collaboration, not listed as merged history.
  const sources = (thread.importedHistorySources ?? []).filter(
    (source) => source.threadId !== councilPeer && !isCouncilPeerThreadId(source.threadId),
  );
  const canMerge = canOperate && !isCouncilPeerThreadId(threadRef.threadId);
  const save = async (historySources: {
    readonly add?: ReadonlyArray<ThreadId>;
    readonly remove?: ReadonlyArray<ThreadId>;
    readonly merge?: boolean;
  }) => {
    if (saving) return false;
    setError(null);
    setSaving(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, historySources },
    }).finally(() => setSaving(false));
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : "Unable to update merged threads.");
    }
    return result._tag === "Success";
  };
  if (!onFork && !canMerge && sources.length === 0) return null;
  return (
    <ThreadDetailsSection headingId="thread-details-history" title="History" showHeading={false}>
      {sources.length ? (
        <div className="px-3 py-1 text-xs">
          <p className="pb-1 text-muted-foreground">Merged threads</p>
          <ul aria-label="Merged threads" className="space-y-1">
            {sources.map((source) => (
              <ImportedHistoryLink
                key={source.threadId}
                threadRef={{ ...threadRef, threadId: source.threadId }}
                onRemove={canMerge ? () => void save({ remove: [source.threadId] }) : undefined}
                disabled={saving}
              />
            ))}
          </ul>
        </div>
      ) : null}
      {error ? (
        <p className="px-3 py-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1 px-1">
        {canMerge ? (
          <Dialog
            open={dialog === "merge"}
            onOpenChange={(open) => setDialog(open ? "merge" : null)}
          >
            <DialogTrigger render={<Button size="xs" variant="ghost" disabled={saving} />}>
              Merge threads into this…
            </DialogTrigger>
            <DialogPopup>
              <DialogTitle>Merge threads into this one</DialogTitle>
              <DialogDescription>
                The threads you choose move into this one and leave the sidebar. On your next
                message, the agent gets their saved conversations and can search them. Restore a
                merged thread here anytime.
              </DialogDescription>
              {dialog === "merge" ? (
                <HistoryChoices
                  threadRef={threadRef}
                  projectId={projectId}
                  exclude={councilPeer}
                  merged={sources.map((source) => source.threadId)}
                  limit={MAX_THREAD_HISTORY_SOURCES}
                  action={saving ? "Merging…" : "Merge threads"}
                  disabled={saving}
                  onSubmit={async (ids) => {
                    if (await save({ add: ids, merge: true })) setDialog(null);
                  }}
                />
              ) : null}
              {dialog === "merge" && error ? (
                <p className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
            </DialogPopup>
          </Dialog>
        ) : null}
        {onFork ? (
          <Dialog open={dialog === "fork"} onOpenChange={(open) => setDialog(open ? "fork" : null)}>
            <DialogTrigger render={<Button size="xs" variant="ghost" />}>
              Fork with history…
            </DialogTrigger>
            <DialogPopup>
              <DialogTitle>Fork with history</DialogTitle>
              <DialogDescription>
                Choose up to four additional threads from this project. Their saved conversations
                provide context. The new thread starts from this thread's workspace.
              </DialogDescription>
              {dialog === "fork" ? (
                <HistoryChoices
                  threadRef={threadRef}
                  projectId={projectId}
                  exclude={councilPeer}
                  merged={[]}
                  limit={4}
                  action="Create fork"
                  disabled={false}
                  onSubmit={(ids) => {
                    setDialog(null);
                    void onFork(ids);
                  }}
                />
              ) : null}
            </DialogPopup>
          </Dialog>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}

function ImportedHistoryLink({
  threadRef,
  onRemove,
  disabled,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onRemove: (() => void) | undefined;
  readonly disabled: boolean;
}) {
  const shell = useQuietThreadShell(threadRef);
  const title = shell?.title ?? "Imported source thread";
  return (
    <li className="flex items-center gap-1">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(threadRef)}
        className="min-w-0 flex-1 truncate text-muted-foreground hover:text-foreground"
      >
        {title}
      </Link>
      {onRemove ? (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={`Restore ${title}`}
          title="Restore this thread to the sidebar. History already sent stays here."
          disabled={disabled}
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </Button>
      ) : null}
    </li>
  );
}

function HistoryChoices({
  threadRef,
  projectId,
  exclude,
  merged,
  limit,
  action,
  disabled,
  onSubmit,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly exclude: ThreadId | null;
  readonly merged: ReadonlyArray<ThreadId>;
  readonly limit: number;
  readonly action: string;
  readonly disabled: boolean;
  readonly onSubmit: (ids: ReadonlyArray<ThreadId>) => void;
}) {
  const shells = useThreadShellsForProjectRefs([
    { environmentId: threadRef.environmentId, projectId },
  ]);
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>([]);
  const candidates = shells.filter(
    (thread) =>
      thread.id !== threadRef.threadId &&
      thread.id !== exclude &&
      !isCouncilPeerThreadId(thread.id) &&
      thread.archivedAt === null &&
      thread.lineage.relationshipToParent !== "subagent" &&
      thread.latestRun !== null,
  );
  // Re-merging a source refreshes it without taking another slot.
  const used = merged.length + selected.filter((id) => !merged.includes(id)).length;
  return (
    <div className="space-y-3">
      <div className="max-h-60 space-y-1 overflow-auto">
        {candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">No other threads with saved work.</p>
        ) : (
          candidates.map((thread) => (
            <label key={thread.id} className="flex items-center gap-2 rounded-md px-2 py-1 text-sm">
              <input
                type="checkbox"
                checked={selected.includes(thread.id)}
                disabled={
                  !selected.includes(thread.id) && !merged.includes(thread.id) && used >= limit
                }
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...selected, thread.id]
                      : selected.filter((id) => id !== thread.id),
                  )
                }
              />
              <span className="min-w-0 truncate">{thread.title}</span>
              {merged.includes(thread.id) ? (
                <span className="shrink-0 text-xs text-muted-foreground">Merged</span>
              ) : null}
            </label>
          ))
        )}
      </div>
      <Button disabled={disabled || selected.length === 0} onClick={() => onSubmit(selected)}>
        {action}
      </Button>
    </div>
  );
}
