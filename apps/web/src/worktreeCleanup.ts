import { worktreeDeletionList } from "@t3tools/client-runtime/operations";
import type { WorktreeReclamationCandidate } from "@t3tools/contracts";
import { isSameOrInsideProjectPath } from "@t3tools/shared/path";
import { msg } from "gt-react";
import { m } from "./i18n/messages";

import type { Project, ThreadShell } from "./types";

export function getOrphanedWorktreePathForThread(
  threads: ReadonlyArray<Pick<ThreadShell, "id" | "worktreePath">>,
  threadId: ThreadShell["id"],
  projects: ReadonlyArray<Pick<Project, "workspaceRoot">> = [],
): string | null {
  const targetThread = threads.find((thread) => thread.id === threadId);
  if (!targetThread) {
    return null;
  }

  const targetWorktreePath = targetThread.worktreePath?.trim();
  if (!targetWorktreePath) {
    return null;
  }

  // Confirming deletion force-removes the folder, including any project or
  // other thread's checkout inside it.
  const isShared =
    threads.some(
      (thread) =>
        thread.id !== threadId &&
        thread.worktreePath !== null &&
        isSameOrInsideProjectPath(targetWorktreePath, thread.worktreePath),
    ) ||
    projects.some((project) =>
      isSameOrInsideProjectPath(targetWorktreePath, project.workspaceRoot),
    );

  return isShared ? null : targetWorktreePath;
}

export function automaticWorktreeDeletionMessage(
  worktrees: ReadonlyArray<WorktreeReclamationCandidate>,
): string {
  return [
    m(msg("These worktrees and eligible temporary branches will also be removed:")),
    worktreeDeletionList(worktrees),
  ].join("\n");
}

export function formatWorktreePathForDisplay(worktreePath: string): string {
  const trimmed = worktreePath.trim();
  if (!trimmed) {
    return worktreePath;
  }

  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/");
  const lastPart = parts[parts.length - 1]?.trim() ?? "";
  return lastPart.length > 0 ? lastPart : trimmed;
}
