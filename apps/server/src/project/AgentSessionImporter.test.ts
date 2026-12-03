// @effect-diagnostics nodeBuiltinImport:off -- tests create Antigravity SQLite fixtures and verify cloned databases directly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type AgentSessionSource,
  type ServerSettingsError,
  EventId,
  Project,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  MessageId,
  RunId,
  ThreadId,
  type ApplicationStoredEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as AcpRegistryRuntimeCoordinator from "@t3tools/provider-acp-registry/server/AcpRegistryRuntimeCoordinator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
} from "../orchestration-v2/testkit/fixtures/shared.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionImporter from "./AgentSessionImporter.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import { resolveAntigravityAcpProfileDirectory } from "./AntigravitySessionStore.ts";
import * as ProjectService from "./ProjectService.ts";

const projectId = ProjectId.make("agent-session-import-project");
const timestamp = "2026-09-01T10:00:00.000Z";
const now = DateTime.makeUnsafe(timestamp);
const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
);

function candidate(
  modelSelection: typeof CODEX_MODEL_SELECTION,
  providerSessionId: string,
  provider: AgentSessionSource = "codex",
) {
  const providerInstanceId = modelSelection.instanceId;
  return {
    _tag: "Importable" as const,
    source: {
      provider,
      providerInstanceId,
      providerSessionId,
      filePath: `/tmp/${providerInstanceId}/${providerSessionId}.jsonl`,
      size: 100,
      mtimeMs: 2,
      device: 3,
      inode: 4,
      birthtimeMs: 1,
    },
    thread: {
      source: provider,
      providerInstanceId,
      providerSessionId,
      title: "Imported thread",
      model: modelSelection.model,
      createdAt: timestamp,
      updatedAt: timestamp,
      omittedMessageCount: 0,
      messages: [
        { role: "user" as const, text: "Fix it", createdAt: timestamp },
        { role: "assistant" as const, text: "Fixed", createdAt: timestamp },
      ],
    },
    worktree: null as { path: string; branch: string | null } | null,
  } satisfies AgentSessionScanner.AgentSessionRecentThread;
}

const PI_MODEL_SELECTION = { instanceId: ProviderInstanceId.make("pi"), model: "default" };

// Pi threads are owned by their session file path, not the session UUID.
const nativeId = ({ source }: ReturnType<typeof candidate>) =>
  source.provider === "pi" ? source.filePath : source.providerSessionId;

function importId(source: ReturnType<typeof candidate>) {
  return ThreadId.make(
    `import:${source.source.providerInstanceId}:${source.source.providerSessionId}`,
  );
}

const seedOwner = Effect.fn(function* (
  source: ReturnType<typeof candidate>,
  lifecycle: "active" | "archived" | "deleted" = "active",
) {
  const sink = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { providerInstanceId, providerSessionId, provider } = source.source;
  const nativeThreadId = nativeId(source);
  const threadId = ThreadId.make(`owner:${providerInstanceId}:${providerSessionId}`);
  const driver = ProviderDriverKind.make(provider);
  const providerThread: OrchestrationV2ProviderThread = {
    id: ids.derive.providerThread({ driver, nativeThreadId }),
    driver,
    providerInstanceId,
    providerSessionId: null,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver, nativeId: nativeThreadId, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 1,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Native thread",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: source.thread.model },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: providerThread.id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: lifecycle === "archived" ? now : null,
    deletedAt: lifecycle === "deleted" ? now : null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make(`${threadId}:created`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: thread,
      },
      {
        id: EventId.make(`${threadId}:provider`),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: providerThread,
      },
    ],
  });
  return threadId;
});

const makeImporter = Effect.fn(function* (
  candidates: ReadonlyArray<AgentSessionScanner.AgentSessionRecentThread>,
  beforeTransaction: Effect.Effect<void> = Effect.void,
  getAdapter?: ProviderAdapterRegistry.ProviderAdapterRegistryV2Shape["get"],
  threadCommands?: ThreadCommandExecutor.ThreadCommandExecutor["Service"],
  settings: Layer.Layer<
    ServerSettings.ServerSettingsService,
    ServerSettingsError
  > = ServerSettings.layerTest(),
  realScan?: {
    readonly workspaceRoot: string;
    readonly scanner: AgentSessionScanner.AgentSessionScanner["Service"];
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const events = yield* EventStore.EventStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const published: Array<ApplicationStoredEvent> = [];
  const withTransaction: typeof sql.withTransaction = (effect) =>
    beforeTransaction.pipe(Effect.andThen(sql.withTransaction(effect)));
  const importSql = new Proxy(sql, {
    get: (target, key, receiver) =>
      key === "withTransaction" ? withTransaction : Reflect.get(target, key, receiver),
  });
  const sinkLayer = Layer.fresh(EventSink.layer).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(SqlClient.SqlClient, importSql),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, projections),
        Layer.succeed(EventStore.EventStoreV2, {
          ...events,
          publishCommitted: (batch) =>
            events.publishCommitted(batch).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  published.push(...batch);
                }),
              ),
            ),
        }),
      ),
    ),
  );
  const context = yield* Layer.build(
    AgentSessionImporter.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          sinkLayer,
          settings,
          Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
          Layer.succeed(
            ProjectionMaintenance.ProjectionMaintenanceV2,
            yield* ProjectionMaintenance.ProjectionMaintenanceV2,
          ),
          Layer.succeed(
            ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          ),
          realScan === undefined
            ? Layer.mock(AgentSessionScanner.AgentSessionScanner)({
                recentThreads: () => Stream.fromIterable(candidates),
              })
            : Layer.succeed(AgentSessionScanner.AgentSessionScanner, realScan.scanner),
          Layer.mock(ProjectService.ProjectService)({
            getById: () =>
              Effect.succeedSome({
                id: projectId,
                title: "Project",
                workspaceRoot: realScan?.workspaceRoot ?? "/workspace/project",
                defaultModelSelection: null,
                scripts: [],
                createdAt: timestamp,
                updatedAt: timestamp,
                deletedAt: null,
              }),
          }),
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadRecords: (threadId, fields) =>
              projections
                .getThreadRecords(threadId, fields)
                .pipe(
                  Effect.mapError(
                    (cause) => new Orchestrator.OrchestratorProjectionError({ threadId, cause }),
                  ),
                ),
          }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)(
            getAdapter === undefined ? {} : { get: getAdapter },
          ),
          Layer.succeed(
            ThreadCommandExecutor.ThreadCommandExecutor,
            threadCommands ?? (yield* ThreadCommandExecutor.make),
          ),
        ),
      ),
    ),
  );
  const importer = Context.get(context, AgentSessionImporter.AgentSessionImporter);
  return {
    run: importer.importRecentAgentThreads({ projectId }),
    importNativeHistory: importer.importNativeHistory,
    published,
  };
});

it.effect(
  "ignores owned sessions, including archived and deleted threads, but imports other instances and unowned sessions",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const events = yield* EventStore.EventStoreV2;
      const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
      const active = candidate(CODEX_MODEL_SELECTION, "active");
      const archived = candidate(
        CLAUDE_MODEL_SELECTION,
        "020e7f00-dce6-406b-8ec6-ed90498945d6",
        "claudeAgent",
      );
      const deleted = candidate(CODEX_MODEL_SELECTION, "deleted");
      const ownedPi = candidate(PI_MODEL_SELECTION, "owned-pi", "pi");
      const owners = [
        yield* seedOwner(active),
        yield* seedOwner(archived, "archived"),
        yield* seedOwner(deleted, "deleted"),
        yield* seedOwner(ownedPi),
      ];
      const before = yield* Effect.forEach(owners, (id) =>
        projections.getThreadRecords(id, ["providerThreads"]),
      );
      const otherInstance = candidate(
        { ...CLAUDE_MODEL_SELECTION, instanceId: ProviderInstanceId.make("claude-other") },
        archived.source.providerSessionId,
        "claudeAgent",
      );
      const unowned = candidate(CODEX_MODEL_SELECTION, "unowned");
      unowned.thread.omittedMessageCount = 1;
      unowned.worktree = { path: "/workspace/project/.claude/worktrees/feat", branch: "feat" };
      const unownedPi = candidate(PI_MODEL_SELECTION, "unowned-pi", "pi");
      const importer = yield* makeImporter([
        active,
        archived,
        deleted,
        ownedPi,
        otherInstance,
        unowned,
        unownedPi,
      ]);

      expect(yield* importer.run).toEqual({ importedCount: 3, skippedCount: 0 });
      for (const source of [active, archived, deleted, ownedPi]) {
        const threadId = importId(source);
        expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
        expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
        expect(yield* runtimes.getByThreadId({ threadId })).toEqual(Option.none());
      }
      expect(
        yield* Effect.forEach(owners, (id) =>
          projections.getThreadRecords(id, ["providerThreads"]),
        ),
      ).toEqual(before);
      expect(
        new Set(
          importer.published.flatMap((stored) =>
            "event" in stored ? [stored.event.threadId] : [],
          ),
        ),
      ).toEqual(new Set([importId(otherInstance), importId(unowned), importId(unownedPi)]));
      for (const source of [otherInstance, unowned, unownedPi]) {
        const threadId = importId(source);
        const records = yield* projections.getThreadRecords(threadId, [
          "messages",
          "turnItems",
          "providerThreads",
        ]);
        expect(records.messages.map((message) => message.text)).toEqual(["Fix it", "Fixed"]);
        const notices = records.turnItems.filter((item) => item.type === "system_notice");
        if (source === unowned) {
          expect(records.turnItems[0]).toBe(notices[0]);
          expect(notices).toMatchObject([
            {
              ordinal: 1,
              runId: null,
              message: expect.stringContaining("1 earlier message was not imported"),
            },
          ]);
        } else {
          expect(notices).toEqual([]);
        }
        expect(records.thread.historyOrigin).toBe("v1_import");
        expect(records.thread.worktreePath).toBe(source.worktree?.path ?? null);
        expect(records.thread.branch).toBe(source.worktree?.branch ?? null);
        expect(records.thread.activeProviderThreadId).toBe(records.providerThreads[0]?.id);
        expect(records.providerThreads[0]?.nativeThreadRef?.nativeId).toBe(nativeId(source));
        expect(Option.getOrThrow(yield* runtimes.getByThreadId({ threadId }))).toMatchObject({
          providerInstanceId: source.source.providerInstanceId,
          resumeCursor:
            source.source.provider === "claudeAgent"
              ? { threadId, resume: source.source.providerSessionId }
              : { threadId: nativeId(source) },
          runtimePayload: {
            cwd: source.worktree?.path ?? "/workspace/project",
            importedTranscripts: [source.source],
          },
        });
      }
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("tolerates a missing transcript owner but propagates failed ownership reads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const source = candidate(CODEX_MODEL_SELECTION, "ownership-read");
    const threadId = importId(source);
    yield* runtimes.upsert({
      threadId: ThreadId.make("missing-owner"),
      providerName: "codex",
      providerInstanceId: source.source.providerInstanceId,
      adapterKey: "codex",
      runtimeMode: "full-access",
      status: "stopped",
      lastSeenAt: timestamp,
      resumeCursor: null,
      runtimePayload: { importedTranscripts: [source.source] },
    });
    yield* runtimes.recordImportedTranscript({
      threadId: ThreadId.make("missing-owner"),
      source: source.source,
    });
    const importer = yield* makeImporter([source]);
    expect(yield* importer.run).toEqual({ importedCount: 1, skippedCount: 0 });

    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = '{}' WHERE thread_id = ${threadId}`;
    expect(yield* Effect.flip(importer.run)).toMatchObject({
      _tag: "AgentSessionScanError",
      operation: "read-projects",
      cause: {
        _tag: "OrchestratorProjectionError",
        threadId,
        cause: { _tag: "ProjectionStoreReadError" },
      },
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("rechecks ownership after the import reaches the commit transaction", () =>
  Effect.gen(function* () {
    const enteringTransaction = yield* Deferred.make<void>();
    const continueTransaction = yield* Deferred.make<void>();
    const source = candidate(CODEX_MODEL_SELECTION, "claimed-during-import");
    const importer = yield* makeImporter(
      [source],
      Deferred.succeed(enteringTransaction, undefined).pipe(
        Effect.andThen(Deferred.await(continueTransaction)),
      ),
    );
    const pending = yield* Effect.forkScoped(importer.run);
    yield* Deferred.await(enteringTransaction);
    // Commit ownership after all pre-transaction reads, before the import acquires SQLite.
    const ownerId = yield* seedOwner(source);
    yield* Deferred.succeed(continueTransaction, undefined);
    expect(yield* Fiber.join(pending)).toEqual({ importedCount: 0, skippedCount: 0 });
    expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const events = yield* EventStore.EventStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    expect(yield* Effect.option(projections.getThread(importId(source)))).toEqual(Option.none());
    expect(yield* events.read({ threadId: importId(source) }).pipe(Stream.runCollect)).toEqual([]);
    expect(yield* runtimes.list()).toEqual([]);
    expect(importer.published).toEqual([]);
    expect(
      (yield* projections.getThreadRecords(ownerId, ["providerThreads"])).providerThreads[0]
        ?.appThreadId,
    ).toBe(ownerId);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "retries failed commits and runtime persistence without replaying committed history",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore.EventStoreV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
      const source = candidate(CODEX_MODEL_SELECTION, "retry");
      const threadId = importId(source);
      const importer = yield* makeImporter([source]);
      yield* sql`CREATE TEMP TRIGGER fail_import BEFORE INSERT ON orchestration_events WHEN NEW.event_type = 'message.updated' BEGIN SELECT RAISE(ABORT, 'test publication failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual([]);
      expect(yield* Effect.option(projections.getThread(threadId))).toEqual(Option.none());
      expect(yield* runtimes.list()).toEqual([]);
      expect(importer.published).toEqual([]);
      yield* sql`DROP TRIGGER fail_import`;

      yield* sql`CREATE TEMP TRIGGER fail_runtime BEFORE INSERT ON provider_session_runtime BEGIN SELECT RAISE(ABORT, 'test runtime failure'); END`;
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
      const committed = yield* events.read({ threadId }).pipe(Stream.runCollect);
      expect(committed).toHaveLength(6);
      expect(importer.published).toHaveLength(6);
      expect(yield* runtimes.list()).toEqual([]);
      yield* sql`DROP TRIGGER fail_runtime`;

      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 0 });
      expect(yield* events.read({ threadId }).pipe(Stream.runCollect)).toEqual(committed);
      expect(importer.published).toHaveLength(6);
      expect(
        (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
          (message) => message.text,
        ),
      ).toEqual(["Fix it", "Fixed"]);
      expect(Option.getOrThrow(yield* runtimes.getByThreadId({ threadId }))).toMatchObject({
        providerInstanceId: source.source.providerInstanceId,
        resumeCursor: { threadId: source.source.providerSessionId },
        runtimePayload: { importedTranscripts: [source.source] },
      });
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("counts only new threads when re-importing cached and recovered transcripts", () =>
  Effect.gen(function* () {
    const events = yield* EventStore.EventStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const cached = candidate(
      CLAUDE_MODEL_SELECTION,
      "020e7f00-dce6-406b-8ec6-ed90498945d6",
      "claudeAgent",
    );
    const recovered = candidate(CODEX_MODEL_SELECTION, "recovered");
    const initial = yield* makeImporter([cached, recovered]);
    expect(yield* initial.run).toEqual({ importedCount: 2, skippedCount: 0 });
    const before = yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect);
    // The file changed on disk but still holds the imported messages.
    recovered.source.size += 100;
    recovered.source.mtimeMs += 1;
    const duplicate = { ...recovered.source, filePath: "/tmp/duplicate.jsonl" };
    const fresh = candidate(CODEX_MODEL_SELECTION, "fresh");
    const repeated = yield* makeImporter([
      { _tag: "AlreadyImported", source: cached.source },
      recovered,
      { _tag: "Duplicate", source: duplicate },
      fresh,
      { _tag: "Skipped" },
    ]);

    expect(yield* repeated.run).toEqual({ importedCount: 1, skippedCount: 1 });
    expect(yield* events.read({ threadId: importId(recovered) }).pipe(Stream.runCollect)).toEqual(
      before,
    );
    expect(
      new Set(
        repeated.published.flatMap((stored) => ("event" in stored ? [stored.event.threadId] : [])),
      ),
    ).toEqual(new Set([importId(fresh)]));
    expect(
      Option.getOrThrow(yield* runtimes.getByThreadId({ threadId: importId(recovered) })),
    ).toMatchObject({
      runtimePayload: { importedTranscripts: [recovered.source, duplicate] },
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("certifies new native history only with its messages after a partial import retry", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const original = candidate(CODEX_MODEL_SELECTION, "partial-retry");
    const threadId = importId(original);
    const importer = yield* makeImporter([original]);
    yield* sql`CREATE TEMP TRIGGER fail_runtime BEFORE INSERT ON provider_session_runtime BEGIN SELECT RAISE(ABORT, 'test runtime failure'); END`;
    expect(yield* importer.run).toEqual({ importedCount: 0, skippedCount: 1 });
    yield* sql`DROP TRIGGER fail_runtime`;
    expect(yield* runtimes.list()).toEqual([]);
    const continued = candidate(CODEX_MODEL_SELECTION, original.source.providerSessionId);
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue outside T3", createdAt: timestamp },
      { role: "assistant", text: "Native continuation", createdAt: timestamp },
    );
    expect(yield* (yield* makeImporter([continued])).run).toEqual({
      importedCount: 0,
      skippedCount: 0,
    });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed", "Continue outside T3", "Native continuation"]);
    expect(Option.getOrThrow(yield* runtimes.getByThreadId({ threadId }))).toMatchObject({
      runtimePayload: { importedTranscripts: [continued.source] },
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("does not record a changed transcript as imported without its new messages", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "6f1c2a7e-3b4d-4e5f-9a8b-1c2d3e4f5a6b",
      "claudeAgent",
    );
    const threadId = importId(first);
    expect(yield* (yield* makeImporter([first])).run).toEqual({
      importedCount: 1,
      skippedCount: 0,
    });

    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue", createdAt: timestamp },
      { role: "assistant", text: "Continued", createdAt: timestamp },
    );
    yield* (yield* makeImporter([continued])).run;

    const recorded = AgentSessionScanner.decodeImportedTranscriptPayload(
      Option.getOrThrow(yield* runtimes.getByThreadId({ threadId })).runtimePayload,
    ).pipe(Option.getOrThrow).importedTranscripts;
    const texts = (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
      (message) => message.text,
    );
    expect({
      recordsChangedTranscript: recorded?.some((source) => source.size === 200) ?? false,
      showsNewMessages: texts.includes("Continued"),
    }).not.toEqual({ recordsChangedTranscript: true, showsNewMessages: false });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings a continued transcript into an import thread with no runs", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      "claudeAgent",
    );
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    expect((yield* projections.getThreadRecords(threadId, ["runs"])).runs).toEqual([]);

    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 0 });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed", "Continue in the terminal", "Continued in the terminal"]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import brings back a deleted import thread with its continued transcript", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(
      CLAUDE_MODEL_SELECTION,
      "8b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
      "claudeAgent",
    );
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    });
    const continued = candidate(
      CLAUDE_MODEL_SELECTION,
      first.source.providerSessionId,
      "claudeAgent",
    );
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue in the terminal", createdAt: timestamp },
      { role: "assistant", text: "Continued in the terminal", createdAt: timestamp },
    );

    yield* (yield* makeImporter([continued])).run;
    const reimported = yield* projections.getThreadRecords(threadId, ["messages"]);
    expect({
      deletedAt: reimported.thread.deletedAt,
      messages: reimported.messages.map((message) => message.text),
    }).toEqual({
      deletedAt: null,
      messages: ["Fix it", "Fixed", "Continue in the terminal", "Continued in the terminal"],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("a purge already under way leaves a re-imported deleted thread its history", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
    const sink = yield* EventSink.EventSinkV2;
    const session = candidate(CODEX_MODEL_SELECTION, "restored-during-purge");
    const threadId = importId(session);
    yield* (yield* makeImporter([session])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:run`),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RunId.make(`${threadId}:run`),
            threadId,
            ordinal: 1,
            providerInstanceId: thread.providerInstanceId,
            modelSelection: thread.modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`${threadId}:prompt`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    });

    // The sweep has selected the thread and removed its first batch when the import runs.
    const importer = yield* makeImporter([session]);
    let results: ReadonlyArray<{ readonly importedCount: number }> = [];
    yield* maintenance.pruneEventStore(
      Effect.suspend(() =>
        results.length > 0
          ? Effect.void
          : importer.run.pipe(
              Effect.map((result) => {
                results = [result];
              }),
              Effect.orDie,
            ),
      ),
    );

    const restored = yield* projections.getThreadRecords(threadId, ["messages", "runs"]);
    expect({
      results,
      deletedAt: restored.thread.deletedAt,
      title: restored.thread.title,
      messages: restored.messages.map((message) => message.text),
      runs: restored.runs,
    }).toEqual({
      results: [{ importedCount: 1, skippedCount: 0 }],
      deletedAt: null,
      title: thread.title,
      messages: ["Fix it", "Fixed"],
      runs: [],
    });
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import waits for a deleted thread's queued teardown before bringing it back", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const session = candidate(CODEX_MODEL_SELECTION, "teardown-pending");
    const threadId = importId(session);
    yield* (yield* makeImporter([session])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:deleted`),
          type: "thread.deleted",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: now,
          payload: { ...thread, deletedAt: now, updatedAt: now },
        },
      ],
    });
    yield* sql`
      INSERT INTO orchestration_v2_effect_outbox (
        effect_id, command_id, thread_id, effect_type, payload_json, status,
        available_at, created_at, updated_at
      ) VALUES (
        'effect:teardown-pending', 'command:teardown-pending', ${threadId}, 'terminal.cleanup',
        '{"type":"terminal.cleanup"}', 'pending', ${timestamp}, ${timestamp}, ${timestamp}
      )
    `;

    expect(yield* (yield* makeImporter([session])).run).toEqual({
      importedCount: 0,
      skippedCount: 1,
    });
    expect((yield* projections.getThreadRecords(threadId, [])).thread.deletedAt).toEqual(now);

    yield* sql`UPDATE orchestration_v2_effect_outbox SET status = 'succeeded'`;
    expect(yield* (yield* makeImporter([session])).run).toEqual({
      importedCount: 1,
      skippedCount: 0,
    });
    expect((yield* projections.getThreadRecords(threadId, [])).thread.deletedAt).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("re-import leaves an import thread that has runs at its stored messages", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sink = yield* EventSink.EventSinkV2;
    const first = candidate(CODEX_MODEL_SELECTION, "continued-in-t3");
    const threadId = importId(first);
    yield* (yield* makeImporter([first])).run;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    yield* sink.write({
      events: [
        {
          id: EventId.make(`${threadId}:run`),
          type: "run.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: RunId.make(`${threadId}:run`),
            threadId,
            ordinal: 1,
            providerInstanceId: thread.providerInstanceId,
            modelSelection: thread.modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`${threadId}:prompt`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "queued",
            requestedAt: now,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    const continued = candidate(CODEX_MODEL_SELECTION, first.source.providerSessionId);
    continued.source.size = 200;
    continued.source.mtimeMs = 3;
    continued.thread.messages.push(
      { role: "user", text: "Continue outside T3", createdAt: timestamp },
      { role: "assistant", text: "Native continuation", createdAt: timestamp },
    );

    expect(yield* (yield* makeImporter([continued])).run).toMatchObject({ skippedCount: 1 });
    expect(
      (yield* projections.getThreadRecords(threadId, ["messages"])).messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Fix it", "Fixed"]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect(
  "copies native session history into the imported thread once, retrying a failed read",
  () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const source = candidate(CODEX_MODEL_SELECTION, "native-history");
      const threadId = yield* seedOwner(source);
      const resolved: Array<ProviderInstanceId> = [];
      const opened: Array<ProviderAdapter.ProviderAdapterV2OpenSessionInput> = [];
      let closed = false;
      let failRead = true;
      const replayed = (role: "user" | "assistant", text: string) => ({
        createdBy: role === "user" ? ("user" as const) : ("agent" as const),
        creationSource: "provider" as const,
        id: MessageId.make(`replayed:${text}`),
        threadId,
        runId: null,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdAt: now,
        updatedAt: now,
      });
      const adapter = {
        openSession: (input: ProviderAdapter.ProviderAdapterV2OpenSessionInput) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              opened.push(input);
              return {
                readThreadSnapshot: ({ providerThread }) =>
                  failRead
                    ? Effect.fail(
                        new ProviderAdapter.ProviderAdapterReadThreadSnapshotError({
                          driver: providerThread.driver,
                          providerThreadId: providerThread.id,
                        }),
                      )
                    : Effect.succeed({
                        providerThread,
                        providerTurns: [],
                        runtimeRequests: [],
                        reasoningMessageIds: [MessageId.make("replayed:Check the build log")],
                        messages: [
                          replayed("user", "Fix the build"),
                          replayed("assistant", "Check the build log"),
                          replayed("assistant", "Fixed it"),
                          replayed("assistant", " "),
                        ],
                      }),
              } as Pick<ProviderAdapter.ProviderAdapterV2SessionRuntime, "readThreadSnapshot">;
            }),
            () =>
              Effect.sync(() => {
                closed = true;
              }),
          ),
      } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
      const importer = yield* makeImporter([], Effect.void, (instanceId) =>
        Effect.sync(() => {
          resolved.push(instanceId);
          return adapter;
        }),
      );

      const importHistory = importer.importNativeHistory({
        threadId,
        workspaceRoot: "/workspace/project",
      });

      expect((yield* Effect.flip(importHistory))._tag).toBe(
        "ProviderAdapterReadThreadSnapshotError",
      );
      expect(closed).toBe(true);
      expect(
        (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
      ).toBeUndefined();

      failRead = false;
      expect(yield* importHistory).toBe(3);
      expect(resolved).toEqual([
        CODEX_MODEL_SELECTION.instanceId,
        CODEX_MODEL_SELECTION.instanceId,
      ]);
      expect(opened[1]).toMatchObject({
        threadId,
        initialNativeThreadId: source.source.providerSessionId,
        runtimePolicy: { cwd: "/workspace/project" },
      });
      // Forks keep run-less history only for this origin.
      expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
        "v1_import",
      );
      expect(yield* importHistory).toBe(0);
      expect(opened).toHaveLength(2);
      const page = yield* projections.getTimelinePage(threadId, { view: "activity", limit: 10 });
      expect(
        page.items.map(({ item }) => [
          item.type,
          item.runId,
          "text" in item ? item.text : undefined,
        ]),
      ).toEqual([
        ["user_message", null, "Fix the build"],
        ["reasoning", null, "Check the build log"],
        ["assistant_message", null, "Fixed it"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("releases the ACP import lock when a native session never answers", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const coordinator = yield* AcpRegistryRuntimeCoordinator.AcpRegistryRuntimeCoordinator;
    const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, "native-history-hang"));
    const opened = yield* Deferred.make<void>();
    let closed = false;
    // An agent that only resumes sessions and never answers its first session/resume.
    const adapter = {
      openSession: () =>
        Effect.suspend(() => {
          if (!closed) {
            return Effect.addFinalizer(() =>
              Effect.sync(() => {
                closed = true;
              }),
            ).pipe(
              Effect.andThen(Deferred.succeed(opened, undefined)),
              Effect.andThen(Effect.never),
            );
          }
          return Effect.succeed({
            readThreadSnapshot: ({ providerThread }) =>
              Effect.succeed({
                providerThread,
                providerTurns: [],
                runtimeRequests: [],
                messages: [
                  {
                    createdBy: "user",
                    creationSource: "provider",
                    id: MessageId.make("replayed:hang"),
                    threadId,
                    runId: null,
                    nodeId: null,
                    role: "user",
                    text: "Fix the build",
                    attachments: [],
                    streaming: false,
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
              }),
          } as Pick<ProviderAdapter.ProviderAdapterV2SessionRuntime, "readThreadSnapshot">);
        }),
    } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
    const importer = yield* makeImporter([], Effect.void, () => Effect.succeed(adapter));
    const importHistory = coordinator.withSessionMutation(
      importer.importNativeHistory({ threadId, workspaceRoot: "/workspace/project" }),
    );

    const importing = yield* importHistory.pipe(Effect.flip, Effect.forkChild);
    yield* Deferred.await(opened);
    // Any other ACP import or delete waits for the same lock.
    const next = yield* coordinator
      .withSessionMutation(Effect.succeed("next"))
      .pipe(Effect.forkChild);
    yield* TestClock.adjust("2 minutes");

    expect((yield* Fiber.join(importing))._tag).toBe("TimeoutError");
    expect(closed).toBe(true);
    expect(yield* Fiber.join(next)).toBe("next");
    expect(
      (yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin,
    ).toBeUndefined();
    expect(yield* importHistory).toBe(1);
    expect((yield* projections.getThreadRecords(threadId, [])).thread.historyOrigin).toBe(
      "v1_import",
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.merge(persistence, AcpRegistryRuntimeCoordinator.layer)),
  ),
);

/**
 * Runs a thread command that read the thread before the history load ended and
 * writes once the importer is about to commit, as an unserialized write would.
 */
const importDuringCommand = Effect.fn(function* (
  name: string,
  command: (thread: OrchestrationV2AppThread) => ReadonlyArray<OrchestrationV2DomainEvent>,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sink = yield* EventSink.EventSinkV2;
  const threadId = yield* seedOwner(candidate(CODEX_MODEL_SELECTION, name));
  const lock = yield* ThreadCommandExecutor.make;
  const loaded = yield* Deferred.make<void>();
  const importerCommitting = yield* Deferred.make<void>();
  const commandWritten = yield* Deferred.make<void>();
  const committing = Deferred.succeed(importerCommitting, undefined);
  const adapter = {
    openSession: () =>
      Effect.succeed({
        readThreadSnapshot: ({ providerThread }) =>
          Deferred.await(loaded).pipe(
            Effect.as({
              providerThread,
              providerTurns: [],
              runtimeRequests: [],
              messages: [
                {
                  createdBy: "user" as const,
                  creationSource: "provider" as const,
                  id: MessageId.make(`replayed:${name}`),
                  threadId,
                  runId: null,
                  nodeId: null,
                  role: "user" as const,
                  text: "Fix the build",
                  attachments: [],
                  streaming: false,
                  createdAt: now,
                  updatedAt: now,
                },
              ],
            }),
          ),
      } as Pick<ProviderAdapter.ProviderAdapterV2SessionRuntime, "readThreadSnapshot">),
  } as unknown as ProviderAdapter.ProviderAdapterV2["Service"];
  const importer = yield* makeImporter(
    [],
    committing.pipe(Effect.andThen(Deferred.await(commandWritten))),
    () => Effect.succeed(adapter),
    {
      ...lock,
      withLock: (key, effect) => committing.pipe(Effect.andThen(lock.withLock(key, effect))),
    },
  );
  const commanding = yield* Effect.forkScoped(
    lock.withLock(
      threadId,
      Effect.gen(function* () {
        const { thread } = yield* projections.getThreadRecords(threadId, []);
        yield* Deferred.succeed(loaded, undefined);
        yield* Deferred.await(importerCommitting);
        yield* sink.write({ events: command(thread) });
        yield* Deferred.succeed(commandWritten, undefined);
      }),
    ),
  );
  const imported = yield* importer.importNativeHistory({
    threadId,
    workspaceRoot: "/workspace/project",
  });
  yield* Fiber.join(commanding);
  const records = yield* projections.getThreadRecords(threadId, ["runs"]);
  const page = yield* projections.getTimelinePage(threadId, { view: "messages", limit: 10 });
  return { imported, thread: records.thread, runs: records.runs, items: page.items };
});

it.effect("keeps a thread edit made while the native history loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("renamed-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:renamed`),
        type: "thread.metadata-updated",
        threadId: thread.id,
        occurredAt: now,
        payload: { ...thread, title: "Renamed" },
      },
    ]);
    expect(result.imported).toBe(1);
    expect(result.thread.title).toBe("Renamed");
    expect(result.thread.historyOrigin).toBe("v1_import");
    expect(result.items).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("skips the native history when a run starts while it loads", () =>
  Effect.gen(function* () {
    const result = yield* importDuringCommand("run-during-load", (thread) => [
      {
        id: EventId.make(`${thread.id}:run`),
        type: "run.updated",
        threadId: thread.id,
        occurredAt: now,
        payload: {
          id: RunId.make(`${thread.id}:run`),
          threadId: thread.id,
          ordinal: 1,
          providerInstanceId: thread.providerInstanceId,
          modelSelection: thread.modelSelection,
          providerThreadId: null,
          userMessageId: MessageId.make(`${thread.id}:prompt`),
          rootNodeId: null,
          activeAttemptId: null,
          status: "queued",
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ]);
    expect(result.imported).toBe(0);
    expect(result.runs).toHaveLength(1);
    expect(result.thread.historyOrigin).toBeUndefined();
    expect(result.items).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("imports under a policy ceiling in the project's default, kept under the ceiling", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const source = candidate(CODEX_MODEL_SELECTION, "ceiling");
    const threadId = importId(source);
    const importer = yield* makeImporter(
      [source],
      Effect.void,
      undefined,
      undefined,
      ServerSettings.layerTest(
        { defaultRuntimeMode: "full-access" },
        {
          organization: "Example Corp",
          lockedSettings: [],
          limits: { maxRuntimeMode: "auto-accept-edits" },
        },
      ),
    );
    expect(yield* importer.run).toEqual({ importedCount: 1, skippedCount: 0 });
    expect((yield* projections.getThread(threadId)).runtimeMode).toBe("auto-accept-edits");
    expect(Option.getOrThrow(yield* runtimes.getByThreadId({ threadId })).runtimeMode).toBe(
      "auto-accept-edits",
    );
  }).pipe(Effect.scoped, Effect.provide(persistence)),
);

it.effect("repeated imports reach linked-worktree sessions behind the scan budget", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-import-worktree-budget-" });
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "feature");
    const worktreeGitDir = path.join(repo, ".git", "worktrees", "feature");
    yield* fs.makeDirectory(worktreeGitDir, { recursive: true });
    yield* fs.makeDirectory(worktree);
    yield* fs.writeFileString(path.join(repo, ".git", "config"), "[core]\n");
    yield* fs.writeFileString(path.join(worktreeGitDir, "commondir"), "../..\n");
    yield* fs.writeFileString(path.join(worktreeGitDir, "HEAD"), "ref: refs/heads/feature\n");
    yield* fs.writeFileString(path.join(worktree, ".git"), `gitdir: ${worktreeGitDir}\n`);

    const claudeHome = path.join(root, "claude");
    const codexHome = path.join(root, "codex");
    const sessions = path.join(codexHome, "sessions", "2026", "09", "01");
    yield* fs.makeDirectory(sessions, { recursive: true });
    const nowMs = DateTime.toEpochMillis(now);
    yield* TestClock.setTime(nowMs);
    // One more session than the 100-transcript scan budget, all run in the linked worktree.
    for (let index = 0; index < 101; index++) {
      const file = path.join(sessions, `rollout-${String(index).padStart(3, "0")}.jsonl`);
      const records = [
        { type: "session_meta", payload: { id: `session-${index}`, cwd: worktree } },
        { type: "event_msg", payload: { type: "user_message", message: `Request ${index}` } },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Done" }],
          },
        },
      ];
      yield* fs.writeFileString(
        file,
        records.map((record) => JSON.stringify(record) + "\n").join(""),
      );
      const modifiedAtSeconds = nowMs / 1000 - (index + 1);
      yield* fs.utimes(file, modifiedAtSeconds, modifiedAtSeconds);
    }

    const scannerContext = yield* Layer.build(
      AgentSessionScanner.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ServerConfig.layerTest(claudeHome, { prefix: "t3-import-budget-config-" }),
            ServerSettings.layerTest({
              providerInstances: {
                [ProviderInstanceId.make("claudeAgent")]: {
                  driver: ProviderDriverKind.make("claudeAgent"),
                  config: { homePath: claudeHome },
                },
                [ProviderInstanceId.make("codex")]: {
                  driver: ProviderDriverKind.make("codex"),
                  config: { homePath: codexHome },
                },
                // Keeps the default Pi instance off the developer's real ~/.pi.
                [ProviderInstanceId.make("pi")]: {
                  driver: ProviderDriverKind.make("pi"),
                  enabled: false,
                  config: {},
                },
              },
            }),
            Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
            Layer.succeed(
              ProviderSessionRuntime.ProviderSessionRuntimeRepository,
              yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            ),
          ),
        ),
      ),
    );
    const importer = yield* makeImporter([], Effect.void, undefined, undefined, undefined, {
      workspaceRoot: repo,
      scanner: Context.get(scannerContext, AgentSessionScanner.AgentSessionScanner),
    });

    expect(yield* importer.run).toEqual({ importedCount: 100, skippedCount: 1 });
    expect(yield* importer.run).toEqual({ importedCount: 1, skippedCount: 0 });
    const oldest = yield* ProjectionStore.ProjectionStoreV2.pipe(
      Effect.flatMap((projections) =>
        projections.getThread(ThreadId.make("import:codex:session-100")),
      ),
    );
    expect(oldest.worktreePath).toBe(worktree);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
);

const decodeProject = Schema.decodeUnknownSync(Project);

describe("AgentSessionImporter Antigravity", () => {
  const writeAgyTranscript = (
    rootDir: string,
    conversationId: string,
    fileName: "transcript.jsonl" | "transcript_full.jsonl",
    lines: ReadonlyArray<Record<string, unknown>>,
  ) => {
    const logsDir = NodePath.join(rootDir, "brain", conversationId, ".system_generated", "logs");
    NodeFS.mkdirSync(logsDir, { recursive: true });
    const filePath = NodePath.join(logsDir, fileName);
    NodeFS.writeFileSync(
      filePath,
      lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
      "utf8",
    );
    return filePath;
  };

  const writeAgySummaryDb = (
    rootDir: string,
    rows: ReadonlyArray<{
      readonly id: string;
      readonly title: string;
      readonly lastModifiedTime: string;
      readonly workspaceUris: string;
    }>,
  ) => {
    NodeFS.mkdirSync(rootDir, { recursive: true });
    const db = new NodeSqlite.DatabaseSync(NodePath.join(rootDir, "conversation_summaries.db"));
    try {
      db.exec(`
        CREATE TABLE conversation_summaries (
          conversation_id TEXT PRIMARY KEY,
          title TEXT DEFAULT '',
          preview TEXT DEFAULT '',
          step_count INTEGER DEFAULT 0,
          last_modified_time TEXT DEFAULT '',
          workspace_uris TEXT DEFAULT '',
          parent_conversation_id TEXT DEFAULT '',
          nesting_depth INTEGER DEFAULT 0
        );
      `);
      const insert = db.prepare(
        "INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris) VALUES (?, ?, ?, ?)",
      );
      for (const row of rows) {
        insert.run(row.id, row.title, row.lastModifiedTime, row.workspaceUris);
      }
    } finally {
      db.close();
    }
  };

  const writeAgySessionDb = (rootDir: string, conversationId: string, markerValue: string) => {
    const convDir = NodePath.join(rootDir, "conversations");
    NodeFS.mkdirSync(convDir, { recursive: true });
    const dbPath = NodePath.join(convDir, `${conversationId}.db`);
    const db = new NodeSqlite.DatabaseSync(dbPath);
    try {
      db.exec(
        "CREATE TABLE IF NOT EXISTS agy_marker (value TEXT NOT NULL); DELETE FROM agy_marker;",
      );
      db.prepare("INSERT INTO agy_marker (value) VALUES (?)").run(markerValue);
    } finally {
      db.close();
    }
    return dbPath;
  };

  const readMarkerFromDb = (dbPath: string): string | null => {
    const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM agy_marker LIMIT 1").get() as
        | { readonly value?: unknown }
        | undefined;
      return typeof row?.value === "string" ? row.value : null;
    } finally {
      db.close();
    }
  };

  const buildAntigravityHarness = Effect.fn("buildAntigravityHarness")(function* (input: {
    readonly home: string;
    readonly stateBaseDir: string;
    readonly workspaceRoot: string;
    readonly extraProjects?: ReadonlyArray<{
      readonly id: ProjectId;
      readonly title: string;
      readonly workspaceRoot: string;
    }>;
    readonly extraAntigravityInstances?: ReadonlyArray<{
      readonly instanceId: ProviderInstanceId;
      readonly home: string;
    }>;
  }) {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threadCommands = yield* ThreadCommandExecutor.make;
    const claudeHome = NodePath.join(input.stateBaseDir, "unused-claude");
    NodeFS.mkdirSync(claudeHome, { recursive: true });

    const serverConfigCtx = yield* Layer.build(
      ServerConfig.layerTest(input.workspaceRoot, input.stateBaseDir),
    );
    const serverConfig = Context.get(serverConfigCtx, ServerConfig.ServerConfig);
    const projectMap = new Map<ProjectId, Project>([
      [
        projectId,
        decodeProject({
          id: projectId,
          title: "Antigravity Workspace",
          workspaceRoot: input.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
        }),
      ],
      ...(input.extraProjects ?? []).map(
        (entry) =>
          [
            entry.id,
            decodeProject({
              id: entry.id,
              title: entry.title,
              workspaceRoot: entry.workspaceRoot,
              defaultModelSelection: null,
              scripts: [],
              createdAt: timestamp,
              updatedAt: timestamp,
              deletedAt: null,
            }),
          ] as const,
      ),
    ]);

    const envLayer = Layer.mergeAll(
      Layer.succeed(ServerConfig.ServerConfig, serverConfig),
      ServerSettings.layerTest({
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            config: { homePath: claudeHome },
          },
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
            config: {},
          },
          [ProviderInstanceId.make("pi")]: {
            driver: ProviderDriverKind.make("pi"),
            enabled: false,
            config: {},
          },
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: true,
            config: {},
          },
          ...Object.fromEntries(
            (input.extraAntigravityInstances ?? []).map((entry) => [
              entry.instanceId,
              {
                driver: ProviderDriverKind.make("antigravity"),
                enabled: true,
                environment: [
                  { name: "HOME", value: entry.home, sensitive: false },
                  { name: "USERPROFILE", value: entry.home, sensitive: false },
                ],
                config: {},
              },
            ]),
          ),
        },
      }),
      Layer.succeed(HostProcess.HomeDirectory, input.home),
      Layer.succeed(HostProcess.Environment, { HOME: input.home, USERPROFILE: input.home }),
    );

    const scannerLayer = AgentSessionScanner.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          envLayer,
          Layer.mock(ProjectStore.ProjectStoreV2)({ listShells: () => Effect.succeed([]) }),
          Layer.succeed(
            ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          ),
        ),
      ),
    );

    const importerCtx = yield* Layer.build(
      AgentSessionImporter.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            envLayer,
            scannerLayer,
            Layer.mock(ProjectService.ProjectService)({
              getById: (requestedId) =>
                Effect.succeed(Option.fromNullishOr(projectMap.get(requestedId))),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              getThreadRecords: (threadId, include) =>
                projections
                  .getThreadRecords(threadId, include)
                  .pipe(
                    Effect.mapError(
                      (cause) => new Orchestrator.OrchestratorProjectionError({ threadId, cause }),
                    ),
                  ),
            }),
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              get: () => Effect.die("unexpected ProviderAdapterRegistry.get"),
            }),
            Layer.succeed(ThreadCommandExecutor.ThreadCommandExecutor, threadCommands),
          ),
        ),
      ),
    );

    return {
      importer: Context.get(importerCtx, AgentSessionImporter.AgentSessionImporter),
      stateDir: serverConfig.stateDir,
    };
  });

  it.effect(
    "clones native Antigravity sessions cleanly, falls back when DB is absent, respects re-import & live runs, and lists/imports workspace-less chats",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
        const sink = yield* EventSink.EventSinkV2;

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-importer-" });
        const home = NodePath.join(root, "home");
        const stateBaseDir = NodePath.join(root, "state-base");
        const workspace = NodePath.join(root, "workspace");
        NodeFS.mkdirSync(home, { recursive: true });
        NodeFS.mkdirSync(workspace, { recursive: true });
        const workspaceUri = NodeURL.pathToFileURL(workspace).href;

        const ideRoot = NodePath.join(home, ".gemini", "antigravity");
        const cliRoot = NodePath.join(home, ".gemini", "antigravity-cli");
        const nativeIdeId = "11111111-1111-4111-8111-111111111111";
        const fallbackIdeId = "22222222-2222-4222-8222-222222222222";
        const globalCliId = "33333333-3333-4333-8333-333333333333";

        const nativeTranscriptPath = writeAgyTranscript(
          ideRoot,
          nativeIdeId,
          "transcript_full.jsonl",
          [
            {
              type: "USER_INPUT",
              content: "<USER_REQUEST>\nAudit auth\n</USER_REQUEST>",
              created_at: "2026-12-01T10:00:00.000Z",
            },
            {
              type: "PLANNER_RESPONSE",
              thinking: "Inspect tokens",
              content: "Auth verified.",
              created_at: "2026-12-01T10:01:00.000Z",
            },
          ],
        );
        NodeFS.mkdirSync(NodePath.join(ideRoot, "annotations"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(ideRoot, "annotations", `${nativeIdeId}.pbtxt`),
          "step: 1\n",
          "utf8",
        );
        const nativeDbPath = writeAgySessionDb(ideRoot, nativeIdeId, "source-v1");
        const nativeTimeSec = Date.parse("2026-12-01T10:01:00.000Z") / 1000;
        NodeFS.utimesSync(nativeTranscriptPath, nativeTimeSec, nativeTimeSec);
        NodeFS.utimesSync(nativeDbPath, nativeTimeSec, nativeTimeSec);

        const fallbackTranscriptPath = writeAgyTranscript(
          ideRoot,
          fallbackIdeId,
          "transcript.jsonl",
          [
            {
              type: "USER_INPUT",
              content: "History only prompt",
              created_at: "2026-12-01T09:00:00.000Z",
            },
            {
              type: "PLANNER_RESPONSE",
              content: "History only answer",
              created_at: "2026-12-01T09:01:00.000Z",
            },
          ],
        );
        const fallbackTimeSec = Date.parse("2026-12-01T09:01:00.000Z") / 1000;
        NodeFS.utimesSync(fallbackTranscriptPath, fallbackTimeSec, fallbackTimeSec);

        writeAgySummaryDb(ideRoot, [
          {
            id: nativeIdeId,
            title: "Audit auth",
            lastModifiedTime: "2026-12-01T10:01:00.000Z",
            workspaceUris: JSON.stringify([workspaceUri]),
          },
          {
            id: fallbackIdeId,
            title: "History only",
            lastModifiedTime: "2026-12-01T09:01:00.000Z",
            workspaceUris: JSON.stringify([workspaceUri]),
          },
        ]);

        writeAgyTranscript(cliRoot, globalCliId, "transcript.jsonl", [
          {
            type: "USER_INPUT",
            content: "Explain WAL checkpoints",
            created_at: "2026-12-01T08:00:00.000Z",
          },
          {
            type: "PLANNER_RESPONSE",
            thinking: "Summarize frames",
            content: "WAL copies frames.",
            created_at: "2026-12-01T08:01:00.000Z",
          },
        ]);
        writeAgySummaryDb(cliRoot, [
          {
            id: globalCliId,
            title: "Explain WAL checkpoints",
            lastModifiedTime: "2026-12-01T08:01:00.000Z",
            workspaceUris: "",
          },
        ]);

        const instanceId = ProviderInstanceId.make("antigravity");
        const { importer, stateDir } = yield* buildAntigravityHarness({
          home,
          stateBaseDir,
          workspaceRoot: workspace,
        });

        // 1. Batch import picks up both workspace-bound sessions (Option B + Option A).
        expect(yield* importer.importRecentAgentThreads({ projectId })).toEqual({
          importedCount: 2,
          skippedCount: 0,
        });

        const nativeThreadId = ThreadId.make(`import:${instanceId}:${nativeIdeId}`);
        const fallbackThreadId = ThreadId.make(`import:${instanceId}:${fallbackIdeId}`);
        const nativeRecords = yield* projections.getThreadRecords(nativeThreadId, [
          "messages",
          "turnItems",
          "providerThreads",
        ]);
        expect(nativeRecords.thread.activeProviderThreadId).not.toBeNull();
        expect(nativeRecords.providerThreads[0]?.nativeThreadRef).toEqual({
          driver: "antigravity",
          nativeId: nativeIdeId,
          strength: "strong",
        });
        expect(
          nativeRecords.turnItems
            .toSorted((left, right) => left.ordinal - right.ordinal)
            .map((item) => item.type),
        ).toEqual(["user_message", "reasoning", "assistant_message"]);

        const clonedProfileDir = resolveAntigravityAcpProfileDirectory(stateDir, instanceId);
        const clonedDbPath = NodePath.join(clonedProfileDir, "conversations", `${nativeIdeId}.db`);
        expect(readMarkerFromDb(clonedDbPath)).toBe("source-v1");
        expect(
          NodeFS.existsSync(NodePath.join(clonedProfileDir, "annotations", `${nativeIdeId}.pbtxt`)),
        ).toBe(true);

        const nativeRuntime = Option.getOrThrow(
          yield* runtimes.getByThreadId({ threadId: nativeThreadId }),
        );
        expect(nativeRuntime.resumeCursor).toEqual({ threadId: nativeIdeId });

        // Option A fallback when source .db is missing.
        const fallbackRecords = yield* projections.getThreadRecords(fallbackThreadId, [
          "messages",
          "providerThreads",
        ]);
        expect(fallbackRecords.thread.activeProviderThreadId).toBeNull();
        expect(fallbackRecords.providerThreads).toHaveLength(0);
        const fallbackRuntime = Option.getOrThrow(
          yield* runtimes.getByThreadId({ threadId: fallbackThreadId }),
        );
        expect(fallbackRuntime.resumeCursor).toBeNull();

        // 2. Append messages to transcript when runs.length === 0 -> selective re-import updates thread + refreshes DB.
        NodeFS.writeFileSync(
          nativeTranscriptPath,
          [
            {
              type: "USER_INPUT",
              content: "<USER_REQUEST>\nAudit auth\n</USER_REQUEST>",
              created_at: "2026-12-01T10:00:00.000Z",
            },
            {
              type: "PLANNER_RESPONSE",
              thinking: "Inspect tokens",
              content: "Auth verified.",
              created_at: "2026-12-01T10:01:00.000Z",
            },
            {
              type: "USER_INPUT",
              content: "Any edge cases?",
              created_at: "2026-12-01T10:05:00.000Z",
            },
            {
              type: "PLANNER_RESPONSE",
              thinking: "Check clock skew",
              content: "Allow 30s leeway.",
              created_at: "2026-12-01T10:06:00.000Z",
            },
          ]
            .map((line) => JSON.stringify(line))
            .join("\n") + "\n",
          "utf8",
        );
        writeAgySessionDb(ideRoot, nativeIdeId, "source-v2");

        const updateResult = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: nativeIdeId, surface: "ide" }],
        });
        expect(updateResult.updatedCount).toBe(1);
        expect(readMarkerFromDb(clonedDbPath)).toBe("source-v2");

        const updatedItems = (yield* projections.getThreadRecords(nativeThreadId, [
          "turnItems",
        ])).turnItems.toSorted((left, right) => left.ordinal - right.ordinal);
        expect(updatedItems.map((item) => item.type)).toEqual([
          "user_message",
          "reasoning",
          "assistant_message",
          "user_message",
          "reasoning",
          "assistant_message",
        ]);

        // 3. Seed a local T3 run; mark cloned DB locally so we verify re-import never overwrites a live session's DB.
        const clonedEditDb = new NodeSqlite.DatabaseSync(clonedDbPath);
        try {
          clonedEditDb.prepare("UPDATE agy_marker SET value = ?").run("t3-live-session");
        } finally {
          clonedEditDb.close();
        }
        yield* sink.write({
          events: [
            {
              id: EventId.make(`${nativeThreadId}:live-run`),
              type: "run.updated",
              threadId: nativeThreadId,
              occurredAt: now,
              payload: {
                id: RunId.make(`${nativeThreadId}:live-run`),
                threadId: nativeThreadId,
                ordinal: 1,
                providerInstanceId: instanceId,
                modelSelection: nativeRecords.thread.modelSelection,
                providerThreadId: nativeRecords.thread.activeProviderThreadId,
                userMessageId: MessageId.make(`${nativeThreadId}:live-prompt`),
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            },
          ],
        });

        const unchangedOnLive = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: nativeIdeId, surface: "ide" }],
        });
        expect(unchangedOnLive.alreadyImportedCount).toBe(1);
        expect(readMarkerFromDb(clonedDbPath)).toBe("t3-live-session");

        // Growing the external transcript after a live run must fail cleanly without clobbering cloned DB.
        NodeFS.appendFileSync(
          nativeTranscriptPath,
          JSON.stringify({
            type: "USER_INPUT",
            content: "External continuation",
            created_at: "2026-12-01T10:10:00.000Z",
          }) + "\n",
          "utf8",
        );
        const grownOnLive = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: nativeIdeId, surface: "ide" }],
        });
        expect(grownOnLive.failedCount).toBe(1);
        expect(readMarkerFromDb(clonedDbPath)).toBe("t3-live-session");

        // 4. List returns workspace-less CLI conversation; selective import pulls it into the chosen T3 project.
        const listedBefore = yield* importer.listAntigravitySessions({
          providerInstanceId: instanceId,
        });
        const cliSummary = listedBefore.conversations.find(
          (entry) => entry.conversationId === globalCliId,
        );
        expect(cliSummary).toMatchObject({
          surface: "cli",
          workspacePath: null,
          hasNativeDb: false,
          importedThreadId: null,
          importedProjectId: null,
        });

        const selectiveImport = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: globalCliId, surface: "cli" }],
        });
        expect(selectiveImport).toMatchObject({
          importedCount: 1,
          failedCount: 0,
        });
        const importedCliThreadId = selectiveImport.results[0]?.threadId;
        expect(importedCliThreadId).toBe(ThreadId.make(`import:${instanceId}:${globalCliId}`));

        const listedAfter = yield* importer.listAntigravitySessions({
          providerInstanceId: instanceId,
        });
        expect(
          listedAfter.conversations.find((entry) => entry.conversationId === globalCliId),
        ).toMatchObject({
          importedThreadId: importedCliThreadId,
          importedProjectId: projectId,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
  );

  it.effect(
    "allows re-importing a deleted Antigravity thread into a different project and refreshes runtime cwd",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
        const sink = yield* EventSink.EventSinkV2;

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-reimport-proj-" });
        const home = NodePath.join(root, "home");
        const stateBaseDir = NodePath.join(root, "state-base");
        const workspaceA = NodePath.join(root, "project-a");
        const workspaceB = NodePath.join(root, "project-b");
        NodeFS.mkdirSync(home, { recursive: true });
        NodeFS.mkdirSync(workspaceA, { recursive: true });
        NodeFS.mkdirSync(workspaceB, { recursive: true });

        const ideRoot = NodePath.join(home, ".gemini", "antigravity");
        const convId = "44444444-4444-4444-8444-444444444444";
        writeAgyTranscript(ideRoot, convId, "transcript_full.jsonl", [
          {
            type: "USER_INPUT",
            content: "Move me to project B",
            created_at: "2026-12-01T10:00:00.000Z",
          },
          { type: "PLANNER_RESPONSE", content: "Moved.", created_at: "2026-12-01T10:01:00.000Z" },
        ]);
        writeAgySessionDb(ideRoot, convId, "v1");
        writeAgySummaryDb(ideRoot, [
          {
            id: convId,
            title: "Move me to project B",
            lastModifiedTime: "2026-12-01T10:01:00.000Z",
            workspaceUris: JSON.stringify([NodeURL.pathToFileURL(workspaceB).href]),
          },
        ]);

        const projectBId = ProjectId.make("project-b-id");
        const instanceId = ProviderInstanceId.make("antigravity");
        const { importer } = yield* buildAntigravityHarness({
          home,
          stateBaseDir,
          workspaceRoot: workspaceA,
          extraProjects: [{ id: projectBId, title: "Project B", workspaceRoot: workspaceB }],
        });

        const firstImport = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: convId, surface: "ide" }],
        });
        expect(firstImport.importedCount).toBe(1);
        const threadId = firstImport.results[0]!.threadId!;

        // Delete the thread from project A, then re-import it into project B.
        const { thread } = yield* projections.getThreadRecords(threadId, []);
        yield* sink.write({
          events: [
            {
              id: EventId.make(`${threadId}:deleted-before-move`),
              type: "thread.deleted",
              threadId,
              providerInstanceId: thread.providerInstanceId,
              occurredAt: now,
              payload: { ...thread, deletedAt: now, updatedAt: now },
            },
          ],
        });

        const secondImport = yield* importer.importAntigravitySessions({
          projectId: projectBId,
          providerInstanceId: instanceId,
          selections: [{ conversationId: convId, surface: "ide" }],
        });
        expect(secondImport).toMatchObject({ importedCount: 1, failedCount: 0 });

        const moved = yield* projections.getThread(threadId);
        expect(moved.deletedAt).toBeNull();
        expect(moved.projectId).toBe(projectBId);
        const runtime = Option.getOrThrow(yield* runtimes.getByThreadId({ threadId }));
        expect(runtime.runtimePayload).toMatchObject({ cwd: workspaceB });
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
  );

  it.effect(
    "isolates imported Antigravity conversation status per providerInstanceId when two instances share the same conversationId",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-01T12:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-multi-instance-" });
        const homeA = NodePath.join(root, "home-a");
        const homeB = NodePath.join(root, "home-b");
        const stateBaseDir = NodePath.join(root, "state-base");
        const workspace = NodePath.join(root, "workspace");
        NodeFS.mkdirSync(homeA, { recursive: true });
        NodeFS.mkdirSync(homeB, { recursive: true });
        NodeFS.mkdirSync(workspace, { recursive: true });

        const sharedConvId = "55555555-5555-4555-8555-555555555555";
        const ideRootA = NodePath.join(homeA, ".gemini", "antigravity");
        const ideRootB = NodePath.join(homeB, ".gemini", "antigravity");
        const workspaceUri = NodeURL.pathToFileURL(workspace).href;

        writeAgyTranscript(ideRootA, sharedConvId, "transcript_full.jsonl", [
          {
            type: "USER_INPUT",
            content: "Instance A prompt",
            created_at: "2026-12-01T10:00:00.000Z",
          },
          {
            type: "PLANNER_RESPONSE",
            content: "Instance A answer",
            created_at: "2026-12-01T10:01:00.000Z",
          },
        ]);
        writeAgySummaryDb(ideRootA, [
          {
            id: sharedConvId,
            title: "Instance A conversation",
            lastModifiedTime: "2026-12-01T10:01:00.000Z",
            workspaceUris: JSON.stringify([workspaceUri]),
          },
        ]);

        writeAgyTranscript(ideRootB, sharedConvId, "transcript_full.jsonl", [
          {
            type: "USER_INPUT",
            content: "Instance B prompt",
            created_at: "2026-12-01T10:02:00.000Z",
          },
          {
            type: "PLANNER_RESPONSE",
            content: "Instance B answer",
            created_at: "2026-12-01T10:03:00.000Z",
          },
        ]);
        writeAgySummaryDb(ideRootB, [
          {
            id: sharedConvId,
            title: "Instance B conversation",
            lastModifiedTime: "2026-12-01T10:03:00.000Z",
            workspaceUris: JSON.stringify([workspaceUri]),
          },
        ]);

        const instanceA = ProviderInstanceId.make("antigravity");
        const instanceB = ProviderInstanceId.make("antigravity-work");
        const { importer } = yield* buildAntigravityHarness({
          home: homeA,
          stateBaseDir,
          workspaceRoot: workspace,
          extraAntigravityInstances: [{ instanceId: instanceB, home: homeB }],
        });

        const importedA = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceA,
          selections: [{ conversationId: sharedConvId, surface: "ide" }],
        });
        expect(importedA.importedCount).toBe(1);
        const threadIdA = importedA.results[0]!.threadId!;

        const listedA = yield* importer.listAntigravitySessions({ providerInstanceId: instanceA });
        expect(
          listedA.conversations.find((entry) => entry.conversationId === sharedConvId),
        ).toMatchObject({
          title: "Instance A conversation",
          importedThreadId: threadIdA,
          importedProjectId: projectId,
        });

        // Instance B has its own profile directory and must NOT appear already imported because of Instance A.
        const listedB = yield* importer.listAntigravitySessions({ providerInstanceId: instanceB });
        expect(
          listedB.conversations.find((entry) => entry.conversationId === sharedConvId),
        ).toMatchObject({
          title: "Instance B conversation",
          importedThreadId: null,
          importedProjectId: null,
        });

        const importedB = yield* importer.importAntigravitySessions({
          projectId,
          providerInstanceId: instanceB,
          selections: [{ conversationId: sharedConvId, surface: "ide" }],
        });
        expect(importedB.importedCount).toBe(1);
        expect(importedB.results[0]?.threadId).toBe(
          ThreadId.make(`import:${instanceB}:${sharedConvId}`),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
  );
});
