import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
  type WorktreeReclamationCandidate,
  type WorktreeReclamationOutcome,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useDiffPanelStore } from "../diffPanelStore";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "../previewMiniPlayerStore";
import { useRightPanelStore } from "../rightPanelStore";
import {
  readThreadDetailsExpanded,
  removeThreadDetailsExpanded,
  setThreadDetailsExpanded,
} from "../threadDetailsExpandedStore";

const state = vi.hoisted(() => ({
  serverConfig: { shellThreadFamilies: false, threadWorktreeReclamation: false },
  preview: [] as WorktreeReclamationCandidate[],
  outcomes: [] as WorktreeReclamationOutcome[],
  cascadeIds: [] as ThreadId[],
  previewRequests: [] as unknown[],
  familyLookupFails: false,
  sessionLookupFails: false,
  scopes: new Map<string, Set<string>>(),
  threads: [] as {
    environmentId: EnvironmentId;
    id: ThreadId;
    projectId: ProjectId;
    title: string;
    worktreePath: string | null;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent: "fork" | "subagent" | null;
      rootThreadId: ThreadId;
      sideChat?: boolean;
    };
    session: { status: "ready" | "stopped" } | null;
    latestTurn: null;
  }[],
  familyThreads: [] as {
    id: ThreadId;
    lineage: {
      parentThreadId: ThreadId | null;
      relationshipToParent?: "fork" | "subagent" | null;
      sideChat?: boolean;
    };
  }[],
  worktreeThreadIds: [] as ThreadId[],
  requests: [] as { action: string; environmentId: string; input: { threadId?: string } }[],
  localEffects: [] as string[],
  confirm: vi.fn<(message: string) => Promise<boolean>>(),
  toasts: [] as string[],
  afterRequest: undefined as ((action: string) => void) | undefined,
}));

vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (current: unknown) => ({ current }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    state: { location: { href: "/" }, matches: [] },
    history: { subscribe: () => () => {} },
    navigate: async () => {},
  }),
}));
vi.mock("../state/session", () => ({
  environmentSession: { sessionStateAtom: "session" },
  readEnvironmentScope: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) === true,
  readEnvironmentScopeDenied: (environmentId: string, scope: string) =>
    state.scopes.get(environmentId)?.has(scope) !== true,
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand:
    (action: string) =>
    async (request: { environmentId: string; input: { threadId?: string } }) => {
      state.requests.push({ action, ...request });
      const scope =
        action === "deleteWithWorktrees"
          ? AuthSourceControlWriteScope
          : AuthOrchestrationOperateScope;
      if (!state.scopes.get(request.environmentId)?.has(scope)) {
        return AsyncResult.failure(Cause.fail(new Error("Server denied the request")));
      }
      state.afterRequest?.(action);
      return AsyncResult.success(
        action === "deleteWithWorktrees"
          ? { sequence: 1, threadIds: state.cascadeIds, worktrees: state.outcomes }
          : action === "delete"
            ? { sequence: 1 }
            : undefined,
      );
    },
}));
vi.mock("../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: (family: unknown) => async (request: unknown) => {
    if (family === "threadDeletionPreview") {
      state.previewRequests.push(request);
      return AsyncResult.success({ worktrees: state.preview });
    }
    if (family === "threadFamily") {
      return state.familyLookupFails
        ? AsyncResult.failure(Cause.fail(new Error("Family lookup failed")))
        : AsyncResult.success({ threads: state.familyThreads });
    }
    if (family === "worktreeThreadIds") {
      return AsyncResult.success({ threadIds: state.worktreeThreadIds });
    }
    return state.sessionLookupFails
      ? AsyncResult.failure(Cause.fail(new Error("Session lookup failed")))
      : AsyncResult.success({
          authenticated: true,
          scopes: typeof request === "string" ? [...(state.scopes.get(request) ?? [])] : [],
          auth: { serverUpdateScope: "environment:maintain" },
        });
  },
}));
vi.mock("../state/orchestration", () => ({
  orchestrationEnvironment: {
    threadFamily: "threadFamily",
    worktreeThreadIds: "worktreeThreadIds",
    threadDeletionPreview: "threadDeletionPreview",
  },
}));
vi.mock("../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    environmentServerConfigsAtom: Atom.make(new Map([["secondary", state.serverConfig]])),
  };
});
vi.mock("../state/threads", () => ({
  threadEnvironment: Object.fromEntries(
    [
      "archive",
      "unarchive",
      "delete",
      "deleteWithWorktrees",
      "settle",
      "unsettle",
      "pin",
      "unpin",
      "reorderPin",
      "snooze",
      "unsnooze",
      "stopSession",
    ].map((action) => [action, action]),
  ),
}));
vi.mock("../state/vcs", () => ({
  vcsEnvironment: { removeWorktree: "removeWorktree", refreshStatus: "refreshStatus" },
}));
vi.mock("../state/entities", () => ({
  readEnvironmentServerConfigLoaded: () => true,
  readThreadShell: (ref: ScopedThreadRef) =>
    state.threads.find(
      (thread) => thread.environmentId === ref.environmentId && thread.id === ref.threadId,
    ) ?? null,
  readThreadShells: () => state.threads,
  readEnvironmentThreadRefs: (environmentId: EnvironmentId) =>
    state.threads
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => ({ environmentId, threadId: thread.id })),
  readProject: () => ({ workspaceRoot: "/project" }),
  readProjects: () => [],
  readDelegatedUnderParent: () => new Set(),
}));
vi.mock("../components/Sidebar.logic", () => ({
  getFallbackThreadIdAfterDelete: () => null,
  pinOrderKeyBetween: () => "a",
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (select: (store: unknown) => unknown) =>
    select({
      clearDraftThread: (ref: ScopedThreadRef) =>
        state.localEffects.push(`clear-draft:${ref.threadId}`),
      clearProjectDraftThreadById: () => state.localEffects.push("clear-project-draft"),
    }),
}));
vi.mock("../terminalUiStateStore", () => ({
  useTerminalUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      clearTerminalUiState: () => state.localEffects.push("clear-terminal-ui"),
    }),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadVisited: () => state.localEffects.push("mark-visited"),
    }),
}));
vi.mock("../lib/archivedThreadsState", () => ({
  refreshArchivedThreadsForEnvironment: () => state.localEffects.push("refresh-archive"),
}));
vi.mock("../lib/composerDraftUploads", () => ({
  releaseComposerDraftUploads: (ref: ScopedThreadRef) =>
    state.localEffects.push(`release-uploads:${ref.threadId}`),
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({ dialogs: { confirm: state.confirm } }),
}));
vi.mock("../threadRoutes", () => ({
  resolveThreadRouteRef: () => null,
  buildThreadRouteParams: (ref: ScopedThreadRef) => ref,
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: {
    add: (toast: { title?: string }) => {
      if (toast.title) state.toasts.push(toast.title);
    },
  },
}));
vi.mock("./useHandleNewThread", () => ({ useNewThreadHandler: () => async () => {} }));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      sidebarThreadSortOrder: "createdAt",
      confirmThreadDelete: true,
      confirmThreadUnpin: true,
    }),
}));

import { useThreadActions } from "./useThreadActions";

function seedThreadPanelState(ref: ScopedThreadRef) {
  useRightPanelStore.getState().show(ref);
  useDiffPanelStore.getState().selectGitScope(ref, "branch");
  usePreviewMiniPlayerStore.getState().open(ref, browserMiniPlayerSource("tab"));
  setThreadDetailsExpanded(ref, "pullRequests", true);
}

function threadPanelStatePresence(ref: ScopedThreadRef) {
  const key = scopedThreadKey(ref);
  return {
    rightPanel: key in useRightPanelStore.getState().byThreadKey,
    diffPanel: key in useDiffPanelStore.getState().byThreadKey,
    miniPlayer: key in usePreviewMiniPlayerStore.getState().byThreadKey,
    threadDetailsExpanded: readThreadDetailsExpanded(ref, "pullRequests"),
  };
}
const panelStateKept = {
  rightPanel: true,
  diffPanel: true,
  miniPlayer: true,
  threadDetailsExpanded: true,
};
const panelStateCleared = {
  rightPanel: false,
  diffPanel: false,
  miniPlayer: false,
  threadDetailsExpanded: false,
};

const primary = EnvironmentId.make("primary");
const secondary = EnvironmentId.make("secondary");
const target = { environmentId: secondary, threadId: ThreadId.make("thread") };
type ThreadActions = ReturnType<typeof useThreadActions>;
const operations = [
  {
    name: "archive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.archiveThread(ref),
  },
  {
    name: "unarchive",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unarchiveThread(ref),
  },
  {
    name: "settle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.settleThread(ref),
  },
  {
    name: "unsettle",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsettleThread(ref),
  },
  {
    name: "snooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) =>
      actions.snoozeThread(ref, "2099-01-01T00:00:00Z"),
  },
  {
    name: "unsnooze",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unsnoozeThread(ref),
  },
  { name: "pin", run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.pinThread(ref) },
  {
    name: "unpin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.unpinThread(ref),
  },
  {
    name: "reorderPin",
    run: (actions: ThreadActions, ref: ScopedThreadRef) => actions.reorderPinnedThread(ref, "b"),
  },
] as const;

beforeEach(() => {
  state.serverConfig.shellThreadFamilies = false;
  state.familyLookupFails = false;
  state.sessionLookupFails = false;
  state.familyThreads = [];
  state.worktreeThreadIds = [];
  state.scopes = new Map([
    [primary, new Set([AuthOrchestrationOperateScope])],
    [secondary, new Set<string>()],
  ]);
  state.threads = [
    {
      environmentId: secondary,
      id: target.threadId,
      projectId: ProjectId.make("project"),
      title: "Thread",
      worktreePath: null,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: target.threadId },
      session: null,
      latestTurn: null,
    },
  ];
  state.requests = [];
  state.localEffects = [];
  state.confirm.mockReset().mockResolvedValue(true);
  state.toasts = [];
  state.afterRequest = undefined;
  state.serverConfig.threadWorktreeReclamation = false;
  state.preview = [];
  state.previewRequests = [];
  state.cascadeIds = [];
  state.outcomes = [];
  useRightPanelStore.setState(useRightPanelStore.getInitialState(), true);
  useDiffPanelStore.setState(useDiffPanelStore.getInitialState(), true);
  usePreviewMiniPlayerStore.setState(usePreviewMiniPlayerStore.getInitialState(), true);
  removeThreadDetailsExpanded(target);
  removeThreadDetailsExpanded(scopeThreadRef(secondary, ThreadId.make("side-chat")));
});

describe("thread action permissions", () => {
  it.each(operations)("$name requires the target environment's grant", async ({ run }) => {
    const result = await run(useThreadActions(), target);
    expect(result._tag).toBe("Failure");
    expect(state.requests).toEqual([]);
    expect(state.localEffects).toEqual([]);
  });

  it.each(operations)(
    "$name works after the target gains only task permission",
    async ({ name, run }) => {
      const actions = useThreadActions();
      state.scopes.get(primary)!.clear();
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      expect((await run(actions, target))._tag).toBe("Success");
      expect(state.requests).toEqual([
        expect.objectContaining({ action: name, environmentId: secondary }),
      ]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s blocks a forbidden confirmation",
    async (action) => {
      await useThreadActions()[action](target);
      expect(state.confirm).not.toHaveBeenCalled();
      expect(state.requests).toEqual([]);
    },
  );

  it.each(["confirmAndDeleteThread", "confirmAndUnpinThread"] as const)(
    "%s rechecks after the confirmation",
    async (action) => {
      state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
      const confirmation = Promise.withResolvers<boolean>();
      const opened = Promise.withResolvers<void>();
      state.confirm.mockImplementationOnce(() => {
        opened.resolve();
        return confirmation.promise;
      });
      const result = useThreadActions()[action](target);
      await opened.promise;
      expect(state.confirm).toHaveBeenCalledOnce();
      state.scopes.get(secondary)!.clear();
      confirmation.resolve(true);
      await result;
      expect(state.requests).toEqual([]);
      expect(state.localEffects).toEqual([]);
    },
  );

  it("names an archived thread in its delete confirmation and preserves it on cancel", async () => {
    state.threads = [];
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    state.confirm.mockResolvedValue(false);
    await useThreadActions().confirmAndDeleteThread(target, "Archived release notes");
    expect(state.confirm).toHaveBeenCalledWith(
      expect.stringContaining('Delete thread "Archived release notes"?'),
      { variant: "destructive" },
    );
    expect(state.requests).toEqual([]);
  });

  it("deletes an archived thread only with its own environment's grant", async () => {
    state.serverConfig.shellThreadFamilies = true;
    state.familyThreads = [
      {
        id: ThreadId.make("side-chat"),
        lineage: { parentThreadId: target.threadId, sideChat: true },
      },
      { id: ThreadId.make("fork"), lineage: { parentThreadId: target.threadId } },
      {
        id: ThreadId.make("other-side-chat"),
        lineage: { parentThreadId: ThreadId.make("other-parent"), sideChat: true },
      },
    ];
    state.threads = [];
    const sideChatRef = scopeThreadRef(secondary, ThreadId.make("side-chat"));
    seedThreadPanelState(target);
    setThreadDetailsExpanded(sideChatRef, "pullRequests", true);
    const actions = useThreadActions();
    await actions.deleteThread(target);
    expect(state.requests).toEqual([]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateKept);
    expect(readThreadDetailsExpanded(sideChatRef, "pullRequests")).toBe(true);
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
    expect(readThreadDetailsExpanded(sideChatRef, "pullRequests")).toBe(false);
    expect(state.localEffects).toEqual([
      "release-uploads:thread",
      "clear-draft:thread",
      "clear-terminal-ui",
      "release-uploads:side-chat",
      "clear-draft:side-chat",
      "clear-terminal-ui",
      "refresh-archive",
    ]);
    expect(state.localEffects).not.toContain("clear-draft:fork");
    expect(state.localEffects).not.toContain("clear-draft:other-side-chat");

    // The family read only finds drafts to clear; it never blocks the delete.
    state.familyLookupFails = true;
    state.requests = [];
    state.localEffects = [];
    expect((await actions.deleteThread(target))._tag).toBe("Success");
    expect(state.requests).toEqual([
      expect.objectContaining({ action: "delete", environmentId: secondary }),
    ]);
    expect(state.localEffects).toContain("clear-draft:thread");
  });

  it.each([
    { reason: "without source-control permission", sessionLookupFails: false },
    { reason: "when the session lookup fails", sessionLookupFails: true },
  ])("deletes a worktree thread and keeps its worktree $reason", async ({ sessionLookupFails }) => {
    state.scopes.get(secondary)!.add(AuthOrchestrationOperateScope);
    if (sessionLookupFails) state.scopes.get(secondary)!.add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    state.sessionLookupFails = sessionLookupFails;
    seedThreadPanelState(target);
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
    expect(state.localEffects).toContain("clear-terminal-ui");
    expect(threadPanelStatePresence(target)).toEqual(panelStateCleared);
  });

  function seedWorktreeThread(
    children: ReadonlyArray<{
      id: ThreadId;
      parentId?: ThreadId;
      relationship: "fork" | "subagent";
      sideChat?: boolean;
    }> = [],
  ) {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.threads[0]!.worktreePath = "/worktrees/thread";
    for (const child of children) {
      state.threads.push({
        ...state.threads[0]!,
        id: child.id,
        lineage: {
          parentThreadId: child.parentId ?? target.threadId,
          relationshipToParent: child.relationship,
          rootThreadId: target.threadId,
          ...(child.sideChat ? { sideChat: true } : {}),
        },
      });
    }
  }

  async function expectWorktreeDelete(expected: "removed" | "kept") {
    expect((await useThreadActions().deleteThread(target))._tag).toBe("Success");
    if (expected === "removed") {
      expect(state.confirm).toHaveBeenCalledOnce();
      expect(state.requests.map((request) => request.action)).toEqual([
        "stopSession",
        "delete",
        "removeWorktree",
        "refreshStatus",
      ]);
      return;
    }
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
  }

  it("offers to delete the worktree that only its side chats and subagents share", async () => {
    const sideChatId = ThreadId.make("side-chat");
    const subagentId = ThreadId.make("subagent");
    seedWorktreeThread([
      { id: sideChatId, relationship: "fork", sideChat: true },
      { id: subagentId, relationship: "subagent" },
      { id: ThreadId.make("nested-subagent"), parentId: subagentId, relationship: "subagent" },
      {
        id: ThreadId.make("nested-side-chat"),
        parentId: subagentId,
        relationship: "fork",
        sideChat: true,
      },
    ]);
    const sideChatRef = scopeThreadRef(secondary, sideChatId);
    setThreadDetailsExpanded(sideChatRef, "issues", true);
    await expectWorktreeDelete("removed");
    expect(readThreadDetailsExpanded(sideChatRef, "issues")).toBe(false);
  });

  it("uses the existing delete command on servers without reclamation", async () => {
    seedWorktreeThread();
    state.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await useThreadActions().confirmAndDeleteThread(target))._tag).toBe("Success");
    expect(state.previewRequests).toEqual([]);
    expect(state.requests.map((request) => request.action)).toEqual(["stopSession", "delete"]);
  });

  it("confirms automatic worktrees from the archived parent's environment and clears omitted child state", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.serverConfig.threadWorktreeReclamation = true;
    state.threads = [];
    const child = ThreadId.make("archived-child");
    const worktree = {
      path: "/worktrees/child",
      automatic: true,
      checkouts: [
        {
          path: "/worktrees/child",
          repository: "/project",
          branch: "j3/child",
          head: "abc",
          temporaryBranch: true,
        },
      ],
    } satisfies WorktreeReclamationCandidate;
    state.preview = [worktree];
    state.cascadeIds = [target.threadId, child];
    state.outcomes = [{ path: worktree.path, status: "retained", branches: [] }];
    const childRef = { ...target, threadId: child };
    seedThreadPanelState(childRef);
    expect((await useThreadActions().confirmAndDeleteThread(target, "Archived"))._tag).toBe(
      "Success",
    );
    expect(state.previewRequests).toEqual([
      { environmentId: secondary, input: { threadId: target.threadId } },
    ]);
    expect(state.confirm).toHaveBeenCalledOnce();
    expect(state.confirm.mock.calls[0]?.[0]).toContain("j3/child");
    expect(state.requests).toEqual([
      expect.objectContaining({
        action: "deleteWithWorktrees",
        environmentId: secondary,
        input: expect.objectContaining({ worktrees: [worktree] }),
      }),
    ]);
    expect(state.localEffects).toContain("clear-draft:archived-child");
    expect(threadPanelStatePresence(childRef)).toEqual(panelStateCleared);
    expect(state.toasts).toContain("Thread deleted. Some worktrees or branches were kept.");
  });

  it("offers to delete the worktree when idle subagents are omitted from the shell, and keeps it if family lookup fails", async () => {
    state.serverConfig.shellThreadFamilies = true;
    seedWorktreeThread();
    const subagentId = ThreadId.make("idle-subagent");
    const nestedId = ThreadId.make("idle-nested-subagent");
    state.worktreeThreadIds = [target.threadId, subagentId, nestedId];
    state.familyThreads = [
      {
        id: subagentId,
        lineage: { parentThreadId: target.threadId, relationshipToParent: "subagent" },
      },
      {
        id: nestedId,
        lineage: { parentThreadId: subagentId, relationshipToParent: "subagent" },
      },
    ];
    await expectWorktreeDelete("removed");

    state.familyLookupFails = true;
    state.confirm.mockClear();
    state.requests = [];
    await expectWorktreeDelete("kept");
  });

  it("keeps the worktree when a regular fork child shares it", async () => {
    seedWorktreeThread([{ id: ThreadId.make("fork"), relationship: "fork" }]);
    await expectWorktreeDelete("kept");
  });

  it("keeps worktrees when the user declines the extra worktree confirmation", async () => {
    state.scopes
      .get(secondary)!
      .add(AuthOrchestrationOperateScope)
      .add(AuthSourceControlWriteScope);
    state.serverConfig.threadWorktreeReclamation = true;
    state.preview = [{ path: "/worktrees/thread", automatic: false, checkouts: [] }];
    state.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect((await useThreadActions().confirmAndDeleteThread(target))._tag).toBe("Success");
    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(state.requests.map((request) => request.action)).toEqual(["delete"]);
  });
});
