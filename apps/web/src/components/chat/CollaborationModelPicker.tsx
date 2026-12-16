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
import { collaborationModels, MAX_COLLABORATION_MODELS } from "@t3tools/shared/council";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderModelPicker } from "./ProviderModelPicker";
import { TraitsPicker } from "./TraitsPicker";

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

export function buildCollaborationSelection(
  mode: Mode,
  models: ReadonlyArray<ModelSelection>,
): ThreadCollaborationSelection | null {
  if (models.length === 0) return null;
  const clamped = models.slice(0, MAX_COLLABORATION_MODELS);
  return {
    mode,
    model: clamped[0]!,
    models: clamped,
  };
}

/**
 * The composer's model picker + TraitsPicker (reasoning level, fast mode, etc.),
 * used to choose and configure each Council peer or Orchestration worker.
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
  readonly showOptions?: boolean;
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
  const activeProvider = providers.find((candidate) => candidate.instanceId === shown.instanceId);
  const role = props.mode === "council" ? "Council peer" : "Orchestration worker";
  const showOptions = (props.showOptions ?? true) && props.value !== null && activeProvider != null;

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <div className="min-w-0">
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
          onInstanceModelChange={(instanceId, model) =>
            props.onSelect({
              instanceId,
              model,
              ...(props.value !== null &&
              props.value.instanceId === instanceId &&
              props.value.model === model &&
              props.value.options
                ? { options: props.value.options }
                : {}),
            })
          }
        />
      </div>
      {showOptions ? (
        <TraitsPicker
          provider={activeProvider.driver}
          instanceId={shown.instanceId}
          models={activeProvider.models}
          model={shown.model}
          modelOptions={shown.options ?? []}
          allowPromptInjectedEffort={false}
          planModeEnabled={false}
          isComposerOwned={false}
          size="xs"
          disabled={props.disabled ?? false}
          onModelOptionsChange={(nextOptions) =>
            props.onSelect({
              instanceId: shown.instanceId,
              model: shown.model,
              ...(nextOptions && nextOptions.length > 0 ? { options: nextOptions } : {}),
            })
          }
        />
      ) : null}
    </div>
  );
}

/** Collaborator models + options beside the composer's own picker while Council or Orchestration is on. */
export function ComposerCollaborationPicker({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const { save, saving } = useSaveCollaboration(threadRef, (message) =>
    toastManager.add({ type: "error", title: "Collaborator not changed", description: message }),
  );
  const [adding, setAdding] = useState(false);
  const collaboration = thread?.collaboration;
  if (!thread || !collaboration) return null;

  const models = collaborationModels(collaboration);
  const roleLabel = collaboration.mode === "council" ? "Peer" : "Worker";
  const canAddMore = models.length < MAX_COLLABORATION_MODELS;

  const updateAt = (index: number, nextModel: ModelSelection) => {
    const nextModels = models.map((existing, idx) => (idx === index ? nextModel : existing));
    void save(buildCollaborationSelection(collaboration.mode, nextModels));
  };

  const removeAt = (index: number) => {
    const nextModels = models.filter((_, idx) => idx !== index);
    void save(buildCollaborationSelection(collaboration.mode, nextModels));
  };

  const addModel = (nextModel: ModelSelection) => {
    const nextModels = [...models, nextModel];
    void save(buildCollaborationSelection(collaboration.mode, nextModels)).then((ok) => {
      if (ok) setAdding(false);
    });
  };

  const seenKeys = new Map<string, number>();
  const keyedModels = models.map((entry) => {
    const base = `${entry.instanceId}:${entry.model}:${JSON.stringify(entry.options ?? [])}`;
    const count = (seenKeys.get(base) ?? 0) + 1;
    seenKeys.set(base, count);
    return { entry, key: `${base}#${count}` };
  });

  return (
    <div className="flex min-w-0 shrink flex-wrap items-center gap-1.5">
      {keyedModels.map(({ entry, key }, index) => (
        <div key={key} className="flex min-w-0 items-center gap-1">
          <span className="shrink-0 text-xs text-muted-foreground">
            {models.length > 1 ? `${roleLabel} ${index + 1}` : roleLabel}
          </span>
          <CollaborationModelPicker
            threadRef={threadRef}
            projectId={thread.projectId}
            mode={collaboration.mode}
            value={entry}
            fallback={thread.modelSelection}
            disabled={saving}
            compact
            onSelect={(model) => updateAt(index, model)}
          />
          {models.length > 1 ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={saving}
                    aria-label={`Remove ${roleLabel.toLowerCase()} ${index + 1}`}
                    onClick={() => removeAt(index)}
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
      ))}
      {adding ? (
        <CollaborationModelPicker
          threadRef={threadRef}
          projectId={thread.projectId}
          mode={collaboration.mode}
          value={null}
          fallback={thread.modelSelection}
          disabled={saving}
          compact
          showOptions={false}
          open
          onOpenChange={(open) => {
            if (!open && !saving) setAdding(false);
          }}
          onSelect={addModel}
        />
      ) : canAddMore ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={saving}
                aria-label={`Add ${roleLabel.toLowerCase()}`}
                onClick={() => setAdding(true)}
              />
            }
          >
            <PlusIcon className="size-3.5" aria-hidden />
          </TooltipTrigger>
          <TooltipPopup side="top">Add another {roleLabel.toLowerCase()}</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}
