import type { MenuAction } from "@react-native-menu/menu";
import { folderPathOptions } from "@t3tools/client-runtime/state/thread-folders";
import { ProjectIconColor, ThreadFolderId, type ThreadFolder } from "@t3tools/contracts";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { uuidv4 } from "../../lib/uuid";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { Sheet } from "../../components/ui/Sheet";
import { cn } from "../../lib/cn";
import { projectIconColorClassNames } from "../../lib/projectIcon";

export interface ThreadFolderSheetProps {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly folders: ReadonlyArray<ThreadFolder>;
  readonly initialFolder: ThreadFolder | null;
  readonly initialParentId: ThreadFolderId | null;
  readonly onClose: () => void;
  readonly onSave: (folder: ThreadFolder) => void;
}

function ThreadFolderSheetContent(props: Omit<ThreadFolderSheetProps, "open">) {
  const { mode, folders, initialFolder, initialParentId, onClose, onSave } = props;
  const [name, setName] = useState(initialFolder?.name ?? "");
  const [parentId, setParentId] = useState<ThreadFolderId | null>(
    mode === "edit" ? (initialFolder?.parentId ?? null) : initialParentId,
  );
  const [color, setColor] = useState<ProjectIconColor | null>(
    initialFolder?.icon?.kind === "lucide" || initialFolder?.icon?.kind === "monogram"
      ? initialFolder.icon.color
      : null,
  );
  const [emoji, setEmoji] = useState(
    initialFolder?.icon?.kind === "emoji" ? initialFolder.icon.emoji : "",
  );

  const parentOptions = folderPathOptions(
    folders,
    mode === "edit" && initialFolder ? initialFolder.id : undefined,
  );
  const selectedParentLabel =
    parentId !== null
      ? (parentOptions.find((option) => option.folder.id === parentId)?.pathLabel ??
        "None (Top level)")
      : "None (Top level)";

  const parentMenuActions: MenuAction[] = [
    {
      id: "parent:none",
      title: "None (Top level)",
      state: parentId === null ? "on" : "off",
    },
    ...parentOptions.map((option): MenuAction => ({
      id: `parent:${option.folder.id}`,
      title: option.pathLabel,
      state: parentId === option.folder.id ? "on" : "off",
    })),
  ];

  const trimmedName = name.trim();
  const handleSubmit = () => {
    if (trimmedName.length === 0) return;
    const trimmedEmoji = emoji.trim();
    const icon: ThreadFolder["icon"] =
      trimmedEmoji.length > 0
        ? { kind: "emoji", emoji: trimmedEmoji }
        : color !== null
          ? { kind: "lucide", name: "folder", color }
          : undefined;
    const id =
      mode === "edit" && initialFolder
        ? initialFolder.id
        : ThreadFolderId.make(`folder-${uuidv4().slice(0, 8)}`);
    onSave({
      id,
      name: trimmedName,
      parentId,
      ...(icon !== undefined ? { icon } : {}),
    });
  };

  return (
    <Sheet
      title={mode === "edit" ? "Edit folder" : "New folder"}
      detents={[0.66, 0.92]}
      onClose={onClose}
    >
      <ScrollView
        className="flex-1"
        automaticallyAdjustKeyboardInsets
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24 }}
      >
        <View className="gap-3.5">
          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-secondary">Name</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="e.g. Client work, Infra, Ideas"
              accessibilityLabel="Folder name"
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
              className="rounded-xl border border-border bg-card px-3.5 py-2 text-base text-foreground"
            />
          </View>

          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-secondary">Parent folder</Text>
            <Menu
              actions={parentMenuActions}
              onPressAction={({ nativeEvent }) => {
                if (nativeEvent.event === "parent:none") {
                  setParentId(null);
                } else if (nativeEvent.event.startsWith("parent:")) {
                  setParentId(ThreadFolderId.make(nativeEvent.event.slice("parent:".length)));
                }
              }}
            >
              <View className="flex-row items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2">
                <Text className="min-w-0 flex-1 text-base text-foreground" numberOfLines={1}>
                  {selectedParentLabel}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={13}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </View>
            </Menu>
          </View>

          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-secondary">Color</Text>
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Default folder color"
                onPress={() => setColor(null)}
                className={cn(
                  "size-8 items-center justify-center rounded-full border",
                  color === null ? "border-foreground bg-surface-muted" : "border-border bg-card",
                )}
              >
                <SymbolView
                  name="xmark"
                  size={12}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </Pressable>
              {ProjectIconColor.literals.map((candidate) => {
                const selected = color === candidate;
                const styles = projectIconColorClassNames(candidate);
                return (
                  <Pressable
                    key={candidate}
                    accessibilityRole="button"
                    accessibilityLabel={`${candidate} color`}
                    onPress={() => setColor(candidate)}
                    className={cn(
                      "size-8 items-center justify-center rounded-full border",
                      styles.background,
                      selected ? "border-foreground" : "border-transparent",
                    )}
                  >
                    <SymbolView
                      name={selected ? "checkmark" : "folder.fill"}
                      size={14}
                      tintColorClassName={styles.tint}
                      type="monochrome"
                    />
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View className="gap-1.5">
            <Text className="text-xs font-t3-medium text-foreground-secondary">
              Optional emoji icon
            </Text>
            <TextInput
              value={emoji}
              onChangeText={setEmoji}
              placeholder="e.g. 🚀 (overrides folder icon)"
              accessibilityLabel="Optional emoji icon"
              maxLength={8}
              className="rounded-xl border border-border bg-card px-3.5 py-2 text-base text-foreground"
            />
          </View>

          <View className="flex-row gap-3 pt-1">
            <View className="flex-1">
              <Button label="Cancel" tone="secondary" fullWidth onPress={onClose} />
            </View>
            <View className="flex-1">
              <Button
                label={mode === "edit" ? "Save changes" : "Create folder"}
                tone="primary"
                fullWidth
                disabled={trimmedName.length === 0}
                onPress={handleSubmit}
              />
            </View>
          </View>
        </View>
      </ScrollView>
    </Sheet>
  );
}

export function ThreadFolderSheet(props: ThreadFolderSheetProps) {
  if (!props.open) return null;
  const resetKey = `${props.mode}:${props.initialFolder?.id ?? "new"}:${props.initialParentId ?? "root"}`;
  return <ThreadFolderSheetContent key={resetKey} {...props} />;
}
