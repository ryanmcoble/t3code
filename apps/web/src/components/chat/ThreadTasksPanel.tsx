import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { CheckIcon, ChevronRightIcon, CircleIcon, ListTodoIcon } from "lucide-react";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

export function ThreadTasksPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const tasks = useAtomValue(environmentThreadDetails.taskListAtom(threadRef));
  const hasChecklist = useAtomValue(environmentThreadDetails.hasChecklistAtom(threadRef));
  const continuation = useAtomValue(environmentThreadDetails.checklistContinuationAtom(threadRef));
  const update = useAtomCommand(threadEnvironment.updateMetadata, "Update checklist continuation");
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
    <ThreadDetailsSection headingId="thread-details-tasks" title="Tasks" showHeading={false}>
      <details className="group/tasks px-2">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 text-xs hover:bg-muted">
          <ListTodoIcon className="size-3.5 shrink-0" aria-hidden />
          <span className="shrink-0">
            Tasks {completed}/{tasks.length}
          </span>
          {current ? <span className="truncate text-muted-foreground">{current.text}</span> : null}
          <ChevronRightIcon
            className="ml-auto size-3.5 shrink-0 group-open/tasks:rotate-90"
            aria-hidden
          />
        </summary>
        <div data-thread-details-task-list>
          <ul className="space-y-1.5 px-2 py-2 text-xs">
            {tasks.map((step) => (
              <li key={step.id} className="flex items-start gap-2">
                {step.status === "completed" ? (
                  <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" aria-label="Done" />
                ) : (
                  <CircleIcon
                    className={
                      step.status === "running"
                        ? "mt-0.5 size-3.5 shrink-0 text-primary"
                        : "mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                    }
                    aria-label={
                      step.status === "running"
                        ? "In progress"
                        : step.status === "blocked"
                          ? "Blocked"
                          : "To do"
                    }
                  />
                )}
                <span className="min-w-0 break-words">
                  {step.text}
                  {"note" in step && step.note ? ` · ${step.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
          {canContinue || continuation ? (
            <Button size="xs" variant="ghost" onClick={toggleContinuation}>
              {actionLabel}
            </Button>
          ) : null}
        </div>
      </details>
    </ThreadDetailsSection>
  );
}
