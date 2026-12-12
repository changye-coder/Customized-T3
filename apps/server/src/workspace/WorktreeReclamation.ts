import {
  type OrchestrationV2AppThread,
  type TaskFolder,
  type ThreadId,
  type WorktreeReclamationCandidate,
  type WorktreeReclamationOutcome,
} from "@t3tools/contracts";
import { resolveProjectSettings, resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { isTemporaryWorktreeBranch } from "@t3tools/shared/git";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Terminal from "../terminal/Manager.ts";
import * as Git from "../vcs/GitVcsDriver.ts";
import * as VcsStatus from "../vcs/VcsStatusBroadcaster.ts";
import { makeIsManagedWorktreePath } from "../worktreesDirectory.ts";
import * as TaskFolders from "./TaskFolders.ts";
import * as TaskFolderStore from "./TaskFolderStore.ts";
import { withWorkspaceLease } from "./workspaceLease.ts";

type Checkout = WorktreeReclamationCandidate["checkouts"][number];
type BranchOutcome = WorktreeReclamationOutcome["branches"][number];

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* Git.GitVcsDriver;
  const workflow = yield* GitWorkflow.GitWorkflowService;
  const folders = yield* TaskFolders.TaskFolders;
  const folderStore = yield* TaskFolderStore.TaskFolderStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const terminal = yield* Terminal.TerminalManager;
  const vcsStatus = yield* VcsStatus.VcsStatusBroadcaster;
  const isManaged = yield* makeIsManagedWorktreePath;

  const canonical = Effect.fn("WorktreeReclamation.canonical")(function* (
    target: string,
  ): Effect.fn.Return<string> {
    const resolved = path.resolve(target);
    return yield* fs.realPath(resolved).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => {
        const parent = path.dirname(resolved);
        return parent === resolved
          ? Effect.succeed(resolved)
          : Effect.map(canonical(parent), (real) => path.join(real, path.basename(resolved)));
      }),
      Effect.orElseSucceed(() => resolved),
    );
  });

  const contains = (root: string, target: string) => {
    const relative = path.relative(root, target);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const overlaps = (a: string, b: string) => contains(a, b) || contains(b, a);
  const samePath = (a: string, b: string) => path.relative(a, b) === "";

  const execute = (cwd: string, args: ReadonlyArray<string>) =>
    git.execute({ operation: "WorktreeReclamation.git", cwd, args, allowNonZeroExit: true });

  const registrations = Effect.fn("WorktreeReclamation.registrations")(function* (cwd: string) {
    const result = yield* execute(cwd, ["worktree", "list", "--porcelain", "-z"]);
    if (result.exitCode !== 0 || result.stdoutTruncated) return [];
    return result.stdout.split("\0\0").flatMap((record) => {
      const fields = record.split("\0");
      const name = fields.find((field) => field.startsWith("worktree "));
      if (name === undefined) return [];
      return [
        {
          path: name.slice("worktree ".length),
          head: fields.find((field) => field.startsWith("HEAD "))?.slice(5) ?? "",
          ref: fields.find((field) => field.startsWith("branch "))?.slice(7) ?? null,
          unavailable: fields.some(
            (field) => field.startsWith("prunable") || field.startsWith("locked"),
          ),
        },
      ];
    });
  });

  const branchCanBeDeleted = Effect.fn("WorktreeReclamation.branchCanBeDeleted")(function* (
    repository: string,
    ref: string,
    head: string,
    worktree: string | null,
  ) {
    const [primary, ...linked] = yield* registrations(repository);
    if (primary === undefined || primary.ref === null || primary.ref === ref || !primary.head)
      return false;
    for (const entry of linked) {
      if (
        entry.ref === ref &&
        (worktree === null || !samePath(yield* canonical(entry.path), worktree))
      )
        return false;
    }

    const symbolic = yield* execute(repository, ["symbolic-ref", "--quiet", ref]);
    if (symbolic.exitCode !== 1) return false;
    const defaultBranch = yield* execute(repository, ["config", "--get", "init.defaultBranch"]);
    if (defaultBranch.exitCode !== 0 && defaultBranch.exitCode !== 1) return false;
    if (
      [defaultBranch.stdout.trim(), "main", "master", "trunk"].some(
        (name) => ref === `refs/heads/${name}`,
      )
    )
      return false;
    const remoteHeads = yield* execute(repository, [
      "for-each-ref",
      "--format=%(symref)",
      "refs/remotes",
    ]);
    if (
      remoteHeads.exitCode !== 0 ||
      remoteHeads.stdoutTruncated ||
      remoteHeads.stdout
        .split(/\r?\n/)
        .some(
          (target) =>
            target === ref || target.replace(/^refs\/remotes\/[^/]+\//, "refs/heads/") === ref,
        )
    )
      return false;

    // Require the same ancestry Git's merged-branch check uses against HEAD, using the
    // primary checkout so a configured upstream alone cannot authorize deleting a local ref.
    const merged = yield* execute(repository, ["merge-base", "--is-ancestor", head, primary.head]);
    return merged.exitCode === 0;
  });

  const binding = Effect.fn("WorktreeReclamation.binding")(function* (
    thread: Pick<OrchestrationV2AppThread, "projectId" | "worktreePath">,
  ) {
    if (thread.worktreePath === null || !path.isAbsolute(thread.worktreePath)) return null;
    const target = yield* canonical(thread.worktreePath);
    const realParent = yield* canonical(path.dirname(thread.worktreePath));
    if (!samePath(target, path.join(realParent, path.basename(thread.worktreePath)))) return null;
    const project = yield* projects.get(thread.projectId, { includeDeleted: true });
    if (Option.isNone(project)) return null;
    const projectRoot = yield* canonical(project.value.workspaceRoot);
    const projectPaths = [
      projectRoot,
      ...(yield* Effect.forEach(project.value.trackedFolders, (folder) => canonical(folder.path))),
    ];
    if (projectPaths.some((occupied) => contains(target, occupied))) return null;
    const candidate = yield* folders.find(target);
    let folder: TaskFolder | null = null;
    if (candidate !== null) {
      if (
        !samePath(target, yield* canonical(candidate.projectPath)) &&
        !samePath(target, yield* canonical(candidate.root))
      )
        return null;
      if (
        candidate.projectId !== thread.projectId ||
        !samePath(projectRoot, yield* canonical(candidate.projectRoot))
      )
        return null;
      folder = candidate;
    }
    if (folder === null && !(yield* isManaged(target))) return null;
    return {
      target: folder === null ? target : yield* canonical(folder.projectPath),
      root: folder === null ? target : yield* canonical(folder.root),
      folder,
      projectRoot,
    };
  });

  const inspect = Effect.fn("WorktreeReclamation.inspect")(function* (
    checkout: { readonly worktreePath: string; readonly repositoryPath: string },
    expectedBranch: string | null,
    prefix: string,
  ) {
    const target = yield* canonical(checkout.worktreePath);
    const realParent = yield* canonical(path.dirname(checkout.worktreePath));
    const repository = yield* canonical(checkout.repositoryPath);
    if (
      contains(target, repository) ||
      !samePath(target, path.join(realParent, path.basename(checkout.worktreePath)))
    )
      return null;
    const [primary, ...linked] = yield* registrations(repository);
    if (primary === undefined || samePath(yield* canonical(primary.path), target)) return null;
    for (const worktree of linked) {
      if (!samePath(yield* canonical(worktree.path), target)) continue;
      if (
        worktree.unavailable ||
        !worktree.head ||
        worktree.ref !== `refs/heads/${expectedBranch}` ||
        expectedBranch === null
      )
        return null;
      const liveHead = yield* execute(target, ["rev-parse", "--verify", "HEAD"]);
      const liveRef = yield* execute(target, ["symbolic-ref", "-q", "HEAD"]);
      const topLevel = yield* execute(target, ["rev-parse", "--show-toplevel"]);
      if (
        liveHead.exitCode !== 0 ||
        liveHead.stdout.trim() !== worktree.head ||
        liveRef.exitCode !== 0 ||
        liveRef.stdout.trim() !== worktree.ref ||
        topLevel.exitCode !== 0 ||
        !samePath(yield* canonical(topLevel.stdout.trim()), target)
      )
        return null;
      const namespaced =
        isTemporaryWorktreeBranch(expectedBranch) ||
        expectedBranch.startsWith("j3/") ||
        (prefix !== "" && expectedBranch.startsWith(`${prefix.replace(/\/+$/, "")}/`));
      return {
        path: target,
        repository,
        head: worktree.head,
        branch: expectedBranch,
        temporaryBranch:
          namespaced &&
          (yield* branchCanBeDeleted(repository, worktree.ref, worktree.head, target)),
      } satisfies Checkout;
    }
    return null;
  });

  const blocked = Effect.fn("WorktreeReclamation.blocked")(function* (
    root: string,
    guardedPaths: ReadonlyArray<string>,
    allowed: ReadonlySet<ThreadId>,
  ) {
    for (const project of yield* projects.listShells()) {
      const occupied = yield* Effect.forEach(
        [project.workspaceRoot, ...(project.trackedFolders ?? []).map((folder) => folder.path)],
        canonical,
      );
      if (occupied.some((other) => guardedPaths.some((target) => contains(target, other)))) {
        return true;
      }
    }
    for (const row of yield* projections.getThreadWorktreePaths({ includeArchived: true })) {
      if (allowed.has(row.threadId)) continue;
      const occupied = yield* canonical(row.worktreePath);
      if (guardedPaths.some((target) => overlaps(target, occupied))) return true;
    }
    for (const folder of yield* folderStore.list) {
      const otherRoot = yield* canonical(folder.root);
      if (samePath(root, otherRoot)) continue;
      const occupied = yield* Effect.forEach(
        [otherRoot, folder.projectPath, ...folder.repositories.map((repo) => repo.worktreePath)],
        canonical,
      );
      if (occupied.some((other) => guardedPaths.some((target) => overlaps(target, other))))
        return true;
    }
    return false;
  });

  const candidate = Effect.fn("WorktreeReclamation.candidate")(function* (
    thread: OrchestrationV2AppThread,
    allowed: ReadonlySet<ThreadId>,
  ) {
    const workspace = yield* binding(thread);
    if (workspace === null) return null;
    const { folder, target, root, projectRoot } = workspace;
    const sources =
      folder === null
        ? [{ worktreePath: target, repositoryPath: projectRoot }]
        : [
            ...folder.repositories,
            ...(folder.projectIsWorktree
              ? [{ worktreePath: target, repositoryPath: projectRoot }]
              : []),
          ];
    const guardedPaths = [
      root,
      ...(yield* Effect.forEach(sources, (repo) => canonical(repo.worktreePath))),
    ];
    if (yield* blocked(root, guardedPaths, allowed)) return null;
    const serverSettings = yield* settings.getSettings;
    const prefix = resolveProjectSettings(serverSettings, thread.projectId).settings
      .branchNamePrefix;
    const checkouts: Checkout[] = [];
    for (const source of sources) {
      if (!(yield* fs.exists(source.worktreePath))) continue;
      const checkout = yield* inspect(source, thread.branch, prefix);
      if (checkout === null) return null;
      checkouts.push(checkout);
    }
    return {
      path: target,
      automatic: resolveWorktreeCleanup(serverSettings, thread.projectId).worktreeOnDelete,
      checkouts,
    } satisfies WorktreeReclamationCandidate;
  });

  const removeBranch = Effect.fn("WorktreeReclamation.removeBranch")(function* (
    checkout: Checkout,
    deleteBranch: boolean,
  ): Effect.fn.Return<BranchOutcome | null> {
    if (checkout.branch === null) return null;
    const { repository, branch } = checkout;
    const retained = { repository, branch, status: "retained", reason: "branch_safety" } as const;
    if (!deleteBranch) return { ...retained, reason: "branch_requested" };
    if (!checkout.temporaryBranch) return retained;
    const ref = `refs/heads/${branch}`;
    return yield* Effect.gen(function* () {
      const tip = yield* execute(repository, ["show-ref", "--verify", "--hash", ref]);
      if (tip.exitCode !== 0) {
        const exists = yield* execute(repository, ["show-ref", "--verify", "--quiet", ref]);
        return exists.exitCode === 1
          ? ({ repository, branch, status: "already_removed" } as const)
          : retained;
      }
      if (
        tip.stdout.trim() !== checkout.head ||
        !(yield* branchCanBeDeleted(repository, ref, checkout.head, null))
      )
        return retained;
      // Compare and delete in one ref transaction so a moved branch keeps its new tip.
      const removed = yield* execute(repository, [
        "update-ref",
        "--no-deref",
        "-d",
        ref,
        checkout.head,
      ]);
      if (removed.exitCode !== 0) return retained;
      yield* git.invalidateRefs(repository);
      return { repository, branch, status: "removed" } as const;
    }).pipe(Effect.orElseSucceed(() => retained));
  });

  const reclaim = Effect.fn("WorktreeReclamation.reclaim")(function* (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly expected: WorktreeReclamationCandidate;
    readonly allowed: ReadonlySet<ThreadId>;
    readonly deleteBranch: boolean;
    readonly forget?: boolean;
    readonly live: Effect.Effect<boolean>;
    readonly refresh: Set<string>;
  }): Effect.fn.Return<WorktreeReclamationOutcome> {
    const { expected } = input;
    const result = (
      status: WorktreeReclamationOutcome["status"],
      reason?: string,
      branches: ReadonlyArray<BranchOutcome> = [],
    ): WorktreeReclamationOutcome => ({
      path: expected.path,
      status,
      ...(reason === undefined ? {} : { reason }),
      branches,
    });
    const mutation = Effect.gen(function* () {
      const workspace = yield* binding(input.thread);
      if (workspace === null || !samePath(workspace.target, expected.path))
        return result("skipped", "workspace_changed");
      const rawKeys = [
        workspace.target,
        workspace.root,
        ...(input.thread.worktreePath !== null ? [path.resolve(input.thread.worktreePath)] : []),
        ...(workspace.folder === null
          ? []
          : [
              path.resolve(workspace.folder.root),
              path.resolve(workspace.folder.projectPath),
              ...workspace.folder.repositories.map((repo) => path.resolve(repo.worktreePath)),
              ...(yield* Effect.forEach(workspace.folder.repositories, (repo) =>
                canonical(repo.worktreePath),
              )),
            ]),
      ];
      // Deduplicate on the lease's normalized key so non-reentrant semaphores are never double-acquired.
      const leaseKeys = new Map<string, string>();
      for (const candidateKey of rawKeys) {
        const normalized = normalizeProjectPathForComparison(candidateKey);
        if (!leaseKeys.has(normalized)) leaseKeys.set(normalized, candidateKey);
      }
      const remove = Effect.gen(function* () {
        const current = yield* candidate(input.thread, input.allowed);
        if (current === null || !samePath(current.path, expected.path))
          return result("retained", "workspace_in_use_or_changed");
        if (current.checkouts.length === 0 && !(yield* fs.exists(current.path)))
          return result("already_removed");
        const checkouts = current.checkouts.flatMap((entry) => {
          const before = expected.checkouts.find(
            (known) =>
              samePath(known.path, entry.path) &&
              samePath(known.repository, entry.repository) &&
              known.branch === entry.branch &&
              known.head === entry.head,
          );
          return before === undefined
            ? []
            : [{ ...entry, temporaryBranch: before.temporaryBranch && entry.temporaryBranch }];
        });
        if (checkouts.length !== current.checkouts.length)
          return result("retained", "workspace_changed");

        const terminals = yield* terminal.listMetadata;
        for (const session of terminals) {
          if (session.pid === null && session.status !== "starting") continue;
          const sessionCwd = yield* canonical(session.cwd);
          const sessionWorktree =
            session.worktreePath !== null ? yield* canonical(session.worktreePath) : sessionCwd;
          if (
            input.allowed.has(session.threadId as ThreadId) ||
            contains(workspace.root, sessionCwd) ||
            checkouts.some((entry) => contains(entry.path, sessionWorktree))
          )
            return result("retained", "live_workspace");
        }
        if (yield* input.live) return result("retained", "live_workspace");
        if (
          yield* blocked(
            workspace.root,
            [workspace.root, ...checkouts.map((entry) => entry.path)],
            input.allowed,
          )
        )
          return result("retained", "workspace_in_use_or_changed");

        if (workspace.folder !== null) {
          yield* folders.remove({
            root: workspace.folder.root,
            force: false,
            forget: input.forget ?? false,
            projectCommands: "request-not-permitted",
            inspect: Effect.fn("WorktreeReclamation.inspectFolderEntry")(function* (entry) {
              const entryPath = yield* canonical(entry.worktreePath);
              return {
                keep: checkouts.some((known) => samePath(known.path, entryPath))
                  ? null
                  : "Checkout changed.",
                force: false,
              };
            }),
          });
        } else if (checkouts[0] !== undefined) {
          yield* workflow.removeWorktree({
            cwd: checkouts[0].repository,
            path: checkouts[0].path,
            force: false,
          });
        }
        const branches: BranchOutcome[] = [];
        for (const checkout of checkouts) {
          if (yield* fs.exists(checkout.path)) {
            if (checkout.branch !== null)
              branches.push({
                repository: checkout.repository,
                branch: checkout.branch,
                status: "retained",
                reason: "worktree_retained",
              });
            continue;
          }
          input.refresh.add(checkout.repository);
          const branch = yield* removeBranch(checkout, input.deleteBranch);
          if (branch !== null) branches.push(branch);
        }
        return (yield* fs.exists(workspace.target)) ||
          branches.some((branch) => branch.reason === "worktree_retained")
          ? result("retained", "worktree_retained", branches)
          : result("removed", undefined, branches);
      });
      return yield* [...leaseKeys.keys()]
        .sort()
        .reduceRight((effect, key) => withWorkspaceLease(leaseKeys.get(key)!, effect), remove);
    });
    return yield* mutation.pipe(
      Effect.provideService(Git.RepositoryHooks, { _tag: "none" }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Worktree reclamation failed", cause).pipe(
          Effect.as(
            result(
              "retained",
              "worktree_removal_failed",
              expected.checkouts.flatMap((entry) =>
                entry.branch === null
                  ? []
                  : [
                      {
                        repository: entry.repository,
                        branch: entry.branch,
                        status: "retained" as const,
                        reason: "worktree_retained",
                      },
                    ],
              ),
            ),
          ),
        ),
      ),
    );
  });

  const refresh = Effect.fn("WorktreeReclamation.refresh")(function* (repositories: Set<string>) {
    yield* Effect.forEach(
      repositories,
      (repository) =>
        vcsStatus.refreshLocalStatus(repository).pipe(Effect.ignoreCause({ log: true })),
      { discard: true, concurrency: 4 },
    );
  });

  return { binding, candidate, canonical, reclaim, refresh };
});
