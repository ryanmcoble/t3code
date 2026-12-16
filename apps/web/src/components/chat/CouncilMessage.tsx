import { useAtomValue } from "@effect/atom-react";
import type { ModelSelection, OrchestrationV2Run, ScopedThreadRef } from "@t3tools/contracts";
import { formatModelSelectionOptions } from "@t3tools/shared/council";
import { Link } from "@tanstack/react-router";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleSlashIcon,
  ClockIcon,
  ExternalLinkIcon,
  Loader2Icon,
  MessageCircleQuestionIcon,
} from "lucide-react";
import { type ReactNode, use, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { providerInstanceEntriesFor } from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getTriggerDisplayModelName } from "./providerIconUtils";
import { TimelineRowCtx } from "./timelineRowContext";

interface MessageProps {
  readonly messageId: string;
  readonly children: ReactNode;
}

function peerStatusBadge(status: OrchestrationV2Run["status"]) {
  switch (status) {
    case "running":
      return {
        label: "Generating…",
        icon: Loader2Icon,
        spin: true,
        className: "text-info",
      };
    case "preparing":
    case "starting":
      return {
        label: "Starting…",
        icon: Loader2Icon,
        spin: true,
        className: "text-info",
      };
    case "queued":
      return {
        label: "Queued",
        icon: ClockIcon,
        spin: false,
        className: "text-muted-foreground",
      };
    case "waiting":
      return {
        label: "Needs input",
        icon: MessageCircleQuestionIcon,
        spin: false,
        className: "text-warning",
      };
    case "completed":
      return {
        label: "Done",
        icon: CheckCircle2Icon,
        spin: false,
        className: "text-success",
      };
    case "failed":
      return {
        label: "Failed",
        icon: AlertCircleIcon,
        spin: false,
        className: "text-error",
      };
    case "cancelled":
    case "interrupted":
    case "rolled_back":
      return {
        label: "Stopped",
        icon: CircleSlashIcon,
        spin: false,
        className: "text-muted-foreground",
      };
  }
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
  const providers = useEnvironmentProviders().get(threadRef.environmentId) ?? [];
  const settings = useEnvironmentSettings(threadRef.environmentId);
  const start = useAtomCommand(threadEnvironment.startTurn, "Compare Council replies");
  const [sending, setSending] = useState(false);
  const [expandedPeerId, setExpandedPeerId] = useState<string | null>(null);
  if (!row) return children;

  const peers = row.peers && row.peers.length > 0 ? row.peers : row.peer ? [row.peer] : [];
  const compareTarget = peers.find((entry) => entry.compare !== null)?.compare ?? null;

  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const entryByInstanceId = new Map(
    instanceEntries.map((entry) => [entry.instanceId, entry] as const),
  );
  const providerByInstanceId = new Map(
    providers.map((provider) => [provider.instanceId, provider] as const),
  );

  const describeSelection = (selection: ModelSelection | undefined, fallbackModel: string) => {
    if (!selection) {
      return { entry: undefined, displayModel: fallbackModel, opts: "" };
    }
    const provider = providerByInstanceId.get(selection.instanceId);
    const modelMeta = provider?.models.find((candidate) => candidate.slug === selection.model);
    const displayModel = modelMeta
      ? getTriggerDisplayModelName(modelMeta, provider?.driver)
      : selection.model;
    return {
      entry: entryByInstanceId.get(selection.instanceId),
      displayModel,
      opts: formatModelSelectionOptions(selection),
    };
  };

  const leadInfo = row.lead ? describeSelection(row.leadModelSelection, row.lead) : null;

  return (
    <>
      {leadInfo ? (
        <div className="flex items-center gap-1.5 px-1 pb-1 text-xs text-muted-foreground">
          {leadInfo.entry ? (
            <ProviderInstanceIcon
              driverKind={leadInfo.entry.driverKind}
              displayName={leadInfo.entry.displayName}
              accentColor={leadInfo.entry.accentColor}
              acpRegistryAgentId={leadInfo.entry.acpRegistryAgentId}
              acpRegistryIconUrl={leadInfo.entry.acpRegistryIconUrl}
              iconClassName="size-3.5 shrink-0"
            />
          ) : null}
          <span className="font-medium text-foreground/80">{leadInfo.displayModel}</span>
          <span>· Lead</span>
        </div>
      ) : null}
      {row.comparison ? (
        <div className="px-1 py-1 text-xs text-muted-foreground">Cross-check · One round</div>
      ) : (
        children
      )}
      {peers.length > 0 ? (
        <div className="mt-3 overflow-hidden rounded-xl border border-border/60 bg-card/40 divide-y divide-border/50">
          {peers.map((peer, index) => {
            const expanded = expandedPeerId === peer.peerThreadId;
            const info = describeSelection(peer.modelSelection, peer.model);
            const peerLabel = peers.length > 1 ? `Peer ${index + 1}` : "Peer";
            const status = peerStatusBadge(peer.status);
            const StatusIcon = status.icon;
            return (
              <div key={peer.peerThreadId} className="min-w-0">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() =>
                    setExpandedPeerId((current) =>
                      current === peer.peerThreadId ? null : peer.peerThreadId,
                    )
                  }
                  className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50"
                >
                  {info.entry ? (
                    <ProviderInstanceIcon
                      driverKind={info.entry.driverKind}
                      displayName={info.entry.displayName}
                      accentColor={info.entry.accentColor}
                      acpRegistryAgentId={info.entry.acpRegistryAgentId}
                      acpRegistryIconUrl={info.entry.acpRegistryIconUrl}
                      iconClassName="size-4 shrink-0"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-foreground">{info.displayModel}</span>
                    {info.opts ? (
                      <span className="text-muted-foreground"> ({info.opts})</span>
                    ) : null}
                    <span className="text-muted-foreground"> · {peerLabel}</span>
                  </span>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 font-medium",
                      status.className,
                    )}
                  >
                    <StatusIcon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", status.spin && "animate-spin")}
                    />
                    <span>{status.label}</span>
                  </span>
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground transition-transform",
                      !expanded && "-rotate-90",
                    )}
                  />
                </button>
                {expanded ? (
                  <div className="space-y-2 border-t border-border/40 bg-background/40 px-3.5 py-3">
                    <div data-thread-find-text="true">
                      <ChatMarkdown
                        text={peer.text}
                        cwd={ctx.markdownCwd}
                        isStreaming={peer.status === "running"}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                      {peer.status === "waiting" ? (
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams({
                            ...threadRef,
                            threadId: peer.peerThreadId,
                          })}
                          className="font-medium text-warning underline underline-offset-2 hover:opacity-80"
                        >
                          Open peer thread to respond
                        </Link>
                      ) : (
                        <span />
                      )}
                      <Link
                        to="/$environmentId/$threadId"
                        params={buildThreadRouteParams({
                          ...threadRef,
                          threadId: peer.peerThreadId,
                        })}
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                      >
                        <span>Open peer thread</span>
                        <ExternalLinkIcon aria-hidden className="size-3" />
                      </Link>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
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
