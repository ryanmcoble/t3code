import {
  deleteThreadFolderPatch,
  mergeEnvironmentThreadFolders,
  upsertThreadFolder,
} from "@t3tools/client-runtime/state/thread-folders";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadFolder,
  type ThreadFolderId,
} from "@t3tools/contracts";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { useServerConfigs } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";

export interface ThreadFolderSheetState {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly initialFolder: ThreadFolder | null;
  readonly initialParentId: ThreadFolderId | null;
}

const CLOSED_SHEET_STATE: ThreadFolderSheetState = {
  open: false,
  mode: "create",
  initialFolder: null,
  initialParentId: null,
};

export function useThreadFolderActions(input: {
  readonly allThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly selectedEnvironmentId?: EnvironmentId | null;
}) {
  const serverConfigs = useServerConfigs();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "thread folders update",
    reportFailure: false,
  });
  const updateThreadMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    label: "thread folder assignment",
    reportFailure: false,
  });
  const settleThreadCommand = useAtomCommand(threadEnvironment.settle, {
    label: "settle folder threads",
    reportFailure: false,
  });
  const unsettleThreadCommand = useAtomCommand(threadEnvironment.unsettle, {
    label: "reopen folder threads",
    reportFailure: false,
  });

  const [sheetState, setSheetState] = useState<ThreadFolderSheetState>(CLOSED_SHEET_STATE);

  const threadFolders = (() => {
    const ordered: Array<ReadonlyArray<ThreadFolder>> = [];
    if (input.selectedEnvironmentId) {
      const selected = serverConfigs.get(input.selectedEnvironmentId)?.settings.threadFolders;
      if (selected && selected.length > 0) ordered.push(selected);
    }
    for (const [envId, config] of serverConfigs) {
      if (envId === input.selectedEnvironmentId) continue;
      if (config.settings.threadFolders.length > 0) ordered.push(config.settings.threadFolders);
    }
    return mergeEnvironmentThreadFolders(ordered);
  })();

  const persistFolders = async (nextFolders: ReadonlyArray<ThreadFolder>): Promise<boolean> => {
    const connectedIds = connectedEnvironments
      .filter((entry) => entry.connectionState === "connected")
      .map((entry) => entry.environmentId);
    const targetIds =
      connectedIds.length > 0
        ? connectedIds
        : input.selectedEnvironmentId
          ? [input.selectedEnvironmentId]
          : [...serverConfigs.keys()];
    if (targetIds.length === 0) {
      Dialog.alert("No environment connected", "Connect to an environment to manage folders.");
      return false;
    }
    const failures: string[] = [];
    await Promise.all(
      targetIds.map(async (environmentId) => {
        const result = await updateSettings({
          environmentId,
          input: { patch: { threadFolders: [...nextFolders] } },
        });
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }),
    );
    if (failures.length > 0) {
      Dialog.alert("Could not save folders", failures[0] ?? "An error occurred.");
      return false;
    }
    return true;
  };

  const assignThreadsToFolder = async (
    threads: ReadonlyArray<EnvironmentThreadShell>,
    folderId: ThreadFolderId | null,
  ) => {
    const actionable = threads.filter((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    await Promise.all(
      actionable.map((thread) =>
        updateThreadMetadata({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, folderId },
        }),
      ),
    );
  };

  const openCreateFolder = (parentId: ThreadFolderId | null = null) => {
    setSheetState({
      open: true,
      mode: "create",
      initialFolder: null,
      initialParentId: parentId,
    });
  };

  const openEditFolder = (folder: ThreadFolder) => {
    setSheetState({
      open: true,
      mode: "edit",
      initialFolder: folder,
      initialParentId: folder.parentId ?? null,
    });
  };

  const closeSheet = () => setSheetState(CLOSED_SHEET_STATE);

  const saveFolder = (folder: ThreadFolder) => {
    closeSheet();
    void persistFolders(upsertThreadFolder(threadFolders, folder));
  };

  const deleteFolder = (folder: ThreadFolder) => {
    const directThreads = input.allThreads.filter((thread) => thread.folderId === folder.id);
    Dialog.alert(
      `Delete "${folder.name}"?`,
      directThreads.length > 0
        ? `Threads inside this folder will be moved ${folder.parentId ? "to its parent folder" : "out of the folder"} (not deleted).`
        : "Subfolders will move up one level.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void (async () => {
              const { nextFolders, reparentedParentId } = deleteThreadFolderPatch(
                threadFolders,
                folder.id,
              );
              const saved = await persistFolders(nextFolders);
              if (saved && directThreads.length > 0) {
                await assignThreadsToFolder(directThreads, reparentedParentId);
              }
            })();
          },
        },
      ],
    );
  };

  const ungroupFolder = (folder: ThreadFolder, threads: ReadonlyArray<EnvironmentThreadShell>) => {
    if (threads.length === 0) return;
    void assignThreadsToFolder(threads, folder.parentId ?? null);
  };

  const settleFolder = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const actionable = threads.filter((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (actionable.length === 0) return;
    void Promise.all(
      actionable.map((thread) =>
        settleThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id },
        }),
      ),
    );
  };

  const unsettleFolder = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const actionable = threads.filter((thread) =>
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
    );
    if (actionable.length === 0) return;
    void Promise.all(
      actionable.map((thread) =>
        unsettleThreadCommand({
          environmentId: thread.environmentId,
          input: { threadId: thread.id, reason: "user" },
        }),
      ),
    );
  };

  return {
    threadFolders,
    sheetState,
    closeSheet,
    openCreateFolder,
    openEditFolder,
    saveFolder,
    deleteFolder,
    ungroupFolder,
    settleFolder,
    unsettleFolder,
  };
}
