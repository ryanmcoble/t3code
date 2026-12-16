import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadTasksPanel } from "./ThreadTasksPanel";
import { ThreadMemoryStatus } from "./ThreadMemoryStatus";
import { ThreadHistoryPicker } from "./ThreadHistoryPicker";
import { isCouncilPeerThreadId } from "@t3tools/shared/council";
import { useAtomValue } from "@effect/atom-react";
import type {
  ScopedThreadRef,
  ServerProvider,
  ThreadCollaborationSelection,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../workspace/useSelectWorkspaceDetail";

export function ThreadCollaborationControl({
  threadRef,
  providers,
  canOperate,
  activityKey,
}: {
  readonly canOperate: boolean;
  readonly activityKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const [merging, setMerging] = useState(false);
  const [mergeSaving, setMergeSaving] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const thread = useAtomValue(environmentThreadDetails.quietThreadAtom(threadRef))?.projection
    .thread;
  const collaboration = thread?.collaboration;
  const tasks = useAtomValue(environmentThreadDetails.taskListAtom(threadRef));
  const selectDetail = useSelectWorkspaceDetail();
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<ThreadCollaborationSelection["mode"]>("council");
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
    if (result._tag === "Success") setOpen(false);
  };
  const updateHistory = async (historySources: {
    readonly add?: ReadonlyArray<ThreadId>;
    readonly remove?: ReadonlyArray<ThreadId>;
  }) => {
    if (mergeSaving) return false;
    setMergeError(null);
    setMergeSaving(true);
    const result = await update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, historySources },
    }).finally(() => setMergeSaving(false));
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      setMergeError(cause instanceof Error ? cause.message : "Unable to update merged history.");
    }
    return result._tag === "Success";
  };
  if (!thread) return null;
  const isPeer = isCouncilPeerThreadId(threadRef.threadId);
  const councilPeer = collaboration?.mode === "council" ? collaboration.peerThreadId : null;
  const mergedSources = (thread.importedHistorySources ?? [])
    .map((source) => source.threadId)
    .filter((id) => id !== councilPeer && !isCouncilPeerThreadId(id));
  const label =
    collaboration?.mode === "council"
      ? "Council"
      : collaboration?.mode === "orchestration"
        ? "Orchestration"
        : "Collaboration";
  return (
    <View className="border-b border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        className="px-4 py-2"
        onPress={() => setExpanded(!expanded)}
      >
        <Text numberOfLines={1} className="text-xs text-foreground-muted">
          {expanded ? "▾" : "▸"} Thread Details{collaboration ? ` · ${label}` : ""}
          {tasks?.length
            ? ` · Tasks ${tasks.filter((step) => step.status === "completed").length}/${tasks.length}`
            : ""}
        </Text>
      </Pressable>
      {expanded ? (
        <ScrollView style={{ maxHeight: 220 }} nestedScrollEnabled>
          {isPeer ? (
            <Text className="px-4 py-2 text-xs text-foreground-muted">
              Council peer. Its lead thread manages it and sets its permissions.
            </Text>
          ) : null}
          {canOperate && !isPeer ? (
            <ListActionRow
              label={`Merge history…${mergedSources.length ? ` · ${mergedSources.length} merged` : ""}`}
              onPress={() => {
                setMergeError(null);
                setMerging(true);
              }}
            />
          ) : null}
          {canOperate && mergedSources.length && !isPeer ? (
            <ListActionRow
              label="Stop merging all"
              disabled={mergeSaving}
              onPress={() => void updateHistory({ remove: mergedSources })}
            />
          ) : null}
          {canOperate && !isPeer ? (
            <ListActionRow
              label={`Collaboration · ${collaboration ? label + " · " + collaboration.model.model : "Off"}`}
              onPress={() => {
                setError(null);
                setMode(collaboration?.mode ?? "council");
                setOpen(true);
              }}
            />
          ) : null}
          {collaboration?.mode === "council" ? (
            <ListActionRow
              label="Open peer thread"
              onPress={() =>
                selectDetail({
                  name: "Thread",
                  params: { ...threadRef, threadId: collaboration.peerThreadId },
                })
              }
            />
          ) : null}
          <ThreadTasksPanel threadRef={threadRef} />
          <ThreadMemoryStatus {...threadRef} activityKey={activityKey} />
        </ScrollView>
      ) : null}
      {merging ? (
        <ThreadHistoryPicker
          threadRef={threadRef}
          merge={{
            merged: mergedSources,
            exclude: councilPeer,
            saving: mergeSaving,
            error: mergeError,
          }}
          onClose={() => {
            if (!mergeSaving) setMerging(false);
          }}
          onFork={(ids) => {
            void updateHistory({ add: ids }).then((saved) => {
              if (saved) setMerging(false);
            });
          }}
        />
      ) : null}
      {open ? (
        <Modal
          visible
          animationType="slide"
          onRequestClose={() => {
            if (!saving) setOpen(false);
          }}
        >
          <SafeAreaProvider style={{ flex: 1 }}>
            <SafeAreaView style={{ flex: 1 }}>
              <View className="flex-1 bg-screen">
                <Text className="px-4 py-3 text-lg font-semibold">Thread collaboration</Text>
                <ListActionRow
                  label={mode === "council" ? "Council peer · selected" : "Council peer"}
                  disabled={saving}
                  onPress={() => {
                    setError(null);
                    setMode("council");
                  }}
                />
                <ListActionRow
                  label={
                    mode === "orchestration"
                      ? "Orchestration worker · selected"
                      : "Orchestration worker"
                  }
                  disabled={saving}
                  onPress={() => {
                    setError(null);
                    setMode("orchestration");
                  }}
                />
                <Text className="px-4 py-2 text-xs text-foreground-muted">
                  {mode === "council"
                    ? "Tap a model to turn on Council. Use Lead for attachments and context."
                    : "Tap a worker model to turn on Orchestration."}
                </Text>
                {saving ? (
                  <Text className="px-4 py-2 text-xs text-foreground-muted">Saving mode…</Text>
                ) : null}
                {error ? (
                  <Text
                    accessibilityRole="alert"
                    className="px-4 py-2 text-sm text-danger-foreground"
                  >
                    {error}
                  </Text>
                ) : null}
                <ScrollView className="flex-1">
                  {providers
                    .filter(
                      (provider) =>
                        provider.enabled &&
                        provider.installed &&
                        provider.availability !== "unavailable",
                    )
                    .map((provider) => (
                      <View key={provider.instanceId}>
                        <Text className="px-4 pt-3 text-xs text-foreground-muted">
                          {provider.displayName ?? provider.driver}
                        </Text>
                        {provider.models
                          .filter((model) => !model.isLegacy)
                          .map((model) => (
                            <ListActionRow
                              key={model.slug}
                              label={model.name}
                              disabled={saving}
                              onPress={() =>
                                void save({
                                  mode,
                                  model: { instanceId: provider.instanceId, model: model.slug },
                                })
                              }
                            />
                          ))}
                      </View>
                    ))}
                </ScrollView>
                {collaboration ? (
                  <ListActionRow
                    label="Turn off"
                    disabled={saving}
                    onPress={() => void save(null)}
                  />
                ) : null}
                <ListActionRow label="Close" disabled={saving} onPress={() => setOpen(false)} />
              </View>
            </SafeAreaView>
          </SafeAreaProvider>
        </Modal>
      ) : null}
    </View>
  );
}
