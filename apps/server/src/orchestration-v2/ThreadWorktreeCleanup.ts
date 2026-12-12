import {
  CommandId,
  isOrchestrationV2WorkActive,
  type NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DeleteThreadWithWorktreesInput,
  type OrchestrationV2DeleteThreadWithWorktreesResult,
  type OrchestrationV2PreviewThreadDeletionResult,
  type ThreadId,
  type WorktreeReclamationCandidate,
  type WorktreeReclamationOutcome,
} from "@t3tools/contracts";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as Outbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as Projection from "./ProjectionStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as Reclamation from "../workspace/WorktreeReclamation.ts";

export class ThreadWorktreeCleanupError extends Schema.TaggedError<ThreadWorktreeCleanupError>()(
  "ThreadWorktreeCleanupError",
  {
    reason: Schema.Literals([
      "thread_not_found",
      "task_not_found",
      "task_busy",
      "workspace_not_owned",
      "operation_failed",
    ]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "thread_not_found":
        return "The thread was not found.";
      case "task_not_found":
        return "The task is not a local delegated child of this thread.";
      case "task_busy":
        return "Wait for the delegated task and its background work to finish.";
      case "workspace_not_owned":
        return "The task does not own this isolated workspace.";
      case "operation_failed":
        return "Unable to inspect the thread workspace.";
    }
  }
}

export class ThreadWorktreeCleanup extends Context.Service<
  ThreadWorktreeCleanup,
  {
    readonly preview: (
      threadId: ThreadId,
    ) => Effect.Effect<OrchestrationV2PreviewThreadDeletionResult, ThreadWorktreeCleanupError>;
    readonly deleteThread: (
      input: OrchestrationV2DeleteThreadWithWorktreesInput,
    ) => Effect.Effect<
      OrchestrationV2DeleteThreadWithWorktreesResult,
      Orchestrator.OrchestratorV2Error
    >;
    readonly cleanTask: (input: {
      readonly parentThreadId: ThreadId;
      readonly taskId: NodeId;
      readonly deleteBranch?: boolean;
    }) => Effect.Effect<WorktreeReclamationOutcome, ThreadWorktreeCleanupError>;
  }
>()("t3/orchestration-v2/ThreadWorktreeCleanup") {}

export interface ThreadWorktreeCleanupOptions {
  readonly teardownWait?: Duration.Input;
  readonly deferredTeardownWait?: Duration.Input;
}

type TeardownState = "settled" | "pending" | "failed";

const DEFAULT_TEARDOWN_WAIT: Duration.Input = "8 seconds";
const DEFAULT_DEFERRED_TEARDOWN_WAIT: Duration.Input = "5 minutes";

const makeWithOptions = Effect.fn("ThreadWorktreeCleanup.make")(function* (
  options: ThreadWorktreeCleanupOptions = {},
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* Projection.ProjectionStoreV2;
  const outbox = yield* Outbox.EffectOutboxV2;
  const locks = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const path = yield* Path.Path;
  const scope = yield* Effect.scope;
  const reclamation = yield* Reclamation.make;
  const teardownWait = options.teardownWait ?? DEFAULT_TEARDOWN_WAIT;
  const deferredTeardownWait = options.deferredTeardownWait ?? DEFAULT_DEFERRED_TEARDOWN_WAIT;
  const pendingDeferred = new Set<string>();

  const inspectFailure = (cause: unknown) =>
    new ThreadWorktreeCleanupError({ reason: "operation_failed", cause });

  const preview = Effect.fn("ThreadWorktreeCleanup.preview")(function* (threadId: ThreadId) {
    const parent = yield* projections.findThread(threadId).pipe(Effect.mapError(inspectFailure));
    if (parent === null || parent.deletedAt !== null)
      return yield* new ThreadWorktreeCleanupError({ reason: "thread_not_found" });
    const threadIds = [
      threadId,
      ...(yield* orchestrator
        .liveDeletionCascadeIds(threadId)
        .pipe(Effect.mapError(inspectFailure))),
    ];
    const allowed = new Set(threadIds);
    const candidates = new Map<string, WorktreeReclamationCandidate>();
    for (const id of threadIds) {
      const thread =
        id === threadId
          ? parent
          : yield* projections.findThread(id).pipe(Effect.mapError(inspectFailure));
      if (thread === null || thread.deletedAt !== null) continue;
      const candidate = yield* reclamation
        .candidate(thread, allowed)
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Could not preview a thread worktree", cause).pipe(Effect.as(null)),
          ),
        );
      if (candidate !== null && candidate.checkouts.length > 0)
        candidates.set(candidate.path, candidates.get(candidate.path) ?? candidate);
    }
    return { threadIds, worktrees: [...candidates.values()] };
  });

  const inspectTeardown = Effect.fn("ThreadWorktreeCleanup.inspectTeardown")(function* (
    commandId: CommandId,
  ) {
    const effects = yield* outbox.listByCommandId(commandId);
    const teardown = effects.filter(
      ({ request }) =>
        request.type === "provider-session.detach" || request.type === "terminal.cleanup",
    );
    if (!teardown.some(({ request }) => request.type === "terminal.cleanup"))
      return "failed" as TeardownState;
    if (teardown.some(({ status }) => status === "failed" || status === "cancelled")) {
      return "failed" as TeardownState;
    }
    return (
      teardown.every(({ status }) => status === "succeeded") ? "settled" : "pending"
    ) as TeardownState;
  });

  const awaitTeardown = Effect.fn("ThreadWorktreeCleanup.awaitTeardown")(function* (
    commandId: CommandId,
    timeout: Duration.Input,
  ) {
    const effects = yield* outbox.listByCommandId(commandId);
    const teardown = effects.filter(
      ({ request }) =>
        request.type === "provider-session.detach" || request.type === "terminal.cleanup",
    );
    if (!teardown.some(({ request }) => request.type === "terminal.cleanup"))
      return "failed" as TeardownState;
    const waited = yield* Effect.forEach(teardown, ({ id }) => outbox.awaitSettled(id), {
      concurrency: 8,
      discard: true,
    }).pipe(Effect.timeoutOption(timeout));
    if (Option.isNone(waited)) {
      return yield* inspectTeardown(commandId).pipe(Effect.orElseSucceed(() => "pending" as const));
    }
    return yield* inspectTeardown(commandId).pipe(Effect.orElseSucceed(() => "failed" as const));
  });

  const scheduleDeferredReclaim = Effect.fn("ThreadWorktreeCleanup.scheduleDeferredReclaim")(
    function* (input: {
      readonly visitKey: string;
      readonly owner: OrchestrationV2AppThread;
      readonly ownerCommandIds: ReadonlyArray<CommandId>;
      readonly expected: WorktreeReclamationCandidate;
      readonly allowed: ReadonlySet<ThreadId>;
    }) {
      if (pendingDeferred.has(input.visitKey)) return;
      pendingDeferred.add(input.visitKey);
      const followUp = Effect.gen(function* () {
        const states = yield* Effect.forEach(
          input.ownerCommandIds,
          (commandId) =>
            awaitTeardown(commandId, deferredTeardownWait).pipe(
              Effect.orElseSucceed(() => "failed" as const),
            ),
          { concurrency: 8 },
        );
        if (!states.every((state) => state === "settled")) {
          yield* Effect.logWarning("Deferred worktree reclamation skipped after teardown", {
            path: input.expected.path,
            states,
          });
          return;
        }
        const deferredRefresh = new Set<string>();
        const outcome = yield* reclamation.reclaim({
          thread: input.owner,
          expected: input.expected,
          allowed: input.allowed,
          deleteBranch: true,
          forget: true,
          live: Effect.succeed(false),
          refresh: deferredRefresh,
        });
        yield* reclamation.refresh(deferredRefresh);
        if (outcome.status === "retained") {
          yield* Effect.logWarning("Deferred worktree reclamation retained worktree", {
            path: outcome.path,
            reason: outcome.reason,
          });
        }
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("Deferred worktree cleanup failed", cause)),
        Effect.ensuring(
          Effect.sync(() => {
            pendingDeferred.delete(input.visitKey);
          }),
        ),
      );
      yield* followUp.pipe(Effect.forkIn(scope));
    },
  );

  const deleteThread = Effect.fn("ThreadWorktreeCleanup.deleteThread")(function* (
    input: OrchestrationV2DeleteThreadWithWorktreesInput,
  ) {
    const deletion = yield* orchestrator.dispatch({
      type: "thread.delete",
      threadId: input.threadId,
      commandId: input.commandId,
    });
    const deleted = deletion.storedEvents.flatMap(({ event }) =>
      event.type === "thread.deleted" ? [event.payload] : [],
    );
    const threadIds = deleted.map((thread) => thread.id);
    const allowed = new Set(threadIds);
    const refresh = new Set<string>();
    const worktrees: WorktreeReclamationOutcome[] = [];
    const visited = new Set<string>();
    const ownerCommandId = (threadId: ThreadId) =>
      threadId === input.threadId
        ? input.commandId
        : CommandId.make(`${input.commandId}:cascade:${threadId}`);
    for (const expected of input.worktrees) {
      const visitKey = normalizeProjectPathForComparison(expected.path);
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const outcome = yield* Effect.gen(function* () {
        const owners: OrchestrationV2AppThread[] = [];
        for (const thread of deleted) {
          const binding = yield* reclamation.binding(thread);
          if (binding !== null && path.relative(binding.target, expected.path) === "")
            owners.push(thread);
        }
        const owner = owners[0];
        if (owner === undefined)
          return {
            path: expected.path,
            status: "skipped",
            reason: "workspace_changed",
            branches: [],
          } as const;
        const ownerCommandIds = owners.map((thread) => ownerCommandId(thread.id));
        const states = yield* Effect.forEach(
          ownerCommandIds,
          (commandId) =>
            awaitTeardown(commandId, teardownWait).pipe(
              Effect.orElseSucceed(() => "failed" as const),
            ),
          { concurrency: 8 },
        );
        if (states.some((state) => state === "failed")) {
          return {
            path: expected.path,
            status: "retained",
            reason: "teardown_failed",
            branches: [],
          } as const;
        }
        if (states.some((state) => state === "pending")) {
          yield* scheduleDeferredReclaim({
            visitKey,
            owner,
            ownerCommandIds,
            expected,
            allowed,
          });
          return {
            path: expected.path,
            status: "retained",
            reason: "teardown_pending",
            branches: [],
          } as const;
        }
        return yield* reclamation.reclaim({
          thread: owner,
          expected,
          allowed,
          deleteBranch: true,
          forget: true,
          live: Effect.succeed(false),
          refresh,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Worktree cleanup after thread deletion failed", cause).pipe(
            Effect.as({
              path: expected.path,
              status: "retained" as const,
              reason: "worktree_removal_failed",
              branches: [],
            }),
          ),
        ),
      );
      worktrees.push(outcome);
    }
    yield* reclamation.refresh(refresh);
    return { sequence: deletion.sequence, threadIds, worktrees };
  });

  const cleanTask = Effect.fn("ThreadWorktreeCleanup.cleanTask")(function* (
    input: Parameters<ThreadWorktreeCleanup["Service"]["cleanTask"]>[0],
  ) {
    const refresh = new Set<string>();
    // Release ThreadCommandExecutor locks before acquiring withWorkspaceLease in reclaim() to
    // avoid AB-BA deadlocks with CheckpointRollbackService and keep parent commands responsive.
    const prepared = yield* locks.withLock(
      input.parentThreadId,
      Effect.gen(function* () {
        const parent = yield* projections
          .getThreadRecords(input.parentThreadId, ["subagents"], {
            subagentIds: [input.taskId],
          })
          .pipe(Effect.mapError(inspectFailure));
        const task = parent.subagents.find(
          (entry) => entry.id === input.taskId && entry.origin === "app_owned",
        );
        if (
          task?.childThreadId == null ||
          task.childThreadId === input.parentThreadId ||
          task.remoteChild !== undefined ||
          parent.thread.deletedAt !== null ||
          parent.thread.handoff?.state === "departed"
        )
          return yield* new ThreadWorktreeCleanupError({ reason: "task_not_found" });
        const childId = task.childThreadId;
        return yield* locks.withLock(
          childId,
          Effect.gen(function* () {
            const child = yield* projections
              .findThread(childId)
              .pipe(Effect.mapError(inspectFailure));
            if (
              child === null ||
              child.deletedAt !== null ||
              child.lineage.parentThreadId !== input.parentThreadId ||
              child.lineage.relationshipToParent !== "subagent" ||
              child.handoff?.state === "departed" ||
              child.handoff?.state === "departing"
            )
              return yield* new ThreadWorktreeCleanupError({ reason: "task_not_found" });
            if (
              task.status === "idle" ||
              isOrchestrationV2WorkActive(task.status) ||
              (yield* orchestrator
                .delegatedWorkspaceBusy(childId)
                .pipe(Effect.mapError(inspectFailure)))
            )
              return yield* new ThreadWorktreeCleanupError({ reason: "task_busy" });
            const binding = yield* projections
              .getDelegatedWorktreeBinding(input.parentThreadId, childId)
              .pipe(Effect.mapError(inspectFailure));
            if (
              binding === null ||
              child.worktreePath === null ||
              child.branch !== binding.branch ||
              path.relative(
                yield* reclamation.canonical(binding.path),
                yield* reclamation.canonical(child.worktreePath),
              ) !== ""
            )
              return yield* new ThreadWorktreeCleanupError({ reason: "workspace_not_owned" });
            const allowed = new Set([childId]);
            const expected = yield* reclamation
              .candidate(child, allowed)
              .pipe(Effect.mapError(inspectFailure));
            return { child, childId, allowed, expected } as const;
          }),
        );
      }),
    );
    const outcome =
      prepared.expected === null
        ? ({
            path: prepared.child.worktreePath!,
            status: "skipped",
            reason: "workspace_in_use_or_changed",
            branches: [],
          } as const)
        : yield* reclamation.reclaim({
            thread: prepared.child,
            expected: prepared.expected,
            allowed: prepared.allowed,
            deleteBranch: input.deleteBranch !== false,
            forget: false,
            live: orchestrator
              .delegatedWorkspaceBusy(prepared.childId)
              .pipe(Effect.orElseSucceed(() => true)),
            refresh,
          });
    yield* reclamation.refresh(refresh);
    return outcome;
  });

  return ThreadWorktreeCleanup.of({ preview, deleteThread, cleanTask });
});

export const layerWithOptions = (options: ThreadWorktreeCleanupOptions = {}) =>
  Layer.effect(ThreadWorktreeCleanup, makeWithOptions(options)).pipe(
    Layer.provide(ThreadCommandExecutor.layer),
  );

export const layer = layerWithOptions();
