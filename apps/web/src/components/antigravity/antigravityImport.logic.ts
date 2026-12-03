import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";
import {
  ProjectId,
  type AntigravityConversationSummary,
  type AntigravityConversationSurface,
} from "@t3tools/contracts";

import { splitOnboardingProjectPath } from "../../onboarding/projectImport.logic";

export const ANTIGRAVITY_AUTO_TARGET_PROJECT = "__auto__" as const;
export type AntigravityTargetSelection = typeof ANTIGRAVITY_AUTO_TARGET_PROJECT | ProjectId;
export type AntigravitySurfaceFilter = "all" | AntigravityConversationSurface;
export type AntigravityScopeFilter = "all" | "matching_project" | "no_workspace";

export interface AntigravityImportProjectOption {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

export interface AntigravityExistingProjectBatch {
  readonly projectId: ProjectId;
  readonly conversations: ReadonlyArray<AntigravityConversationSummary>;
}

export interface AntigravityNewProjectBatch {
  readonly workspaceRoot: string;
  readonly title: string;
  readonly conversations: ReadonlyArray<AntigravityConversationSummary>;
}

export interface AntigravityImportBatchPlan {
  readonly existingProjectBatches: ReadonlyArray<AntigravityExistingProjectBatch>;
  readonly newProjectBatches: ReadonlyArray<AntigravityNewProjectBatch>;
  readonly unassignedConversations: ReadonlyArray<AntigravityConversationSummary>;
}

export function conversationMatchesWorkspace(
  workspacePath: string | null,
  projectWorkspaceRoot: string | null | undefined,
): boolean {
  if (!workspacePath || !projectWorkspaceRoot) return false;
  return (
    normalizeProjectPathForComparison(workspacePath) ===
    normalizeProjectPathForComparison(projectWorkspaceRoot)
  );
}

export function conversationMatchesProject(
  workspacePath: string | null,
  project:
    | Pick<AntigravityImportProjectOption, "workspaceRoot" | "trackedFolders">
    | null
    | undefined,
): boolean {
  if (!workspacePath || !project) return false;
  if (conversationMatchesWorkspace(workspacePath, project.workspaceRoot)) return true;
  return (project.trackedFolders ?? []).some((folder) =>
    conversationMatchesWorkspace(workspacePath, folder.path),
  );
}

export function findMatchingAntigravityProject(
  projects: ReadonlyArray<AntigravityImportProjectOption>,
  workspacePath: string | null,
): AntigravityImportProjectOption | null {
  if (!workspacePath) return null;
  const rootMatch = projects.find((project) =>
    conversationMatchesWorkspace(workspacePath, project.workspaceRoot),
  );
  if (rootMatch !== undefined) return rootMatch;
  return (
    projects.find((project) =>
      (project.trackedFolders ?? []).some((folder) =>
        conversationMatchesWorkspace(workspacePath, folder.path),
      ),
    ) ?? null
  );
}

export function extractConflictingProjectId(error: unknown): ProjectId | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === "object"; depth += 1) {
    const candidate = (current as { readonly conflictingProjectId?: unknown }).conflictingProjectId;
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return ProjectId.make(candidate.trim());
    }
    current = (current as { readonly cause?: unknown }).cause;
  }
  return null;
}

export function extractWorkspaceFolderName(workspacePath: string): string {
  const { name } = splitOnboardingProjectPath(workspacePath);
  return name.trim() || workspacePath.trim();
}

export function resolveAntigravityInitialTarget(
  projects: ReadonlyArray<AntigravityImportProjectOption>,
  initialProjectId: ProjectId | null | undefined,
): AntigravityTargetSelection {
  if (initialProjectId != null && projects.some((project) => project.id === initialProjectId)) {
    return initialProjectId;
  }
  return ANTIGRAVITY_AUTO_TARGET_PROJECT;
}

export function filterAntigravityConversations(
  conversations: ReadonlyArray<AntigravityConversationSummary>,
  filters: {
    readonly query: string;
    readonly surfaceFilter: AntigravitySurfaceFilter;
    readonly scopeFilter: AntigravityScopeFilter;
    readonly project?:
      | Pick<AntigravityImportProjectOption, "workspaceRoot" | "trackedFolders">
      | null
      | undefined;
    readonly projectWorkspaceRoot?: string | null | undefined;
  },
): ReadonlyArray<AntigravityConversationSummary> {
  const normalizedQuery = filters.query.trim().toLowerCase();
  return conversations.filter((conversation) => {
    if (filters.surfaceFilter !== "all" && conversation.surface !== filters.surfaceFilter) {
      return false;
    }
    if (filters.scopeFilter === "matching_project") {
      const matchesProject =
        filters.project !== undefined
          ? conversationMatchesProject(conversation.workspacePath, filters.project)
          : conversationMatchesWorkspace(conversation.workspacePath, filters.projectWorkspaceRoot);
      if (!matchesProject) {
        return false;
      }
    }
    if (filters.scopeFilter === "no_workspace" && conversation.workspacePath !== null) {
      return false;
    }
    if (normalizedQuery.length === 0) {
      return true;
    }
    const haystack = [
      conversation.title,
      conversation.preview,
      conversation.workspacePath ?? "",
      conversation.conversationId,
      conversation.lastModel ?? "",
    ]
      .join("\n")
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function defaultTargetProjectId(
  projects: ReadonlyArray<AntigravityImportProjectOption>,
  initialProjectId: ProjectId | null | undefined,
  selectedConversations: ReadonlyArray<Pick<AntigravityConversationSummary, "workspacePath">>,
): ProjectId | null {
  if (initialProjectId != null && projects.some((project) => project.id === initialProjectId)) {
    return initialProjectId;
  }
  for (const conversation of selectedConversations) {
    const matched = findMatchingAntigravityProject(projects, conversation.workspacePath);
    if (matched !== null) {
      return matched.id;
    }
  }
  return projects[0]?.id ?? null;
}

export function planAntigravityImportBatches(input: {
  readonly selectedConversations: ReadonlyArray<AntigravityConversationSummary>;
  readonly targetSelection: AntigravityTargetSelection;
  readonly fallbackProjectId: ProjectId | null;
  readonly projects: ReadonlyArray<AntigravityImportProjectOption>;
}): AntigravityImportBatchPlan {
  if (input.targetSelection !== ANTIGRAVITY_AUTO_TARGET_PROJECT) {
    return {
      existingProjectBatches:
        input.selectedConversations.length === 0
          ? []
          : [
              {
                projectId: input.targetSelection,
                conversations: input.selectedConversations,
              },
            ],
      newProjectBatches: [],
      unassignedConversations: [],
    };
  }

  const existingMap = new Map<ProjectId, Array<AntigravityConversationSummary>>();
  const newMap = new Map<
    string,
    {
      readonly workspaceRoot: string;
      readonly title: string;
      readonly conversations: Array<AntigravityConversationSummary>;
    }
  >();
  const unassignedConversations: Array<AntigravityConversationSummary> = [];

  for (const conversation of input.selectedConversations) {
    if (conversation.workspacePath !== null) {
      const matched = findMatchingAntigravityProject(input.projects, conversation.workspacePath);
      if (matched !== null) {
        const list = existingMap.get(matched.id) ?? [];
        list.push(conversation);
        existingMap.set(matched.id, list);
        continue;
      }
      const key = normalizeProjectPathForComparison(conversation.workspacePath);
      const pending = newMap.get(key);
      if (pending !== undefined) {
        pending.conversations.push(conversation);
      } else {
        newMap.set(key, {
          workspaceRoot: conversation.workspacePath,
          title: extractWorkspaceFolderName(conversation.workspacePath),
          conversations: [conversation],
        });
      }
      continue;
    }

    if (input.fallbackProjectId !== null) {
      const list = existingMap.get(input.fallbackProjectId) ?? [];
      list.push(conversation);
      existingMap.set(input.fallbackProjectId, list);
    } else {
      unassignedConversations.push(conversation);
    }
  }

  return {
    existingProjectBatches: Array.from(existingMap.entries(), ([projectId, conversations]) => ({
      projectId,
      conversations,
    })),
    newProjectBatches: Array.from(newMap.values()),
    unassignedConversations,
  };
}
