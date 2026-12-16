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
import {
  collaborationModels,
  formatModelSelectionOptions,
  MAX_COLLABORATION_MODELS,
} from "@t3tools/shared/council";
import { ChevronDownIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentProviders } from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "../ui/select";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "./providerIconUtils";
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

/**
 * Compact collaborator pill beside the composer's own model picker while Council or Orchestration
 * is active. Hovering lists the active models/options; clicking opens a popover to edit, add, or
 * remove collaborators without crowding the composer bar.
 */
export function ComposerCollaborationPicker({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef;
}) {
  const thread = useQuietThreadProjection(threadRef)?.projection.thread;
  const providers = useEnvironmentProviders().get(threadRef.environmentId) ?? [];
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const { save, saving } = useSaveCollaboration(threadRef, (message) =>
    toastManager.add({ type: "error", title: "Collaborator not changed", description: message }),
  );
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const collaboration = thread?.collaboration;
  if (!thread || !collaboration) return null;

  const models = collaborationModels(collaboration);
  const roleLabel = collaboration.mode === "council" ? "Peer" : "Worker";
  const rolePlural = collaboration.mode === "council" ? "peers" : "workers";
  const roleSingular = collaboration.mode === "council" ? "peer" : "worker";
  const modeTitle = collaboration.mode === "council" ? "Council" : "Orchestration";
  const canAddMore = models.length < MAX_COLLABORATION_MODELS;

  const instanceEntries = providerInstanceEntriesFor(providers, settings, thread.projectId);
  const entryByInstanceId = new Map(
    instanceEntries.map((entry) => [entry.instanceId, entry] as const),
  );
  const providerByInstanceId = new Map(
    providers.map((provider) => [provider.instanceId, provider] as const),
  );

  const describeModel = (selection: ModelSelection) => {
    const provider = providerByInstanceId.get(selection.instanceId);
    const modelMeta = provider?.models.find((candidate) => candidate.slug === selection.model);
    const shortName = modelMeta
      ? getTriggerDisplayModelName(modelMeta, provider?.driver)
      : selection.model;
    const opts = formatModelSelectionOptions(selection);
    return {
      shortName,
      opts,
      entry: entryByInstanceId.get(selection.instanceId),
      provider,
    };
  };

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
    return { entry, key: `${base}#${count}`, info: describeModel(entry) };
  });

  const triggerText =
    models.length === 1
      ? (keyedModels[0]?.info.shortName ?? `1 ${roleSingular}`)
      : `${models.length} ${rolePlural}`;

  return (
    <Popover
      open={popoverOpen}
      onOpenChange={(next) => {
        setPopoverOpen(next);
        if (!next) setAdding(false);
      }}
    >
      <Tooltip disabled={popoverOpen}>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={saving}
                  aria-label={`${modeTitle}: ${models.length} ${models.length === 1 ? roleSingular : rolePlural}. Click to configure.`}
                />
              }
            />
          }
        >
          <span className="flex items-center -space-x-1">
            {keyedModels.map(({ key, info }) =>
              info.entry ? (
                <span
                  key={key}
                  className="inline-flex size-4 items-center justify-center rounded-full bg-background ring-1 ring-border/60"
                >
                  <ProviderInstanceIcon
                    driverKind={info.entry.driverKind}
                    displayName={info.entry.displayName}
                    accentColor={info.entry.accentColor}
                    acpRegistryAgentId={info.entry.acpRegistryAgentId}
                    acpRegistryIconUrl={info.entry.acpRegistryIconUrl}
                    iconClassName="size-3"
                  />
                </span>
              ) : null,
            )}
          </span>
          <span className="max-w-28 truncate text-xs font-medium">{triggerText}</span>
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </TooltipTrigger>
        <TooltipPopup side="top">
          <div className="space-y-1.5 py-0.5 text-xs">
            <div className="flex items-center gap-1.5 font-medium">
              <UsersIcon className="size-3 text-muted-foreground" aria-hidden />
              <span>
                {modeTitle} · {models.length} {models.length === 1 ? roleSingular : rolePlural}
              </span>
            </div>
            <ul className="space-y-1">
              {keyedModels.map(({ key, info }, index) => (
                <li key={key} className="flex items-center gap-1.5 text-muted-foreground">
                  {info.entry ? (
                    <ProviderInstanceIcon
                      driverKind={info.entry.driverKind}
                      displayName={info.entry.displayName}
                      accentColor={info.entry.accentColor}
                      acpRegistryAgentId={info.entry.acpRegistryAgentId}
                      acpRegistryIconUrl={info.entry.acpRegistryIconUrl}
                      iconClassName="size-3 shrink-0"
                    />
                  ) : null}
                  <span className="text-foreground">
                    {models.length > 1 ? `${roleLabel} ${index + 1}: ` : ""}
                    {info.shortName}
                  </span>
                  {info.opts ? <span>({info.opts})</span> : null}
                </li>
              ))}
            </ul>
            <p className="text-2xs text-muted-foreground">Click to edit or add {rolePlural}</p>
          </div>
        </TooltipPopup>
      </Tooltip>

      <PopoverPopup
        {...composerFloatingLayerProps}
        side="top"
        align="start"
        width="md"
        padding="compact"
      >
        <div className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <UsersIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span>{modeTitle}</span>
            </div>
            <Select<Mode | "off">
              value={collaboration.mode}
              disabled={saving}
              onValueChange={(value) => {
                if (value === "off") {
                  void save(null).then((ok) => {
                    if (ok) setPopoverOpen(false);
                  });
                } else if (value && value !== collaboration.mode) {
                  void save(buildCollaborationSelection(value, models));
                }
              }}
            >
              <SelectTrigger size="compact" aria-label="Collaboration mode">
                {modeTitle}
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="council">Council</SelectItem>
                <SelectItem value="orchestration">Orchestration</SelectItem>
                <SelectItem value="off">Off</SelectItem>
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-2">
            {keyedModels.map(({ entry, key }, index) => (
              <div key={key} className="flex items-start gap-1.5">
                <span className="w-12 shrink-0 pt-1 text-muted-foreground">
                  {models.length > 1 ? `${roleLabel} ${index + 1}` : roleLabel}
                </span>
                <div className="min-w-0 flex-1">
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
                </div>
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
                    <TooltipPopup side="left">
                      Remove {roleLabel.toLowerCase()} {index + 1}
                    </TooltipPopup>
                  </Tooltip>
                ) : null}
              </div>
            ))}
          </div>

          <div className="border-t border-border/60 pt-2">
            {adding ? (
              <div className="flex items-center gap-1.5">
                <span className="w-12 shrink-0 text-muted-foreground">
                  {roleLabel} {models.length + 1}
                </span>
                <div className="min-w-0 flex-1">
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
                </div>
              </div>
            ) : canAddMore ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => setAdding(true)}
              >
                <PlusIcon className="size-3.5" aria-hidden />
                Add {roleSingular}
              </Button>
            ) : (
              <p className="text-muted-foreground">
                Maximum {MAX_COLLABORATION_MODELS} {rolePlural} configured.
              </p>
            )}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
