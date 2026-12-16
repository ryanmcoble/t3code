import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  EventId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  PlanId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type ThreadChecklistItems,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";
import {
  orchestrationCommandDuration,
  orchestrationCommandsTotal,
} from "../observability/Metrics.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as DelegatedTaskQuestionReactor from "./DelegatedTaskQuestionReactor.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for metadata controls"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const reviewInstanceId = ProviderInstanceId.make("claude-review");
const reviewAdapter = {
  ...adapter,
  instanceId: reviewInstanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
};
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "control-reads" },
    ProviderAdapterRegistry.layerFromAdapters([adapter, reviewAdapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

it.effect(
  "records approval feedback and targets only its runtime request without dispatching a parent turn",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:approval-feedback");
      const sessionId = ProviderSessionId.make("session:approval-feedback");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-approval-feedback"),
        threadId,
        projectId: ProjectId.make("project:approval-feedback"),
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* projections.apply({
        id: EventId.make("session:approval-feedback"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const name of ["child", "other"]) {
        yield* projections.apply({
          id: EventId.make(`request:${name}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RuntimeRequestId.make(name),
            nodeId: NodeId.make(`node:${name}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: {
              type: "live",
              providerSessionId: sessionId,
              supportsFeedback: name === "child",
            },
            createdAt: now,
            resolvedAt: null,
          },
        });
      }
      const commandId = CommandId.make("respond:approval-feedback");
      const feedback = "Run it in a safer manner.";
      for (const [index, invalid] of [
        { requestId: RuntimeRequestId.make("other"), decision: "decline" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "accept" as const, feedback },
        { requestId: RuntimeRequestId.make("child"), decision: "decline" as const, feedback: "  " },
      ].entries()) {
        const rejectedId = CommandId.make(`invalid-feedback:${index}`);
        const rejected = yield* orchestrator
          .dispatch({
            type: "runtime-request.respond",
            commandId: rejectedId,
            threadId,
            ...invalid,
          })
          .pipe(Effect.result);
        assert.isTrue(Result.isFailure(rejected));
        assert.deepEqual(yield* outbox.listByCommandId(rejectedId), []);
      }
      yield* orchestrator.dispatch({
        type: "runtime-request.respond",
        commandId,
        threadId,
        requestId: RuntimeRequestId.make("child"),
        decision: "decline",
        feedback,
      });
      const projection = yield* projections.getThreadProjection(threadId);
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "child")?.feedback,
        feedback,
      );
      assert.equal(
        projection.runtimeRequests.find((request) => request.id === "other")?.status,
        "pending",
      );
      assert.equal(projection.messages.at(-1)?.text, feedback);
      const feedbackMessageId = MessageId.make("approval-feedback:child");
      assert.ok(
        projection.visibleTurnItems.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      const history = yield* projections.getTimelinePage(threadId, { limit: 20, view: "messages" });
      assert.ok(
        history.items.some(
          ({ item }) =>
            item.type === "user_message" &&
            item.messageId === feedbackMessageId &&
            item.text === feedback,
        ),
      );
      assert.equal(projection.runs.length, 0);
      assert.deepEqual(
        (yield* outbox.listByCommandId(commandId)).map((effect) => effect.request),
        [
          {
            type: "runtime-request.respond",
            providerSessionId: sessionId,
            requestId: RuntimeRequestId.make("child"),
            decision: "decline",
            feedback,
          },
        ],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect("marks a never-visited thread's first completion unread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:completion-watermark");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-completion-watermark"),
      threadId,
      projectId: ProjectId.make("project:completion-watermark"),
      title: "Background task",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    assert.isNull((yield* projections.getThreadShell(threadId))?.lastVisitedAt);
    const dispatch = (id: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(id),
        threadId,
        messageId: MessageId.make(id),
        text: "Run in the background",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "agent",
        creationSource: "mcp",
      });
    yield* TestClock.adjust("1 second");
    const dispatchedAt = yield* DateTime.now;
    yield* dispatch("first-completion-watermark");
    yield* orchestrator.dispatch({
      type: "run.interrupt",
      commandId: CommandId.make("interrupt-completion-watermark"),
      threadId,
      runId: (yield* projections.getThreadProjection(threadId)).runs[0]!.id,
    });
    // The run ends in the dispatch's millisecond and must still be unread.
    const ended = yield* projections.getThreadShell(threadId);
    assert.ok(ended?.lastVisitedAt && ended.latestRunCompletedAt);
    assert.equal(
      DateTime.toEpochMillis(ended.lastVisitedAt),
      DateTime.toEpochMillis(dispatchedAt) - 1,
    );
    assert.isAbove(
      DateTime.toEpochMillis(ended.latestRunCompletedAt),
      DateTime.toEpochMillis(ended.lastVisitedAt),
    );

    yield* TestClock.adjust("1 second");
    yield* dispatch("second-completion-watermark");
    assert.deepEqual(
      (yield* projections.getThreadShell(threadId))?.lastVisitedAt,
      ended.lastVisitedAt,
    );
  }).pipe(Effect.provide(layerTest)),
);

const completeAndSnoozeThread = Effect.fn("test.completeAndSnoozeThread")(function* (
  name: string,
  snoozeMinutes: number,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${name}`),
    threadId,
    projectId: ProjectId.make(`project:${name}`),
    title: "Snoozed completion",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`dispatch-${name}`),
    threadId,
    messageId: MessageId.make(`dispatch-${name}`),
    text: "Run in the background",
    attachments: [],
    dispatchMode: { type: "defer_start" },
    createdBy: "agent",
    creationSource: "mcp",
  });
  yield* orchestrator.dispatch({
    type: "run.interrupt",
    commandId: CommandId.make(`interrupt-${name}`),
    threadId,
    runId: (yield* projections.getThreadProjection(threadId)).runs[0]!.id,
  });
  const completedAt = (yield* projections.getThreadProjection(threadId)).runs.at(-1)?.completedAt;
  assert.ok(completedAt);
  yield* TestClock.adjust("1 second");
  const snoozedUntil = DateTime.add(yield* DateTime.now, { minutes: snoozeMinutes });
  yield* orchestrator.dispatch({
    type: "thread.snooze",
    commandId: CommandId.make(`snooze-${name}`),
    threadId,
    snoozedUntil: DateTime.formatIso(snoozedUntil),
  });
  return { threadId, completedAt, snoozedUntil };
});

it.effect("mark unread retires an expired snooze so a dismissed wake stays dismissed", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, completedAt, snoozedUntil } = yield* completeAndSnoozeThread(
      "mark-unread-expired-snooze",
      1,
    );
    yield* TestClock.adjust("2 minutes");
    yield* orchestrator.dispatch({
      type: "thread.visit",
      commandId: CommandId.make("dismiss-woke"),
      threadId,
      visitedAt: DateTime.formatIso(snoozedUntil),
    });
    const dismissed = yield* projections.getThread(threadId);
    assert.deepEqual(dismissed.lastVisitedAt, snoozedUntil);

    yield* orchestrator.dispatch({
      type: "thread.mark-unread",
      commandId: CommandId.make("mark-unread-expired-snooze"),
      threadId,
    });
    assert.deepEqual(yield* projections.getThread(threadId), {
      ...dismissed,
      lastVisitedAt: DateTime.subtract(completedAt, { milliseconds: 1 }),
      snoozedUntil: null,
      snoozedAt: null,
      lastSnoozeWakeAt: snoozedUntil,
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("mark unread leaves a future snooze untouched", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, completedAt } = yield* completeAndSnoozeThread(
      "mark-unread-future-snooze",
      60,
    );
    yield* TestClock.adjust("1 minute");
    yield* orchestrator.dispatch({
      type: "thread.visit",
      commandId: CommandId.make("visit-snoozed"),
      threadId,
      visitedAt: DateTime.formatIso(yield* DateTime.now),
    });
    const visited = yield* projections.getThread(threadId);
    assert.isNotNull(visited.snoozedUntil);

    yield* orchestrator.dispatch({
      type: "thread.mark-unread",
      commandId: CommandId.make("mark-unread-future-snooze"),
      threadId,
    });
    assert.deepEqual(yield* projections.getThread(threadId), {
      ...visited,
      lastVisitedAt: DateTime.subtract(completedAt, { milliseconds: 1 }),
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "dispatches metadata, queue resume and request controls without hydrating unrelated history",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const threadId = ThreadId.make("thread:control-dispatch");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-control"),
        threadId,
        projectId: ProjectId.make("project:control-dispatch"),
        title: "Before",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const enabled of [false, true]) {
        yield* orchestrator.dispatch({
          type: "thread.auto-settle.set",
          commandId: CommandId.make(`auto-settle-${enabled}`),
          threadId,
          enabled,
        });
        const updated = yield* projections.getThreadProjection(threadId);
        assert.equal(updated.thread.autoSettleDisabledAt == null, enabled);
        const shell = yield* projections.getThreadShell(threadId);
        assert.ok(shell);
        assert.equal(shell.autoSettleDisabledAt == null, enabled);
      }
      yield* sql`INSERT INTO orchestration_v2_projection_messages
      (message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json)
      VALUES ('obsolete', ${threadId}, NULL, NULL, 'assistant', 0, ${DateTime.formatIso(now)}, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      assert.equal((yield* Effect.exit(projections.getThreadProjection(threadId)))._tag, "Failure");
      yield* orchestrator.dispatch({
        type: "queue.resume",
        commandId: CommandId.make("resume-empty-queue"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("rename-control"),
        threadId,
        title: "After",
      });
      yield* orchestrator.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.make("mode-control"),
        threadId,
        runtimeMode: "approval-required",
      });
      yield* orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make("model-control"),
        threadId,
        modelSelection: { ...modelSelection, model: "gpt-6" },
      });
      const sessionId = ProviderSessionId.make("session:control-dispatch");
      yield* projections.apply({
        id: EventId.make("attach-control"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-6",
          capabilities: CodexProviderCapabilitiesV2,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      for (const mode of ["live", "message"] as const) {
        const requestId = RuntimeRequestId.make(`request:${mode}`);
        yield* projections.apply({
          id: EventId.make(`request:${mode}`),
          type: "runtime-request.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: requestId,
            nodeId: NodeId.make(`node:${mode}`),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "user_input",
            status: "pending",
            responseCapability:
              mode === "live"
                ? { type: "live", providerSessionId: sessionId }
                : { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        });
        const nodeId = NodeId.make(`node:${mode}`);
        yield* projections.apply({
          id: EventId.make(`node:${mode}`),
          type: "node.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: nodeId,
            threadId,
            runId: null,
            parentNodeId: null,
            rootNodeId: nodeId,
            kind: "user_input_request",
            status: "waiting",
            countsForRun: false,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: requestId,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        });
        yield* projections.apply({
          id: EventId.make(`item:${mode}`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make(`item:${mode}`),
            threadId,
            runId: null,
            nodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: mode === "live" ? 1 : 2,
            status: "waiting",
            title: null,
            startedAt: now,
            completedAt: null,
            updatedAt: now,
            type: "user_input_request",
            requestId,
            questions: [],
          },
        });
        const answers = { text: "Blue", list: ["Red"], codex: { answers: ["Green"] } };
        const normalizedAnswers = { ...answers, codex: ["Green"] };
        if (mode === "live") {
          const pending = yield* projections.getRuntimeResponseContext(threadId, requestId);
          const sequence = yield* orchestrator.getThreadEventSequence(threadId);
          for (const [index, value] of [
            null,
            42,
            { choice: "Blue" },
            ["Blue", 42],
            { answers: [42] },
          ].entries()) {
            const commandId = CommandId.make(`invalid-answer:${index}`);
            const result = yield* orchestrator
              .dispatch({
                type: "runtime-request.respond",
                commandId,
                threadId,
                requestId,
                answers: { ...answers, invalid: value },
              })
              .pipe(Effect.result);
            assert.isTrue(Result.isFailure(result));
            assert.deepEqual(
              yield* projections.getRuntimeResponseContext(threadId, requestId),
              pending,
            );
            assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
            assert.deepEqual(yield* outbox.listByCommandId(commandId), []);
          }
        }
        yield* orchestrator.dispatch(
          mode === "live"
            ? {
                type: "runtime-request.respond",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
                answers,
              }
            : {
                type: "thread.user-input.dismiss",
                commandId: CommandId.make(`respond:${mode}`),
                threadId,
                requestId,
              },
        );
        assert.equal(
          (yield* projections.getRuntimeRequest(threadId, requestId))?.status,
          "resolved",
        );
        const response = yield* projections.getRuntimeResponseContext(threadId, requestId);
        assert.equal(response.node?.status, mode === "live" ? "completed" : "cancelled");
        assert.equal(response.item?.status, mode === "live" ? "completed" : "cancelled");
        if (mode === "live") {
          assert.deepEqual(response.request?.answers, normalizedAnswers);
          assert.equal(response.item?.type, "user_input_request");
          if (response.item?.type === "user_input_request") {
            assert.deepEqual(response.item.questionAnswer?.answers, normalizedAnswers);
          }
          const effects = yield* outbox.listByCommandId(CommandId.make(`respond:${mode}`));
          assert.deepEqual(
            effects.map((effect) => effect.request),
            [
              {
                type: "runtime-request.respond",
                providerSessionId: sessionId,
                requestId,
                answers: normalizedAnswers,
              },
            ],
          );
        }
      }
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("workspace-control"),
        threadId,
        worktreePath: "/new-repo",
      });
      const thread = yield* projections.getThread(threadId);
      assert.equal(thread.title, "After");
      assert.equal(thread.modelSelection.model, "gpt-6");
      assert.equal(thread.runtimeMode, "approval-required");
      assert.deepEqual(
        (yield* projections.getThreadProviderContext(threadId)).providerSessions,
        [],
      );
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, node_id, provider_thread_id, provider_turn_id,
          type, status, ordinal, updated_at, payload_json)
        VALUES ('obsolete-output', ${threadId}, NULL, NULL, NULL, NULL,
          'command_execution', 'completed', 900, ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_plans
        (plan_id, thread_id, run_id, node_id, kind, status, payload_json)
        VALUES ('obsolete-plan', ${threadId}, NULL, 'old-node', 'proposed', 'completed', '{"obsolete":true}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_handoffs
        (context_handoff_id, thread_id, target_run_id, to_provider_thread_id, strategy, status, updated_at, payload_json)
        VALUES ('obsolete-handoff', ${threadId}, 'old-run', 'old-provider-thread', 'full_thread_summary', 'ready', ${DateTime.formatIso(now)}, '{"obsolete":true}')`;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("dispatch-with-old-history"),
        threadId,
        messageId: MessageId.make("fresh-input"),
        text: "Continue",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const fresh = yield* projections.getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
      });
      assert.isAbove(fresh.turnItems.at(-1)!.ordinal, 900);
      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("archive-with-old-history"),
        threadId,
      });
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete-with-old-history"),
        threadId,
      });
      assert.isNotNull((yield* projections.getThread(threadId)).deletedAt);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("implements a proposed plan that the command projection leaves out", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:implement-plan");
    const planId = PlanId.make("plan:implement-plan");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-implement-plan"),
      threadId,
      projectId: ProjectId.make("project:implement-plan"),
      title: "Plan",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "plan",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("plan:implement-plan"),
      type: "plan.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: planId,
        threadId,
        runId: null,
        nodeId: NodeId.make("node:implement-plan"),
        kind: "proposed_plan",
        status: "active",
        markdown: "# Plan\n\n1. Do the thing.",
      },
    });

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("implement-plan"),
      threadId,
      messageId: MessageId.make("implement-plan-input"),
      text: "Implement the plan.",
      attachments: [],
      sourcePlanRef: { threadId, planId },
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });

    assert.equal((yield* projections.getPlan(threadId, planId))?.status, "completed");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("settles only the stopped run's background work, once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:settle-binding");
    const providerThreadId = ProviderThreadId.make("provider-thread:settle-binding");
    const now = yield* DateTime.now;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-binding"),
      threadId,
      projectId: ProjectId.make("project:settle-binding"),
      title: "Settle binding",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* projections.apply({
      id: EventId.make("settle-binding:provider-thread"),
      type: "provider-thread.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: providerThreadId,
        driver: adapter.driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 2,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      },
    });
    const commandItem = (ordinal: number) => TurnItemId.make(`turn-item:settle-binding:${ordinal}`);
    for (const ordinal of [1, 2]) {
      const runId = RunId.make(`run:settle-binding:${ordinal}`);
      const attemptId = RunAttemptId.make(`attempt:settle-binding:${ordinal}`);
      const nodeId = NodeId.make(`node:settle-binding:${ordinal}`);
      const providerTurnId = ProviderTurnId.make(`provider-turn:settle-binding:${ordinal}`);
      yield* projections.apply({
        id: EventId.make(`settle-binding:run:${ordinal}`),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make(`message:settle-binding:${ordinal}`),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "completed",
          requestedAt: now,
          startedAt: now,
          completedAt: now,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:attempt:${ordinal}`),
        type: "run-attempt.created",
        threadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:turn:${ordinal}`),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId,
          runAttemptId: attemptId,
          nativeTurnRef: null,
          ordinal,
          status: "completed",
          startedAt: now,
          completedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make(`settle-binding:item:${ordinal}`),
        type: "turn-item.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: commandItem(ordinal),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: ordinal * 10,
          status: "running",
          title: `Background command ${ordinal}`,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "command_execution",
          input: `sleep ${ordinal}`,
        },
      });
    }
    const itemStatuses = Effect.map(projections.getThreadProjection(threadId), (projection) =>
      projection.turnItems
        .flatMap((item) => (item.type === "command_execution" ? [`${item.id}:${item.status}`] : []))
        .toSorted(),
    );
    const settle = {
      type: "thread.background-work.settle",
      commandId: CommandId.make("stop-run-1:background-work-settled"),
      threadId,
      providerThreadId,
      providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
    } as const;
    yield* orchestrator.dispatch(settle);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
    ]);

    const emptySettle = {
      ...settle,
      commandId: CommandId.make("stop-run-1-again:background-work-settled"),
    };
    const first = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(first.storedEvents, 0);
    yield* projections.apply({
      id: EventId.make("settle-binding:item:late"),
      type: "turn-item.updated",
      threadId,
      runId: RunId.make("run:settle-binding:1"),
      occurredAt: now,
      payload: {
        id: commandItem(3),
        threadId,
        runId: RunId.make("run:settle-binding:1"),
        nodeId: NodeId.make("node:settle-binding:1"),
        providerThreadId,
        providerTurnId: ProviderTurnId.make("provider-turn:settle-binding:1"),
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 30,
        status: "running",
        title: "Late background command",
        startedAt: now,
        completedAt: null,
        updatedAt: now,
        type: "command_execution",
        input: "sleep 3",
      },
    });
    const replayed = yield* orchestrator.dispatch(emptySettle);
    assert.lengthOf(replayed.storedEvents, 0);
    assert.deepEqual(yield* itemStatuses, [
      `${commandItem(1)}:interrupted`,
      `${commandItem(2)}:running`,
      `${commandItem(3)}:running`,
    ]);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("rejects stale and duplicate checklist updates", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:checklist");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-checklist-thread"),
      threadId,
      projectId: ProjectId.make("project:checklist"),
      title: "Checklist",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const task = { id: "test", text: "Run tests", status: "pending" as const };
    const save = (id: string, expectedRevision: number, items: typeof ThreadChecklistItems.Type) =>
      orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(id),
        threadId,
        checklist: { expectedRevision, items },
      });
    yield* save("init-checklist", 0, [task]);
    assert.isTrue(Result.isFailure(yield* save("stale-checklist", 0, []).pipe(Effect.result)));
    assert.isTrue(
      Result.isFailure(yield* save("duplicate-checklist", 1, [task, task]).pipe(Effect.result)),
    );
    assert.deepEqual((yield* projections.getThread(threadId)).checklist, {
      revision: 1,
      items: [task],
    });
    const done = { ...task, status: "completed" as const };
    yield* save("complete-checklist", 1, [done]);
    assert.deepEqual((yield* projections.getThread(threadId)).checklist, {
      revision: 2,
      items: [done],
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("starts one checklist follow-up and pauses when that run makes no progress", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:continue-checklist");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-continue-checklist"),
      threadId,
      projectId: ProjectId.make("project:checklist"),
      title: "Checklist",
      modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("arm-checklist"),
      threadId,
      continueChecklist: true,
      checklist: {
        expectedRevision: 0,
        items: [{ id: "remaining", text: "Finish the work", status: "pending" }],
      },
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("dispatch-checklist-origin"),
      threadId,
      messageId: MessageId.make("message:checklist-origin"),
      text: "Start the work",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const complete = (run: OrchestrationV2Run) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:checklist-complete:${run.id}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
        // Use the reactor's command identity so delivery, even if already processed, stays idempotent.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`server:checklist-continuation:${run.id}`),
          messageId: MessageId.make(`message:checklist-continuation:${run.id}`),
          threadId,
          text: "",
          checklistContinuationOfRunId: run.id,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "system",
          creationSource: "server",
        });
      });
    const first = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* complete(first);
    const afterFirst = yield* projections.getThreadRecords(threadId, ["runs", "messages"]);
    assert.lengthOf(afterFirst.runs, 2);
    assert.include(afterFirst.messages.at(-1)?.text, "Finish the work");
    assert.equal(afterFirst.thread.checklistContinuation?.remaining, 1);
    yield* complete(afterFirst.runs[1]!);
    const afterSecond = yield* projections.getThreadRecords(threadId, ["runs"]);
    assert.lengthOf(afterSecond.runs, 2);
    assert.isNull(afterSecond.thread.checklistContinuation);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("carries a pinned second source into the first fork turn", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const projectId = ProjectId.make("project:history-import");
    const now = yield* DateTime.now;
    const makeSource = (name: string) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`thread:history:${name}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create-history:${name}`),
          threadId,
          projectId,
          title: name,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send-history:${name}`),
          messageId: MessageId.make(`message-history:${name}`),
          threadId,
          text: `Decision in ${name}`,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:history:${name}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
        return { threadId, runId: run.id };
      });
    const primary = yield* makeSource("primary");
    const additional = yield* makeSource("additional");
    const targetThreadId = ThreadId.make("thread:history:target");
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-history"),
      sourceThreadId: primary.threadId,
      targetThreadId,
      sourcePoint: { type: "run", runId: primary.runId },
      additionalHistoryThreadIds: [additional.threadId],
      createdBy: "user",
      creationSource: "web",
    });
    assert.deepEqual((yield* projections.getThread(targetThreadId)).importedHistorySources, [
      additional,
    ]);
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-history:target"),
      messageId: MessageId.make("message-history:target"),
      threadId: targetThreadId,
      text: "Use both decisions",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const projection = yield* projections.getThreadProjection(targetThreadId);
    assert.includeMembers(
      projection.contextHandoffs.flatMap(
        (handoff) => handoff.history?.messages.map((message) => message.text) ?? [],
      ),
      ["Decision in primary", "Decision in additional"],
    );
    const reviewThreadId = ThreadId.make("thread:history:second-opinion");
    const reviewModel = { instanceId: reviewInstanceId, model: "second-opinion-model" };
    yield* orchestrator.dispatch({
      type: "thread.fork",
      commandId: CommandId.make("fork-for-second-opinion"),
      sourceThreadId: primary.threadId,
      targetThreadId: reviewThreadId,
      sourcePoint: { type: "run", runId: primary.runId },
      secondOpinionModel: reviewModel,
      createdBy: "user",
      creationSource: "web",
    });
    const review = yield* projections.getThreadProjection(reviewThreadId);
    assert.equal(review.thread.runtimeMode, "approval-required");
    assert.equal(review.runs.length, 1);
    assert.deepEqual(review.runs[0]?.modelSelection, reviewModel);
    assert.include(review.messages.at(-1)?.text, "second opinion");
    assert.equal((yield* projections.getThreadRecords(primary.threadId, ["runs"])).runs.length, 1);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("persists Council peers, routes mentions, and cross-checks completed answers", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:council");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-council"),
      threadId,
      projectId: ProjectId.make("project:council"),
      title: "Council",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("configure-council"),
      threadId,
      collaboration: { mode: "council", model: { instanceId: reviewInstanceId, model: "review" } },
    });
    const setup = (yield* projections.getThread(threadId)).collaboration;
    assert.isTrue(setup?.mode === "council");
    if (setup?.mode !== "council") return;
    const peerThread = yield* projections.getThread(setup.peerThreadId);
    assert.deepEqual(peerThread.lineage, {
      parentThreadId: threadId,
      relationshipToParent: "subagent",
      rootThreadId: threadId,
    });
    const send = (text: string, label: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send-council:${label}`),
        threadId,
        messageId: MessageId.make(`message:council:${label}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    const earlyCheck = yield* send("/cross-check", "early-check").pipe(Effect.flip);
    assert.equal(earlyCheck._tag, "OrchestratorDispatchError");
    yield* send("Research this", "both");
    yield* send("Research this", "both");
    for (const [answerThreadId, answer] of [
      [threadId, "The lead found a dependency."],
      [setup.peerThreadId, "The peer found a test gap."],
    ] as const) {
      const records = yield* projections.getThreadRecords(answerThreadId, ["runs"]);
      const run = records.runs[0]!;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:council-answer:${answerThreadId}`),
            type: "message.updated",
            threadId: answerThreadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: MessageId.make(`message:council-answer:${answerThreadId}`),
              threadId: answerThreadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              role: "assistant",
              text: answer,
              attachments: [],
              streaming: false,
              createdAt: now,
              updatedAt: now,
              createdBy: "agent",
              creationSource: "provider",
            },
          },
          {
            id: EventId.make(`event:council-complete:${answerThreadId}`),
            type: "run.updated",
            threadId: answerThreadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "completed", completedAt: now },
          },
        ],
      });
    }
    const stale = yield* orchestrator
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("stale-comparison"),
        threadId,
        messageId: MessageId.make("council-compare:previous"),
        text: "/cross-check",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "mobile",
      })
      .pipe(Effect.flip);
    assert.equal(stale._tag, "OrchestratorDispatchError");
    yield* send("/cross-check", "cross-check");
    const duplicate = yield* send("/cross-check", "another-check").pipe(Effect.flip);
    assert.equal(duplicate._tag, "OrchestratorDispatchError");
    yield* send("@peer Look at the tests", "peer");
    yield* send("@lead Look at the docs", "lead");
    const lead = yield* projections.getThreadRecords(threadId, ["messages", "runs", "turnItems"]);
    const peer = yield* projections.getThreadRecords(setup.peerThreadId, ["messages", "runs"]);
    assert.isTrue(
      lead.turnItems.some(
        (item) =>
          item.type === "user_message" &&
          item.messageId === "message:council:peer" &&
          item.runId === null,
      ),
    );
    assert.equal(
      peer.runs[0]?.userMessageId,
      `council-reply:message:council:both:${setup.peerThreadId}`,
    );
    assert.equal(
      peer.runs[1]?.userMessageId,
      `council-check:message:council:cross-check:${setup.peerThreadId}`,
    );
    assert.lengthOf(lead.runs, 3);
    assert.lengthOf(peer.runs, 3);
    assert.includeMembers(
      lead.messages.map((item) => item.text),
      ["Research this", "Look at the docs", "@peer Look at the tests"],
    );
    assert.isTrue(peer.messages.some((item) => item.text.endsWith("Look at the tests")));
    assert.isTrue(lead.messages.some((item) => item.text.endsWith("The peer found a test gap.")));
    assert.isTrue(peer.messages.some((item) => item.text.endsWith("The lead found a dependency.")));
    assert.isTrue(peer.runs.every((run) => run.providerInstanceId === reviewInstanceId));
    // The peer works under the lead's permissions instead of stalling on hidden approvals.
    assert.equal(peer.thread.runtimeMode, "full-access");
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "preserves every peer's message row in multi-peer Council and updates peer options in place",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("thread:council-multi");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create-council-multi"),
        threadId,
        projectId: ProjectId.make("project:council-multi"),
        title: "Multi-peer Council",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const peer1Model = {
        instanceId: reviewInstanceId,
        model: "review",
        options: [{ id: "reasoningEffort", value: "high" }],
      };
      const peer2Model = {
        instanceId: modelSelection.instanceId,
        model: "second-peer",
      };
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("configure-council-multi-1"),
        threadId,
        collaboration: { mode: "council", model: peer1Model, models: [peer1Model, peer2Model] },
      });
      const initial = (yield* projections.getThread(threadId)).collaboration;
      assert.isTrue(initial?.mode === "council");
      if (initial?.mode !== "council" || !initial.peers) return;
      assert.lengthOf(initial.peers, 2);
      const [firstPeer, secondPeer] = initial.peers;

      // Updating peer 1's reasoning option reuses the exact same peer thread in place.
      const updatedPeer1Model = {
        instanceId: reviewInstanceId,
        model: "review",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      };
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("configure-council-multi-2"),
        threadId,
        collaboration: {
          mode: "council",
          model: updatedPeer1Model,
          models: [updatedPeer1Model, peer2Model],
        },
      });
      const afterOptionUpdate = (yield* projections.getThread(threadId)).collaboration;
      assert.isTrue(afterOptionUpdate?.mode === "council");
      if (afterOptionUpdate?.mode !== "council" || !afterOptionUpdate.peers) return;
      assert.equal(afterOptionUpdate.peers[0]?.peerThreadId, firstPeer!.peerThreadId);
      assert.equal(afterOptionUpdate.peers[1]?.peerThreadId, secondPeer!.peerThreadId);
      assert.deepEqual(
        (yield* projections.getThread(firstPeer!.peerThreadId)).modelSelection,
        updatedPeer1Model,
      );

      // Adding and then removing a never-run 3rd peer auto-archives it so idle ghosts stay out of Lineage.
      const thirdPeerModel = { instanceId: modelSelection.instanceId, model: "third-peer" };
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("configure-council-multi-3"),
        threadId,
        collaboration: {
          mode: "council",
          model: updatedPeer1Model,
          models: [updatedPeer1Model, peer2Model, thirdPeerModel],
        },
      });
      const withThird = (yield* projections.getThread(threadId)).collaboration;
      assert.isTrue(withThird?.mode === "council");
      if (withThird?.mode !== "council" || !withThird.peers) return;
      const thirdPeerId = withThird.peers[2]!.peerThreadId;
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("configure-council-multi-4"),
        threadId,
        collaboration: {
          mode: "council",
          model: updatedPeer1Model,
          models: [updatedPeer1Model, peer2Model],
        },
      });
      assert.isNotNull((yield* projections.getThread(thirdPeerId)).archivedAt);

      // Dispatching a shared prompt gives every peer its own non-colliding message row.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send-council-multi"),
        threadId,
        messageId: MessageId.make("message:council-multi:1"),
        text: "Compare training from scratch vs post-training",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const peer1Records = yield* projections.getThreadRecords(firstPeer!.peerThreadId, [
        "messages",
        "runs",
      ]);
      const peer2Records = yield* projections.getThreadRecords(secondPeer!.peerThreadId, [
        "messages",
        "runs",
      ]);
      assert.lengthOf(peer1Records.runs, 1);
      assert.lengthOf(peer2Records.runs, 1);
      assert.notEqual(peer1Records.runs[0]?.userMessageId, peer2Records.runs[0]?.userMessageId);
      assert.isTrue(
        peer1Records.messages.some((message) => message.id === peer1Records.runs[0]?.userMessageId),
      );
      assert.isTrue(
        peer2Records.messages.some((message) => message.id === peer2Records.runs[0]?.userMessageId),
      );

      // Multi-mention targeting @peer1 and @peer2 sends the full verbatim prompt to both peers
      // with distinct @peerN identities and does not start a new Lead run.
      const leadBeforeMultiPeer = yield* projections.getThreadRecords(threadId, ["runs"]);
      const multiPeerText =
        "@peer1 I agree with you on caching.\n@peer2 I think you are wrong about locking.";
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send-council-multi-mention-peers"),
        threadId,
        messageId: MessageId.make("message:council-multi:2"),
        text: multiPeerText,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const leadAfterMultiPeer = yield* projections.getThreadRecords(threadId, [
        "runs",
        "messages",
      ]);
      const peer1AfterMulti = yield* projections.getThreadRecords(firstPeer!.peerThreadId, [
        "messages",
        "runs",
      ]);
      const peer2AfterMulti = yield* projections.getThreadRecords(secondPeer!.peerThreadId, [
        "messages",
        "runs",
      ]);
      assert.lengthOf(leadAfterMultiPeer.runs, leadBeforeMultiPeer.runs.length);
      assert.isTrue(leadAfterMultiPeer.messages.some((message) => message.text === multiPeerText));
      assert.lengthOf(peer1AfterMulti.runs, 2);
      assert.lengthOf(peer2AfterMulti.runs, 2);
      const peer1SecondMessage = peer1AfterMulti.messages.find(
        (message) => message.id === peer1AfterMulti.runs[1]?.userMessageId,
      );
      const peer2SecondMessage = peer2AfterMulti.messages.find(
        (message) => message.id === peer2AfterMulti.runs[1]?.userMessageId,
      );
      assert.isTrue(peer1SecondMessage?.text.includes("You are @peer1 (review, xhigh)"));
      assert.isTrue(peer1SecondMessage?.text.endsWith(multiPeerText));
      assert.isTrue(peer2SecondMessage?.text.includes("You are @peer2 (second-peer)"));
      assert.isTrue(peer2SecondMessage?.text.endsWith(multiPeerText));

      // Targeting @lead and @peer2 runs Lead + Peer 2 without running Peer 1.
      const leadAndPeer2Text = "@lead implement the fix. @peer2 double check edge cases.";
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("send-council-lead-and-peer2"),
        threadId,
        messageId: MessageId.make("message:council-multi:3"),
        text: leadAndPeer2Text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const leadAfterLeadPeer2 = yield* projections.getThreadRecords(threadId, ["runs"]);
      const peer1AfterLeadPeer2 = yield* projections.getThreadRecords(firstPeer!.peerThreadId, [
        "runs",
      ]);
      const peer2AfterLeadPeer2 = yield* projections.getThreadRecords(secondPeer!.peerThreadId, [
        "runs",
      ]);
      assert.lengthOf(leadAfterLeadPeer2.runs, leadBeforeMultiPeer.runs.length + 1);
      assert.lengthOf(peer1AfterLeadPeer2.runs, 2);
      assert.lengthOf(peer2AfterLeadPeer2.runs, 3);

      // Mentioning an unconfigured peer returns an explicit dispatch error.
      const invalidPeerError = yield* orchestrator
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("send-council-invalid-peer"),
          threadId,
          messageId: MessageId.make("message:council-multi:4"),
          text: "@peer1 ok @peer3 check too",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        })
        .pipe(Effect.flip);
      assert.equal(invalidPeerError._tag, "OrchestratorDispatchError");
    }).pipe(Effect.provide(layerTest)),
);

it.effect("exchanges Council answers each turn and keeps the peer on the lead's permissions", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:council-exchange");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-council-exchange"),
      threadId,
      projectId: ProjectId.make("project:council-exchange"),
      title: "Council exchange",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    // Work done before Council is turned on must reach the new peer.
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-exchange:before"),
      threadId,
      messageId: MessageId.make("message:exchange:before"),
      text: "Earlier decision: keep the v2 parser",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const before = (yield* projections.getThreadRecords(threadId, ["runs"])).runs[0]!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:exchange-before-complete"),
          type: "run.updated",
          threadId,
          runId: before.id,
          occurredAt: yield* DateTime.now,
          payload: { ...before, status: "completed", completedAt: yield* DateTime.now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("configure-council-exchange"),
      threadId,
      collaboration: { mode: "council", model: { instanceId: reviewInstanceId, model: "review" } },
    });
    const setup = (yield* projections.getThread(threadId)).collaboration;
    if (setup?.mode !== "council") return assert.fail("Council was not saved");
    const peerThreadId = setup.peerThreadId;
    const peerSetup = yield* projections.getThread(peerThreadId);
    assert.equal(peerSetup.runtimeMode, "full-access");
    const nested = yield* orchestrator
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("nested-council"),
        threadId: peerThreadId,
        collaboration: { mode: "council", model: { instanceId: reviewInstanceId, model: "x" } },
      })
      .pipe(Effect.flip);
    assert.equal(nested._tag, "OrchestratorDispatchError");
    const send = (text: string, label: string) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send-exchange:${label}`),
        threadId,
        messageId: MessageId.make(`message:exchange:${label}`),
        text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
    const answer = (answerThreadId: ThreadId, text: string) =>
      Effect.gen(function* () {
        const records = yield* projections.getThreadRecords(answerThreadId, ["runs", "turnItems"]);
        const run = records.runs.at(-1)!;
        const prompt = records.turnItems.find(
          (item) => item.type === "user_message" && item.runId === run.id,
        )!;
        const now = yield* DateTime.now;
        const messageId = MessageId.make(`message:exchange-answer:${run.id}`);
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:exchange-item:${run.id}`),
              type: "turn-item.updated",
              threadId: answerThreadId,
              runId: run.id,
              occurredAt: now,
              payload: {
                ...prompt,
                id: TurnItemId.make(`item:exchange-answer:${run.id}`),
                type: "assistant_message",
                messageId,
                text,
                streaming: false,
                ordinal: prompt.ordinal + 1,
              } as never,
            },
            {
              id: EventId.make(`event:exchange-complete:${run.id}`),
              type: "run.updated",
              threadId: answerThreadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
      });
    const historyTexts = (target: ThreadId) =>
      projections
        .getThreadProjection(target)
        .pipe(
          Effect.map((projection) =>
            projection.contextHandoffs.flatMap(
              (handoff) => handoff.history?.messages.map((message) => message.text) ?? [],
            ),
          ),
        );

    yield* send("Research the parser", "first");
    assert.include(yield* historyTexts(peerThreadId), "Earlier decision: keep the v2 parser");
    yield* answer(threadId, "Lead: the parser drops trailing commas.");
    yield* answer(peerThreadId, "Peer: the parser tests skip unicode.");
    // Tighten permissions on the lead; the peer follows on the next shared turn.
    yield* orchestrator.dispatch({
      type: "thread.runtime-mode.set",
      commandId: CommandId.make("tighten-lead"),
      threadId,
      runtimeMode: "approval-required",
    });
    yield* send("Agree on a fix", "second");

    assert.include(yield* historyTexts(threadId), "Peer: the parser tests skip unicode.");
    assert.include(yield* historyTexts(peerThreadId), "Lead: the parser drops trailing commas.");
    assert.equal((yield* projections.getThread(peerThreadId)).runtimeMode, "approval-required");

    yield* answer(threadId, "Lead: patch the tokenizer.");
    yield* answer(peerThreadId, "Peer: also add a unicode test.");
    yield* send("Ship it", "third");
    const leadHistory = yield* historyTexts(threadId);
    // Each answer reaches the other side once.
    assert.equal(
      leadHistory.filter((text) => text === "Peer: the parser tests skip unicode.").length,
      1,
    );
    assert.include(leadHistory, "Peer: also add a unicode test.");
    assert.include(yield* historyTexts(peerThreadId), "Lead: patch the tokenizer.");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("merges other threads' history into an established thread once", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const projectId = ProjectId.make("project:history-merge");
    const makeThread = (name: string) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`thread:merge:${name}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create-merge:${name}`),
          threadId,
          projectId,
          title: `Feature ${name}`,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        return threadId;
      });
    const sendAndComplete = (threadId: ThreadId, text: string, label: string) =>
      Effect.gen(function* () {
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send-merge:${label}`),
          messageId: MessageId.make(`message-merge:${label}`),
          threadId,
          text,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:merge-complete:${label}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
      });
    const manualHandoffs = (threadId: ThreadId) =>
      projections
        .getThreadProjection(threadId)
        .pipe(
          Effect.map((projection) =>
            projection.contextHandoffs.filter((handoff) => handoff.strategy === "manual_context"),
          ),
        );
    const auth = yield* makeThread("auth");
    const billing = yield* makeThread("billing");
    const target = yield* makeThread("reports");
    yield* sendAndComplete(auth, "Auth uses short-lived tokens", "auth-1");
    yield* sendAndComplete(billing, "Billing retries webhooks", "billing-1");
    yield* sendAndComplete(target, "Start the reports feature", "target-1");

    const self = yield* orchestrator
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("merge-self"),
        threadId: target,
        historySources: { add: [target] },
      })
      .pipe(Effect.flip);
    assert.equal(self._tag, "OrchestratorDispatchError");

    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("merge-two"),
      threadId: target,
      historySources: { add: [auth, billing] },
    });
    assert.deepEqual(
      (yield* projections.getThread(target)).importedHistorySources?.map((s) => s.threadId),
      [auth, billing],
    );
    yield* sendAndComplete(target, "Use auth and billing decisions", "target-2");
    const merged = yield* manualHandoffs(target);
    assert.includeMembers(
      merged.flatMap((handoff) => handoff.history?.messages.map((message) => message.text) ?? []),
      ["Auth uses short-lived tokens", "Billing retries webhooks"],
    );
    assert.isTrue(merged.every((handoff) => handoff.summaryText.includes("t3_thread_search")));

    // Nothing new to send on the next turn.
    yield* sendAndComplete(target, "Continue", "target-3");
    assert.lengthOf(yield* manualHandoffs(target), 2);

    // Re-merging picks up only the source's newer work.
    yield* sendAndComplete(auth, "Auth adds refresh rotation", "auth-2");
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("refresh-auth"),
      threadId: target,
      historySources: { add: [auth], remove: [billing] },
    });
    yield* sendAndComplete(target, "Account for rotation", "target-4");
    const refreshed = yield* manualHandoffs(target);
    assert.lengthOf(refreshed, 3);
    const latest = refreshed.at(-1)!.history?.messages.map((message) => message.text) ?? [];
    assert.include(latest, "Auth adds refresh rotation");
    assert.notInclude(latest, "Auth uses short-lived tokens");
    assert.deepEqual(
      (yield* projections.getThread(target)).importedHistorySources?.map((s) => s.threadId),
      [auth],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("merges threads into one, hiding the sources until they are restored", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const projectId = ProjectId.make("project:thread-merge");
    const create = (name: string) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make(`thread:join:${name}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`create-join:${name}`),
          threadId,
          projectId,
          title: `Feature ${name}`,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`send-join:${name}`),
          messageId: MessageId.make(`message-join:${name}`),
          threadId,
          text: `Decision in ${name}`,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        return threadId;
      });
    const complete = (threadId: ThreadId) =>
      Effect.gen(function* () {
        const run = (yield* projections.getThreadRecords(threadId, ["runs"])).runs.at(-1)!;
        const now = yield* DateTime.now;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make(`event:join-complete:${run.id}`),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "completed", completedAt: now },
            },
          ],
        });
      });
    const auth = yield* create("auth");
    const billing = yield* create("billing");
    const main = yield* create("main");
    yield* complete(auth);
    yield* complete(main);

    // Billing is still running.
    const busy = yield* orchestrator
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("merge-busy"),
        threadId: main,
        historySources: { add: [auth, billing], merge: true },
      })
      .pipe(Effect.flip);
    assert.equal(busy._tag, "OrchestratorDispatchError");
    assert.isNull((yield* projections.getThread(auth)).archivedAt);

    yield* complete(billing);
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("merge-two"),
      threadId: main,
      historySources: { add: [auth, billing], merge: true },
    });
    for (const source of [auth, billing]) {
      const merged = yield* projections.getThread(source);
      assert.isNotNull(merged.archivedAt);
      assert.equal(merged.mergedInto?.threadId, main);
    }
    const target = yield* projections.getThread(main);
    assert.isNull(target.archivedAt);
    assert.deepEqual(
      target.importedHistorySources?.map((source) => source.threadId),
      [auth, billing],
    );

    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send-join:combined"),
      messageId: MessageId.make("message-join:combined"),
      threadId: main,
      text: "Continue with everything",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const history = (yield* projections.getThreadProjection(main)).contextHandoffs.flatMap(
      (handoff) => handoff.history?.messages.map((message) => message.text) ?? [],
    );
    assert.includeMembers(history, ["Decision in auth", "Decision in billing"]);

    // A merged thread can't take more merges, and restoring brings it back.
    const nested = yield* orchestrator
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("merge-into-merged"),
        threadId: auth,
        historySources: { add: [main], merge: true },
      })
      .pipe(Effect.flip);
    assert.equal(nested._tag, "OrchestratorDispatchError");
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("unmerge-auth"),
      threadId: main,
      historySources: { remove: [auth] },
    });
    const restored = yield* projections.getThread(auth);
    assert.isNull(restored.archivedAt);
    assert.isNull(restored.mergedInto ?? null);
    assert.deepEqual(
      (yield* projections.getThread(main)).importedHistorySources?.map((s) => s.threadId),
      [billing],
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("enforces the orchestration worker and keeps its pull-request links independent", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const parentThreadId = ThreadId.make("thread:parent-pr");
    const projectId = ProjectId.make("project:parent-pr");
    const parentPullRequest = {
      projectId,
      repository: "pingdotgg/t3code",
      number: 123,
      url: "https://github.com/pingdotgg/t3code/pull/123",
    };
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-parent-pr"),
      threadId: parentThreadId,
      projectId,
      title: "Parent with a linked PR",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "feature/parent-pr",
      worktreePath: "/repo-worktree",
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("link-parent-pr"),
      threadId: parentThreadId,
      linkedPullRequest: parentPullRequest,
      collaboration: {
        mode: "orchestration",
        model: { instanceId: reviewInstanceId, model: "review" },
      },
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-parent-pr"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:parent-pr"),
      text: "Delegate a review",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parent = yield* projections.getThreadProjection(parentThreadId);
    const parentRun = parent.runs[0]!;
    const request = {
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-parent-pr"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Review the changes",
      modelSelection: { instanceId: reviewInstanceId, model: "review" },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    } as const;
    const wrongWorker = yield* orchestrator
      .dispatch({ ...request, commandId: CommandId.make("reject-wrong-worker"), modelSelection })
      .pipe(Effect.flip);
    assert.equal(wrongWorker._tag, "OrchestratorDispatchError");
    yield* orchestrator.dispatch(request);
    const updatedParent = yield* projections.getThreadProjection(parentThreadId);
    const childThreadId = updatedParent.subagents[0]!.childThreadId!;
    const child = yield* projections.getThreadProjection(childThreadId);
    assert.deepEqual(child.runs[0]?.modelSelection, request.modelSelection);
    assert.isNull(child.thread.linkedPullRequest);
    assert.deepEqual(child.thread.pullRequests, []);
    assert.equal(child.thread.branch, parent.thread.branch);
    assert.equal(child.thread.worktreePath, parent.thread.worktreePath);
    assert.equal(child.thread.lineage.parentThreadId, parentThreadId);

    const childPullRequest = {
      ...parentPullRequest,
      number: 456,
      url: "https://github.com/pingdotgg/t3code/pull/456",
    };
    yield* orchestrator.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("link-child-pr"),
      threadId: childThreadId,
      linkedPullRequest: childPullRequest,
    });
    const linkedChild = yield* projections.getThreadProjection(childThreadId);
    assert.deepEqual(linkedChild.thread.linkedPullRequest, childPullRequest);
    assert.deepEqual(
      linkedChild.thread.pullRequests?.map((link) => link.number),
      [456],
    );
    const parentAfterChildLink = yield* projections.getThreadProjection(parentThreadId);
    assert.deepEqual(parentAfterChildLink.thread.linkedPullRequest, parentPullRequest);
    assert.deepEqual(parentAfterChildLink.thread.pullRequests, parent.thread.pullRequests);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("wakes the parent once when its delegated task asks a question", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const reactor = yield* DelegatedTaskQuestionReactor.DelegatedTaskQuestionReactor;
    const parentThreadId = ThreadId.make("thread:question-parent");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-question-parent"),
      threadId: parentThreadId,
      projectId: ProjectId.make("project:question"),
      title: "Parent",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("start-question-parent"),
      threadId: parentThreadId,
      messageId: MessageId.make("message:question-parent"),
      text: "Delegate the research",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const parentRun = (yield* projections.getThreadProjection(parentThreadId)).runs[0]!;
    yield* orchestrator.dispatch({
      type: "delegated_task.request",
      commandId: CommandId.make("delegate-question-task"),
      parentThreadId,
      parentRunId: parentRun.id,
      parentNodeId: parentRun.rootNodeId!,
      task: "Research the sources",
      completionWake: "settled_only",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
    });
    const task = (yield* projections.getThreadProjection(parentThreadId)).subagents[0]!;
    const childRun = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs[0]!;
    const now = yield* DateTime.now;
    const requestEvent = (
      eventId: string,
      requestId: string,
      responseCapability: "live" | "message" = "message",
      kind: "user_input" | "command" = "user_input",
      run = childRun,
    ) =>
      ({
        id: EventId.make(eventId),
        type: "runtime-request.updated",
        threadId: task.childThreadId!,
        runId: run.id,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make(requestId),
          nodeId: run.rootNodeId!,
          providerTurnId: null,
          nativeRequestRef: null,
          kind,
          status: "pending",
          responseCapability:
            responseCapability === "live"
              ? { type: "live", providerSessionId: ProviderSessionId.make("session:question") }
              : { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      }) satisfies OrchestrationV2DomainEvent;
    const question = requestEvent("event:question", "request:question", "live");
    const asyncQuestion = requestEvent("event:async-question", "request:async-question");
    const answered = requestEvent("event:answered", "request:answered", "live");
    const approval = requestEvent("event:approval", "request:approval", "message", "command");
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({
      events: [question, asyncQuestion, answered, approval],
    });

    yield* reactor.handle(question);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some(
        (message) => message.notification !== undefined,
      ),
    );
    yield* reactor.handle(asyncQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      1,
    );
    yield* reactor.handle(asyncQuestion);
    yield* reactor.handle(answered);
    yield* eventSink.write({
      events: [
        {
          ...answered,
          id: EventId.make("event:answered-resolved"),
          payload: { ...answered.payload, status: "resolved", resolvedAt: now },
        },
      ],
    });
    yield* reactor.handle(answered);
    yield* reactor.handle(approval);

    const wakes = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.include(wakes[0]?.text, "asked a question and is still working");
    assert.deepEqual(
      wakes.map((message) => message.notification),
      [
        {
          source: {
            kind: "delegated_task",
            taskIds: [task.id],
            childThreadId: task.childThreadId!,
          },
          outcome: "updated",
          summary: 'Delegated task "Research the sources" has a question',
        },
      ],
    );

    const wakeRun = (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
      (run) => run.userMessageId === wakes[0]!.id,
    )!;
    assert.equal(wakeRun.status, "queued");
    const resolved = {
      ...asyncQuestion,
      id: EventId.make("event:question-resolved"),
      payload: { ...asyncQuestion.payload, status: "resolved" as const, resolvedAt: now },
    };
    yield* eventSink.write({ events: [resolved] });
    yield* reactor.handle(resolved);
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["runs"])).runs.find(
        (run) => run.id === wakeRun.id,
      )?.status,
      "cancelled",
    );
    const parentCompleted = {
      id: EventId.make("event:question-parent-completed"),
      type: "run.updated",
      threadId: parentThreadId,
      runId: parentRun.id,
      occurredAt: now,
      payload: { ...parentRun, status: "completed", completedAt: now },
    } satisfies OrchestrationV2DomainEvent;
    for (const status of [
      "preparing",
      "starting",
      "running",
      "queued",
      "cancelled",
      "rolled_back",
      "interrupted",
    ] as const) {
      yield* reactor.handle({ ...parentCompleted, payload: { ...parentRun, status } });
    }
    assert.equal(
      (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
      2,
    );
    yield* eventSink.write({ events: [parentCompleted] });
    for (const state of ["disposed", "pending"] as const) {
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`event:question-task-${state}`),
            type: "subagent.updated",
            threadId: parentThreadId,
            occurredAt: now,
            payload: { ...task, completionDelivery: { state, observedByRunId: null } },
          },
        ],
      });
      yield* reactor.handle(parentCompleted);
      if (state === "disposed") {
        assert.equal(
          (yield* projections.getThreadRecords(parentThreadId, ["messages"])).messages.length,
          2,
        );
      }
    }
    yield* reactor.handle(parentCompleted);
    const caughtUp = (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
      (message) => message.notification !== undefined,
    );
    assert.equal(caughtUp.length, 2);
    assert.equal(
      caughtUp.filter((message) => message.text.includes(`requestId ${question.payload.id}.`))
        .length,
      1,
    );
    assert.include(caughtUp[1]?.text, "is blocked on a question");
    assert.isFalse(
      caughtUp.some((message) => message.text.includes(`requestId ${answered.payload.id}.`)),
    );
    yield* reactor.handle(question);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      2,
    );
    const terminalQuestion = requestEvent(
      "event:terminal-question",
      "request:terminal-question",
      "live",
    );
    yield* eventSink.write({ events: [terminalQuestion] });
    yield* reactor.handle(terminalQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      3,
    );
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("event:question-parent-running-again"),
          type: "run.updated",
          threadId: parentThreadId,
          runId: parentRun.id,
          occurredAt: now,
          payload: { ...parentRun, status: "running", completedAt: null },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "delegated_task.wake-policy",
      commandId: CommandId.make("terminal-question-wait-ended"),
      parentThreadId,
      taskId: task.id,
      completionWake: "always",
    });
    const upgradedQuestion = requestEvent(
      "event:upgraded-question",
      "request:upgraded-question",
      "live",
    );
    yield* eventSink.write({ events: [upgradedQuestion] });
    yield* reactor.handle(upgradedQuestion);
    assert.equal(
      (yield* projections.getThreadProjection(parentThreadId)).messages.filter(
        (message) => message.notification !== undefined,
      ).length,
      4,
    );
    const waitDelivered = requestEvent("event:wait-delivered", "request:wait-delivered", "live");
    const waitDeliveredParentCompleted = {
      ...parentCompleted,
      id: EventId.make("event:wait-delivered-parent-completed"),
    };
    yield* eventSink.write({ events: [waitDelivered, waitDeliveredParentCompleted] });
    yield* reactor.handle(waitDeliveredParentCompleted);
    assert.isFalse(
      (yield* projections.getThreadProjection(parentThreadId)).messages.some((message) =>
        message.text.includes(`requestId ${waitDelivered.payload.id}.`),
      ),
    );
    yield* eventSink.write({
      commandId: CommandId.make("command:runtime-reconcile:question-followup"),
      events: [
        {
          id: EventId.make("event:question-child-completed"),
          type: "run.updated",
          threadId: task.childThreadId!,
          occurredAt: now,
          payload: { ...childRun, status: "completed", completedAt: now },
        },
        {
          id: EventId.make("event:question-task-completed"),
          type: "subagent.updated",
          threadId: parentThreadId,
          occurredAt: now,
          payload: {
            ...task,
            status: "completed",
            result: "Sources researched.",
            completedAt: now,
          },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("question-followup"),
      threadId: task.childThreadId!,
      messageId: MessageId.make("message:question-followup"),
      text: "Check the sources again",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const followup = (yield* projections.getThreadRecords(task.childThreadId!, ["runs"])).runs.find(
      (run) => run.userMessageId === "message:question-followup",
    )!;
    assert.isDefined(followup.delegatedTaskId);
    assert.notEqual(followup.delegatedTaskId, task.id);
    const followupQuestion = requestEvent(
      "event:followup-question",
      "request:followup-question",
      "live",
      "user_input",
      followup,
    );
    yield* eventSink.write({ events: [followupQuestion] });
    yield* reactor.handle(followupQuestion);
    const followupWake = (yield* projections.getThreadRecords(parentThreadId, [
      "messages",
    ])).messages.find((message) =>
      message.text.includes(`requestId ${followupQuestion.payload.id}`),
    )!;
    assert.deepEqual(followupWake.notification?.source, {
      kind: "delegated_task",
      taskIds: [followup.delegatedTaskId],
      childThreadId: task.childThreadId!,
    });
  }).pipe(Effect.provide(DelegatedTaskQuestionReactor.layer.pipe(Layer.provideMerge(layerTest)))),
);

it.effect.each([false, true])("rejects thread.create for an existing id (deleted: %s)", (deleted) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make(`thread:duplicate-create:${deleted}`);
    const create = {
      type: "thread.create",
      commandId: CommandId.make(`create:${threadId}`),
      threadId,
      projectId: ProjectId.make("project:duplicate-create"),
      title: "Original",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      importedNativeThread: {
        ref: { driver: adapter.driver, nativeId: "native-original", strength: "strong" },
      },
    } as const;
    yield* orchestrator.dispatch(create);
    if (deleted) {
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(`delete:${threadId}`),
        threadId,
      });
    }
    const before = yield* projections.getThread(threadId);
    assert.isNotNull(before.activeProviderThreadId);
    assert.equal(before.deletedAt !== null, deleted);
    const sequence = yield* orchestrator.getThreadEventSequence(threadId);
    yield* TestClock.adjust("1 second");
    const duplicate = {
      ...create,
      commandId: CommandId.make(`duplicate:${threadId}`),
      title: "Replacement",
      importedNativeThread: undefined,
    };
    const outcome = yield* orchestrator.dispatch(duplicate).pipe(Effect.result);
    assert.ok(Result.isFailure(outcome), "duplicate create must be rejected");
    const refused = outcome.failure;
    assert.equal(refused._tag, "OrchestratorThreadAlreadyExistsError");
    assert.equal(refused.message, `Thread ${threadId} already exists. Use a new thread id.`);
    assert.deepEqual(yield* projections.getThread(threadId), before);
    assert.equal(yield* orchestrator.getThreadEventSequence(threadId), sequence);
    const retried = yield* orchestrator.dispatch(duplicate).pipe(Effect.flip);
    assert.equal(retried._tag, "OrchestratorCommandPreviouslyRejectedError");
    assert.include(retried.message, refused.message);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("replays a thread.create receipt without changing the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadId = ThreadId.make("thread:create-receipt-replay");
    const create = {
      type: "thread.create",
      commandId: CommandId.make("create:receipt-replay"),
      threadId,
      projectId: ProjectId.make("project:duplicate-create"),
      title: "Original",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    } as const;
    const original = yield* orchestrator.dispatch(create);
    const before = yield* projections.getThread(threadId);
    const replayed = yield* orchestrator.dispatch(create);
    assert.equal(replayed.sequence, original.sequence);
    // Marked so client analytics do not count the retry again.
    assert.deepEqual(replayed, { ...original, replayed: true });
    assert.deepEqual(yield* projections.getThread(threadId), before);
    assert.equal(yield* orchestrator.getThreadEventSequence(threadId), original.sequence);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("explicit settle clears snooze atomically and stays idempotent after re-snoozing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const events = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make("thread:settle-snoozed");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-settle-snoozed"),
      threadId,
      projectId: ProjectId.make("project:settle-snoozed"),
      title: "Snoozed thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    const now = yield* DateTime.now;
    const settledAt = DateTime.add(now, { seconds: 1 });
    const snoozedUntil = DateTime.add(now, { hours: 1 });
    for (const round of [1, 2]) {
      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make(`snooze-before-settle-${round}`),
        threadId,
        snoozedUntil: DateTime.formatIso(snoozedUntil),
      });
      assert.deepInclude(yield* projections.getThread(threadId), {
        snoozedUntil,
        snoozedAt: yield* DateTime.now,
      });
      yield* TestClock.adjust("1 second");
      const commandId = CommandId.make(`settle-snoozed-${round}`);
      yield* orchestrator.dispatch({ type: "thread.settle", commandId, threadId });
      const expected = {
        settledOverride: "settled",
        settledAt,
        snoozedUntil: null,
        snoozedAt: null,
        updatedAt: yield* DateTime.now,
      } as const;
      const committed = yield* events.readByCommandId({ commandId }).pipe(Stream.runCollect);
      assert.lengthOf(committed, 1);
      assert.equal(committed[0]?.event.type, "thread.settled");
      assert.deepInclude(committed[0]?.event.payload, expected);
      const settled = yield* projections.getThreadShell(threadId);
      assert.deepInclude(settled, expected);
      assert.deepInclude((yield* projections.getThreadProjection(threadId)).thread, expected);

      yield* TestClock.adjust("1 second");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`settle-again-${round}`),
        threadId,
      });
      assert.deepEqual(yield* projections.getThreadShell(threadId), settled);
    }
    yield* orchestrator.dispatch({
      type: "thread.unsettle",
      commandId: CommandId.make("unsettle-after-snooze"),
      threadId,
      reason: "user",
    });
    const active = {
      settledOverride: "active",
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
    } as const;
    assert.deepInclude(yield* projections.getThreadShell(threadId), active);
    assert.deepInclude((yield* projections.getThreadProjection(threadId)).thread, active);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("dispatch records the command outcome and its duration", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const successes = Metric.value(
      Metric.withAttributes(orchestrationCommandsTotal, {
        commandType: "thread.create",
        outcome: "success",
      }),
    );
    const durations = Metric.value(
      Metric.withAttributes(orchestrationCommandDuration, { commandType: "thread.create" }),
    );
    const successesBefore = (yield* successes).count;
    const durationsBefore = (yield* durations).count;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create-dispatch-metrics"),
      threadId: ThreadId.make("thread:dispatch-metrics"),
      projectId: ProjectId.make("project:dispatch-metrics"),
      title: "Dispatch metrics",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    assert.strictEqual((yield* successes).count - successesBefore, 1);
    assert.strictEqual((yield* durations).count - durationsBefore, 1);
  }).pipe(Effect.provide(layerTest)),
);
