import type { ThreadId } from "@t3tools/contracts";
import { MAX_THREAD_HISTORY_SOURCES } from "@t3tools/shared/council";
import { CheckIcon, FolderIcon, GitBranchIcon, LayersIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand";

import { cn } from "~/lib/utils";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

export interface MergeCandidate {
  readonly id: ThreadId;
  readonly title: string;
  readonly branch?: string | null;
  readonly folderName?: string | null;
  readonly settled?: boolean;
  readonly alreadyMerged?: boolean;
}

type TargetRequest = {
  readonly kind: "target";
  readonly threads: ReadonlyArray<MergeCandidate>;
  readonly resolve: (keep: ThreadId | null) => void;
};

type SourcesRequest = {
  readonly kind: "sources";
  readonly targetTitle: string;
  readonly candidates: ReadonlyArray<MergeCandidate>;
  readonly mergedIds: ReadonlyArray<ThreadId>;
  readonly limit: number;
  readonly resolve: (sources: ReadonlyArray<ThreadId> | null) => void;
};

type MergeDialogRequest = TargetRequest | SourcesRequest;

const useRequest = create<{ request: MergeDialogRequest | null }>(() => ({ request: null }));

/** Asks which selected thread to keep; the others are merged into it. */
export function requestMergeTarget(
  threads: ReadonlyArray<MergeCandidate>,
): Promise<ThreadId | null> {
  const prev = useRequest.getState().request;
  if (prev) prev.resolve(null);
  return new Promise((resolve) =>
    useRequest.setState({ request: { kind: "target", threads, resolve } }),
  );
}

/** Opens the searchable picker to select threads to merge into a specific target thread. */
export function requestMergeSources(options: {
  readonly targetTitle: string;
  readonly candidates: ReadonlyArray<MergeCandidate>;
  readonly mergedIds?: ReadonlyArray<ThreadId>;
  readonly limit?: number;
}): Promise<ReadonlyArray<ThreadId> | null> {
  const prev = useRequest.getState().request;
  if (prev) prev.resolve(null);
  return new Promise((resolve) =>
    useRequest.setState({
      request: {
        kind: "sources",
        targetTitle: options.targetTitle,
        candidates: options.candidates,
        mergedIds: options.mergedIds ?? [],
        limit: options.limit ?? MAX_THREAD_HISTORY_SOURCES,
        resolve,
      },
    }),
  );
}

function finishTarget(keep: ThreadId | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  if (request?.kind === "target") request.resolve(keep);
  else request?.resolve(null);
}

function finishSources(sources: ReadonlyArray<ThreadId> | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  if (request?.kind === "sources") request.resolve(sources);
  else request?.resolve(null);
}

export function MergeThreadsDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves a pending merge request with null when the host unmounts
  useEffect(() => () => finishTarget(null), []);
  if (!request) return null;
  if (request.kind === "target") {
    return <MergeTargetDialog threads={request.threads} />;
  }
  return (
    <MergeThreadsPickerDialog
      open
      title={`Merge into "${request.targetTitle}"`}
      description="Choose threads to merge into this one. Merged threads leave the sidebar and their saved conversations become available on your next message. You can restore them anytime from Thread Details."
      candidates={request.candidates}
      mergedIds={request.mergedIds}
      limit={request.limit}
      actionLabel="Merge threads"
      onOpenChange={(open) => {
        if (!open) finishSources(null);
      }}
      onSubmit={(ids) => finishSources(ids)}
    />
  );
}

function MergeTargetDialog({ threads }: { readonly threads: ReadonlyArray<MergeCandidate> }) {
  const [keep, setKeep] = useState<ThreadId>(threads[0]!.id);
  const others = threads.length - 1;
  return (
    <Dialog open onOpenChange={(open) => !open && finishTarget(null)}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Merge {threads.length} threads</DialogTitle>
          <DialogDescription>
            Choose the thread to keep. The{" "}
            {others === 1 ? "other thread moves" : `other ${others} move`} into it and leaves the
            sidebar. On your next message, the agent gets their saved conversations and can search
            them. You can restore merged threads from Thread Details.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset className="grid gap-1.5" aria-label="Thread to keep">
            {threads.map((thread) => {
              const selected = keep === thread.id;
              return (
                <label
                  key={thread.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-sm transition-colors",
                    selected
                      ? "border-primary/50 bg-primary/10 text-foreground"
                      : "border-border/60 bg-background hover:bg-accent/50",
                  )}
                >
                  <input
                    type="radio"
                    name="merge-keep"
                    checked={selected}
                    onChange={() => setKeep(thread.id)}
                    className="sr-only"
                  />
                  <span
                    className={cn(
                      "flex size-4 shrink-0 items-center justify-center rounded-full border",
                      selected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40",
                    )}
                    aria-hidden
                  >
                    {selected ? <CheckIcon className="size-2.5" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{thread.title}</span>
                  {selected ? <Badge variant="secondary">Keep</Badge> : null}
                </label>
              );
            })}
          </fieldset>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={() => finishTarget(null)}>
            Cancel
          </Button>
          <Button onClick={() => finishTarget(keep)}>Merge threads</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function MergeThreadsPickerDialog({
  open,
  title,
  description,
  candidates,
  mergedIds,
  limit,
  actionLabel,
  submitting = false,
  error = null,
  onOpenChange,
  onSubmit,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: string;
  readonly candidates: ReadonlyArray<MergeCandidate>;
  readonly mergedIds: ReadonlyArray<ThreadId>;
  readonly limit: number;
  readonly actionLabel: string;
  readonly submitting?: boolean;
  readonly error?: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (ids: ReadonlyArray<ThreadId>) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        {open ? (
          <MergeThreadsPickerContent
            title={title}
            description={description}
            candidates={candidates}
            mergedIds={mergedIds}
            limit={limit}
            actionLabel={actionLabel}
            submitting={submitting}
            error={error}
            onCancel={() => onOpenChange(false)}
            onSubmit={onSubmit}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function MergeThreadsPickerContent({
  title,
  description,
  candidates,
  mergedIds,
  limit,
  actionLabel,
  submitting,
  error,
  onCancel,
  onSubmit,
}: {
  readonly title: string;
  readonly description: string;
  readonly candidates: ReadonlyArray<MergeCandidate>;
  readonly mergedIds: ReadonlyArray<ThreadId>;
  readonly limit: number;
  readonly actionLabel: string;
  readonly submitting: boolean;
  readonly error: string | null;
  readonly onCancel: () => void;
  readonly onSubmit: (ids: ReadonlyArray<ThreadId>) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>([]);

  const mergedSet = new Set(mergedIds);
  const selectedSet = new Set(selected);
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate] as const));
  // Re-merging a source refreshes it without taking another slot.
  const used = mergedIds.length + selected.filter((id) => !mergedSet.has(id)).length;
  const remaining = Math.max(0, limit - used);

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filtered =
    terms.length === 0
      ? candidates
      : candidates.filter((candidate) => {
          const haystack = [
            candidate.title,
            candidate.branch ?? "",
            candidate.folderName ?? "",
            candidate.settled ? "settled" : "active",
          ]
            .join(" ")
            .toLowerCase();
          return terms.every((term) => haystack.includes(term));
        });

  const toggle = (id: ThreadId) => {
    if (selectedSet.has(id)) {
      setSelected((current) => current.filter((candidate) => candidate !== id));
      return;
    }
    if (!mergedSet.has(id) && used >= limit) return;
    setSelected((current) => [...current, id]);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <span className="flex items-center gap-2">
            <LayersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{title}</span>
          </span>
        </DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1">
              <Input
                autoFocus
                value={query}
                disabled={submitting}
                placeholder="Search threads by title, branch, or folder..."
                aria-label="Search threads to merge"
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </div>
            {query.length > 0 ? (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="Clear search"
                onClick={() => setQuery("")}
              >
                <XIcon className="size-3.5" aria-hidden />
              </Button>
            ) : null}
          </div>

          {selected.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {selected.map((id) => {
                const candidate = byId.get(id);
                if (!candidate) return null;
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={submitting}
                    onClick={() => toggle(id)}
                    className="inline-flex max-w-full items-center gap-1 rounded-md border border-primary/40 bg-primary/10 px-2 py-0.5 text-xs text-foreground hover:bg-primary/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="max-w-44 truncate">{candidate.title}</span>
                    <XIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="max-h-72 overflow-y-auto rounded-lg border border-border/70 bg-background/60 p-1">
            {candidates.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                No other threads with saved work in this project.
              </p>
            ) : filtered.length === 0 ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                No threads match "{query.trim()}".
              </p>
            ) : (
              <div className="grid gap-0.5" role="listbox" aria-multiselectable="true">
                {filtered.map((candidate) => {
                  const isSelected = selectedSet.has(candidate.id);
                  const isMerged = mergedSet.has(candidate.id) || candidate.alreadyMerged === true;
                  const disabled = submitting || (!isSelected && !isMerged && used >= limit);
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={disabled}
                      onClick={() => toggle(candidate.id)}
                      className={cn(
                        "flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isSelected
                          ? "bg-primary/10 text-foreground"
                          : "hover:bg-accent/60 text-foreground",
                        disabled && "cursor-not-allowed opacity-50",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                          isSelected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-muted-foreground/40 bg-background",
                        )}
                        aria-hidden
                      >
                        {isSelected ? <CheckIcon className="size-3" /> : null}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="truncate text-sm font-medium">{candidate.title}</span>
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {candidate.folderName ? (
                            <span className="inline-flex items-center gap-1">
                              <FolderIcon className="size-3 shrink-0" aria-hidden />
                              {candidate.folderName}
                            </span>
                          ) : null}
                          {candidate.branch ? (
                            <span className="inline-flex items-center gap-1 font-mono">
                              <GitBranchIcon className="size-3 shrink-0" aria-hidden />
                              {candidate.branch}
                            </span>
                          ) : null}
                          {candidate.settled ? <span>Settled</span> : null}
                        </span>
                      </span>
                      {isMerged ? (
                        <Badge variant="outline" className="shrink-0">
                          Merged
                        </Badge>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {selected.length === 0
                ? "Select one or more threads"
                : `${selected.length} thread${selected.length === 1 ? "" : "s"} selected`}
            </span>
            <span>
              {remaining === 0 ? `Limit reached (${limit})` : `${used} / ${limit} slots used`}
            </span>
          </div>

          {error ? (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button type="button" variant="outline" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          disabled={submitting || selected.length === 0}
          onClick={() => onSubmit(selected)}
        >
          {submitting
            ? "Merging…"
            : selected.length > 0
              ? `${actionLabel} (${selected.length})`
              : actionLabel}
        </Button>
      </DialogFooter>
    </>
  );
}
