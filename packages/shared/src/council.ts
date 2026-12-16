import { MessageId, type OrchestrationV2Run } from "@t3tools/contracts";

export const councilRecipients = ["Both", "Lead", "Peer"] as const;
export type CouncilRecipient = (typeof councilRecipients)[number];

export function addressCouncil(text: string, recipient: CouncilRecipient = "Both"): string {
  if (recipient === "Both" || /^(?:@(lead|peer)(?:\s|$)|\/)/i.test(text.trimStart())) return text;
  return `@${recipient.toLowerCase()} ${text}`;
}

export function councilPeerMessageId(source: MessageId, comparison: boolean) {
  return MessageId.make(`council-${comparison ? "check" : "reply"}:${source}`);
}

export function councilComparisonId(run: OrchestrationV2Run) {
  return MessageId.make(`council-compare:${run.id}`);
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
    right.userMessageId !== councilPeerMessageId(left.userMessageId, false) ||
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
