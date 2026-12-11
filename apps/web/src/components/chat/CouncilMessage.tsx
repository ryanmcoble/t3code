import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { type ReactNode, use, useState } from "react";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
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
  const peer = row.peer;
  const compare = peer?.compare;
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
      {peer ? (
        <div className="min-w-0 space-y-1 px-1 pt-3">
          <div className="text-xs text-muted-foreground">{peer.model} · Peer</div>
          <div data-thread-find-text="true">
            <ChatMarkdown
              text={peer.text}
              cwd={ctx.markdownCwd}
              isStreaming={peer.status === "running"}
            />
          </div>
          {compare && ctx.canOperateThread ? (
            <div className="pt-1">
              <Button
                size="xs"
                variant="outline"
                disabled={sending}
                title="Ask each model to review the other answer once"
                onClick={async () => {
                  if (sending) return;
                  setSending(true);
                  const result = await start({
                    environmentId: threadRef.environmentId,
                    input: compare,
                  });
                  if (result._tag !== "Success") setSending(false);
                }}
              >
                {sending ? "Comparing…" : "Compare replies"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
