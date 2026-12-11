import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { AppText as Text } from "../../components/ui/AppText";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export function ThreadTasksPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const tasks = useAtomValue(environmentThreadDetails.taskListAtom(threadRef));
  const hasChecklist = useAtomValue(environmentThreadDetails.hasChecklistAtom(threadRef));
  const continuation = useAtomValue(environmentThreadDetails.checklistContinuationAtom(threadRef));
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Update checklist continuation");
  const [expanded, setExpanded] = useState(false);
  if (!tasks?.length) return null;
  const completed = tasks.filter((step) => step.status === "completed").length;
  const current = tasks.find((step) => step.status === "running");
  const canContinue =
    hasChecklist &&
    tasks.some((step) => step.status === "pending" || step.status === "running") &&
    !tasks.some((step) => step.status === "blocked");
  const actionLabel = continuation
    ? `Pause auto-continue (${continuation.remaining} left)`
    : "Auto-continue (up to 2 follow-ups)";
  const toggleContinuation = () =>
    void update({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, continueChecklist: continuation === null },
    });
  return (
    <View className="border-b border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="flex-row items-center gap-2 px-4 py-2"
      >
        <Text className="text-xs">
          Tasks {completed}/{tasks.length}
        </Text>
        {current ? (
          <Text numberOfLines={1} className="flex-1 text-xs text-foreground-muted">
            {current.text}
          </Text>
        ) : null}
      </Pressable>
      {expanded ? (
        <View className="gap-2 px-4 pb-2">
          <ScrollView className="max-h-40" contentContainerClassName="gap-2" nestedScrollEnabled>
            {tasks.map((step) => (
              <View key={step.id} className="flex-row items-start gap-2">
                <Text
                  className={
                    step.status === "completed"
                      ? "text-xs text-foreground"
                      : "text-xs text-foreground-muted"
                  }
                >
                  {step.status === "completed"
                    ? "Done"
                    : step.status === "running"
                      ? "In progress"
                      : step.status === "blocked"
                        ? "Blocked"
                        : "To do"}
                </Text>
                <Text className="flex-1 text-xs">
                  {step.text}
                  {"note" in step && step.note ? ` · ${step.note}` : ""}
                </Text>
              </View>
            ))}
          </ScrollView>
          {canContinue || continuation ? (
            <ListActionRow label={actionLabel} onPress={toggleContinuation} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
