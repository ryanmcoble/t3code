import type { StartThreadTurnInput } from "../operations/commands.ts";
import {
  type ModelSelection,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  comparableCouncilPair,
  councilComparisonId,
  councilPeerMessageId,
} from "@t3tools/shared/council";
import type { ThreadStructure } from "./models.ts";

export interface CouncilPeerReply {
  readonly peerThreadId: ThreadId;
  readonly model: string;
  readonly modelSelection: ModelSelection;
  readonly text: string;
  readonly status: OrchestrationV2Run["status"];
  readonly compare: StartThreadTurnInput | null;
}

export interface CouncilRow {
  readonly lead?: string;
  readonly leadModelSelection?: ModelSelection;
  readonly comparison?: boolean;
  readonly peer?: CouncilPeerReply;
  readonly peers?: ReadonlyArray<CouncilPeerReply>;
}

export function councilRows(
  lead: ThreadStructure,
  peersInput: OrchestrationV2ThreadProjection | ReadonlyArray<OrchestrationV2ThreadProjection>,
) {
  const peerList: ReadonlyArray<OrchestrationV2ThreadProjection> = Array.isArray(peersInput)
    ? peersInput
    : [peersInput];
  const rows = new Map<string, CouncilRow>();
  const lastAssistant = new Map<RunId, string>();
  const leadModels = new Map(lead.runs.map((run) => [run.id, run.modelSelection]));

  for (const { item } of lead.visibleTurnItems) {
    if (item.type !== "assistant_message" || !item.runId) continue;
    const selection = leadModels.get(item.runId);
    if (selection) {
      lastAssistant.set(item.runId, item.messageId);
      rows.set(item.messageId, { lead: selection.model, leadModelSelection: selection });
    }
  }

  const prompts = lead.runs.map((run) => ({
    id: run.userMessageId,
    runId: run.id as RunId | null,
  }));
  for (const message of lead.messages) {
    if (message.runId === null && message.role === "user") prompts.push(message);
  }

  for (const peer of peerList) {
    const pair = comparableCouncilPair(lead.runs, peer.runs);
    const peerRuns = new Map(peer.runs.map((run) => [run.userMessageId, run]));
    const answers = new Map<RunId, string>();
    for (const message of peer.messages) {
      if (message.role === "assistant" && message.runId && message.text.trim()) {
        answers.set(message.runId, message.text);
      }
    }
    for (const { item } of peer.visibleTurnItems) {
      if (item.type === "assistant_message" && item.runId && item.text.trim()) {
        answers.set(item.runId, item.text);
      }
    }

    for (const message of prompts) {
      const comparison =
        peerRuns.get(councilPeerMessageId(message.id, true, peer.thread.id)) ??
        peerRuns.get(councilPeerMessageId(message.id, true));
      const run =
        comparison ??
        peerRuns.get(councilPeerMessageId(message.id, false, peer.thread.id)) ??
        peerRuns.get(councilPeerMessageId(message.id, false));
      if (!run) continue;
      if (comparison) {
        rows.set(message.id, { ...rows.get(message.id), comparison: true });
      }
      const assistant = message.runId ? lastAssistant.get(message.runId) : undefined;
      const anchor = assistant ?? message.id;
      const text = answers.get(run.id) ?? "";
      const reply: CouncilPeerReply = {
        peerThreadId: peer.thread.id,
        model: run.modelSelection.model,
        modelSelection: run.modelSelection,
        text:
          text ||
          (run.status === "waiting"
            ? "Waiting for input in the peer thread."
            : run.status === "completed"
              ? "No text reply."
              : `Peer ${run.status}…`),
        status: run.status,
        compare:
          assistant && text && pair?.peer.id === run.id
            ? {
                threadId: lead.thread.id,
                runtimeMode: lead.thread.runtimeMode,
                interactionMode: lead.thread.interactionMode,
                dispatchMode: "queue",
                message: {
                  messageId: councilComparisonId(run),
                  role: "user",
                  text: "/cross-check",
                  attachments: [],
                },
              }
            : null,
      };
      const existing = rows.get(anchor);
      const nextPeers = [...(existing?.peers ?? []), reply];
      rows.set(anchor, {
        ...existing,
        peer: nextPeers[0]!,
        peers: nextPeers,
      });
    }
  }
  return rows;
}
