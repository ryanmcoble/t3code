import type { ThreadId } from "@t3tools/contracts";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";

export interface MergeCandidate {
  readonly id: ThreadId;
  readonly title: string;
}

type Request = {
  readonly threads: ReadonlyArray<MergeCandidate>;
  readonly resolve: (keep: ThreadId | null) => void;
};
const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

/** Asks which selected thread to keep; the others are merged into it. */
export function requestMergeTarget(
  threads: ReadonlyArray<MergeCandidate>,
): Promise<ThreadId | null> {
  useRequest.getState().request?.resolve(null);
  return new Promise((resolve) => useRequest.setState({ request: { threads, resolve } }));
}

function finish(keep: ThreadId | null) {
  const request = useRequest.getState().request;
  useRequest.setState({ request: null });
  request?.resolve(keep);
}

export function MergeThreadsDialogHost() {
  const request = useRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves a pending merge request with null when the host unmounts
  useEffect(() => () => finish(null), []);
  return request ? <MergeThreadsDialog threads={request.threads} /> : null;
}

function MergeThreadsDialog({ threads }: { readonly threads: ReadonlyArray<MergeCandidate> }) {
  const [keep, setKeep] = useState<ThreadId>(threads[0]!.id);
  const others = threads.length - 1;
  return (
    <Dialog open onOpenChange={(open) => !open && finish(null)}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Merge {threads.length} threads</DialogTitle>
          <DialogDescription>
            Choose the thread to keep. The{" "}
            {others === 1 ? "other thread moves" : `other ${others} move`} into it and leave the
            sidebar. On your next message, the agent gets their saved conversations and can search
            them. You can restore merged threads from Thread Details.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset className="space-y-1" aria-label="Thread to keep">
            {threads.map((thread) => (
              <label
                key={thread.id}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
              >
                <input
                  type="radio"
                  name="merge-keep"
                  checked={keep === thread.id}
                  onChange={() => setKeep(thread.id)}
                />
                <span className="min-w-0 truncate">{thread.title}</span>
                {keep === thread.id ? (
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">Keep</span>
                ) : null}
              </label>
            ))}
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => finish(null)}>
            Cancel
          </Button>
          <Button onClick={() => finish(keep)}>Merge threads</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
