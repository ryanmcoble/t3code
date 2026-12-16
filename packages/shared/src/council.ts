import {
  MessageId,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type ThreadCollaborationCouncilPeer,
  type ThreadCollaborationSelection,
  type ThreadId,
} from "@t3tools/contracts";

export const MAX_COLLABORATION_MODELS = 4;

export const councilRecipients = ["Both", "Lead", "Peer"] as const;
export type CouncilRecipient = (typeof councilRecipients)[number];

export function addressCouncil(text: string, recipient: CouncilRecipient = "Both"): string {
  if (recipient === "Both" || /^(?:@(lead|peers?|peer[1-4])(?:\s|$)|\/)/i.test(text.trimStart())) {
    return text;
  }
  return `@${recipient.toLowerCase()} ${text}`;
}

export function councilPeerMessageId(
  source: MessageId,
  comparison: boolean,
  peerThreadId?: ThreadId,
) {
  const base = `council-${comparison ? "check" : "reply"}:${source}`;
  return MessageId.make(peerThreadId ? `${base}:${peerThreadId}` : base);
}

export function councilComparisonId(run: OrchestrationV2Run) {
  return MessageId.make(`council-compare:${run.id}`);
}

export function sameModelSelection(left: ModelSelection, right: ModelSelection): boolean {
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const leftOptions = left.options ?? [];
  const rightOptions = right.options ?? [];
  if (leftOptions.length !== rightOptions.length) return false;
  return leftOptions.every((option, index) => {
    const other = rightOptions[index];
    return other !== undefined && option.id === other.id && option.value === other.value;
  });
}

export function collaborationSelectionModels(
  selection: ThreadCollaborationSelection,
): ReadonlyArray<ModelSelection> {
  return selection.models && selection.models.length > 0 ? selection.models : [selection.model];
}

export function councilPeersOf(
  collaboration: Extract<
    NonNullable<OrchestrationV2AppThread["collaboration"]>,
    { readonly mode: "council" }
  >,
): ReadonlyArray<ThreadCollaborationCouncilPeer> {
  return collaboration.peers && collaboration.peers.length > 0
    ? collaboration.peers
    : [{ model: collaboration.model, peerThreadId: collaboration.peerThreadId }];
}

export function collaborationModels(
  collaboration: NonNullable<OrchestrationV2AppThread["collaboration"]>,
): ReadonlyArray<ModelSelection> {
  if (collaboration.mode === "council") {
    return councilPeersOf(collaboration).map((peer) => peer.model);
  }
  return collaboration.models && collaboration.models.length > 0
    ? collaboration.models
    : [collaboration.model];
}

export function formatModelSelectionOptions(selection: ModelSelection): string {
  const options = selection.options ?? [];
  if (options.length === 0) return "";
  return options
    .map((option) =>
      typeof option.value === "boolean" ? (option.value ? option.id : "") : String(option.value),
    )
    .filter((value) => value.length > 0)
    .join(", ");
}

export function comparableCouncilPair(
  lead: ReadonlyArray<OrchestrationV2Run>,
  peer: ReadonlyArray<OrchestrationV2Run>,
) {
  const left = lead.at(-1);
  const right = peer.at(-1);
  const busy = (run: OrchestrationV2Run) =>
    ["preparing", "queued", "starting", "running", "waiting"].includes(run.status);
  if (
    left?.status !== "completed" ||
    right?.status !== "completed" ||
    (right.userMessageId !== councilPeerMessageId(left.userMessageId, false, right.threadId) &&
      right.userMessageId !== councilPeerMessageId(left.userMessageId, false)) ||
    lead.some(busy) ||
    peer.some(busy)
  )
    return null;
  return { lead: left, peer: right };
}

const COUNCIL_PEER_PREFIX = "council-peer:";

/** Council peers are server-owned helper threads; they cannot start their own collaboration. */
export function isCouncilPeerThreadId(threadId: string): boolean {
  return threadId.startsWith(COUNCIL_PEER_PREFIX);
}

/** How many saved threads one thread may pull history from, including a Council partner. */
export const MAX_THREAD_HISTORY_SOURCES = 8;
