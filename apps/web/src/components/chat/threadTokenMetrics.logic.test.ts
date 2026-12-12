import {
  MessageId,
  NodeId,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  TurnItemId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type TurnTokenUsage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import {
  computeCacheHitMetrics,
  computeHistoricalTurnActiveMs,
  createThreadTokenMetricsTracker,
  estimateTextTokens,
  formatCachePercent,
  formatTokenRate,
} from "./threadTokenMetrics.logic";

const PROVIDER_THREAD_A = ProviderThreadId.make("provider-thread-a");
const PROVIDER_THREAD_B = ProviderThreadId.make("provider-thread-b");
const NODE_ID = NodeId.make("node-1");

function makeProviderThread(
  id: ProviderThreadId,
  status: OrchestrationV2ProviderThread["status"] = "active",
): OrchestrationV2ProviderThread {
  const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  return {
    id,
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: null,
    appThreadId: null,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status,
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: null,
    nativeMetadata: null,
    goal: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeCompleteUsage(fields: {
  readonly inputTokens: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly reasoningTokens?: number;
  readonly localCommand?: true;
}): TurnTokenUsage {
  return {
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: "complete",
    inputTokens: fields.inputTokens,
    outputTokens: fields.outputTokens ?? 0,
    ...(fields.cachedInputTokens !== undefined
      ? { cachedInputTokens: fields.cachedInputTokens }
      : {}),
    ...(fields.reasoningTokens !== undefined ? { reasoningTokens: fields.reasoningTokens } : {}),
    ...(fields.localCommand !== undefined ? { localCommand: fields.localCommand } : {}),
  };
}

function makePartialUsage(
  status: "partial" | "unavailable",
  fields: {
    readonly inputTokens?: number;
    readonly outputTokens?: number;
    readonly cachedInputTokens?: number;
  } = {},
): TurnTokenUsage {
  return {
    usageScope: "main_agent",
    hasSubagents: false,
    usageStatus: status,
    ...(fields.inputTokens !== undefined ? { inputTokens: fields.inputTokens } : {}),
    ...(fields.outputTokens !== undefined ? { outputTokens: fields.outputTokens } : {}),
    ...(fields.cachedInputTokens !== undefined
      ? { cachedInputTokens: fields.cachedInputTokens }
      : {}),
  };
}

function makeProviderTurn(
  id: string,
  overrides: Partial<OrchestrationV2ProviderTurn> = {},
): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(id),
    providerThreadId: PROVIDER_THREAD_A,
    nodeId: NODE_ID,
    runAttemptId: null,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-12-01T00:00:04.000Z"),
    ...overrides,
  };
}

function makeAssistantItem(
  id: string,
  turnId: ProviderTurnId,
  text: string,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "assistant_message" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> {
  const start = DateTime.makeUnsafe("2026-12-01T00:00:01.000Z");
  const end = DateTime.makeUnsafe("2026-12-01T00:00:03.000Z");
  return {
    id: TurnItemId.make(id),
    threadId: makeThreadProjectionFixture().thread.id,
    runId: null,
    nodeId: NODE_ID,
    providerThreadId: PROVIDER_THREAD_A,
    providerTurnId: turnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: start,
    completedAt: end,
    updatedAt: end,
    type: "assistant_message",
    messageId: MessageId.make(`msg-${id}`),
    text,
    streaming: false,
    ...overrides,
  };
}

function makeReasoningItem(
  id: string,
  turnId: ProviderTurnId,
  text: string,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "reasoning" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "reasoning" }> {
  const start = DateTime.makeUnsafe("2026-12-01T00:00:00.500Z");
  const end = DateTime.makeUnsafe("2026-12-01T00:00:02.000Z");
  return {
    id: TurnItemId.make(id),
    threadId: makeThreadProjectionFixture().thread.id,
    runId: null,
    nodeId: NODE_ID,
    providerThreadId: PROVIDER_THREAD_A,
    providerTurnId: turnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: start,
    completedAt: end,
    updatedAt: end,
    type: "reasoning",
    text,
    streaming: false,
    ...overrides,
  };
}

function makePlanItem(
  id: string,
  turnId: ProviderTurnId,
  markdown: string,
  overrides: Partial<Extract<OrchestrationV2TurnItem, { type: "proposed_plan" }>> = {},
): Extract<OrchestrationV2TurnItem, { type: "proposed_plan" }> {
  const start = DateTime.makeUnsafe("2026-12-01T00:00:01.000Z");
  const end = DateTime.makeUnsafe("2026-12-01T00:00:03.000Z");
  return {
    id: TurnItemId.make(id),
    threadId: makeThreadProjectionFixture().thread.id,
    runId: null,
    nodeId: NODE_ID,
    providerThreadId: PROVIDER_THREAD_A,
    providerTurnId: turnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: null,
    startedAt: start,
    completedAt: null,
    updatedAt: end,
    type: "proposed_plan",
    planId: PlanId.make(`plan-${id}`),
    markdown,
    streaming: true,
    ...overrides,
  };
}

function makeCommandItem(
  id: string,
  turnId: ProviderTurnId,
): Extract<OrchestrationV2TurnItem, { type: "command_execution" }> {
  const start = DateTime.makeUnsafe("2026-12-01T00:00:02.000Z");
  const end = DateTime.makeUnsafe("2026-12-01T00:00:08.000Z");
  return {
    id: TurnItemId.make(id),
    threadId: makeThreadProjectionFixture().thread.id,
    runId: null,
    nodeId: NODE_ID,
    providerThreadId: PROVIDER_THREAD_A,
    providerTurnId: turnId,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    status: "completed",
    title: "Shell",
    startedAt: start,
    completedAt: end,
    updatedAt: end,
    type: "command_execution",
    input: "echo hi",
  };
}

function makeProjection(
  overrides: {
    activeProviderThreadId?: ProviderThreadId | null;
    providerThreads?: ReadonlyArray<OrchestrationV2ProviderThread>;
    providerTurns?: ReadonlyArray<OrchestrationV2ProviderTurn>;
    turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  } = {},
): OrchestrationV2ThreadProjection {
  const base = makeThreadProjectionFixture();
  return {
    ...base,
    thread: {
      ...base.thread,
      activeProviderThreadId:
        overrides.activeProviderThreadId !== undefined
          ? overrides.activeProviderThreadId
          : PROVIDER_THREAD_A,
    },
    providerThreads: overrides.providerThreads ?? [makeProviderThread(PROVIDER_THREAD_A, "active")],
    providerTurns: overrides.providerTurns ?? [],
    turnItems: overrides.turnItems ?? [],
  };
}

describe("estimateTextTokens", () => {
  it("returns 0 for empty string and weights CJK higher than Latin/whitespace", () => {
    expect(estimateTextTokens("")).toBe(0);
    const latin = estimateTextTokens("hello world");
    const cjk = estimateTextTokens("你好世界测试文本");
    expect(latin).toBeGreaterThan(2);
    expect(latin).toBeLessThan(4);
    expect(cjk).toBeCloseTo(8 * 0.65, 5);
  });
});

describe("formatTokenRate & formatCachePercent", () => {
  it("formats low rates with 1 decimal and >=100 as integers", () => {
    expect(formatTokenRate(0)).toBe("0.0 tok/s");
    expect(formatTokenRate(42.34)).toBe("42.3 tok/s");
    expect(formatTokenRate(128.6)).toBe("129 tok/s");
    expect(formatTokenRate(Number.NaN)).toBe("0 tok/s");
  });

  it("formats cache hit percentages cleanly including near-100% precision", () => {
    expect(formatCachePercent(0)).toBe("0%");
    expect(formatCachePercent(0.842)).toBe("84%");
    expect(formatCachePercent(0.996)).toBe("99.6%");
    expect(formatCachePercent(1)).toBe("100%");
    expect(formatCachePercent(1.2)).toBe("100%");
  });
});

describe("computeCacheHitMetrics", () => {
  it("computes latest and session cumulative cache hit rates for settled complete turns on the active provider thread", () => {
    const projection = makeProjection({
      activeProviderThreadId: PROVIDER_THREAD_A,
      providerThreads: [
        makeProviderThread(PROVIDER_THREAD_B, "archived"),
        makeProviderThread(PROVIDER_THREAD_A, "idle"),
      ],
      providerTurns: [
        // Retired provider thread turn should be excluded.
        makeProviderTurn("turn-old", {
          providerThreadId: PROVIDER_THREAD_B,
          turnTokenUsage: makeCompleteUsage({ inputTokens: 100_000, cachedInputTokens: 99_000 }),
        }),
        // Dropped prompt should be excluded.
        makeProviderTurn("turn-dropped", {
          promptDropped: true,
          turnTokenUsage: makeCompleteUsage({ inputTokens: 50_000, cachedInputTokens: 50_000 }),
        }),
        // Local slash command should be excluded.
        makeProviderTurn("turn-local", {
          turnTokenUsage: makeCompleteUsage({
            inputTokens: 1_000,
            cachedInputTokens: 1_000,
            localCommand: true,
          }),
        }),
        // Partial usage and running snapshots should be excluded from authoritative whole-turn cache accounting.
        makeProviderTurn("turn-partial", {
          turnTokenUsage: makePartialUsage("partial", {
            inputTokens: 40_000,
            cachedInputTokens: 40_000,
          }),
        }),
        makeProviderTurn("turn-running", {
          status: "running",
          completedAt: null,
          tokenUsage: {
            usedTokens: 30_000,
            inputTokens: 30_000,
            cachedInputTokens: 29_000,
            updatedAt: "2026-12-01T00:00:05.000Z",
          },
        }),
        // Turn 1: 0% cache hit (still counted as valid 0%).
        makeProviderTurn("turn-1", {
          turnTokenUsage: makeCompleteUsage({ inputTokens: 10_000, cachedInputTokens: 0 }),
        }),
        // Turn 2: 80% cache hit (with a different per-call context snapshot that must be ignored).
        makeProviderTurn("turn-2", {
          turnTokenUsage: makeCompleteUsage({ inputTokens: 20_000, cachedInputTokens: 16_000 }),
          tokenUsage: {
            usedTokens: 5_000,
            inputTokens: 5_000,
            cachedInputTokens: 500,
            updatedAt: "2026-12-01T00:00:06.000Z",
          },
        }),
      ],
    });

    const cache = computeCacheHitMetrics(projection);
    expect(cache).not.toBeNull();
    expect(cache?.turnCount).toBe(2);
    expect(cache?.latestHitRate).toBeCloseTo(0.8, 5);
    expect(cache?.latestCachedTokens).toBe(16_000);
    expect(cache?.latestInputTokens).toBe(20_000);
    expect(cache?.sessionHitRate).toBeCloseTo(16_000 / 30_000, 5);
    expect(cache?.sessionCachedTokens).toBe(16_000);
    expect(cache?.sessionInputTokens).toBe(30_000);
  });

  it("clamps cachedInputTokens to inputTokens and never falls back to per-call tokenUsage snapshots", () => {
    const snapshotOnly = makeProjection({
      providerTurns: [
        makeProviderTurn("turn-snapshot-only", {
          tokenUsage: {
            usedTokens: 5_000,
            inputTokens: 4_000,
            cachedInputTokens: 3_000,
            updatedAt: "2026-12-01T00:00:05.000Z",
          },
        }),
      ],
    });
    expect(computeCacheHitMetrics(snapshotOnly)).toBeNull();

    const clamped = makeProjection({
      providerTurns: [
        makeProviderTurn("turn-clamped", {
          turnTokenUsage: makeCompleteUsage({ inputTokens: 4_000, cachedInputTokens: 4_500 }),
        }),
      ],
    });
    const cache = computeCacheHitMetrics(clamped);
    expect(cache?.latestHitRate).toBe(1);
    expect(cache?.latestCachedTokens).toBe(4_000);
  });
});

describe("computeHistoricalTurnActiveMs", () => {
  it("merges overlapping reasoning & assistant intervals while excluding tool call pauses", () => {
    const turnId = ProviderTurnId.make("turn-tools");
    const turn = makeProviderTurn("turn-tools", {
      startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
      completedAt: DateTime.makeUnsafe("2026-12-01T00:00:15.000Z"),
    });
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      makeReasoningItem("r1", turnId, "thinking...", {
        startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.500Z"),
        completedAt: DateTime.makeUnsafe("2026-12-01T00:00:02.000Z"),
      }),
      makeAssistantItem("a1", turnId, "running tool", {
        startedAt: DateTime.makeUnsafe("2026-12-01T00:00:01.500Z"),
        completedAt: DateTime.makeUnsafe("2026-12-01T00:00:03.500Z"),
      }),
      makeCommandItem("t1", turnId),
      makeAssistantItem("a2", turnId, "done!", {
        startedAt: DateTime.makeUnsafe("2026-12-01T00:00:10.000Z"),
        completedAt: DateTime.makeUnsafe("2026-12-01T00:00:12.000Z"),
      }),
    ];

    // The whole turn counts hidden generation time while removing only the tool interval
    // that does not overlap visible output: 15s - (6s tool - 1.5s overlap) = 10.5s.
    expect(computeHistoricalTurnActiveMs(turn, items)).toBe(10_500);
  });

  it("subtracts bounded tool execution time from the whole turn", () => {
    const turn = makeProviderTurn("turn-wall", {
      startedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
      completedAt: DateTime.makeUnsafe("2026-12-01T00:00:04.000Z"),
    });
    expect(computeHistoricalTurnActiveMs(turn, [])).toBe(4_000);
    // The default tool interval (2s..8s) is clamped to the turn's 0s..4s interval.
    expect(computeHistoricalTurnActiveMs(turn, [makeCommandItem("t1", turn.id)])).toBe(2_000);
  });

  it("counts hidden reasoning and tool-call generation while excluding tool execution pauses", () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turn = makeProviderTurn("turn-codex-reasoning", {
      startedAt: DateTime.makeUnsafe(baseMs),
      completedAt: DateTime.makeUnsafe(baseMs + 66_300),
      turnTokenUsage: {
        ...makeCompleteUsage({ inputTokens: 20_000, outputTokens: 46_660 }),
        reasoningTokens: 30_000,
      },
    });
    const turnId = turn.id;
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      makeAssistantItem("summary", turnId, "brief summary", {
        startedAt: DateTime.makeUnsafe(baseMs + 31_500),
        completedAt: DateTime.makeUnsafe(baseMs + 33_000),
      }),
      {
        ...makeCommandItem("tool", turnId),
        startedAt: DateTime.makeUnsafe(baseMs + 35_000),
        completedAt: DateTime.makeUnsafe(baseMs + 43_000),
        updatedAt: DateTime.makeUnsafe(baseMs + 43_000),
      },
      makeAssistantItem("final", turnId, "final reply", {
        startedAt: DateTime.makeUnsafe(baseMs + 61_300),
        completedAt: DateTime.makeUnsafe(baseMs + 66_300),
      }),
    ];
    const tracker = createThreadTokenMetricsTracker();
    const runningProjection = (summary: string, final: string, nowMs: number) =>
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-codex-reasoning", {
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("summary", turnId, summary, {
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs + 31_500),
            completedAt: null,
            updatedAt: DateTime.makeUnsafe(nowMs),
            streaming: true,
          }),
          {
            ...makeCommandItem("tool", turnId),
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs + 35_000),
            completedAt: null,
            updatedAt: DateTime.makeUnsafe(nowMs),
          },
          makeAssistantItem("final", turnId, final, {
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs + 61_300),
            completedAt: null,
            updatedAt: DateTime.makeUnsafe(nowMs),
            streaming: true,
          }),
        ],
      });
    tracker.observe("env:reasoning-tool", runningProjection("", "", baseMs), baseMs);
    tracker.observe(
      "env:reasoning-tool",
      runningProjection("brief summary", "", baseMs + 31_500),
      baseMs + 31_500,
    );
    tracker.observe(
      "env:reasoning-tool",
      runningProjection("brief summary!", "", baseMs + 33_000),
      baseMs + 33_000,
    );
    tracker.observe(
      "env:reasoning-tool",
      runningProjection("brief summary!", "final reply", baseMs + 61_300),
      baseMs + 61_300,
    );
    const snapshot = tracker.observe(
      "env:reasoning-tool",
      makeProjection({ providerTurns: [turn], turnItems: items }),
      baseMs + 66_300,
    );

    // 66.3s turn - 8s tool execution = 58.3s; hidden reasoning and tool-argument
    // generation gaps remain in the denominator, yielding about 800 tok/s.
    const expectedRate = 46_660 / 58.3;
    expect(snapshot?.averageIsExact).toBe(true);
    expect(snapshot?.averageTokPerSec).toBeCloseTo(expectedRate, 3);
    expect(snapshot?.ttftMs).toBe(31_500);
    expect(snapshot?.peakIsExact).toBe(true);
    expect(snapshot?.peakTokPerSec).toBeCloseTo(expectedRate, 3);
  });

  it("deducts prefill TTFT only when reasoningTokens is explicitly 0", () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const runScenario = (reasoningTokens: number | undefined, key: string) => {
      const tracker = createThreadTokenMetricsTracker();
      const turnId = ProviderTurnId.make(`turn-prefill-${key}`);
      const turn = (status: "running" | "completed", text: string) =>
        makeProjection({
          providerTurns: [
            makeProviderTurn(`turn-prefill-${key}`, {
              status,
              startedAt: DateTime.makeUnsafe(baseMs),
              completedAt: status === "running" ? null : DateTime.makeUnsafe(baseMs + 10_000),
              ...(status === "completed"
                ? {
                    turnTokenUsage: makeCompleteUsage({
                      inputTokens: 2_000,
                      outputTokens: 600,
                      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
                    }),
                  }
                : {}),
            }),
          ],
          turnItems: [
            makeAssistantItem(`prefill-${key}`, turnId, text, {
              status,
              startedAt: DateTime.makeUnsafe(baseMs + (text.length > 0 ? 4_000 : 0)),
              completedAt: status === "running" ? null : DateTime.makeUnsafe(baseMs + 10_000),
              updatedAt: DateTime.makeUnsafe(baseMs + (text.length > 0 ? 6_000 : 0)),
              streaming: status === "running",
            }),
          ],
        });

      tracker.observe(`env:prefill-${key}`, turn("running", ""), baseMs);
      tracker.observe(`env:prefill-${key}`, turn("running", "first chunk"), baseMs + 4_000);
      tracker.observe(
        `env:prefill-${key}`,
        turn("running", "first chunk and more"),
        baseMs + 6_000,
      );
      return tracker.observe(
        `env:prefill-${key}`,
        turn("completed", "first chunk and more"),
        baseMs + 10_000,
      );
    };

    const explicitZero = runScenario(0, "zero");
    expect(explicitZero?.ttftMs).toBe(4_000);
    expect(explicitZero?.averageTokPerSec).toBeCloseTo(100, 4);

    // When a provider omits reasoningTokens (undefined), keep the full turn wall time so
    // unstreamed hidden thinking is never subtracted as pure prefill.
    const unknownReasoning = runScenario(undefined, "unknown");
    expect(unknownReasoning?.ttftMs).toBe(4_000);
    expect(unknownReasoning?.averageTokPerSec).toBeCloseTo(60, 4);
  });

  it("does not let a tiny exact turn spike the historical peak", () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turn = makeProviderTurn("turn-tiny", {
      startedAt: DateTime.makeUnsafe(baseMs),
      completedAt: DateTime.makeUnsafe(baseMs + 400),
      turnTokenUsage: makeCompleteUsage({ inputTokens: 100, outputTokens: 100 }),
    });
    const snapshot = createThreadTokenMetricsTracker().observe(
      "env:tiny",
      makeProjection({ providerTurns: [turn] }),
      baseMs + 400,
    );
    expect(snapshot?.averageTokPerSec).toBeCloseTo(250, 4);
    expect(snapshot?.peakTokPerSec).toBeNull();
    expect(snapshot?.peakIsExact).toBe(false);
  });

  it("pairs live estimated output only with visible streaming duration", () => {
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const tracker = createThreadTokenMetricsTracker();
    const turnId = ProviderTurnId.make("turn-live-estimated");
    const buildRunning = (text: string) =>
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-live-estimated", {
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("live-estimated", turnId, text, {
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs),
            completedAt: null,
            streaming: true,
          }),
        ],
      });

    tracker.observe("env:estimated", buildRunning(""), baseMs);
    tracker.observe("env:estimated", buildRunning("a".repeat(40)), baseMs + 1_000);
    const snapshot = tracker.observe(
      "env:estimated",
      buildRunning("a".repeat(100)),
      baseMs + 3_000,
    );

    expect(snapshot?.averageIsExact).toBe(false);
    expect(snapshot?.activeGenerationMs).toBe(2_000);
    expect(snapshot?.totalOutputTokens).toBeCloseTo(estimateTextTokens("a".repeat(100)), 4);
    expect(snapshot?.averageTokPerSec).toBeCloseTo((snapshot?.totalOutputTokens ?? 0) / 2, 4);
  });
});

describe("createThreadTokenMetricsTracker", () => {
  it("baselines existing text on first observation so switching threads never spikes", () => {
    const tracker = createThreadTokenMetricsTracker();
    const turnId = ProviderTurnId.make("turn-existing");
    const projection = makeProjection({
      providerTurns: [
        makeProviderTurn("turn-existing", {
          status: "running",
          completedAt: null,
        }),
      ],
      turnItems: [
        makeAssistantItem("a1", turnId, "a".repeat(2_000), {
          status: "running",
          completedAt: null,
          streaming: true,
        }),
      ],
    });

    const initial = tracker.observe("env:t1", projection, 10_000);
    expect(initial).toBeNull();
  });

  it("never treats per-call tokenUsage snapshots, partial usage, or zero-output fallthrough as exact whole-turn output", () => {
    const tracker = createThreadTokenMetricsTracker();
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");

    const projection = makeProjection({
      providerTurns: [
        // Authoritative 0 outputTokens must NOT fall through to tokenUsage.outputTokens = 500.
        makeProviderTurn("turn-zero", {
          startedAt: DateTime.makeUnsafe(baseMs),
          completedAt: DateTime.makeUnsafe(baseMs + 2_000),
          turnTokenUsage: makeCompleteUsage({ inputTokens: 1_000, outputTokens: 0 }),
          tokenUsage: {
            usedTokens: 1_500,
            inputTokens: 1_000,
            outputTokens: 500,
            updatedAt: "2026-12-01T00:00:02.000Z",
          },
        }),
        // Partial usage must NOT be treated as exact whole-turn output.
        makeProviderTurn("turn-partial", {
          startedAt: DateTime.makeUnsafe(baseMs + 3_000),
          completedAt: DateTime.makeUnsafe(baseMs + 5_000),
          turnTokenUsage: makePartialUsage("partial", { inputTokens: 2_000, outputTokens: 400 }),
        }),
        // Running turn with per-call tokenUsage snapshot must NOT enter exact accounting.
        makeProviderTurn("turn-running", {
          status: "running",
          startedAt: DateTime.makeUnsafe(baseMs + 6_000),
          completedAt: null,
          tokenUsage: {
            usedTokens: 3_000,
            inputTokens: 2_500,
            outputTokens: 500,
            updatedAt: "2026-12-01T00:00:08.000Z",
          },
        }),
      ],
    });

    expect(tracker.observe("env:t1", projection, baseMs + 8_000)).toBeNull();
  });

  it("uses persisted whole-turn interval (not partial live duration) and suppresses TTFT when attached mid-turn or detached during generation", () => {
    const tracker = createThreadTokenMetricsTracker();
    const turnStartMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turnId = ProviderTurnId.make("turn-mid");

    const buildRunning = (text: string) =>
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-mid", {
            status: "running",
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("a1", turnId, text, {
            status: "running",
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: null,
            updatedAt: DateTime.makeUnsafe(turnStartMs + 9_600),
            streaming: true,
          }),
        ],
      });

    // Attach at 9.0s when 500 chars are already streamed.
    expect(
      tracker.observe("env:t1", buildRunning("a".repeat(500)), turnStartMs + 9_000),
    ).toBeNull();

    // Observe two tail chunks at 9.2s and 9.6s (only 400ms live duration).
    const c1 = tracker.observe("env:t1", buildRunning("a".repeat(560)), turnStartMs + 9_200);
    expect(c1?.ttftMs).toBeNull();
    const c2 = tracker.observe("env:t1", buildRunning("a".repeat(620)), turnStartMs + 9_600);
    expect(c2?.ttftMs).toBeNull();

    // Settle at 10.0s with 1,000 exact output tokens -> MUST divide by persisted 10s (100 tok/s), NOT 0.4s (2500 tok/s).
    const settled = tracker.observe(
      "env:t1",
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-mid", {
            status: "completed",
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: DateTime.makeUnsafe(turnStartMs + 10_000),
            turnTokenUsage: makeCompleteUsage({
              inputTokens: 10_000,
              cachedInputTokens: 8_000,
              outputTokens: 1_000,
            }),
          }),
        ],
        turnItems: [
          makeAssistantItem("a1", turnId, "a".repeat(620), {
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: DateTime.makeUnsafe(turnStartMs + 10_000),
            updatedAt: DateTime.makeUnsafe(turnStartMs + 10_000),
          }),
        ],
      }),
      turnStartMs + 10_000,
    );

    expect(settled?.averageIsExact).toBe(true);
    expect(settled?.averageTokPerSec).toBeCloseTo(100, 4);
    expect(settled?.ttftMs).toBeNull();

    // Also verify detaching and reattaching mid-turn invalidates partial live calibration.
    const turn2StartMs = turnStartMs + 20_000;
    const turn2Id = ProviderTurnId.make("turn-detached");
    const buildTurn2 = (text: string) =>
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-detached", {
            status: "running",
            startedAt: DateTime.makeUnsafe(turn2StartMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("a2", turn2Id, text, {
            status: "running",
            startedAt: DateTime.makeUnsafe(turn2StartMs),
            completedAt: null,
            streaming: true,
          }),
        ],
      });

    tracker.observe("env:t2", buildTurn2(""), turn2StartMs);
    tracker.observe("env:t2", buildTurn2("a".repeat(40)), turn2StartMs + 300);
    tracker.observe("env:t2", buildTurn2("a".repeat(80)), turn2StartMs + 700);
    // Panel closes at 700ms and reopens at 9.2s after text grew while detached.
    tracker.markDetached("env:t2", turn2StartMs + 700);
    tracker.observe("env:t2", buildTurn2("a".repeat(800)), turn2StartMs + 9_200);
    tracker.observe("env:t2", buildTurn2("a".repeat(860)), turn2StartMs + 9_600);
    const settled2 = tracker.observe(
      "env:t2",
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-detached", {
            status: "completed",
            startedAt: DateTime.makeUnsafe(turn2StartMs),
            completedAt: DateTime.makeUnsafe(turn2StartMs + 10_000),
            turnTokenUsage: makeCompleteUsage({ inputTokens: 5_000, outputTokens: 1_000 }),
          }),
        ],
        turnItems: [
          makeAssistantItem("a2", turn2Id, "a".repeat(860), {
            startedAt: DateTime.makeUnsafe(turn2StartMs),
            completedAt: DateTime.makeUnsafe(turn2StartMs + 10_000),
            updatedAt: DateTime.makeUnsafe(turn2StartMs + 10_000),
          }),
        ],
      }),
      turn2StartMs + 10_000,
    );
    expect(settled2?.averageTokPerSec).toBeCloseTo(100, 4);
  });

  it("retains estimated output across tool pauses and after uncalibrated turns finish", () => {
    const tracker = createThreadTokenMetricsTracker();
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turn1 = makeProviderTurn("turn-1", {
      startedAt: DateTime.makeUnsafe(baseMs),
      completedAt: DateTime.makeUnsafe(baseMs + 2_000),
      turnTokenUsage: makeCompleteUsage({ inputTokens: 2_000, outputTokens: 100 }),
    });
    const turn2Id = ProviderTurnId.make("turn-2");

    const buildWithTurn2 = (
      status: OrchestrationV2ProviderTurn["status"],
      text: string,
      usage?: TurnTokenUsage,
    ) =>
      makeProjection({
        providerTurns: [
          turn1,
          makeProviderTurn("turn-2", {
            status,
            startedAt: DateTime.makeUnsafe(baseMs + 5_000),
            completedAt: status === "running" ? null : DateTime.makeUnsafe(baseMs + 12_000),
            ...(usage !== undefined ? { turnTokenUsage: usage } : {}),
          }),
        ],
        turnItems: [
          makeAssistantItem("a2", turn2Id, text, {
            status: status === "running" ? "running" : "completed",
            completedAt: status === "running" ? null : DateTime.makeUnsafe(baseMs + 12_000),
            streaming: status === "running",
          }),
        ],
      });

    // Baseline with settled turn-1 (100 exact tokens) + empty running turn-2.
    const initial = tracker.observe("env:t1", buildWithTurn2("running", ""), baseMs + 5_000);
    expect(initial?.totalOutputTokens).toBe(100);
    expect(initial?.averageIsExact).toBe(true);

    // Stream 200 latin chars (~56 tokens) over 1s.
    tracker.observe("env:t1", buildWithTurn2("running", "a".repeat(100)), baseMs + 5_500);
    const streaming = tracker.observe(
      "env:t1",
      buildWithTurn2("running", "a".repeat(200)),
      baseMs + 6_500,
    );
    expect(streaming?.isStreaming).toBe(true);
    expect(streaming?.totalOutputTokens).toBe(156);
    expect(streaming?.averageIsExact).toBe(false);

    // Tool pause (> 2s with no new deltas): isStreaming becomes false, but 56 tokens MUST remain included.
    const paused = tracker.observe(
      "env:t1",
      buildWithTurn2("running", "a".repeat(200)),
      baseMs + 10_000,
    );
    expect(paused?.isStreaming).toBe(false);
    expect(paused?.totalOutputTokens).toBe(156);
    expect(paused?.averageIsExact).toBe(false);

    // Turn finishes with unavailable usage: 56 estimated tokens MUST still remain included.
    const finishedUnavailable = tracker.observe(
      "env:t1",
      buildWithTurn2("completed", "a".repeat(200), makePartialUsage("unavailable")),
      baseMs + 12_000,
    );
    expect(finishedUnavailable?.totalOutputTokens).toBe(156);
    expect(finishedUnavailable?.averageIsExact).toBe(false);
  });

  it("resets peak and sparkline when the active provider thread changes", () => {
    const tracker = createThreadTokenMetricsTracker();
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turnAId = ProviderTurnId.make("turn-a");

    const buildA = (text: string) =>
      makeProjection({
        activeProviderThreadId: PROVIDER_THREAD_A,
        providerThreads: [makeProviderThread(PROVIDER_THREAD_A, "active")],
        providerTurns: [
          makeProviderTurn("turn-a", {
            providerThreadId: PROVIDER_THREAD_A,
            status: "running",
            startedAt: DateTime.makeUnsafe(baseMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("a1", turnAId, text, {
            providerThreadId: PROVIDER_THREAD_A,
            status: "running",
            completedAt: null,
            streaming: true,
          }),
        ],
      });

    tracker.observe("env:t1", buildA(""), baseMs);
    tracker.observe("env:t1", buildA("a".repeat(120)), baseMs + 400);
    const fastA = tracker.observe("env:t1", buildA("a".repeat(320)), baseMs + 1_200);
    expect(fastA?.peakTokPerSec).toBeGreaterThan(50);
    expect((fastA?.sparkline.length ?? 0) > 0).toBe(true);

    // Switch application thread to Provider B with a slow historical turn (1 tok/s).
    const switchedToB = tracker.observe(
      "env:t1",
      makeProjection({
        activeProviderThreadId: PROVIDER_THREAD_B,
        providerThreads: [
          makeProviderThread(PROVIDER_THREAD_A, "archived"),
          makeProviderThread(PROVIDER_THREAD_B, "active"),
        ],
        providerTurns: [
          makeProviderTurn("turn-b", {
            providerThreadId: PROVIDER_THREAD_B,
            startedAt: DateTime.makeUnsafe(baseMs + 2_000),
            completedAt: DateTime.makeUnsafe(baseMs + 12_000),
            turnTokenUsage: makeCompleteUsage({ inputTokens: 1_000, outputTokens: 10 }),
          }),
        ],
      }),
      baseMs + 12_000,
    );

    expect(switchedToB?.averageTokPerSec).toBeCloseTo(1, 4);
    expect(switchedToB?.peakTokPerSec).toBeCloseTo(1, 4);
    expect(switchedToB?.peakIsExact).toBe(true);
    expect(switchedToB?.sparkline).toEqual([]);
  });

  it("tracks live sliding-window speed, gates peak, excludes tool pauses, decays stale streams, and calibrates on exact outputTokens", () => {
    const tracker = createThreadTokenMetricsTracker();
    const turnStartMs = Date.parse("2026-12-01T00:00:00.000Z");
    const turnId = ProviderTurnId.make("turn-live");

    const buildRunning = (text: string, planMarkdown?: string) =>
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-live", {
            status: "running",
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: null,
          }),
        ],
        turnItems: [
          makeAssistantItem("a1", turnId, text, {
            status: "running",
            completedAt: null,
            streaming: true,
          }),
          ...(planMarkdown !== undefined ? [makePlanItem("p1", turnId, planMarkdown)] : []),
        ],
      });

    expect(tracker.observe("env:t1", buildRunning(""), turnStartMs)).toBeNull();

    const s1 = tracker.observe("env:t1", buildRunning("a".repeat(20)), turnStartMs + 500);
    expect(s1?.isStreaming).toBe(true);
    expect(s1?.ttftMs).toBe(500);
    expect(s1?.currentTokPerSec).toBeGreaterThan(0);
    expect(s1?.peakTokPerSec).toBeNull();

    const s2 = tracker.observe("env:t1", buildRunning("a".repeat(80)), turnStartMs + 900);
    expect(s2?.isStreaming).toBe(true);
    expect(s2?.peakTokPerSec).toBeNull();

    const s3 = tracker.observe("env:t1", buildRunning("a".repeat(160)), turnStartMs + 1_300);
    expect(s3?.isStreaming).toBe(true);
    expect(s3?.peakTokPerSec).not.toBeNull();
    expect(s3?.peakIsExact).toBe(false);
    expect(s3?.averageTokPerSec).not.toBeNull();
    expect(s3?.averageIsExact).toBe(false);
    expect(s3?.sparkline.length).toBeGreaterThanOrEqual(2);

    const duringToolPause = tracker.observe(
      "env:t1",
      buildRunning("a".repeat(160)),
      turnStartMs + 5_000,
    );
    expect(duringToolPause?.isStreaming).toBe(false);
    expect(duringToolPause?.currentTokPerSec).toBeNull();
    expect(duringToolPause?.activeGenerationMs).toBe(800);

    const resumed = tracker.observe(
      "env:t1",
      buildRunning("a".repeat(160), "Step one plan details"),
      turnStartMs + 5_200,
    );
    expect(resumed?.isStreaming).toBe(true);
    expect(resumed?.activeGenerationMs).toBe(800);

    const resumedNext = tracker.observe(
      "env:t1",
      buildRunning("a".repeat(160), "Step one plan details and more markdown"),
      turnStartMs + 5_600,
    );
    expect(resumedNext?.activeGenerationMs).toBe(1_200);

    const settled = tracker.observe(
      "env:t1",
      makeProjection({
        providerTurns: [
          makeProviderTurn("turn-live", {
            status: "completed",
            startedAt: DateTime.makeUnsafe(turnStartMs),
            completedAt: DateTime.makeUnsafe(turnStartMs + 6_000),
            turnTokenUsage: makeCompleteUsage({
              inputTokens: 10_000,
              cachedInputTokens: 8_500,
              outputTokens: 120,
            }),
          }),
        ],
        turnItems: [
          makeAssistantItem("a1", turnId, "a".repeat(160)),
          makePlanItem("p1", turnId, "Step one plan details and more markdown", {
            status: "completed",
            streaming: false,
          }),
          {
            ...makeCommandItem("tool-pause", turnId),
            startedAt: DateTime.makeUnsafe(turnStartMs + 1_300),
            completedAt: DateTime.makeUnsafe(turnStartMs + 5_000),
            updatedAt: DateTime.makeUnsafe(turnStartMs + 5_000),
          },
        ],
      }),
      turnStartMs + 6_000,
    );

    expect(settled?.isStreaming).toBe(false);
    expect(settled?.averageIsExact).toBe(true);
    expect(settled?.averageTokPerSec).toBeCloseTo(120 / 4, 4);
    expect(settled?.totalOutputTokens).toBe(120);
    expect(settled?.totalOutputIsExact).toBe(true);
    expect(settled?.cache?.latestHitRate).toBeCloseTo(0.85, 5);
  });

  it("handles large historical conversations in linear time and isolates LRU threads", () => {
    const tracker = createThreadTokenMetricsTracker();
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");

    const turns: OrchestrationV2ProviderTurn[] = [];
    const items: OrchestrationV2TurnItem[] = [];
    for (let i = 0; i < 500; i += 1) {
      const start = baseMs + i * 5_000;
      const end = start + 2_000;
      const turnId = ProviderTurnId.make(`hist-${i}`);
      turns.push(
        makeProviderTurn(`hist-${i}`, {
          ordinal: i + 1,
          startedAt: DateTime.makeUnsafe(start),
          completedAt: DateTime.makeUnsafe(end),
          turnTokenUsage: makeCompleteUsage({
            inputTokens: 1_000,
            cachedInputTokens: 800,
            outputTokens: 100,
          }),
        }),
      );
      items.push(
        makeAssistantItem(`hist-item-${i}`, turnId, "response", {
          startedAt: DateTime.makeUnsafe(start),
          completedAt: DateTime.makeUnsafe(end),
          updatedAt: DateTime.makeUnsafe(end),
        }),
      );
    }

    let itemReads = 0;
    const trackedItems = new Proxy(items, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) {
          itemReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const largeProjection = makeProjection({ providerTurns: turns, turnItems: trackedItems });
    const snap = tracker.observe("env:large", largeProjection, baseMs + 3_000_000);
    const readsAfterInitial = itemReads;
    const repeat = tracker.observe("env:large", largeProjection, baseMs + 3_000_300);
    const readsOnDecayTick = itemReads - readsAfterInitial;

    expect(snap?.averageTokPerSec).toBeCloseTo(50, 4);
    expect(snap?.cache?.turnCount).toBe(500);
    expect(repeat?.averageTokPerSec).toBeCloseTo(50, 4);
    // Linear grouping (baseline + single grouping pass = 1,000 reads, not 250,500 quadratic scans).
    expect(readsAfterInitial).toBeLessThanOrEqual(1_500);
    // Unchanged projection (e.g., 300ms decay tick) reuses cached summary with zero item reads.
    expect(readsOnDecayTick).toBe(0);

    // Also verify LRU eviction beyond 16 threads.
    for (let i = 0; i < 20; i += 1) {
      const s = tracker.observe(
        `env:lru-${i}`,
        makeProjection({
          providerTurns: [
            makeProviderTurn("turn-1", {
              startedAt: DateTime.makeUnsafe(baseMs),
              completedAt: DateTime.makeUnsafe(baseMs + 2_000),
              turnTokenUsage: makeCompleteUsage({ inputTokens: 1_000, outputTokens: 200 }),
            }),
          ],
        }),
        baseMs + 2_000,
      );
      expect(s?.averageTokPerSec).toBeCloseTo(100, 4);
    }
  });
});
