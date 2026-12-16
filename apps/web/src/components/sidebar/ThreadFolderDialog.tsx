import { folderPathOptions } from "@t3tools/client-runtime/state/thread-folders";
import {
  normalizeThreadFolderName,
  ThreadFolderId,
  type ProjectIconColor,
  type ProjectIconOverride,
  type ThreadFolder,
} from "@t3tools/contracts";
import { type FormEvent, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface ThreadFolderDialogProps {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly folders: ReadonlyArray<ThreadFolder>;
  readonly initialFolder?: ThreadFolder | null;
  readonly initialParentId?: ThreadFolderId | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (folder: ThreadFolder) => void;
}

export function ThreadFolderDialog(props: ThreadFolderDialogProps) {
  const { open, mode, folders, initialFolder, initialParentId, onOpenChange, onSave } = props;
  const resetKey = `${open}:${mode}:${initialFolder?.id ?? "new"}:${initialParentId ?? "root"}`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-sm">
        <ThreadFolderDialogContent
          key={resetKey}
          mode={mode}
          folders={folders}
          initialFolder={initialFolder ?? null}
          initialParentId={initialParentId ?? null}
          onCancel={() => onOpenChange(false)}
          onSave={onSave}
        />
      </DialogPopup>
    </Dialog>
  );
}

function ThreadFolderDialogContent(props: {
  readonly mode: "create" | "edit";
  readonly folders: ReadonlyArray<ThreadFolder>;
  readonly initialFolder: ThreadFolder | null;
  readonly initialParentId: ThreadFolderId | null;
  readonly onCancel: () => void;
  readonly onSave: (folder: ThreadFolder) => void;
}) {
  const { mode, folders, initialFolder, initialParentId, onCancel, onSave } = props;
  const formId = useId();
  const [name, setName] = useState(initialFolder?.name ?? "");
  const [parentId, setParentId] = useState<string>(
    initialFolder ? (initialFolder.parentId ?? "") : (initialParentId ?? ""),
  );
  const [color, setColor] = useState<ProjectIconColor | null>(
    initialFolder?.icon && initialFolder.icon.kind !== "emoji" ? initialFolder.icon.color : null,
  );
  const [emoji, setEmoji] = useState<string>(
    initialFolder?.icon?.kind === "emoji" ? initialFolder.icon.emoji : "",
  );

  const parentOptions = folderPathOptions(folders, initialFolder?.id);
  const normalizedName = normalizeThreadFolderName(name);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!normalizedName) return;
    const trimmedEmoji = emoji.trim();
    const icon: ProjectIconOverride | undefined = trimmedEmoji
      ? { kind: "emoji", emoji: trimmedEmoji.slice(0, 8) }
      : color
        ? { kind: "lucide", name: "folder", color }
        : undefined;
    const folder: ThreadFolder = {
      id: initialFolder?.id ?? ThreadFolderId.make(randomUUID().replace(/[^a-zA-Z0-9_-]/g, "")),
      name: normalizedName,
      parentId: parentId ? ThreadFolderId.make(parentId) : null,
      ...(icon ? { icon } : {}),
    };
    onSave(folder);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{mode === "edit" ? "Edit folder" : "New folder"}</DialogTitle>
        <DialogDescription>
          Organize threads across projects and machines. Folders can be nested inside other folders.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <form id={formId} className="grid gap-4" onSubmit={handleSubmit}>
          <div className="grid gap-1.5">
            <Label htmlFor={`${formId}-name`}>Name</Label>
            <Input
              id={`${formId}-name`}
              autoFocus
              value={name}
              maxLength={80}
              placeholder="e.g. Auth Rewrite"
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={`${formId}-parent`}>Parent folder</Label>
            <select
              id={`${formId}-parent`}
              aria-label="Parent folder"
              value={parentId}
              onChange={(event) => setParentId(event.currentTarget.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <option value="">None (Top level)</option>
              {parentOptions.map((option) => (
                <option key={option.folder.id} value={option.folder.id}>
                  {"\u00A0\u00A0".repeat(option.depth)}
                  {option.pathLabel}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-1.5">
            <Label>Color</Label>
            <div className="flex flex-wrap items-center gap-2 p-0.5">
              <button
                type="button"
                aria-label="Default color"
                onClick={() => {
                  setColor(null);
                  setEmoji("");
                }}
                className={cn(
                  "flex size-5 cursor-pointer items-center justify-center rounded-full border border-border bg-muted text-2xs transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  color === null &&
                    !emoji.trim() &&
                    "ring-2 ring-ring ring-offset-2 ring-offset-background",
                )}
              >
                ×
              </button>
              {PROJECT_ICON_COLORS.map((entry) => (
                <button
                  key={entry.value}
                  type="button"
                  aria-label={entry.label}
                  onClick={() => {
                    setColor(entry.value);
                    setEmoji("");
                  }}
                  className={cn(
                    "size-5 cursor-pointer rounded-full transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    entry.swatchClassName,
                    color === entry.value &&
                      !emoji.trim() &&
                      "ring-2 ring-ring ring-offset-2 ring-offset-background",
                  )}
                />
              ))}
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor={`${formId}-emoji`}>Optional emoji icon</Label>
            <Input
              id={`${formId}-emoji`}
              value={emoji}
              maxLength={8}
              placeholder="e.g. 🚀 (overrides folder icon)"
              onChange={(event) => setEmoji(event.currentTarget.value)}
            />
          </div>
        </form>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" form={formId} disabled={!normalizedName}>
          {mode === "edit" ? "Save changes" : "Create folder"}
        </Button>
      </DialogFooter>
    </>
  );
}
