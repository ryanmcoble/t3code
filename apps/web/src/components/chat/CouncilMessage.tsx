import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { formatModelSelectionOptions } from "@t3tools/shared/council";
import { Link } from "@tanstack/react-router";
import { type ReactNode, use, useState } from "react";
import { buildThreadRouteParams } from "../../threadRoutes";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TimelineRowCtx } from "./timelineRowContext";

interface MessageProps {
  readonly messageId: string;
  readonly children: ReactNode;
}

export function CouncilMessage(props: MessageProps) {
  const { threadRef } = use(TimelineRowCtx);
  return threadRef ? <CouncilRow {...props} threadRef={threadRef} /> : props.children;
}

function CouncilRow({
  threadRef,
  children,
  messageId,
}: MessageProps & { readonly threadRef: ScopedThreadRef }) {
  const ctx = use(TimelineRowCtx);
  const row = useAtomValue(environmentThreadDetails.councilRowsAtom(threadRef))?.get(messageId);
  const start = useAtomCommand(threadEnvironment.startTurn, "Compare Council replies");
  const [sending, setSending] = useState(false);
  if (!row) return children;
  const peers = row.peers && row.peers.length > 0 ? row.peers : row.peer ? [row.peer] : [];
  const compareTarget = peers.find((entry) => entry.compare !== null)?.compare ?? null;
  return (
    <>
      {row.lead ? (
        <div className="px-1 pb-1 text-xs text-muted-foreground">{row.lead} · Lead</div>
      ) : null}
      {row.comparison ? (
        <div className="px-1 py-1 text-xs text-muted-foreground">Cross-check · One round</div>
      ) : (
        children
      )}
      {peers.map((peer, index) => {
        const optionSummary = formatModelSelectionOptions(peer.modelSelection);
        const peerLabel = peers.length > 1 ? `Peer ${index + 1}` : "Peer";
        return (
          <div key={peer.peerThreadId} className="min-w-0 space-y-1 px-1 pt-3">
            <div className="text-xs text-muted-foreground">
              {peer.model}
              {optionSummary ? ` (${optionSummary})` : ""} · {peerLabel}
            </div>
            <div data-thread-find-text="true">
              <ChatMarkdown
                text={peer.text}
                cwd={ctx.markdownCwd}
                isStreaming={peer.status === "running"}
              />
            </div>
            {peer.status === "waiting" ? (
              <Link
                to="/$environmentId/$threadId"
                params={buildThreadRouteParams({
                  ...threadRef,
                  threadId: peer.peerThreadId,
                })}
                className="text-xs text-muted-foreground underline hover:text-foreground"
              >
                Open peer thread to respond
              </Link>
            ) : null}
          </div>
        );
      })}
      {compareTarget && ctx.canOperateThread ? (
        <div className="px-1 pt-2">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={sending}
                  onClick={async () => {
                    if (sending) return;
                    setSending(true);
                    const result = await start({
                      environmentId: threadRef.environmentId,
                      input: compareTarget,
                    });
                    if (result._tag !== "Success") setSending(false);
                  }}
                />
              }
            >
              {sending ? "Comparing…" : "Compare replies"}
            </TooltipTrigger>
            <TooltipPopup side="top">
              Ask each Council model to review the other answers once
            </TooltipPopup>
          </Tooltip>
        </div>
      ) : null}
    </>
  );
}
