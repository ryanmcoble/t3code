import { Link } from "@tanstack/react-router";
import type {
  ModelSelection,
  ScopedThreadRef,
  ThreadCollaborationSelection,
} from "@t3tools/contracts";
import {
  collaborationModels,
  councilPeersOf,
  formatModelSelectionOptions,
  isCouncilPeerThreadId,
  MAX_COLLABORATION_MODELS,
} from "@t3tools/shared/council";
import { ChevronRightIcon, ExternalLinkIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useQuietThreadProjection } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  buildCollaborationSelection,
  CollaborationModelPicker,
  useSaveCollaboration,
} from "./CollaborationModelPicker";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

type Mode = ThreadCollaborationSelection["mode"];
const labels = { council: "Council", orchestration: "Orchestration", off: "Off" };

export function ThreadCollaborationControl({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const collaboration = thread?.collaboration;
  // A mode chosen in the menu waits here until its first model is picked.
  const [pickingMode, setPickingMode] = useState<Mode | null>(null);
  const [addingAnother, setAddingAnother] = useState(false);
  const { save, saving, error, setError } = useSaveCollaboration(threadRef);
  if (!thread) return null;
  if (isCouncilPeerThreadId(threadRef.threadId)) {
    const leadThreadId = thread.lineage.parentThreadId;
    return (
      <ThreadDetailsSection
        headingId="thread-details-collaboration"
        title="Collaboration"
        showHeading={false}
      >
        <p className="flex flex-wrap items-center gap-1.5 px-4 py-1.5 text-xs text-muted-foreground">
          <UsersIcon className="size-3.5 shrink-0" aria-hidden />
          <span>Council peer managed by its</span>
          {leadThreadId ? (
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                environmentId: threadRef.environmentId,
                threadId: leadThreadId,
              })}
              className="font-medium text-foreground underline underline-offset-2 hover:text-foreground/80"
            >
              lead thread
            </Link>
          ) : (
            <span>lead thread</span>
          )}
          <span>.</span>
        </p>
      </ThreadDetailsSection>
    );
  }
  const mode = pickingMode ?? collaboration?.mode ?? "off";
  const savedModels = collaboration ? collaborationModels(collaboration) : [];
  const councilPeers = collaboration?.mode === "council" ? councilPeersOf(collaboration) : [];
  const roleLabel = mode === "council" ? "Peer" : "Worker";

  const summaryDetail = (() => {
    if (!collaboration || savedModels.length === 0) return "";
    if (savedModels.length === 1) {
      const only = savedModels[0]!;
      const opts = formatModelSelectionOptions(only);
      return opts ? ` · ${only.model} (${opts})` : ` · ${only.model}`;
    }
    return ` · ${savedModels.length} ${collaboration.mode === "council" ? "peers" : "workers"}`;
  })();

  const saveModels = (nextMode: Mode, nextModels: ReadonlyArray<ModelSelection>) =>
    save(buildCollaborationSelection(nextMode, nextModels));

  return (
    <ThreadDetailsSection
      headingId="thread-details-collaboration"
      title="Collaboration"
      showHeading={false}
    >
      <details className="group/collab px-2">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted">
          <UsersIcon className="size-3.5 shrink-0" aria-hidden />
          Collaboration{" "}
          <span className="truncate text-muted-foreground">
            · {labels[collaboration?.mode ?? "off"]}
            {summaryDetail}
          </span>
          <ChevronRightIcon
            className="ml-auto size-3.5 shrink-0 group-open/collab:rotate-90"
            aria-hidden
          />
        </summary>
        <div data-thread-collaboration-settings className="grid gap-2 px-2 py-1.5 text-xs">
          <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
            <span>Mode</span>
            <Select<Mode | "off">
              value={mode}
              disabled={saving}
              onValueChange={(value) => {
                setError(null);
                setAddingAnother(false);
                if (value === "off") {
                  setPickingMode(null);
                  if (collaboration) void save(null);
                } else if (value && value !== collaboration?.mode) {
                  setPickingMode(value);
                } else {
                  setPickingMode(null);
                }
              }}
            >
              <SelectTrigger size="compact" aria-label="Collaboration mode">
                {labels[mode]}
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="off">Off</SelectItem>
                <SelectItem value="council">Council</SelectItem>
                <SelectItem value="orchestration">Orchestration</SelectItem>
              </SelectPopup>
            </Select>
          </div>

          {mode !== "off" && pickingMode !== null ? (
            <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
              <span>{roleLabel}</span>
              <div className="min-w-0">
                <CollaborationModelPicker
                  key={pickingMode}
                  threadRef={threadRef}
                  projectId={thread.projectId}
                  mode={pickingMode}
                  value={null}
                  fallback={thread.modelSelection}
                  disabled={saving}
                  compact
                  showOptions={false}
                  open
                  onOpenChange={(open) => {
                    if (!open && !saving) setPickingMode(null);
                  }}
                  onSelect={(model) => {
                    void saveModels(pickingMode, [model]).then((saved) => {
                      if (saved) setPickingMode(null);
                    });
                  }}
                />
              </div>
            </div>
          ) : null}

          {mode !== "off" && pickingMode === null ? (
            <div className="grid gap-2">
              {(() => {
                const seenKeys = new Map<string, number>();
                return savedModels.map((entry, index) => {
                  const peer = councilPeers[index];
                  const base =
                    peer?.peerThreadId ??
                    `${entry.instanceId}:${entry.model}:${JSON.stringify(entry.options ?? [])}`;
                  const occurrence = (seenKeys.get(base) ?? 0) + 1;
                  seenKeys.set(base, occurrence);
                  const rowKey = `${base}#${occurrence}`;
                  return (
                    <div
                      key={rowKey}
                      className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] items-start gap-2"
                    >
                      <span className="pt-1.5 text-muted-foreground">
                        {savedModels.length > 1 ? `${roleLabel} ${index + 1}` : roleLabel}
                      </span>
                      <div className="min-w-0">
                        <CollaborationModelPicker
                          threadRef={threadRef}
                          projectId={thread.projectId}
                          mode={mode}
                          value={entry}
                          fallback={thread.modelSelection}
                          disabled={saving}
                          compact
                          onSelect={(nextModel) => {
                            const nextModels = savedModels.map((existing, idx) =>
                              idx === index ? nextModel : existing,
                            );
                            void saveModels(mode, nextModels);
                          }}
                        />
                      </div>
                      <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                        {peer ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Link
                                  to="/$environmentId/$threadId"
                                  params={buildThreadRouteParams({
                                    ...threadRef,
                                    threadId: peer.peerThreadId,
                                  })}
                                  aria-label={`Open ${roleLabel.toLowerCase()} ${index + 1} thread`}
                                  className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                                />
                              }
                            >
                              <ExternalLinkIcon className="size-3" aria-hidden />
                            </TooltipTrigger>
                            <TooltipPopup side="top">Open peer thread</TooltipPopup>
                          </Tooltip>
                        ) : null}
                        {savedModels.length > 1 ? (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={saving}
                                  aria-label={`Remove ${roleLabel.toLowerCase()} ${index + 1}`}
                                  onClick={() => {
                                    const nextModels = savedModels.filter(
                                      (_, idx) => idx !== index,
                                    );
                                    void saveModels(mode, nextModels);
                                  }}
                                />
                              }
                            >
                              <XIcon className="size-3" aria-hidden />
                            </TooltipTrigger>
                            <TooltipPopup side="top">
                              Remove {roleLabel.toLowerCase()} {index + 1}
                            </TooltipPopup>
                          </Tooltip>
                        ) : null}
                      </div>
                    </div>
                  );
                });
              })()}

              {addingAnother ? (
                <div className="grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-2">
                  <span className="text-muted-foreground">
                    {roleLabel} {savedModels.length + 1}
                  </span>
                  <div className="min-w-0">
                    <CollaborationModelPicker
                      threadRef={threadRef}
                      projectId={thread.projectId}
                      mode={mode}
                      value={null}
                      fallback={thread.modelSelection}
                      disabled={saving}
                      compact
                      showOptions={false}
                      open
                      onOpenChange={(open) => {
                        if (!open && !saving) setAddingAnother(false);
                      }}
                      onSelect={(nextModel) => {
                        void saveModels(mode, [...savedModels, nextModel]).then((saved) => {
                          if (saved) setAddingAnother(false);
                        });
                      }}
                    />
                  </div>
                </div>
              ) : savedModels.length < MAX_COLLABORATION_MODELS ? (
                <div className="pl-16">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setAddingAnother(true)}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    Add {roleLabel.toLowerCase()}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {saving ? (
            <p role="status" className="text-muted-foreground">
              Saving…
            </p>
          ) : null}
          {error ? (
            <p className="text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {mode === "council" && !pickingMode ? (
            <p className="text-muted-foreground">
              All models get each message unless you address @lead, @peer, or @peer1-@peer
              {Math.max(2, savedModels.length)}. Adding a peer keeps existing peers running.
            </p>
          ) : null}
          {mode === "orchestration" && !pickingMode ? (
            <p className="text-muted-foreground">
              Your current model stays in charge and can delegate tasks to any configured worker
              using its selected model options.
            </p>
          ) : null}
        </div>
      </details>
    </ThreadDetailsSection>
  );
}
