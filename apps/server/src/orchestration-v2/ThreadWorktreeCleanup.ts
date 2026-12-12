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

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* Projection.ProjectionStoreV2;
  const outbox = yield* Outbox.EffectOutboxV2;
  const locks = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const path = yield* Path.Path;
  const reclamation = yield* Reclamation.make;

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

  const teardownFinished = Effect.fn("ThreadWorktreeCleanup.teardownFinished")(
    function* (commandId: CommandId) {
      const effects = yield* outbox.listByCommandId(commandId);
      const teardown = effects.filter(
        ({ request }) =>
          request.type === "provider-session.detach" || request.type === "terminal.cleanup",
      );
      if (!teardown.some(({ request }) => request.type === "terminal.cleanup")) return false;
      return yield* Effect.forEach(
        teardown,
        ({ id }) =>
          outbox
            .awaitSettled(id)
            .pipe(
              Effect.andThen(outbox.get(id)),
              Effect.map(Option.exists((effect) => effect.status === "succeeded")),
            ),
        { concurrency: 8 },
      ).pipe(Effect.map((settled) => settled.every(Boolean)));
    },
    (effect) =>
      effect.pipe(
        Effect.timeoutOption("8 seconds"),
        Effect.map(Option.getOrElse(() => false)),
        Effect.orElseSucceed(() => false),
      ),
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
    const teardown = (threadId: ThreadId) =>
      teardownFinished(
        threadId === input.threadId
          ? input.commandId
          : CommandId.make(`${input.commandId}:cascade:${threadId}`),
      );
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
        const settled = yield* Effect.forEach(owners, (thread) => teardown(thread.id), {
          concurrency: 8,
        });
        if (!settled.every(Boolean))
          return {
            path: expected.path,
            status: "retained",
            reason: "teardown_pending",
            branches: [],
          } as const;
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

export const layer = Layer.effect(ThreadWorktreeCleanup, make).pipe(
  Layer.provide(ThreadCommandExecutor.layer),
);
