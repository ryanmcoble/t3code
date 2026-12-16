import { ThreadFolderId, type ThreadFolder } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  buildSectionFolderLayout,
  deleteThreadFolderPatch,
  folderDescendantIds,
  folderPathOptions,
  mergeEnvironmentThreadFolders,
  threadFolderCollapsed,
  toggleThreadFolderCollapse,
  upsertThreadFolder,
} from "./threadFolders.ts";

const fid = (id: string) => ThreadFolderId.make(id);

const folder = (id: string, name: string, parentId: string | null = null): ThreadFolder => ({
  id: fid(id),
  name,
  parentId: parentId ? fid(parentId) : null,
});

describe("threadFolders", () => {
  it("builds nested folder trees and mirrors settled threads while keeping active folders alive", () => {
    const folders = [
      folder("work", "Work"),
      folder("auth", "Auth", "work"),
      folder("billing", "Billing", "work"),
      folder("empty", "Scratch Folder"),
    ];
    const activeThreads = [
      { id: "t-active-1", folderId: fid("auth") },
      { id: "t-ungrouped", folderId: null },
    ];
    const settledThreads = [
      { id: "t-settled-1", folderId: fid("auth") },
      { id: "t-settled-billing", folderId: fid("billing") },
      { id: "t-settled-ungrouped", folderId: null },
    ];
    const allThreads = [...activeThreads, ...settledThreads];

    const activeLayout = buildSectionFolderLayout({
      section: "active",
      folders,
      threads: activeThreads,
      allThreadsAcrossSections: allThreads,
    });
    // Work stays in Active with BOTH Auth and Billing (even though Billing's only thread settled),
    // and Scratch Folder (empty everywhere) also stays visible in Active.
    expect(activeLayout.roots.map((node) => node.folder.id)).toEqual([fid("empty"), fid("work")]);
    const workActive = activeLayout.roots.find((node) => node.folder.id === fid("work"))!;
    expect(workActive.children.map((node) => node.folder.id)).toEqual([
      fid("auth"),
      fid("billing"),
    ]);
    const billingActive = workActive.children.find((node) => node.folder.id === fid("billing"))!;
    expect(billingActive.totalCount).toBe(0);
    expect(billingActive.allThreads).toEqual([]);
    expect(workActive.totalCount).toBe(1);
    expect(workActive.allThreads.map((t) => t.id)).toEqual(["t-active-1"]);
    expect(activeLayout.ungrouped.map((t) => t.id)).toEqual(["t-ungrouped"]);

    // Opting out of empty folders in Active (e.g., while searching) omits empty folders/subfolders.
    const filteredActiveLayout = buildSectionFolderLayout({
      section: "active",
      folders,
      threads: activeThreads,
      allThreadsAcrossSections: allThreads,
      includeEmptyInActive: false,
    });
    expect(filteredActiveLayout.roots.map((node) => node.folder.id)).toEqual([fid("work")]);
    expect(filteredActiveLayout.roots[0]?.children.map((node) => node.folder.id)).toEqual([
      fid("auth"),
    ]);

    const settledLayout = buildSectionFolderLayout({
      section: "settled",
      folders,
      threads: settledThreads,
      allThreadsAcrossSections: allThreads,
    });
    // Settled mirrors the same nested Work -> Auth & Billing hierarchy (and omits empty folder).
    expect(settledLayout.roots.map((node) => node.folder.id)).toEqual([fid("work")]);
    const workSettled = settledLayout.roots[0]!;
    expect(workSettled.children.map((node) => node.folder.id)).toEqual([
      fid("auth"),
      fid("billing"),
    ]);
    expect(workSettled.totalCount).toBe(2);
    expect(workSettled.allThreads.map((t) => t.id)).toEqual(["t-settled-1", "t-settled-billing"]);
    expect(settledLayout.ungrouped.map((t) => t.id)).toEqual(["t-settled-ungrouped"]);

    // Working mirrors the same nested folder hierarchy and starts expanded.
    const workingThreads = [{ id: "t-working-1", folderId: fid("auth") }];
    const workingLayout = buildSectionFolderLayout({
      section: "working",
      folders,
      threads: workingThreads,
      allThreadsAcrossSections: [...allThreads, ...workingThreads],
    });
    expect(workingLayout.roots.map((node) => node.folder.id)).toEqual([fid("work")]);
    expect(workingLayout.roots[0]?.children.map((node) => node.folder.id)).toEqual([fid("auth")]);
    expect(workingLayout.roots[0]?.children[0]?.directThreads.map((t) => t.id)).toEqual([
      "t-working-1",
    ]);
    expect(threadFolderCollapsed("working", fid("auth"), undefined)).toBe(false);
  });

  it("excludes self and descendants from parent picker options and breaks cycles on upsert", () => {
    const folders = [
      folder("a", "A"),
      folder("b", "B", "a"),
      folder("c", "C", "b"),
      folder("d", "D"),
    ];
    expect(folderDescendantIds(folders, fid("a"))).toEqual(new Set([fid("b"), fid("c")]));
    expect(folderPathOptions(folders, fid("a")).map((opt) => opt.folder.id)).toEqual([fid("d")]);
    expect(folderPathOptions(folders).map((opt) => `${opt.depth}:${opt.pathLabel}`)).toEqual([
      "0:A",
      "1:A / B",
      "2:A / B / C",
      "0:D",
    ]);

    const cyclic = upsertThreadFolder(folders, folder("a", "A", "c"));
    expect(cyclic.find((entry) => entry.id === fid("a"))?.parentId).toBeNull();
  });

  it("reparents direct child folders when deleting a folder", () => {
    const folders = [
      folder("root", "Root"),
      folder("mid", "Mid", "root"),
      folder("leaf", "Leaf", "mid"),
    ];
    const { nextFolders, reparentedParentId } = deleteThreadFolderPatch(folders, fid("mid"));
    expect(reparentedParentId).toBe(fid("root"));
    expect(nextFolders.map((f) => [f.id, f.parentId])).toEqual([
      [fid("root"), null],
      [fid("leaf"), fid("root")],
    ]);
  });

  it("starts settled/snoozed folders collapsed and isolates their toggle state from active", () => {
    expect(threadFolderCollapsed("active", "work", undefined)).toBe(false);
    expect(threadFolderCollapsed("settled", "work", undefined)).toBe(true);
    expect(threadFolderCollapsed("snoozed", "work", undefined)).toBe(true);

    const toggled = toggleThreadFolderCollapse([], "settled", "work");
    const toggledSet = new Set(toggled);
    expect(threadFolderCollapsed("settled", "work", toggledSet)).toBe(false);
    expect(threadFolderCollapsed("active", "work", toggledSet)).toBe(false);
  });

  it("merges folders across environments with primary precedence", () => {
    const merged = mergeEnvironmentThreadFolders([
      [folder("work", "Work (Primary)")],
      [folder("work", "Work (Secondary)"), folder("ops", "Ops", "work")],
    ]);
    expect(merged.map((f) => [f.id, f.name, f.parentId])).toEqual([
      [fid("work"), "Work (Primary)", null],
      [fid("ops"), "Ops", fid("work")],
    ]);
  });
});
