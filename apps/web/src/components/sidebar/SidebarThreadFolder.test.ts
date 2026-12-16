import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  parseThreadFolderDropId,
  resolveFolderAggregateStatus,
  threadFolderDropId,
} from "./SidebarThreadFolder";
import { ThreadFolderId } from "@t3tools/contracts";

function makeShell(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId: EnvironmentId.make("env-1"),
    id: ThreadId.make(id),
    projectId: ProjectId.make("proj-1"),
    title: `Thread ${id}`,
    folderId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    pullRequests: [],
    linkedPullRequest: null,
    branchPullRequest: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make(id),
    },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    blockedOnThreadWait: false,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 1,
    visibleItemCount: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: "2026-12-01T09:00:00.000Z",
    deletedAt: null,
    source: {} as EnvironmentThreadShell["source"],
    ...overrides,
  };
}

describe("SidebarThreadFolder helpers", () => {
  it("prioritizes attention > failed > working > unread across descendant threads", () => {
    const unread = makeShell("t-unread", {
      latestRun: {
        runId: "run-1" as never,
        status: "completed",
        requestedAt: "2026-12-01T10:00:00.000Z",
        startedAt: "2026-12-01T10:00:00.000Z",
        completedAt: "2026-12-01T10:05:00.000Z",
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-12-01T10:00:00.000Z",
    });
    const working = makeShell("t-working", {
      runtime: {
        status: "running",
        activeRunId: "run-2" as never,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-12-01T10:06:00.000Z",
      },
    });
    const needsInput = makeShell("t-input", {
      hasPendingUserInput: true,
    });

    expect(resolveFolderAggregateStatus([unread], {})?.kind).toBe("unread");
    expect(resolveFolderAggregateStatus([unread, working], {})?.kind).toBe("working");
    const combined = resolveFolderAggregateStatus([unread, working, needsInput], {});
    expect(combined?.kind).toBe("input");
    expect(combined?.tooltip).toContain("1 needs attention");
    expect(combined?.tooltip).toContain("1 working");
    expect(combined?.tooltip).toContain("1 unread");
  });

  it("round-trips folder drop target ids", () => {
    const id = threadFolderDropId("settled", ThreadFolderId.make("folder_abc-1"));
    expect(parseThreadFolderDropId(id)).toEqual({
      section: "settled",
      folderId: ThreadFolderId.make("folder_abc-1"),
    });
    expect(parseThreadFolderDropId("not-a-folder")).toBeNull();
  });
});
