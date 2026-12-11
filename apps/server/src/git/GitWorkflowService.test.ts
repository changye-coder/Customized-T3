// @effect-diagnostics nodeBuiltinImport:off - the filesystem service cannot create Windows junctions.
import * as NodeFSP from "node:fs/promises";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

const layerTest = Layer.merge(ProjectionStore.layer, TaskFolderStore.layer).pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const layerRealGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provide(
    Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
      detect: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
      resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
    }),
  ),
  Layer.provide(Layer.mock(GitManager.GitManager)({})),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-list-" })),
);

it.layer(layerTest)("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(Effect.scoped, Effect.provide(layerRealGitWorkflow)),
  );

  it.effect("folds only isolated delegated checkouts after filtering and before paging", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-fold-branches-" });
      const cwd = path.join(root, "repo");
      const physical = path.join(root, "physical");
      const alias = path.join(root, "alias");
      const taskFolder = path.join(alias, "task-folder");
      const parentWorktree = path.join(root, "parent");
      const archivedWorktree = path.join(alias, "archived");
      const idleWorktree = path.join(taskFolder, "project");
      const idleRepoWorktree = path.join(taskFolder, "constituent");
      const deletedWorktree = path.join(root, "deleted");
      const formerlySharedWorktree = path.join(root, "formerly-shared");
      yield* fileSystem.makeDirectory(cwd);
      yield* fileSystem.makeDirectory(physical);
      const platform = yield* HostProcess.Platform;
      yield* Effect.promise(() =>
        NodeFSP.symlink(physical, alias, platform === "win32" ? "junction" : "dir"),
      );
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["remote", "add", "origin", "."],
        ["update-ref", "refs/remotes/origin/topic-remote", "HEAD"],
        ["worktree", "add", "-b", "topic-parent", parentWorktree],
        ["worktree", "add", "-b", "topic-archived", archivedWorktree],
        ["worktree", "add", "-b", "topic-idle", idleWorktree],
        ["worktree", "add", "-b", "topic-constituent", idleRepoWorktree],
        ["worktree", "add", "-b", "topic-deleted", deletedWorktree],
        ["worktree", "add", "-b", "topic-formerly-shared", formerlySharedWorktree],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }

      const date = "2026-12-01T00:00:00.000Z";
      for (const [id, worktreePath, isolation, archived, deleted] of [
        ["parent", parentWorktree, null, false, false],
        ["shared", parentWorktree, "shared", false, false],
        ["formerly-shared", formerlySharedWorktree, "shared", false, false],
        ["archived", archivedWorktree, "worktree", true, false],
        ["idle", idleWorktree, "worktree", false, false],
        ["deleted", deletedWorktree, "worktree", false, true],
      ] as const) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project', ${id}, 'codex', 'full-access', 'default', ${date}, ${date},
            ${archived ? date : null}, ${deleted ? date : null}, ${JSON.stringify({ worktreePath })}
          )
        `;
        if (isolation === null) continue;
        const run = `run:${id}`;
        const payload =
          isolation === "worktree" ? { workspacePreparation: { type: "worktree" } } : {};
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs (
            run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
          ) VALUES (${run}, ${id}, 1, 'codex', 'completed', ${date}, ${date}, ${JSON.stringify(payload)})
        `;
        yield* sql`
          INSERT INTO orchestration_v2_projection_context_transfers (
            context_transfer_id, source_thread_id, target_thread_id, target_run_id, type,
            status, updated_at, payload_json
          ) VALUES (${`spawn:${id}`}, 'parent', ${id}, ${run}, 'subagent_spawn', 'consumed', ${date}, '{}')
        `;
      }
      yield* taskFolders.put({
        root: taskFolder,
        projectId: ProjectId.make("project"),
        projectRoot: cwd,
        anchor: cwd,
        projectPath: idleWorktree,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: path.join(cwd, "other"),
            worktreePath: idleRepoWorktree,
            name: "other",
          },
        ],
      });

      const legacy = yield* workflow.listRefs({ cwd: archivedWorktree, query: "topic", limit: 1 });
      assert.equal(legacy.refs[0]?.name, "topic-archived");
      assert.isUndefined(legacy.subagentWorktreeCount);
      const grouped = { cwd: archivedWorktree, query: "topic", groupSubagentWorktrees: true };
      const normal = yield* workflow.listRefs({ ...grouped, limit: 4 });
      assert.equal(normal.totalCount, 7);
      assert.equal(normal.nextCursor, 4);
      assert.equal(normal.subagentWorktreeCount, 3);
      assert.sameMembers(
        normal.refs.map((branch) => branch.name),
        ["topic-deleted", "topic-formerly-shared", "topic-parent", "origin/topic-remote"],
      );
      assert.isTrue(normal.refs.every((branch) => branch.subagentWorktree === undefined));
      const folded = yield* workflow.listRefs({ ...grouped, cursor: 4, limit: 3 });
      assert.equal(folded.subagentWorktreeCount, 3);
      assert.isNull(folded.nextCursor);
      assert.equal(folded.refs[0]?.name, "topic-archived");
      assert.sameMembers(
        folded.refs.map((branch) => branch.name),
        ["topic-archived", "topic-idle", "topic-constituent"],
      );
      assert.isTrue(folded.refs.every((branch) => branch.subagentWorktree === true));
      const search = yield* workflow.listRefs({ ...grouped, query: "ituent" });
      assert.equal(search.totalCount, 1);
      assert.equal(search.subagentWorktreeCount, 1);
      assert.equal(search.refs[0]?.name, "topic-constituent");
    }).pipe(Effect.scoped, Effect.provide(layerRealGitWorkflow)),
  );
});
