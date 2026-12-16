import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { isCouncilPeerThreadId, MAX_THREAD_HISTORY_SOURCES } from "@t3tools/shared/council";
import { useThreadShell, useThreadShells } from "../../state/entities";

export function ThreadHistoryPicker({
  threadRef,
  onClose,
  onFork,
  merge,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  readonly onFork: (ids: ReadonlyArray<ThreadId>) => void;
  /** Merge into this thread instead of forking. */
  readonly merge?: {
    readonly merged: ReadonlyArray<ThreadId>;
    readonly exclude: ThreadId | null;
    readonly saving: boolean;
    readonly error: string | null;
  };
}) {
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>([]);
  const source = useThreadShell(threadRef);
  const merged = merge?.merged ?? [];
  const limit = merge ? MAX_THREAD_HISTORY_SOURCES : 4;
  const used = merged.length + selected.filter((id) => !merged.includes(id)).length;
  const candidates = useThreadShells().filter(
    (thread) =>
      thread.environmentId === threadRef.environmentId &&
      thread.projectId === source?.projectId &&
      thread.id !== threadRef.threadId &&
      thread.id !== merge?.exclude &&
      !isCouncilPeerThreadId(thread.id) &&
      thread.archivedAt === null &&
      thread.lineage.relationshipToParent !== "subagent" &&
      thread.latestRun !== null,
  );
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider style={{ flex: 1 }}>
        <SafeAreaView style={{ flex: 1 }}>
          <View className="flex-1 bg-screen">
            <Text className="px-4 pb-2 pt-3 text-lg font-semibold">
              {merge ? "Merge history" : "Fork with history"}
            </Text>
            <Text className="px-4 pb-3 text-sm text-foreground-muted">
              {merge
                ? "On your next message, the agent receives these threads' saved conversations and can search them. Choosing a merged thread adds its newer messages."
                : "Choose up to four additional threads from this project."}
            </Text>
            {merge?.error ? (
              <Text accessibilityRole="alert" className="px-4 pb-2 text-sm text-danger-foreground">
                {merge.error}
              </Text>
            ) : null}
            <ScrollView className="flex-1">
              {candidates.length ? (
                candidates.map((thread) => {
                  const checked = selected.includes(thread.id);
                  return (
                    <ListToggleRow
                      key={thread.id}
                      label={merged.includes(thread.id) ? `${thread.title} · Merged` : thread.title}
                      value={checked}
                      disabled={
                        merge?.saving === true ||
                        (!checked && !merged.includes(thread.id) && used >= limit)
                      }
                      onValueChange={(enabled) =>
                        setSelected(
                          enabled
                            ? [...selected, thread.id]
                            : selected.filter((id) => id !== thread.id),
                        )
                      }
                    />
                  );
                })
              ) : (
                <Text className="px-4 text-sm text-foreground-muted">
                  No other threads with saved work.
                </Text>
              )}
            </ScrollView>
            <ListActionRow
              label={merge ? (merge.saving ? "Merging…" : "Merge history") : "Create fork"}
              disabled={!selected.length || merge?.saving === true}
              onPress={() => onFork(selected)}
            />
            <ListActionRow label="Cancel" onPress={onClose} />
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
