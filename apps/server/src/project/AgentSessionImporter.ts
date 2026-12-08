// @effect-diagnostics nodeBuiltinImport:off -- fallback host home lookup when optional HostProcess service is absent in tests.
import * as NodeOS from "node:os";
import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isRuntimeModeAbove,
  AgentSessionImportProjectChangedError,
  AgentSessionImportProjectNotFoundError,
  AgentSessionScanError,
  AgentSessionSource,
  EventId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  providerNativeInteractionMode,
  resolveProviderInstanceEnabled,
  ThreadId,
  TurnItemId,
  type AgentSessionImportInput,
  type AgentSessionImportResult,
  type AgentSessionImportSource,
  type AntigravityConversationSummary,
  type AntigravitySessionImportItemResult,
  type AntigravitySessionsImportInput,
  type AntigravitySessionsImportResult,
  type AntigravitySessionsListInput,
  type AntigravitySessionsListResult,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type ProviderInstanceConfig,
  type RuntimeMode,
} from "@t3tools/contracts";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import {
  cloneAntigravityNativeSession,
  discoverAntigravityConversations,
  parseAntigravityTranscript,
  readAntigravityTranscriptText,
  resolveAntigravityExternalRoots,
} from "./AntigravitySessionStore.ts";
import * as ProjectService from "./ProjectService.ts";

const isProjectionStoreThreadNotFoundError = Schema.is(
  ProjectionStore.ProjectionStoreThreadNotFoundError,
);

const IMPORT_EVENT_PREFIX = "agent-session-import:v2";
const CLAUDE_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class AgentSessionUnresumableSessionError extends Schema.TaggedError<AgentSessionUnresumableSessionError>()(
  "AgentSessionUnresumableSessionError",
  {
    source: AgentSessionSource,
    providerSessionId: Schema.String,
  },
) {
  override get message(): string {
    return `Session '${this.providerSessionId}' from '${this.source}' cannot be resumed.`;
  }
}

class AgentSessionThreadProjectConflictError extends Schema.TaggedError<AgentSessionThreadProjectConflictError>()(
  "AgentSessionThreadProjectConflictError",
  {
    threadId: ThreadId,
    expectedProjectId: ProjectId,
    actualProjectId: ProjectId,
  },
) {
  override get message(): string {
    return `Imported thread '${this.threadId}' belongs to project '${this.actualProjectId}', not '${this.expectedProjectId}'.`;
  }
}

class AgentSessionThreadModifiedError extends Schema.TaggedError<AgentSessionThreadModifiedError>()(
  "AgentSessionThreadModifiedError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return `Imported thread '${this.threadId}' already contains non-imported activity.`;
  }
}

// ACP imports read the history while holding the session-mutation lock, and an agent can
// leave session/resume or initialize unanswered. Longer than session/load's own deadline.
const NATIVE_HISTORY_READ_TIMEOUT = "2 minutes";

/**
 * Whether a thread bound to a native session still lacks its native history.
 * Once a turn has run, the native session also holds that turn's messages, so
 * its history can no longer be imported as run-less items.
 */
export function isNativeHistoryPending(input: {
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
  readonly hasRun: boolean;
}): boolean {
  return input.historyOrigin !== "v1_import" && !input.hasRun;
}

function dateTime(value: string): DateTime.Utc {
  return DateTime.makeUnsafe(value);
}

const messageEvents = (input: {
  readonly threadId: ThreadId;
  readonly index: number;
  readonly message: ImportedHistory.ImportedHistoryMessage;
}) => ImportedHistory.importedMessageEvents({ prefix: IMPORT_EVENT_PREFIX, ...input });

function historyTruncatedEvent(input: {
  readonly threadId: ThreadId;
  readonly at: DateTime.Utc;
  readonly omittedMessageCount: number;
}): OrchestrationV2DomainEvent {
  const { threadId, at, omittedMessageCount } = input;
  return {
    id: EventId.make(`${IMPORT_EVENT_PREFIX}:history-truncated:${threadId}`),
    type: "turn-item.updated",
    threadId,
    occurredAt: at,
    payload: {
      id: TurnItemId.make(`${IMPORT_EVENT_PREFIX}:history-truncated:${threadId}`),
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      type: "system_notice",
      message: `${omittedMessageCount} earlier ${omittedMessageCount === 1 ? "message was" : "messages were"} not imported. This thread keeps the first user message and the most recent history. The original session transcript is unchanged.`,
    },
  };
}

const make = Effect.gen(function* () {
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const serverConfigOption = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const platformOption = yield* Effect.serviceOption(HostProcess.Platform);
  const hostEnvironmentOption = yield* Effect.serviceOption(HostProcess.Environment);
  const homeDirectoryOption = yield* Effect.serviceOption(HostProcess.HomeDirectory);
  const stateDir = Option.map(serverConfigOption, (config) => config.stateDir);
  const hostEnvironment = Option.getOrElse(hostEnvironmentOption, (): NodeJS.ProcessEnv => ({}));
  const hostHomeDir = Option.getOrElse(homeDirectoryOption, () => NodeOS.homedir());
  const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;

  const resolveImportRuntimeMode = Effect.fn("AgentSessionImporter.resolveImportRuntimeMode")(
    function* (
      projectId: ProjectId,
      project: NonNullable<
        Option.Option.Value<Effect.Success<ReturnType<typeof projects.getById>>>
      >,
    ) {
      // Imports run in full access, except under a policy ceiling: then in the project's default,
      // which the policy keeps under it, so imported threads never sit above the ceiling.
      if (ceiling === undefined) return DEFAULT_RUNTIME_MODE;
      return yield* settingsService.getSettings.pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-settings", cause }),
        ),
        Effect.map((settings) => {
          const mode = resolveProjectSettings(settings, projectId, project).settings
            .defaultRuntimeMode;
          return isRuntimeModeAbove(mode, ceiling) ? ceiling : mode;
        }),
      );
    },
  );

  const resolveAntigravityTarget = Effect.fn("AgentSessionImporter.resolveAntigravityTarget")(
    function* (requestedInstanceId?: ProviderInstanceId) {
      const settings = yield* settingsService.getSettings.pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-settings", cause }),
        ),
      );
      const antigravityInstances: Array<{
        readonly instanceId: ProviderInstanceId;
        readonly config: ProviderInstanceConfig;
      }> = Object.entries(settings.providerInstances)
        .filter(([, instance]) => instance.driver === "antigravity")
        .map(([instanceId, config]) => ({
          instanceId: ProviderInstanceId.make(instanceId),
          config,
        }));
      const defaultInstanceId = ProviderInstanceId.make("antigravity");
      if (!Object.hasOwn(settings.providerInstances, defaultInstanceId)) {
        antigravityInstances.push({
          instanceId: defaultInstanceId,
          config: { driver: ProviderDriverKind.make("antigravity") },
        });
      }
      antigravityInstances.sort((left, right) => {
        const leftEnabled = resolveProviderInstanceEnabled(left.config) ? 0 : 1;
        const rightEnabled = resolveProviderInstanceEnabled(right.config) ? 0 : 1;
        if (leftEnabled !== rightEnabled) return leftEnabled - rightEnabled;
        const leftDefault = left.instanceId === defaultInstanceId ? 0 : 1;
        const rightDefault = right.instanceId === defaultInstanceId ? 0 : 1;
        return leftDefault - rightDefault;
      });

      const selected =
        requestedInstanceId !== undefined
          ? (antigravityInstances.find((entry) => entry.instanceId === requestedInstanceId) ?? {
              instanceId: requestedInstanceId,
              config: { driver: ProviderDriverKind.make("antigravity") } as ProviderInstanceConfig,
            })
          : (antigravityInstances[0] ?? {
              instanceId: defaultInstanceId,
              config: { driver: ProviderDriverKind.make("antigravity") } as ProviderInstanceConfig,
            });
      const mergedEnv = yield* mergeProviderInstanceEnvironment(
        selected.config.environment,
        hostEnvironment,
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, hostHomeDir));
      const userHome = Option.isSome(platformOption)
        ? resolveAntigravityUserHome(platformOption.value, mergedEnv, hostHomeDir)
        : typeof mergedEnv.HOME === "string" && mergedEnv.HOME.length > 0
          ? mergedEnv.HOME
          : typeof mergedEnv.USERPROFILE === "string" && mergedEnv.USERPROFILE.length > 0
            ? mergedEnv.USERPROFILE
            : hostHomeDir;
      return {
        providerInstanceId: selected.instanceId,
        userHome,
      };
    },
  );

  const cloneNativeAntigravityIfAvailable = Effect.fn(
    "AgentSessionImporter.cloneNativeAntigravityIfAvailable",
  )(function* (input: {
    readonly providerInstanceId: ProviderInstanceId;
    readonly conversationId: string;
    readonly sourceRootDir: string | undefined;
    readonly allowOverwrite: boolean;
  }) {
    const sourceRootDir = input.sourceRootDir;
    if (Option.isNone(stateDir) || sourceRootDir === undefined) {
      return false;
    }
    const targetStateDir = stateDir.value;
    const result = yield* Effect.promise(() =>
      cloneAntigravityNativeSession({
        stateDir: targetStateDir,
        providerInstanceId: input.providerInstanceId,
        conversationId: input.conversationId,
        sourceRootDir,
        allowOverwrite: input.allowOverwrite,
      }),
    );
    if (!result.cloned && result.failureReason !== undefined) {
      yield* Effect.logWarning(
        "Falling back to history-only Antigravity import after native session clone failed",
        {
          providerInstanceId: input.providerInstanceId,
          conversationId: input.conversationId,
          reason: result.failureReason,
        },
      );
    }
    return result.cloned;
  });

  const importSingleThread = Effect.fn("AgentSessionImporter.importSingleThread")(
    function* (input: {
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly runtimeMode: RuntimeMode;
      readonly thread: AgentSessionScanner.AgentSessionThread;
      readonly source: AgentSessionImportSource;
      readonly worktree: { readonly path: string; readonly branch: string | null } | null;
    }) {
      const { thread, source } = input;
      const threadId = ThreadId.make(
        `import:${source.providerInstanceId}:${source.providerSessionId}`,
      );
      if (
        thread.source === "claudeAgent" &&
        !CLAUDE_SESSION_ID_PATTERN.test(thread.providerSessionId)
      ) {
        return yield* new AgentSessionUnresumableSessionError({
          source: thread.source,
          providerSessionId: thread.providerSessionId,
        });
      }
      const driver = ProviderDriverKind.make(thread.source);
      // Pi resumes by session file path; its session UUID only names the thread.
      const nativeThreadId = thread.source === "pi" ? source.filePath : thread.providerSessionId;
      const existing = yield* Effect.option(orchestrator.getThreadRecords(threadId, []));
      if (Option.isSome(existing)) {
        if (
          existing.value.thread.deletedAt === null &&
          existing.value.thread.projectId !== input.projectId
        ) {
          return yield* new AgentSessionThreadProjectConflictError({
            threadId,
            expectedProjectId: input.projectId,
            actualProjectId: existing.value.thread.projectId,
          });
        }
        if (existing.value.thread.historyOrigin !== "v1_import") {
          return yield* new AgentSessionThreadModifiedError({ threadId });
        }
      }

      if (Option.isSome(existing) && existing.value.thread.deletedAt === null) {
        // A transcript can change after the import. A thread without runs holds only
        // imported history, so it takes the changed messages; record the transcript
        // only once the thread holds exactly its messages.
        const updateOutcome = yield* threadCommands.withLock(
          threadId,
          Effect.gen(function* () {
            const {
              messages: storedMessages,
              turnItems,
              runs,
            } = yield* orchestrator.getThreadRecords(threadId, ["messages", "turnItems", "runs"]);
            const messageTextById = new Map(storedMessages.map((msg) => [msg.id, msg.text]));
            const storedRunlessItems = turnItems
              .filter(
                (
                  item,
                ): item is Extract<
                  (typeof turnItems)[number],
                  { readonly type: "user_message" | "assistant_message" | "reasoning" }
                > =>
                  item.runId === null &&
                  (item.type === "user_message" ||
                    item.type === "assistant_message" ||
                    item.type === "reasoning"),
              )
              .toSorted((left, right) => left.ordinal - right.ordinal)
              .map((item) => ({
                role:
                  item.type === "user_message"
                    ? ("user" as const)
                    : item.type === "assistant_message"
                      ? ("assistant" as const)
                      : ("reasoning" as const),
                text:
                  item.type === "reasoning"
                    ? item.text
                    : (messageTextById.get(item.messageId) ?? item.text),
              }));
            const stored =
              storedRunlessItems.length > 0
                ? storedRunlessItems
                : storedMessages.map((msg) => ({ role: msg.role, text: msg.text }));

            const changed = thread.messages.flatMap((message, index) =>
              stored[index]?.role === message.role && stored[index]?.text === message.text
                ? []
                : messageEvents({ threadId, index, message }),
            );
            if (changed.length === 0 && stored.length === thread.messages.length) {
              return "unchanged" as const;
            }
            if (runs.length > 0 || stored.length > thread.messages.length) {
              return "skipped" as const;
            }
            const events = [
              ...(thread.omittedMessageCount > 0
                ? [
                    historyTruncatedEvent({
                      threadId,
                      at: existing.value.thread.createdAt,
                      omittedMessageCount: thread.omittedMessageCount,
                    }),
                  ]
                : []),
              ...changed,
            ];
            // Import event ids name a message slot, and a slot's later revisions need their own.
            yield* eventSink.write({
              events: yield* Effect.forEach(events, (event) =>
                Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({
                  ...event,
                  id,
                })),
              ),
            });
            return "updated" as const;
          }),
        );
        if (updateOutcome === "skipped") {
          return { status: "skipped" as const, threadId, nativeResumable: false };
        }
        const nativeResumable =
          thread.source === "antigravity"
            ? existing.value.thread.activeProviderThreadId !== null &&
              (yield* cloneNativeAntigravityIfAvailable({
                providerInstanceId: thread.providerInstanceId,
                conversationId: thread.providerSessionId,
                sourceRootDir: thread.antigravitySourceRoot,
                allowOverwrite: updateOutcome === "updated",
              }))
            : true;
        yield* runtimes.upsert(
          {
            threadId,
            providerName: driver,
            providerInstanceId: thread.providerInstanceId,
            adapterKey: driver,
            runtimeMode: input.runtimeMode,
            status: "stopped",
            lastSeenAt: thread.updatedAt,
            resumeCursor:
              thread.source === "claudeAgent"
                ? { threadId, resume: thread.providerSessionId }
                : nativeResumable
                  ? { threadId: nativeThreadId }
                  : null,
            runtimePayload: { cwd: input.worktree?.path ?? input.workspaceRoot },
          },
          { onConflict: "ignore" },
        );
        yield* runtimes.recordImportedTranscript({ threadId, source });
        return {
          status:
            updateOutcome === "unchanged" ? ("already_imported" as const) : ("updated" as const),
          threadId,
          nativeResumable:
            thread.source === "antigravity"
              ? existing.value.thread.activeProviderThreadId !== null && nativeResumable
              : true,
        };
      }

      const nativeResumable =
        thread.source === "antigravity"
          ? yield* cloneNativeAntigravityIfAvailable({
              providerInstanceId: thread.providerInstanceId,
              conversationId: thread.providerSessionId,
              sourceRootDir: thread.antigravitySourceRoot,
              allowOverwrite: true,
            })
          : true;
      const persistRuntime = runtimes.upsert(
        {
          threadId,
          providerName: driver,
          providerInstanceId: thread.providerInstanceId,
          adapterKey: driver,
          runtimeMode: input.runtimeMode,
          status: "stopped",
          lastSeenAt: thread.updatedAt,
          resumeCursor:
            thread.source === "claudeAgent"
              ? { threadId, resume: thread.providerSessionId }
              : nativeResumable
                ? { threadId: nativeThreadId }
                : null,
          runtimePayload: { cwd: input.worktree?.path ?? input.workspaceRoot },
        },
        Option.isSome(existing) && existing.value.thread.projectId !== input.projectId
          ? undefined
          : { onConflict: "ignore" },
      );

      const model =
        thread.source === "antigravity"
          ? (DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL)
          : (thread.model ?? DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL);
      const providerThreadId = nativeResumable
        ? idAllocator.derive.providerThread({
            driver,
            providerInstanceId: thread.providerInstanceId,
            nativeThreadId,
          })
        : null;
      const createdAt = dateTime(thread.createdAt);
      const updatedAt = dateTime(thread.updatedAt);
      const appThread: OrchestrationV2AppThread = {
        createdBy: "system",
        creationSource: "server",
        id: threadId,
        projectId: input.projectId,
        title: thread.title.trim() === "" ? "Untitled thread" : thread.title,
        providerInstanceId: thread.providerInstanceId,
        modelSelection: { instanceId: thread.providerInstanceId, model },
        runtimeMode: input.runtimeMode,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: input.worktree?.branch ?? null,
        worktreePath: input.worktree?.path ?? null,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: providerThreadId,
        historyOrigin: "v1_import",
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: threadId,
        },
        forkedFrom: null,
        createdAt,
        updatedAt,
        archivedAt: null,
        settledOverride: "settled",
        settledAt: updatedAt,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        lastVisitedAt: null,
        deletedAt: null,
      };
      const providerThread: OrchestrationV2ProviderThread | null =
        providerThreadId === null
          ? null
          : {
              id: providerThreadId,
              driver,
              providerInstanceId: thread.providerInstanceId,
              providerSessionId: null,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: {
                driver,
                nativeId: nativeThreadId,
                strength: "strong",
              },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              createdAt,
              updatedAt,
            };

      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: thread.providerInstanceId,
          occurredAt: createdAt,
          payload: appThread,
        },
        ...(thread.omittedMessageCount > 0
          ? [
              historyTruncatedEvent({
                threadId,
                at: createdAt,
                omittedMessageCount: thread.omittedMessageCount,
              }),
            ]
          : []),
        ...thread.messages.flatMap((message, index) => messageEvents({ threadId, index, message })),
        ...(providerThread === null
          ? []
          : [
              {
                id: EventId.make(`${IMPORT_EVENT_PREFIX}:provider-thread:${providerThread.id}`),
                type: "provider-thread.updated" as const,
                threadId,
                driver,
                providerInstanceId: thread.providerInstanceId,
                occurredAt: updatedAt,
                payload: providerThread,
              },
            ]),
      ];
      // A deleted thread comes back as its transcript alone. Finish its purge, then create
      // it again in the tombstone: clients reload a thread whose replay holds a creation.
      const committed = Option.isNone(existing)
        ? yield* eventSink.write({
            ...(providerThread === null ? {} : { unlessNativeThreadOwned: providerThread }),
            events,
          })
        : yield* threadCommands.withLock(
            threadId,
            Effect.gen(function* () {
              yield* maintenance.purgeDeletedThread(threadId);
              // The purge leaves a thread that a live fork still shows or that queued teardown
              // still reads; its title marks one that ran. That teardown works by thread id,
              // so it must not find the thread restored.
              const kept = yield* orchestrator.getThreadRecords(threadId, []);
              if (
                kept.thread.deletedAt === null ||
                kept.thread.title !== ProjectionMaintenance.DELETED_THREAD_TITLE
              ) {
                return null;
              }
              // The tombstone keeps the first import's creation event, and its id with it.
              return yield* eventSink.write({
                ...(providerThread === null ? {} : { unlessNativeThreadOwned: providerThread }),
                events: yield* Effect.forEach(events, (event) =>
                  Effect.map(idAllocator.allocate.event({ threadId }), (id) => ({
                    ...event,
                    id,
                  })),
                ),
              });
            }),
          );
      if (committed === null) {
        return { status: "skipped" as const, threadId, nativeResumable: false };
      }
      if (committed.length === 0) {
        return { status: "raced" as const, threadId, nativeResumable: false };
      }
      yield* persistRuntime;
      yield* runtimes.recordImportedTranscript({ threadId, source });
      return { status: "imported" as const, threadId, nativeResumable };
    },
  );

  const importRecentAgentThreads = Effect.fn("importRecentAgentThreadsV2")(function* (
    input: AgentSessionImportInput,
  ) {
    const project = yield* projects.getById(input.projectId).pipe(
      Effect.mapError((cause) => new AgentSessionScanError({ operation: "read-projects", cause })),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(new AgentSessionImportProjectNotFoundError({ projectId: input.projectId })),
          onSome: Effect.succeed,
        }),
      ),
    );
    if (
      input.expectedWorkspaceRoot !== undefined &&
      normalizeProjectPathForComparison(project.workspaceRoot) !==
        normalizeProjectPathForComparison(input.expectedWorkspaceRoot)
    ) {
      return yield* new AgentSessionImportProjectChangedError({ projectId: input.projectId });
    }
    const runtimeMode = yield* resolveImportRuntimeMode(input.projectId, project);
    const runtimeRows = yield* runtimes
      .list()
      .pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
        ),
      );
    // The thread's project owns its transcripts: a linked worktree import records the worktree as cwd.
    // A deleted thread's transcripts are not imported any more, so the scan reads them again.
    const completedSources = (yield* Effect.forEach(runtimeRows, (runtime) => {
      const imported = AgentSessionScanner.decodeImportedTranscriptPayload(
        runtime.runtimePayload,
      ).pipe(Option.flatMapNullishOr((payload) => payload.importedTranscripts));
      if (Option.isNone(imported) || imported.value.length === 0) return Effect.succeed([]);
      return orchestrator.getThreadRecords(runtime.threadId, []).pipe(
        Effect.map(({ thread }) =>
          thread.projectId === input.projectId && thread.deletedAt === null ? imported.value : [],
        ),
        Effect.catch((cause) =>
          isProjectionStoreThreadNotFoundError(cause.cause)
            ? Effect.succeed([])
            : Effect.fail(new AgentSessionScanError({ operation: "read-projects", cause })),
        ),
      );
    })).flat();
    const outcomes = scanner.recentThreads(project.workspaceRoot, completedSources);
    const importedThreadIds = new Set<ThreadId>();
    let importedCount = 0;
    let skippedCount = 0;

    yield* Stream.runForEach(outcomes, (outcome) =>
      Effect.gen(function* () {
        if (outcome._tag === "Skipped") {
          skippedCount += 1;
          return;
        }
        const source = outcome.source;
        const threadId = ThreadId.make(
          `import:${source.providerInstanceId}:${source.providerSessionId}`,
        );
        if (outcome._tag === "AlreadyImported") {
          importedThreadIds.add(threadId);
          return;
        }
        if (outcome._tag === "Duplicate") {
          if (importedThreadIds.has(threadId)) {
            yield* runtimes.recordImportedTranscript({ threadId, source }).pipe(Effect.ignore);
          }
          return;
        }

        const result = yield* importSingleThread({
          projectId: input.projectId,
          workspaceRoot: project.workspaceRoot,
          runtimeMode,
          thread: outcome.thread,
          source,
          worktree: outcome.worktree,
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not import an agent session", {
              provider: outcome.thread.source,
              sessionId: outcome.thread.providerSessionId,
              cause,
            }).pipe(
              Effect.as({
                status: "skipped" as const,
                threadId,
                nativeResumable: false,
              }),
            ),
          ),
        );
        if (result.status === "imported") {
          importedThreadIds.add(threadId);
          importedCount += 1;
        } else if (result.status === "updated" || result.status === "already_imported") {
          importedThreadIds.add(threadId);
        } else if (result.status === "skipped") {
          skippedCount += 1;
        }
      }),
    );

    return { importedCount, skippedCount } satisfies AgentSessionImportResult;
  });

  const listAntigravitySessions = Effect.fn("AgentSessionImporter.listAntigravitySessions")(
    function* (input: AntigravitySessionsListInput) {
      const { providerInstanceId, userHome } = yield* resolveAntigravityTarget(
        input.providerInstanceId,
      );
      const nowMs = yield* Clock.currentTimeMillis;
      const discovered = yield* Effect.promise(() =>
        discoverAntigravityConversations(resolveAntigravityExternalRoots(userHome), nowMs),
      );
      const runtimeRows = yield* runtimes
        .list()
        .pipe(
          Effect.mapError(
            (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
          ),
        );
      const importedThreadsBySessionId = new Map<string, Array<ThreadId>>();
      for (const runtime of runtimeRows) {
        const imported = AgentSessionScanner.decodeImportedTranscriptPayload(
          runtime.runtimePayload,
        ).pipe(Option.flatMapNullishOr((payload) => payload.importedTranscripts));
        if (Option.isNone(imported)) continue;
        for (const source of imported.value) {
          if (
            source.provider !== "antigravity" ||
            source.providerInstanceId !== providerInstanceId
          ) {
            continue;
          }
          const existingList = importedThreadsBySessionId.get(source.providerSessionId) ?? [];
          if (!existingList.includes(runtime.threadId)) {
            existingList.push(runtime.threadId);
            importedThreadsBySessionId.set(source.providerSessionId, existingList);
          }
        }
      }

      const conversations = yield* Effect.forEach(discovered, (entry) =>
        Effect.gen(function* () {
          const preferredThreadId = ThreadId.make(
            `import:${providerInstanceId}:${entry.conversationId}`,
          );
          const candidateThreadIds = [
            preferredThreadId,
            ...(importedThreadsBySessionId.get(entry.conversationId) ?? []).filter(
              (id) => id !== preferredThreadId,
            ),
          ];
          let record: OrchestrationV2AppThread | null = null;
          for (const candidateThreadId of candidateThreadIds) {
            const found = yield* orchestrator.getThreadRecords(candidateThreadId, []).pipe(
              Effect.map(({ thread }) => (thread.deletedAt === null ? thread : null)),
              Effect.catch((cause) =>
                isProjectionStoreThreadNotFoundError(cause.cause)
                  ? Effect.succeed(null)
                  : Effect.fail(new AgentSessionScanError({ operation: "read-projects", cause })),
              ),
            );
            if (found !== null) {
              record = found;
              break;
            }
          }
          return {
            conversationId: entry.conversationId,
            surface: entry.surface,
            title: entry.title,
            preview: entry.preview,
            workspacePath: entry.workspacePath,
            updatedAt: entry.updatedAtIso,
            stepCount: entry.stepCount,
            lastModel: entry.lastModel,
            hasNativeDb: entry.hasNativeDb,
            importedThreadId: record?.id ?? null,
            importedProjectId: record?.projectId ?? null,
          } satisfies AntigravityConversationSummary;
        }),
      );

      return {
        conversations,
        providerInstanceId,
        scannedAt: DateTime.formatIso(yield* DateTime.now),
      } satisfies AntigravitySessionsListResult;
    },
  );

  const importAntigravitySessions = Effect.fn("AgentSessionImporter.importAntigravitySessions")(
    function* (input: AntigravitySessionsImportInput) {
      const project = yield* projects.getById(input.projectId).pipe(
        Effect.mapError(
          (cause) => new AgentSessionScanError({ operation: "read-projects", cause }),
        ),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new AgentSessionImportProjectNotFoundError({ projectId: input.projectId }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );
      const runtimeMode = yield* resolveImportRuntimeMode(input.projectId, project);
      const { providerInstanceId, userHome } = yield* resolveAntigravityTarget(
        input.providerInstanceId,
      );
      const nowMs = yield* Clock.currentTimeMillis;
      const discovered = yield* Effect.promise(() =>
        discoverAntigravityConversations(resolveAntigravityExternalRoots(userHome), nowMs),
      );
      const bySurfaceAndId = new Map(
        discovered.map((entry) => [`${entry.surface}:${entry.conversationId}`, entry] as const),
      );
      const byId = new Map(discovered.map((entry) => [entry.conversationId, entry] as const));

      const seenIds = new Set<string>();
      const results: Array<AntigravitySessionImportItemResult> = [];
      let importedCount = 0;
      let updatedCount = 0;
      let alreadyImportedCount = 0;
      let failedCount = 0;

      for (const selection of input.selections) {
        if (seenIds.has(selection.conversationId)) continue;
        seenIds.add(selection.conversationId);

        const entry =
          bySurfaceAndId.get(`${selection.surface}:${selection.conversationId}`) ??
          byId.get(selection.conversationId);
        if (entry === undefined) {
          failedCount += 1;
          results.push({
            conversationId: selection.conversationId,
            surface: selection.surface,
            threadId: null,
            status: "failed",
            nativeResumable: false,
            error: "Antigravity conversation transcript could not be found.",
          });
          continue;
        }

        const contents = yield* Effect.promise(() =>
          readAntigravityTranscriptText(entry.transcriptPath, entry.identity),
        );
        if (contents === null) {
          failedCount += 1;
          results.push({
            conversationId: selection.conversationId,
            surface: entry.surface,
            threadId: null,
            status: "failed",
            nativeResumable: false,
            error: "Antigravity conversation transcript could not be read.",
          });
          continue;
        }

        const parsed = parseAntigravityTranscript(contents, {
          fallbackTimestamp: entry.updatedAtIso,
        });
        if (parsed === null) {
          failedCount += 1;
          results.push({
            conversationId: selection.conversationId,
            surface: entry.surface,
            threadId: null,
            status: "failed",
            nativeResumable: false,
            error: "Antigravity conversation contains no importable messages.",
          });
          continue;
        }

        const source: AgentSessionImportSource = {
          ...entry.identity,
          provider: "antigravity",
          providerInstanceId,
          providerSessionId: entry.conversationId,
        };
        const thread: AgentSessionScanner.AgentSessionThread = {
          source: "antigravity",
          providerInstanceId,
          providerSessionId: entry.conversationId,
          title: entry.title || parsed.derivedTitle || "Imported Antigravity conversation",
          model: null,
          createdAt: parsed.messages[0]?.createdAt ?? entry.updatedAtIso,
          updatedAt: entry.updatedAtIso,
          messages: parsed.messages,
          omittedMessageCount: parsed.omittedMessageCount,
          antigravitySurface: entry.surface,
          antigravitySourceRoot: entry.rootDir,
        };

        const outcome = yield* importSingleThread({
          projectId: input.projectId,
          workspaceRoot: project.workspaceRoot,
          runtimeMode,
          thread,
          source,
          worktree: null,
        }).pipe(
          Effect.map((ok) => ({ ok: true as const, ...ok })),
          Effect.catch((cause) =>
            Effect.logWarning("Could not import selected Antigravity conversation", {
              conversationId: entry.conversationId,
              surface: entry.surface,
              cause,
            }).pipe(
              Effect.as({
                ok: false as const,
                error: cause instanceof Error ? cause.message : "Could not import conversation.",
              }),
            ),
          ),
        );

        if (!outcome.ok) {
          failedCount += 1;
          results.push({
            conversationId: entry.conversationId,
            surface: entry.surface,
            threadId: null,
            status: "failed",
            nativeResumable: false,
            error: outcome.error,
          });
          continue;
        }

        if (outcome.status === "imported") {
          importedCount += 1;
          results.push({
            conversationId: entry.conversationId,
            surface: entry.surface,
            threadId: outcome.threadId,
            status: "imported",
            nativeResumable: outcome.nativeResumable,
          });
        } else if (outcome.status === "updated") {
          updatedCount += 1;
          results.push({
            conversationId: entry.conversationId,
            surface: entry.surface,
            threadId: outcome.threadId,
            status: "updated",
            nativeResumable: outcome.nativeResumable,
          });
        } else if (outcome.status === "already_imported" || outcome.status === "raced") {
          alreadyImportedCount += 1;
          results.push({
            conversationId: entry.conversationId,
            surface: entry.surface,
            threadId: outcome.threadId,
            status: "already_imported",
            nativeResumable: outcome.nativeResumable,
          });
        } else {
          failedCount += 1;
          results.push({
            conversationId: entry.conversationId,
            surface: entry.surface,
            threadId: outcome.threadId,
            status: "failed",
            nativeResumable: false,
            error: "Thread already has newer local activity and could not be overwritten.",
          });
        }
      }

      return {
        providerInstanceId,
        results,
        importedCount,
        updatedCount,
        alreadyImportedCount,
        failedCount,
      } satisfies AntigravitySessionsImportResult;
    },
  );

  /**
   * Loading a native session replays its history only into the adapter's own
   * snapshot, so copy that snapshot into the thread as run-less history. The
   * `v1_import` origin keeps it in forks and marks the import done, so a call
   * after a failed read repairs the thread and any later call does nothing.
   */
  const importNativeHistory = Effect.fn("importNativeHistoryV2")(function* (input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string;
  }) {
    const pendingThread = Effect.map(
      orchestrator.getThreadRecords(input.threadId, ["providerThreads", "runs"]),
      (records) =>
        isNativeHistoryPending({
          historyOrigin: records.thread.historyOrigin,
          hasRun: records.runs.length > 0,
        })
          ? records
          : null,
    );
    // Thread commands write whole thread rows, so hold their lock from the
    // re-read through the write to keep both this marker and their changes.
    const commit = (messages: ReadonlyArray<ImportedHistory.ImportedHistoryMessage>) =>
      threadCommands.withLock(
        input.threadId,
        Effect.gen(function* () {
          const current = yield* pendingThread;
          if (current === null) return 0;
          yield* eventSink.write({
            events: [
              ...messages.flatMap((message, index) =>
                messageEvents({ threadId: input.threadId, index, message }),
              ),
              {
                id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${input.threadId}:native-history`),
                type: "thread.metadata-updated",
                threadId: input.threadId,
                providerInstanceId: current.thread.providerInstanceId,
                occurredAt: yield* DateTime.now,
                payload: { ...current.thread, historyOrigin: "v1_import" },
              },
            ],
          });
          return messages.length;
        }),
      );
    const records = yield* pendingThread;
    if (records === null) return 0;
    const { thread, providerThreads } = records;
    const providerThread = providerThreads.find(
      (candidate) => candidate.appThreadId === input.threadId && candidate.nativeThreadRef !== null,
    );
    const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
    if (providerThread === undefined || nativeThreadId == null) return 0;
    const providerSessionId = yield* idAllocator.allocate.providerSession({
      providerInstanceId: providerThread.providerInstanceId,
      threadId: input.threadId,
    });
    // The registry admits this open against sign-in changes, like any other open.
    const adapter = yield* registry.get(thread.modelSelection.instanceId);
    const snapshot = yield* adapter
      .openSession({
        threadId: input.threadId,
        providerSessionId,
        modelSelection: thread.modelSelection,
        runtimePolicy: {
          runtimeMode: thread.runtimeMode,
          interactionMode: providerNativeInteractionMode(thread.interactionMode),
          cwd: thread.worktreePath ?? input.workspaceRoot,
        },
        initialNativeThreadId: nativeThreadId,
        ...(providerThread.nativeMetadata?.itemIdentityVersion === undefined
          ? {}
          : {
              initialProviderItemIdentityVersion: providerThread.nativeMetadata.itemIdentityVersion,
            }),
      })
      .pipe(
        Effect.flatMap((session) => session.readThreadSnapshot({ providerThread })),
        Effect.timeout(NATIVE_HISTORY_READ_TIMEOUT),
        Effect.scoped,
      );
    const reasoningIds = new Set(snapshot.reasoningMessageIds);
    const messages = snapshot.messages.flatMap((message) =>
      (message.role === "user" || message.role === "assistant") && message.text.trim() !== ""
        ? [
            {
              role: reasoningIds.has(message.id) ? ("reasoning" as const) : message.role,
              text: message.text,
              createdAt: DateTime.formatIso(message.createdAt),
            },
          ]
        : [],
    );
    // Loading the session can take a while, and the thread is usable meanwhile.
    return yield* commit(messages);
  });

  return {
    importRecentAgentThreads,
    importNativeHistory,
    listAntigravitySessions,
    importAntigravitySessions,
  };
});

type AgentSessionImporterShape = Effect.Success<typeof make>;

export class AgentSessionImporter extends Context.Service<
  AgentSessionImporter,
  AgentSessionImporterShape
>()("t3/project/AgentSessionImporter") {}

export const layer = Layer.effect(AgentSessionImporter, make);
