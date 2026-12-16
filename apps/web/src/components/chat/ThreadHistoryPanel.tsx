import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  councilPeersOf,
  isCouncilPeerThreadId,
  MAX_THREAD_HISTORY_SOURCES,
} from "@t3tools/shared/council";
import { XIcon } from "lucide-react";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { ProjectId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadShellsForProjectRefs,
} from "~/state/entities";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { MergeThreadsPickerDialog, type MergeCandidate } from "../MergeThreadsDialog";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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
  const shells = useThreadShellsForProjectRefs([
    { environmentId: threadRef.environmentId, projectId },
  ]);
  const folders = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.threadFolders,
  );
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Merge threads");
  if (!thread) return null;

  const councilPeerIds = new Set(
    thread.collaboration?.mode === "council"
      ? councilPeersOf(thread.collaboration).map((peer) => peer.peerThreadId)
      : [],
  );
  const folderNameById = new Map(folders.map((folder) => [folder.id, folder.name] as const));

  // Council partners are managed by Collaboration, not listed as merged history.
  const sources = (thread.importedHistorySources ?? []).filter(
    (source) => !councilPeerIds.has(source.threadId) && !isCouncilPeerThreadId(source.threadId),
  );
  const mergedIds = sources.map((source) => source.threadId);
  const canMerge = canOperate && !isCouncilPeerThreadId(threadRef.threadId);

  const candidates: ReadonlyArray<MergeCandidate> = shells
    .filter(
      (candidate) =>
        candidate.id !== threadRef.threadId &&
        !councilPeerIds.has(candidate.id) &&
        !isCouncilPeerThreadId(candidate.id) &&
        candidate.archivedAt === null &&
        candidate.lineage.relationshipToParent !== "subagent" &&
        candidate.latestRun !== null,
    )
    .map((candidate) => ({
      id: candidate.id,
      title: candidate.title,
      branch: candidate.branch,
      folderName: candidate.folderId ? (folderNameById.get(candidate.folderId) ?? null) : null,
      settled: candidate.settledOverride === "settled",
      alreadyMerged: mergedIds.includes(candidate.id),
    }));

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
      {error && dialog === null ? (
        <p className="px-3 py-1 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1 px-1">
        {canMerge ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setError(null);
                setDialog("merge");
              }}
            >
              Merge threads into this…
            </Button>
            <MergeThreadsPickerDialog
              open={dialog === "merge"}
              title="Merge threads into this one"
              description="The threads you choose move into this one and leave the sidebar. On your next message, the agent gets their saved conversations and can search them. Restore a merged thread here anytime."
              candidates={candidates}
              mergedIds={mergedIds}
              limit={MAX_THREAD_HISTORY_SOURCES}
              actionLabel="Merge threads"
              submitting={saving}
              error={error}
              onOpenChange={(open) => setDialog(open ? "merge" : null)}
              onSubmit={(ids) => {
                void save({ add: ids, merge: true }).then((ok) => {
                  if (ok) setDialog(null);
                });
              }}
            />
          </>
        ) : null}
        {onFork ? (
          <>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setError(null);
                setDialog("fork");
              }}
            >
              Fork with history…
            </Button>
            <MergeThreadsPickerDialog
              open={dialog === "fork"}
              title="Fork with history"
              description="Choose up to four additional threads from this project. Their saved conversations provide context. The new thread starts from this thread's workspace."
              candidates={candidates}
              mergedIds={[]}
              limit={4}
              actionLabel="Create fork"
              onOpenChange={(open) => setDialog(open ? "fork" : null)}
              onSubmit={(ids) => {
                setDialog(null);
                void onFork(ids);
              }}
            />
          </>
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
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Restore ${title}`}
                disabled={disabled}
                onClick={onRemove}
              />
            }
          >
            <XIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="left">
            Restore this thread to the sidebar. History already sent stays here.
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </li>
  );
}
