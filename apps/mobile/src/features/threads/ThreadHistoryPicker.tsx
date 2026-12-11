import type { ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import { useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useThreadShell, useThreadShells } from "../../state/entities";

export function ThreadHistoryPicker({
  threadRef,
  onClose,
  onFork,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
  readonly onFork: (ids: ReadonlyArray<ThreadId>) => void;
}) {
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>([]);
  const source = useThreadShell(threadRef);
  const candidates = useThreadShells().filter(
    (thread) =>
      thread.environmentId === threadRef.environmentId &&
      thread.projectId === source?.projectId &&
      thread.id !== threadRef.threadId &&
      thread.archivedAt === null &&
      thread.lineage.relationshipToParent !== "subagent" &&
      thread.latestRun !== null,
  );
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider style={{ flex: 1 }}>
        <SafeAreaView style={{ flex: 1 }}>
          <View className="flex-1 bg-screen">
            <Text className="px-4 pb-2 pt-3 text-lg font-semibold">Fork with history</Text>
            <Text className="px-4 pb-3 text-sm text-foreground-muted">
              Choose up to four additional threads from this project.
            </Text>
            <ScrollView className="flex-1">
              {candidates.length ? (
                candidates.map((thread) => {
                  const checked = selected.includes(thread.id);
                  return (
                    <ListToggleRow
                      key={thread.id}
                      label={thread.title}
                      value={checked}
                      disabled={!checked && selected.length === 4}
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
              label="Create fork"
              disabled={!selected.length}
              onPress={() => onFork(selected)}
            />
            <ListActionRow label="Cancel" onPress={onClose} />
          </View>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
