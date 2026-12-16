import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  addressCouncil,
  formatCouncilLeadRoleContext,
  formatCouncilPeerTurnPrompt,
  parseCouncilMentions,
} from "./council.ts";

it("addresses one prompt without overriding mentions or intercepting commands", () => {
  expect(addressCouncil("Review the diff", "Both")).toBe("Review the diff");
  expect(addressCouncil("Review the diff", "Peer")).toBe("@peer Review the diff");
  expect(addressCouncil("@peer-review/file", "Lead")).toBe("@lead @peer-review/file");
  expect(addressCouncil(" @LEAD Review", "Peer")).toBe(" @LEAD Review");
  expect(addressCouncil("@peer1 I agree.\n@peer2 I disagree.", "Lead")).toBe(
    "@peer1 I agree.\n@peer2 I disagree.",
  );
  expect(addressCouncil("Hey @peer2 check this", "Lead")).toBe("Hey @peer2 check this");
  expect(addressCouncil("/cross-check", "Lead")).toBe("/cross-check");
});

it("parses multi-peer, lead+peer, mid-sentence, and code-ignored Council mentions", () => {
  const multiPeer = parseCouncilMentions(
    "@peer1 I agree with you.\n@peer2 I think you are wrong.",
    2,
  );
  expect(multiPeer).toEqual({
    hasMentions: true,
    includeLead: false,
    peerIndices: [0, 1],
    invalidPeerNumbers: [],
    prompt: "@peer1 I agree with you.\n@peer2 I think you are wrong.",
    isEmptyAfterMentions: false,
  });

  const leadAndPeer2 = parseCouncilMentions("@lead implement it. @peer2 verify edge cases.", 2);
  expect(leadAndPeer2).toEqual({
    hasMentions: true,
    includeLead: true,
    peerIndices: [1],
    invalidPeerNumbers: [],
    prompt: "@lead implement it. @peer2 verify edge cases.",
    isEmptyAfterMentions: false,
  });

  const singleLeadingLead = parseCouncilMentions("@lead Look at the docs", 2);
  expect(singleLeadingLead).toEqual({
    hasMentions: true,
    includeLead: true,
    peerIndices: [],
    invalidPeerNumbers: [],
    prompt: "Look at the docs",
    isEmptyAfterMentions: false,
  });

  const midSentence = parseCouncilMentions("Hey @peer2, can you check this?", 2);
  expect(midSentence).toEqual({
    hasMentions: true,
    includeLead: false,
    peerIndices: [1],
    invalidPeerNumbers: [],
    prompt: "Hey @peer2, can you check this?",
    isEmptyAfterMentions: false,
  });

  const everyone = parseCouncilMentions("@all Let's review", 2);
  expect(everyone).toEqual({
    hasMentions: true,
    includeLead: true,
    peerIndices: [0, 1],
    invalidPeerNumbers: [],
    prompt: "Let's review",
    isEmptyAfterMentions: false,
  });

  const ignored = parseCouncilMentions(
    "Check `@peer1` and user@peer2.com and @peer-review/file and @peer1.ts\n```\n@lead in fence\n```",
    2,
  );
  expect(ignored.hasMentions).toBe(false);
  expect(ignored.includeLead).toBe(true);
  expect(ignored.peerIndices).toEqual([0, 1]);

  const invalidPeer = parseCouncilMentions("@peer1 ok @peer3 what?", 2);
  expect(invalidPeer.invalidPeerNumbers).toEqual([3]);

  const empty = parseCouncilMentions("@peer1 @peer2", 2);
  expect(empty.isEmptyAfterMentions).toBe(true);
});

it("formats Council identity prompts with self handle and roster", () => {
  const leadModel = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-5-5",
  };
  const peers = [
    {
      model: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.2-sol",
        options: [{ id: "reasoningEffort", value: "xhigh" }],
      },
      peerThreadId: ThreadId.make("council-peer:1"),
    },
    {
      model: {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
      },
      peerThreadId: ThreadId.make("council-peer:2"),
    },
  ];
  const peer1Prompt = formatCouncilPeerTurnPrompt({
    peerIndex: 0,
    leadModel,
    peers,
    prompt: "@peer1 I agree.\n@peer2 I disagree.",
  });
  expect(peer1Prompt).toContain("You are @peer1 (gpt-6.2-sol, xhigh) in a Council with");
  expect(peer1Prompt).toContain("@lead (claude-opus-5-5)");
  expect(peer1Prompt).toContain("@peer2 (gemini-4-neon)");
  expect(peer1Prompt.endsWith("User message:\n@peer1 I agree.\n@peer2 I disagree.")).toBe(true);

  const leadRole = formatCouncilLeadRoleContext({ leadModel, peers });
  expect(leadRole).toContain("You are @lead (claude-opus-5-5) in a Council with");
  expect(leadRole).toContain("@peer1 (gpt-6.2-sol, xhigh)");
  expect(leadRole).toContain("@peer2 (gemini-4-neon)");
});
