import type { EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useState } from "react";
import { Modal, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { scopedThreadKey } from "../../lib/scopedEntities";

export function PendingDecisions({
  threads,
  environments,
  onSelectThread,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly connectionState: string;
  }>;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const [open, setOpen] = useState(false);
  const connected = new Map(
    environments
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => [environment.environmentId, environment.label]),
  );
  const pending = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      connected.has(thread.environmentId) &&
      (thread.hasPendingApprovals || thread.hasPendingUserInput),
  );
  if (!open && !pending.length) return null;

  return (
    <View className="px-3 pt-1">
      {pending.length ? (
        <ListActionRow
          label={`Needs your input (${pending.length})`}
          onPress={() => setOpen(true)}
        />
      ) : null}
      {open ? (
        <Modal visible animationType="slide" onRequestClose={() => setOpen(false)}>
          <SafeAreaProvider style={{ flex: 1 }}>
            <SafeAreaView style={{ flex: 1 }}>
              <View className="flex-1 bg-screen">
                <Text className="px-4 py-3 text-lg font-semibold">Needs your input</Text>
                <ScrollView className="flex-1">
                  {pending.length ? (
                    pending.map((thread) => (
                      <ListActionRow
                        key={scopedThreadKey(thread.environmentId, thread.id)}
                        label={thread.title}
                        description={`${connected.get(thread.environmentId)} · ${thread.hasPendingApprovals ? "Approval requested" : "Question waiting"}`}
                        onPress={() => {
                          setOpen(false);
                          onSelectThread(thread);
                        }}
                      />
                    ))
                  ) : (
                    <Text className="px-4 text-sm text-foreground-muted">
                      No pending approvals or questions on connected environments.
                    </Text>
                  )}
                </ScrollView>
                <ListActionRow label="Close" onPress={() => setOpen(false)} />
              </View>
            </SafeAreaView>
          </SafeAreaProvider>
        </Modal>
      ) : null}
    </View>
  );
}
