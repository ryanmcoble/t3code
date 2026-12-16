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

const COUNCIL_MENTION_PATTERN =
  /(?:^|(?<![A-Za-z0-9._+\-@]))@(lead|all|everyone|peers|peer([1-9]\d*)?)(?![A-Za-z0-9_/-]|\.[A-Za-z0-9])/gi;

function maskMarkdownCode(text: string): string {
  return text.replace(
    /(^|\n)([ \t]{0,3}(?:`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*(?=\n|$)|$))|`[^`\n]+`/g,
    (match) => match.replace(/[^\n]/g, " "),
  );
}

export interface CouncilMentionRouting {
  readonly hasMentions: boolean;
  readonly includeLead: boolean;
  readonly peerIndices: ReadonlyArray<number>;
  readonly invalidPeerNumbers: ReadonlyArray<number>;
  readonly prompt: string;
  readonly isEmptyAfterMentions: boolean;
}

/**
 * Parses one or more Council `@mentions` anywhere in a user message (outside markdown code).
 * Supports `@lead`, `@peer`, `@peers`, `@peer1`..`@peer4`, `@all`, and `@everyone`.
 * Multi-mention or mid-sentence prompts keep the full text verbatim so every targeted participant
 * sees the entire prompt and knows which sections are directed to it.
 */
export function parseCouncilMentions(text: string, peerCount: number): CouncilMentionRouting {
  const trimmed = text.trim();
  const safePeerCount = Math.max(0, peerCount);
  const allPeerIndices = Array.from({ length: safePeerCount }, (_, index) => index);
  const masked = maskMarkdownCode(trimmed);
  const matches: Array<{
    readonly start: number;
    readonly end: number;
    readonly token: string;
    readonly peerNum: number | null;
  }> = [];

  for (const match of masked.matchAll(COUNCIL_MENTION_PATTERN)) {
    const start = match.index ?? 0;
    const raw = match[0];
    const token = (match[1] ?? "").toLowerCase();
    const peerNum = match[2] !== undefined ? Number(match[2]) : null;
    matches.push({ start, end: start + raw.length, token, peerNum });
  }

  if (matches.length === 0) {
    return {
      hasMentions: false,
      includeLead: true,
      peerIndices: allPeerIndices,
      invalidPeerNumbers: [],
      prompt: trimmed,
      isEmptyAfterMentions: trimmed.length === 0,
    };
  }

  let includeLead = false;
  let includeAllPeers = false;
  const peerIndexSet = new Set<number>();
  const invalidPeerSet = new Set<number>();

  for (const match of matches) {
    if (match.token === "all" || match.token === "everyone") {
      includeLead = true;
      includeAllPeers = true;
    } else if (match.token === "lead") {
      includeLead = true;
    } else if (match.token === "peer" || match.token === "peers") {
      includeAllPeers = true;
    } else if (match.peerNum !== null) {
      if (match.peerNum >= 1 && match.peerNum <= safePeerCount) {
        peerIndexSet.add(match.peerNum - 1);
      } else {
        invalidPeerSet.add(match.peerNum);
      }
    }
  }

  const peerIndices = includeAllPeers
    ? allPeerIndices
    : [...peerIndexSet].sort((left, right) => left - right);
  const invalidPeerNumbers = [...invalidPeerSet].sort((left, right) => left - right);

  // Check if any meaningful text exists outside the matched @mentions.
  let remaining = "";
  let cursor = 0;
  for (const match of matches) {
    remaining += trimmed.slice(cursor, match.start);
    cursor = match.end;
  }
  remaining += trimmed.slice(cursor);
  const isEmptyAfterMentions = remaining.trim().length === 0;

  // Strip a single leading "@handle " mention for backwards-compatible clean single-target prompts,
  // while keeping multi-mention or mid-message prompts verbatim so every participant sees all tags.
  const firstMatch = matches[0]!;
  const stripSingleLeadingMention =
    matches.length === 1 &&
    firstMatch.start === 0 &&
    (firstMatch.end === trimmed.length || /^\s/.test(trimmed.slice(firstMatch.end)));
  const prompt = stripSingleLeadingMention ? trimmed.slice(firstMatch.end).trimStart() : trimmed;

  return {
    hasMentions: true,
    includeLead,
    peerIndices,
    invalidPeerNumbers,
    prompt,
    isEmptyAfterMentions,
  };
}

export function addressCouncil(text: string, recipient: CouncilRecipient = "Both"): string {
  if (
    recipient === "Both" ||
    text.trimStart().startsWith("/") ||
    parseCouncilMentions(text, MAX_COLLABORATION_MODELS).hasMentions
  ) {
    return text;
  }
  return `@${recipient.toLowerCase()} ${text}`;
}

function formatCouncilParticipantLabel(handle: string, model: ModelSelection): string {
  const opts = formatModelSelectionOptions(model);
  return opts ? `${handle} (${model.model}, ${opts})` : `${handle} (${model.model})`;
}

export function formatCouncilLeadRoleContext(input: {
  readonly leadModel: ModelSelection;
  readonly peers: ReadonlyArray<ThreadCollaborationCouncilPeer>;
}): string {
  const selfLabel = formatCouncilParticipantLabel("@lead", input.leadModel);
  const otherLabels = input.peers
    .map((peer, index) => formatCouncilParticipantLabel(`@peer${index + 1}`, peer.model))
    .join(", ");
  return `You are ${selfLabel} in a Council${otherLabels ? ` with ${otherLabels}` : ""}. When the user addresses specific @handles (such as @lead, @peer1, @peer2, @peers, or @all), respond directly to parts addressed to @lead or everyone while keeping full context from the rest of the message.`;
}

export function formatCouncilPeerTurnPrompt(input: {
  readonly peerIndex: number;
  readonly leadModel: ModelSelection;
  readonly peers: ReadonlyArray<ThreadCollaborationCouncilPeer>;
  readonly prompt: string;
}): string {
  const selfHandle = `@peer${input.peerIndex + 1}`;
  const selfPeer = input.peers[input.peerIndex];
  const selfLabel = selfPeer
    ? formatCouncilParticipantLabel(selfHandle, selfPeer.model)
    : selfHandle;
  const others = [
    formatCouncilParticipantLabel("@lead", input.leadModel),
    ...input.peers.flatMap((peer, index) =>
      index === input.peerIndex
        ? []
        : [formatCouncilParticipantLabel(`@peer${index + 1}`, peer.model)],
    ),
  ].join(", ");
  return `You are ${selfLabel} in a Council with ${others}. Respond as a Council peer. Research and review without changing files. When the user addresses specific @handles, respond directly to parts addressed to ${selfHandle}, @peers, or @all while keeping full context from the rest of the message.\n\nUser message:\n${input.prompt}`;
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
