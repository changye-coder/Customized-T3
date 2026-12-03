import { ProjectId, type AntigravityConversationSummary } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_AUTO_TARGET_PROJECT,
  conversationMatchesProject,
  conversationMatchesWorkspace,
  defaultTargetProjectId,
  extractConflictingProjectId,
  extractWorkspaceFolderName,
  filterAntigravityConversations,
  findMatchingAntigravityProject,
  planAntigravityImportBatches,
  resolveAntigravityInitialTarget,
} from "./antigravityImport.logic";

function sampleConversation(
  overrides: Partial<AntigravityConversationSummary>,
): AntigravityConversationSummary {
  return {
    conversationId: "11111111-1111-4111-8111-111111111111",
    surface: "ide",
    title: "Refactor auth flow",
    preview: "Updated token validation and session refresh.",
    workspacePath: "D:/repo/app",
    updatedAt: "2026-12-01T12:00:00.000Z",
    stepCount: 6,
    lastModel: "gemini-3-pro",
    hasNativeDb: true,
    importedThreadId: null,
    importedProjectId: null,
    ...overrides,
  };
}

describe("antigravityImport.logic", () => {
  it("normalizes slashes and casing when matching workspace paths", () => {
    expect(conversationMatchesWorkspace("d:\\Repo\\App\\", "D:/repo/app")).toBe(true);
    expect(conversationMatchesWorkspace("/Users/dev/project/", "/Users/dev/project")).toBe(true);
    expect(conversationMatchesWorkspace("D:/repo/other", "D:/repo/app")).toBe(false);
    expect(conversationMatchesWorkspace(null, "D:/repo/app")).toBe(false);
  });

  it("filters conversations by query, surface, and workspace scope", () => {
    const ideMatch = sampleConversation({
      conversationId: "11111111-1111-4111-8111-111111111111",
      surface: "ide",
      title: "Fix sidebar menu",
      workspacePath: "D:\\Repo\\App",
    });
    const cliOther = sampleConversation({
      conversationId: "22222222-2222-4222-8222-222222222222",
      surface: "cli",
      title: "Release notes script",
      preview: "Generate release changelog",
      workspacePath: "D:/repo/tools",
      lastModel: "claude-sonnet",
    });
    const cliNoWorkspace = sampleConversation({
      conversationId: "33333333-3333-4333-8333-333333333333",
      surface: "cli",
      title: "Quick regex question",
      workspacePath: null,
    });
    const list = [ideMatch, cliOther, cliNoWorkspace];

    expect(
      filterAntigravityConversations(list, {
        query: "",
        surfaceFilter: "cli",
        scopeFilter: "all",
        projectWorkspaceRoot: "D:/repo/app",
      }).map((item) => item.conversationId),
    ).toEqual([cliOther.conversationId, cliNoWorkspace.conversationId]);

    expect(
      filterAntigravityConversations(list, {
        query: "",
        surfaceFilter: "all",
        scopeFilter: "matching_project",
        projectWorkspaceRoot: "D:/repo/app",
      }).map((item) => item.conversationId),
    ).toEqual([ideMatch.conversationId]);

    expect(
      filterAntigravityConversations(list, {
        query: "",
        surfaceFilter: "all",
        scopeFilter: "no_workspace",
        projectWorkspaceRoot: "D:/repo/app",
      }).map((item) => item.conversationId),
    ).toEqual([cliNoWorkspace.conversationId]);

    expect(
      filterAntigravityConversations(list, {
        query: "changelog",
        surfaceFilter: "all",
        scopeFilter: "all",
        projectWorkspaceRoot: "D:/repo/app",
      }).map((item) => item.conversationId),
    ).toEqual([cliOther.conversationId]);
  });

  it("picks defaultTargetProjectId and resolves initial auto-match target cleanly", () => {
    const projectA = {
      id: ProjectId.make("project-a"),
      title: "26.10.10",
      workspaceRoot: "D:/repo/26.10.10",
    };
    const projectB = {
      id: ProjectId.make("project-b"),
      title: "先进制造",
      workspaceRoot: "D:/杂物/ppt/先进制造",
    };

    expect(resolveAntigravityInitialTarget([projectA, projectB], undefined)).toBe(
      ANTIGRAVITY_AUTO_TARGET_PROJECT,
    );
    expect(resolveAntigravityInitialTarget([projectA, projectB], projectB.id)).toBe(projectB.id);
    expect(
      findMatchingAntigravityProject([projectA, projectB], "d:\\杂物\\ppt\\先进制造")?.id,
    ).toBe(projectB.id);
    expect(extractWorkspaceFolderName("d:\\杂物\\ppt\\先进制造")).toBe("先进制造");

    expect(defaultTargetProjectId([projectA, projectB], projectB.id, [])).toBe(projectB.id);
    expect(
      defaultTargetProjectId([projectA, projectB], null, [
        { workspacePath: "d:\\杂物\\ppt\\先进制造\\" },
      ]),
    ).toBe(projectB.id);
    expect(defaultTargetProjectId([projectA, projectB], null, [{ workspacePath: null }])).toBe(
      projectA.id,
    );
    expect(defaultTargetProjectId([], projectA.id, [])).toBeNull();
  });

  it("plans auto-match batches across existing projects, newly created workspace projects, and workspace-less fallbacks", () => {
    const projectExisting = {
      id: ProjectId.make("project-existing"),
      title: "26.10.10",
      workspaceRoot: "D:/codex/26.10.10",
    };
    const inExisting = sampleConversation({
      conversationId: "11111111-1111-4111-8111-111111111111",
      workspacePath: "d:\\codex\\26.10.10",
    });
    const inNewOne = sampleConversation({
      conversationId: "22222222-2222-4222-8222-222222222222",
      workspacePath: "D:\\杂物\\ppt\\先进制造",
    });
    const inNewTwo = sampleConversation({
      conversationId: "33333333-3333-4333-8333-333333333333",
      workspacePath: "d:/杂物/ppt/先进制造/",
    });
    const globalChat = sampleConversation({
      conversationId: "44444444-4444-4444-8444-444444444444",
      workspacePath: null,
    });

    const autoPlan = planAntigravityImportBatches({
      selectedConversations: [inExisting, inNewOne, inNewTwo, globalChat],
      targetSelection: ANTIGRAVITY_AUTO_TARGET_PROJECT,
      fallbackProjectId: projectExisting.id,
      projects: [projectExisting],
    });
    expect(autoPlan.unassignedConversations).toEqual([]);
    expect(autoPlan.existingProjectBatches).toEqual([
      { projectId: projectExisting.id, conversations: [inExisting, globalChat] },
    ]);
    expect(autoPlan.newProjectBatches).toEqual([
      {
        workspaceRoot: "D:\\杂物\\ppt\\先进制造",
        title: "先进制造",
        conversations: [inNewOne, inNewTwo],
      },
    ]);

    const unassignedPlan = planAntigravityImportBatches({
      selectedConversations: [inNewOne, globalChat],
      targetSelection: ANTIGRAVITY_AUTO_TARGET_PROJECT,
      fallbackProjectId: null,
      projects: [],
    });
    expect(unassignedPlan.newProjectBatches).toHaveLength(1);
    expect(unassignedPlan.unassignedConversations).toEqual([globalChat]);

    const forcedPlan = planAntigravityImportBatches({
      selectedConversations: [inNewOne, globalChat],
      targetSelection: projectExisting.id,
      fallbackProjectId: null,
      projects: [projectExisting],
    });
    expect(forcedPlan.newProjectBatches).toEqual([]);
    expect(forcedPlan.existingProjectBatches).toEqual([
      { projectId: projectExisting.id, conversations: [inNewOne, globalChat] },
    ]);
  });

  it("matches trackedFolders on multi-folder projects in both lookup and matching_project filter and extracts conflictingProjectId", () => {
    const multiFolderProject = {
      id: ProjectId.make("project-multi"),
      title: "Monorepo",
      workspaceRoot: "D:/repo/main",
      trackedFolders: [{ path: "D:/repo/packages/sub" }],
    };

    expect(conversationMatchesProject("d:\\repo\\packages\\sub\\", multiFolderProject)).toBe(true);
    expect(conversationMatchesProject("D:/repo/other", multiFolderProject)).toBe(false);
    expect(
      findMatchingAntigravityProject([multiFolderProject], "d:\\repo\\packages\\sub\\")?.id,
    ).toBe(multiFolderProject.id);

    const rootChat = sampleConversation({
      conversationId: "11111111-1111-4111-8111-111111111111",
      workspacePath: "D:/repo/main",
    });
    const trackedSubChat = sampleConversation({
      conversationId: "22222222-2222-4222-8222-222222222222",
      workspacePath: "d:\\repo\\packages\\sub\\",
    });
    const unrelatedChat = sampleConversation({
      conversationId: "33333333-3333-4333-8333-333333333333",
      workspacePath: "D:/repo/other",
    });

    expect(
      filterAntigravityConversations([rootChat, trackedSubChat, unrelatedChat], {
        query: "",
        surfaceFilter: "all",
        scopeFilter: "matching_project",
        project: multiFolderProject,
      }).map((item) => item.conversationId),
    ).toEqual([rootChat.conversationId, trackedSubChat.conversationId]);

    expect(extractConflictingProjectId({ conflictingProjectId: "proj-1" })).toBe(
      ProjectId.make("proj-1"),
    );
    expect(
      extractConflictingProjectId(
        new Error("rpc failed", { cause: { conflictingProjectId: "proj-2" } }),
      ),
    ).toBe(ProjectId.make("proj-2"));
    expect(extractConflictingProjectId(new Error("unrelated"))).toBeNull();
  });
});
