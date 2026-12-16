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
  ServerConfig,
  ThreadCollaborationSelection,
  ThreadId,
} from "@t3tools/contracts";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { ChoiceRow, ModelRow } from "./ThreadSettingsRows";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../workspace/useSelectWorkspaceDetail";

export function ThreadCollaborationControl({
  threadRef,
  serverConfig,
  canOperate,
  activityKey,
}: {
  readonly canOperate: boolean;
  readonly activityKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly serverConfig: ServerConfig | null;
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
    readonly merge?: boolean;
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
      setMergeError(cause instanceof Error ? cause.message : "Unable to update merged threads.");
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
              label={`Merge threads into this…${mergedSources.length ? ` · ${mergedSources.length} merged` : ""}`}
              onPress={() => {
                setMergeError(null);
                setMerging(true);
              }}
            />
          ) : null}
          {canOperate && mergedSources.length && !isPeer ? (
            <ListActionRow
              label="Restore merged threads"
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
            void updateHistory({ add: ids, merge: true }).then((saved) => {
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
                <Text className="px-4 pb-1 text-xs uppercase text-foreground-muted">Mode</Text>
                <View className="pb-2">
                  <ChoiceRow
                    label="Council"
                    description="Two models answer each message and can cross-check each other."
                    selected={mode === "council"}
                    onPress={() => {
                      setError(null);
                      setMode("council");
                    }}
                    isLast={false}
                  />
                  <ChoiceRow
                    label="Orchestration"
                    description="Your model stays in charge and delegates tasks to a worker."
                    selected={mode === "orchestration"}
                    onPress={() => {
                      setError(null);
                      setMode("orchestration");
                    }}
                    isLast
                  />
                </View>
                <Text className="px-4 pb-1 text-xs uppercase text-foreground-muted">
                  {mode === "council" ? "Peer model" : "Worker model"}
                </Text>
                {saving ? (
                  <Text className="px-4 py-2 text-xs text-foreground-muted">Saving…</Text>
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
                  {groupByProvider(
                    buildModelOptions(
                      serverConfig,
                      thread.modelSelection,
                      undefined,
                      thread.projectId,
                    ),
                  ).map((group) => (
                    <View key={group.providerKey} className="pb-3">
                      <Text className="px-8 pb-1 text-xs text-foreground-muted">
                        {group.providerLabel}
                      </Text>
                      {group.models.map((option, index) => (
                        <ModelRow
                          key={option.key}
                          option={option}
                          selected={
                            collaboration?.mode === mode &&
                            collaboration.model.instanceId === option.selection.instanceId &&
                            collaboration.model.model === option.selection.model
                          }
                          isFavorite={false}
                          favoritesLoaded={false}
                          isFirst={index === 0}
                          isLast={index === group.models.length - 1}
                          onPress={() => {
                            if (!saving) void save({ mode, model: option.selection });
                          }}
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
