import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { ProjectId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  useQuietThreadProjection,
  useQuietThreadShell,
  useThreadShellsForProjectRefs,
} from "~/state/entities";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle, DialogTrigger } from "../ui/dialog";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function ThreadHistoryPanel({
  threadRef,
  projectId,
  onFork,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly onFork?: ((ids: ReadonlyArray<ThreadId>) => Promise<void>) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const sources = useQuietThreadProjection(threadRef)?.projection.thread.importedHistorySources;
  if (!onFork && !sources?.length) return null;
  return (
    <ThreadDetailsSection headingId="thread-details-history" title="History" showHeading={false}>
      {sources?.length ? (
        <ul aria-label="Imported history" className="space-y-1 px-3 py-1 text-xs">
          {sources.map((source) => (
            <ImportedHistoryLink
              key={source.threadId}
              threadRef={{ ...threadRef, threadId: source.threadId }}
            />
          ))}
        </ul>
      ) : null}
      {onFork ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger render={<Button size="xs" variant="ghost" />}>
            Fork with history…
          </DialogTrigger>
          <DialogPopup>
            <DialogTitle>Fork with history</DialogTitle>
            <DialogDescription>
              Choose up to four additional threads from this project. Their saved conversations
              provide context. The new thread starts from this thread's workspace.
            </DialogDescription>
            {open ? (
              <HistoryChoices
                threadRef={threadRef}
                projectId={projectId}
                onFork={(ids) => {
                  setOpen(false);
                  void onFork(ids);
                }}
              />
            ) : null}
          </DialogPopup>
        </Dialog>
      ) : null}
    </ThreadDetailsSection>
  );
}

function ImportedHistoryLink({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const shell = useQuietThreadShell(threadRef);
  return (
    <li>
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(threadRef)}
        className="block truncate text-muted-foreground hover:text-foreground"
      >
        {shell?.title ?? "Imported source thread"}
      </Link>
    </li>
  );
}

function HistoryChoices({
  threadRef,
  projectId,
  onFork,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly onFork: (ids: ReadonlyArray<ThreadId>) => void;
}) {
  const shells = useThreadShellsForProjectRefs([
    { environmentId: threadRef.environmentId, projectId },
  ]);
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>([]);
  const candidates = shells.filter(
    (thread) =>
      thread.id !== threadRef.threadId &&
      thread.archivedAt === null &&
      thread.lineage.relationshipToParent !== "subagent" &&
      thread.latestRun !== null,
  );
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
                disabled={selected.length === 4 && !selected.includes(thread.id)}
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...selected, thread.id]
                      : selected.filter((id) => id !== thread.id),
                  )
                }
              />
              <span>{thread.title}</span>
            </label>
          ))
        )}
      </div>
      <Button disabled={selected.length === 0} onClick={() => onFork(selected)}>
        Create fork
      </Button>
    </div>
  );
}
