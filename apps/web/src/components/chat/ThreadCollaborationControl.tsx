import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Link } from "@tanstack/react-router";
import type { ScopedThreadRef, ThreadCollaborationSelection } from "@t3tools/contracts";
import { isCouncilPeerThreadId } from "@t3tools/shared/council";
import { ChevronRightIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectTrigger, SelectItem, SelectPopup } from "../ui/select";
import { CollaborationModelChoices } from "./CollaborationModelChoices";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

type Mode = ThreadCollaborationSelection["mode"];
const labels = { council: "Council", orchestration: "Orchestration", off: "Off" };

export function ThreadCollaborationControl({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const collaboration = thread?.collaboration;
  const [picking, setPicking] = useState<Mode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Update collaboration mode");
  const save = async (selection: ThreadCollaborationSelection | null) => {
    if (saving) return;
    setError(null);
    setSaving(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, collaboration: selection },
    }).finally(() => setSaving(false));
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to confirm the collaboration setting. Check the connection and try again.",
      );
    }
    if (result._tag === "Success") setPicking(null);
  };
  if (!thread) return null;
  if (isCouncilPeerThreadId(threadRef.threadId)) {
    return (
      <ThreadDetailsSection
        headingId="thread-details-collaboration"
        title="Collaboration"
        showHeading={false}
      >
        <p className="flex items-center gap-2 px-4 py-1.5 text-xs text-muted-foreground">
          <UsersIcon className="size-3.5 shrink-0" aria-hidden />
          Council peer. Its lead thread manages it and sets its permissions.
        </p>
      </ThreadDetailsSection>
    );
  }
  const mode = collaboration?.mode ?? "off";
  return (
    <ThreadDetailsSection
      headingId="thread-details-collaboration"
      title="Collaboration"
      showHeading={false}
    >
      <details className="group/collab px-2">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted">
          <UsersIcon className="size-3.5 shrink-0" aria-hidden />
          Collaboration <span className="text-muted-foreground">· {labels[mode]}</span>
          <ChevronRightIcon
            className="ml-auto size-3.5 shrink-0 group-open/collab:rotate-90"
            aria-hidden
          />
        </summary>
        <div
          data-thread-collaboration-settings
          className="grid grid-cols-[3rem_minmax(0,1fr)] items-center gap-2 px-2 py-1.5 text-xs"
        >
          <span>Mode</span>
          <Select<Mode | "off">
            value={mode}
            disabled={saving}
            onValueChange={(value) => {
              setError(null);
              if (value === "off") void save(null);
              else if (value) setPicking(value);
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
          {collaboration ? (
            <>
              <span>{mode === "council" ? "Peer" : "Worker"}</span>
              <Button
                size="xs"
                variant="outline"
                disabled={saving}
                onClick={() => {
                  setError(null);
                  setPicking(collaboration.mode);
                }}
              >
                <span className="truncate">{collaboration.model.model}</span>
              </Button>
            </>
          ) : null}
          {!picking && error ? (
            <p className="col-span-2 text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {collaboration?.mode === "council" ? (
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                ...threadRef,
                threadId: collaboration.peerThreadId,
              })}
              className="col-start-2 text-muted-foreground hover:underline"
            >
              Open peer thread
            </Link>
          ) : null}
        </div>
      </details>
      <Dialog
        open={picking !== null}
        onOpenChange={(value) => {
          if (!value && !saving) {
            setError(null);
            setPicking(null);
          }
        }}
      >
        <DialogPopup>
          <DialogTitle>
            {picking === "council" ? "Choose a Council peer" : "Choose a worker"}
          </DialogTitle>
          <DialogDescription>
            {picking === "council"
              ? "Both models receive each prompt unless you select Lead or Peer. Attachments go to Lead only."
              : "Your current model stays in charge and delegates tasks to this worker."}
          </DialogDescription>
          {saving ? (
            <p role="status" className="text-sm text-muted-foreground">
              Saving mode…
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {picking && !saving ? (
            <CollaborationModelChoices
              environmentId={threadRef.environmentId}
              onSelect={(model) => void save({ mode: picking, model })}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </ThreadDetailsSection>
  );
}
