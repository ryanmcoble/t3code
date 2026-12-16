import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  ModelSelection,
  ProjectId,
  ScopedThreadRef,
  ThreadCollaborationSelection,
} from "@t3tools/contracts";
import { useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { ProviderModelPicker } from "./ProviderModelPicker";

type Mode = ThreadCollaborationSelection["mode"];

/** Saves a collaboration change and reports the server's answer. */
export function useSaveCollaboration(
  threadRef: ScopedThreadRef,
  onError?: (message: string) => void,
) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Update collaboration mode");
  const save = async (selection: ThreadCollaborationSelection | null) => {
    if (saving) return false;
    setError(null);
    setSaving(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, collaboration: selection },
    }).finally(() => setSaving(false));
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      const message =
        cause instanceof Error
          ? cause.message
          : "Unable to confirm the collaboration setting. Check the connection and try again.";
      setError(message);
      onError?.(message);
    }
    return result._tag === "Success";
  };
  return { save, saving, error, setError };
}

/**
 * The composer's model picker, used to choose a Council peer or Orchestration worker.
 * Shows `fallback` (the thread's model) until a collaborator is chosen.
 */
export function CollaborationModelPicker(props: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId | null;
  readonly mode: Mode;
  readonly value: ModelSelection | null;
  readonly fallback: ModelSelection;
  readonly disabled?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly compact?: boolean;
  readonly triggerClassName?: string;
  readonly onSelect: (model: ModelSelection) => void;
}) {
  const { environmentId } = props.threadRef;
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const settings = useEnvironmentSettings(environmentId);
  const shown = props.value ?? props.fallback;
  const instanceEntries = providerInstanceEntriesFor(providers, settings, props.projectId);
  const modelOptionsByInstance = getCustomModelOptionsByInstance(
    settings,
    providers,
    shown.instanceId,
    shown.model,
  );
  const role = props.mode === "council" ? "Council peer" : "Orchestration worker";
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={shown.instanceId}
      model={shown.model}
      lockedProvider={null}
      instanceEntries={instanceEntries}
      modelOptionsByInstance={modelOptionsByInstance}
      isComposerOwned={false}
      triggerAriaLabel={`${role} model`}
      {...(props.value === null
        ? { triggerLabel: props.mode === "council" ? "Choose peer" : "Choose worker" }
        : {})}
      {...(props.compact === undefined ? {} : { compact: props.compact })}
      {...(props.disabled === undefined ? {} : { disabled: props.disabled })}
      {...(props.open === undefined ? {} : { open: props.open })}
      {...(props.onOpenChange === undefined ? {} : { onOpenChange: props.onOpenChange })}
      {...(props.triggerClassName === undefined
        ? {}
        : { triggerClassName: props.triggerClassName })}
      onInstanceModelChange={(instanceId, model) => props.onSelect({ instanceId, model })}
    />
  );
}

/** The collaborator's model beside the composer's own picker while Council or Orchestration is on. */
export function ComposerCollaborationPicker({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const { save, saving } = useSaveCollaboration(threadRef, (message) =>
    toastManager.add({ type: "error", title: "Collaborator not changed", description: message }),
  );
  const collaboration = thread?.collaboration;
  if (!thread || !collaboration) return null;
  return (
    <div className="flex min-w-0 shrink items-center gap-1">
      <span className="shrink-0 text-xs text-muted-foreground">
        {collaboration.mode === "council" ? "Peer" : "Worker"}
      </span>
      <CollaborationModelPicker
        threadRef={threadRef}
        projectId={thread.projectId}
        mode={collaboration.mode}
        value={collaboration.model}
        fallback={thread.modelSelection}
        disabled={saving}
        compact
        onSelect={(model) => void save({ mode: collaboration.mode, model })}
      />
    </div>
  );
}
