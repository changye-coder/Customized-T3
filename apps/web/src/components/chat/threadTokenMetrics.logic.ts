import {
  isDeliveredProviderTurn,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderThreadId,
  type ProviderTurnId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

const CJK_CHAR_RE =
  /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/u;
const WHITESPACE_CHAR_RE = /\s/u;

const SLIDING_WINDOW_MS = 1_000;
const MIN_WINDOW_SPAN_MS = 250;
const GENERATION_GAP_CAP_MS = 2_500;
const STALE_LIVE_MS = 1_500;
const MIN_PEAK_DURATION_MS = 600;
const MIN_PEAK_TOKENS = 8;
const MIN_AVG_DURATION_MS = 250;
const SPARKLINE_SAMPLE_INTERVAL_MS = 200;
const MAX_SPARKLINE_POINTS = 24;
const MAX_TRACKED_THREADS = 16;

interface DeltaSample {
  readonly atMs: number;
  readonly tokens: number;
}

interface TurnLiveState {
  estimatedTokens: number;
  activeGenerationMs: number;
  lastDeltaAtMs: number | null;
  burstStartMs: number | null;
  burstTokens: number;
  firstDeltaAtMs: number | null;
  ttftMs: number | null;
  /**
   * True only when this turn has been continuously observed from before its first output token.
   * Mid-turn attach or detachment gaps mark this false so partial live duration is never paired
   * with authoritative whole-turn outputTokens or reported as TTFT.
   */
  observedFromStart: boolean;
}

interface CompletedTurnActiveMsCacheEntry {
  readonly itemCount: number;
  readonly maxUpdatedAtMs: number;
  readonly startedAtMs: number | null;
  readonly completedAtMs: number | null;
  readonly durationParts: TurnDurationParts;
}

interface TurnDurationParts {
  readonly mergedStreamableMs: number;
  readonly wallModelMs: number | null;
  readonly hasNonGenerationWork: boolean;
}

interface TurnSummaryCache {
  readonly turns: ReadonlyArray<OrchestrationV2ProviderTurn>;
  readonly runningTurn: OrchestrationV2ProviderTurn | null;
  readonly exactOutputSum: number;
  readonly exactDurationMsSum: number;
  readonly hasAnyCompleteExactOutput: boolean;
  readonly totalCompleteExactOutputTokens: number;
  readonly maxHistoricalTurnRate: number | null;
  readonly uncalibratedEstOutputSum: number;
  readonly uncalibratedEstDurationMsSum: number;
  readonly latestTtftMs: number | null;
  readonly cache: CacheHitMetrics | null;
}

interface ThreadMetricsState {
  readonly itemCharCounts: Map<string, number>;
  readonly turnStates: Map<ProviderTurnId, TurnLiveState>;
  readonly completedTurnActiveMs: Map<ProviderTurnId, CompletedTurnActiveMsCacheEntry>;
  readonly windowSamples: DeltaSample[];
  readonly sparkline: number[];
  lastSparklineSampleAtMs: number;
  peakLiveTokPerSec: number | null;
  activeTurnId: ProviderTurnId | null;
  activeProviderThreadId: ProviderThreadId | null;
  initialized: boolean;
  detachedAtMs: number | null;
  lastProjection: OrchestrationV2ThreadProjection | null;
  lastTurnSummary: TurnSummaryCache | null;
}

export interface CacheHitMetrics {
  /** Cache hit ratio (0..1) for the most recent settled turn with complete cache counters. */
  readonly latestHitRate: number;
  readonly latestCachedTokens: number;
  readonly latestInputTokens: number;
  /** Cumulative cache hit ratio (0..1) across settled turns of the active provider thread. */
  readonly sessionHitRate: number;
  readonly sessionCachedTokens: number;
  readonly sessionInputTokens: number;
  readonly turnCount: number;
}

export interface ThreadTokenMetricsSnapshot {
  readonly isStreaming: boolean;
  /** Live sliding-window output tok/s while actively generating; null when idle or waiting on tools. */
  readonly currentTokPerSec: number | null;
  /** Average output tok/s (exact provider outputTokens when all included turns are complete, else estimated). */
  readonly averageTokPerSec: number | null;
  readonly averageIsExact: boolean;
  /** Peak output tok/s observed in live sliding windows (or max per-turn exact rate if historical). */
  readonly peakTokPerSec: number | null;
  readonly peakIsExact: boolean;
  /** Recent live tok/s readings for a compact sparkline. */
  readonly sparkline: ReadonlyArray<number>;
  readonly totalOutputTokens: number | null;
  readonly totalOutputIsExact: boolean;
  readonly activeGenerationMs: number;
  readonly ttftMs: number | null;
  readonly cache: CacheHitMetrics | null;
}

/**
 * Estimates output tokens for a streamed text delta across mixed CJK, Latin, and code.
 * Used only for live mid-turn throughput and uncalibrated turns without complete provider counters.
 */
export function estimateTextTokens(text: string): number {
  if (text.length === 0) return 0;
  let tokens = 0;
  for (const ch of text) {
    if (CJK_CHAR_RE.test(ch)) {
      tokens += 0.65;
    } else if (WHITESPACE_CHAR_RE.test(ch)) {
      tokens += 0.08;
    } else {
      tokens += 0.28;
    }
  }
  return tokens;
}

function activeProviderThreadIdOf(
  projection: Pick<OrchestrationV2ThreadProjection, "providerThreads"> & {
    readonly thread?: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
  },
): ProviderThreadId | null {
  const threadActive = projection.thread?.activeProviderThreadId ?? null;
  if (threadActive !== null) {
    return threadActive;
  }
  for (let index = projection.providerThreads.length - 1; index >= 0; index -= 1) {
    const candidate = projection.providerThreads[index];
    if (candidate && candidate.status === "active") {
      return candidate.id;
    }
  }
  const latest = projection.providerThreads[projection.providerThreads.length - 1];
  return latest?.id ?? null;
}

function relevantProviderTurns(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "providerThreads"> & {
    readonly thread?: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
  },
): ReadonlyArray<OrchestrationV2ProviderTurn> {
  const activeThreadId = activeProviderThreadIdOf(projection);
  return projection.providerTurns.filter((turn) => {
    if (!isDeliveredProviderTurn(turn)) return false;
    if (turn.turnTokenUsage?.localCommand === true) return false;
    if (activeThreadId !== null && turn.providerThreadId !== activeThreadId) return false;
    return true;
  });
}

/**
 * Extracts authoritative whole-turn cache counters only from settled turns with complete
 * `turnTokenUsage`. Never falls back to per-call `tokenUsage` context snapshots, which only
 * reflect a single model call within a multi-step tool turn.
 */
function extractCompleteTurnCacheCounters(
  turn: OrchestrationV2ProviderTurn,
): { readonly inputTokens: number; readonly cachedInputTokens: number } | null {
  if (turn.status === "running") return null;
  const perTurn = turn.turnTokenUsage;
  if (
    perTurn !== undefined &&
    perTurn.usageStatus === "complete" &&
    perTurn.inputTokens > 0 &&
    perTurn.cachedInputTokens !== undefined
  ) {
    return {
      inputTokens: perTurn.inputTokens,
      cachedInputTokens: Math.max(0, Math.min(perTurn.cachedInputTokens, perTurn.inputTokens)),
    };
  }
  return null;
}

/**
 * Extracts authoritative whole-turn output tokens only from settled turns with complete
 * `turnTokenUsage`. Preserves `0` as a valid authoritative value and never falls back to
 * per-call `tokenUsage` snapshots or partial counters.
 */
function extractCompleteTurnOutputTokens(turn: OrchestrationV2ProviderTurn): number | null {
  if (turn.status === "running") return null;
  const perTurn = turn.turnTokenUsage;
  if (perTurn !== undefined && perTurn.usageStatus === "complete") {
    return Math.max(0, perTurn.outputTokens);
  }
  return null;
}

/**
 * Computes exact latest-turn and session-cumulative prompt cache hit rates from settled provider
 * turns with complete whole-turn usage counters.
 */
export function computeCacheHitMetrics(
  projection: Pick<OrchestrationV2ThreadProjection, "providerTurns" | "providerThreads"> & {
    readonly thread?: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
  },
): CacheHitMetrics | null {
  return computeCacheHitMetricsFromTurns(relevantProviderTurns(projection));
}

function computeCacheHitMetricsFromTurns(
  turns: ReadonlyArray<OrchestrationV2ProviderTurn>,
): CacheHitMetrics | null {
  let sessionInputTokens = 0;
  let sessionCachedTokens = 0;
  let latestInputTokens = 0;
  let latestCachedTokens = 0;
  let turnCount = 0;

  for (const turn of turns) {
    const counters = extractCompleteTurnCacheCounters(turn);
    if (counters === null) continue;
    sessionInputTokens += counters.inputTokens;
    sessionCachedTokens += counters.cachedInputTokens;
    latestInputTokens = counters.inputTokens;
    latestCachedTokens = counters.cachedInputTokens;
    turnCount += 1;
  }

  if (turnCount === 0 || sessionInputTokens <= 0 || latestInputTokens <= 0) {
    return null;
  }

  return {
    latestHitRate: Math.max(0, Math.min(1, latestCachedTokens / latestInputTokens)),
    latestCachedTokens,
    latestInputTokens,
    sessionHitRate: Math.max(0, Math.min(1, sessionCachedTokens / sessionInputTokens)),
    sessionCachedTokens,
    sessionInputTokens,
    turnCount,
  };
}

function getStreamableItemText(
  item: OrchestrationV2TurnItem,
): { readonly text: string; readonly streaming: boolean } | null {
  if (item.type === "assistant_message" || item.type === "reasoning") {
    return { text: item.text, streaming: item.streaming };
  }
  if (item.type === "proposed_plan") {
    return { text: item.markdown, streaming: item.streaming };
  }
  return null;
}

function isNonGenerationWorkItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "command_execution" ||
    item.type === "dynamic_tool" ||
    item.type === "file_change" ||
    item.type === "file_search" ||
    item.type === "web_search" ||
    item.type === "approval_request" ||
    item.type === "user_input_request" ||
    item.type === "secret_request" ||
    item.type === "link_request" ||
    item.type === "feedback_request" ||
    item.type === "handoff_request" ||
    item.type === "subagent"
  );
}

function mergeIntervalRanges(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length === 0) return [];
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  let [currentStart, currentEnd] = intervals[0]!;
  for (let index = 1; index < intervals.length; index += 1) {
    const [start, end] = intervals[index]!;
    if (start <= currentEnd) {
      currentEnd = Math.max(currentEnd, end);
    } else {
      merged.push([currentStart, currentEnd]);
      currentStart = start;
      currentEnd = end;
    }
  }
  merged.push([currentStart, currentEnd]);
  return merged;
}

function intervalDuration(intervals: ReadonlyArray<[number, number]>): number {
  return intervals.reduce((total, [start, end]) => total + end - start, 0);
}

function computeTurnDurationParts(
  turn: OrchestrationV2ProviderTurn,
  itemsForTurn: ReadonlyArray<OrchestrationV2TurnItem>,
): TurnDurationParts {
  const streamableIntervals: Array<[number, number]> = [];
  const nonGenerationIntervals: Array<[number, number]> = [];
  let hasNonGenerationWork = false;
  const turnStartMs = turn.startedAt === null ? null : DateTime.toEpochMillis(turn.startedAt);
  const turnEndMs = turn.completedAt === null ? null : DateTime.toEpochMillis(turn.completedAt);

  for (const item of itemsForTurn) {
    if (getStreamableItemText(item) !== null || isNonGenerationWorkItem(item)) {
      const isStreamable = getStreamableItemText(item) !== null;
      if (!isStreamable) hasNonGenerationWork = true;
      if (item.startedAt === null) continue;
      let startMs = DateTime.toEpochMillis(item.startedAt);
      const endDateTime = item.completedAt ?? item.updatedAt;
      let endMs = DateTime.toEpochMillis(endDateTime);
      if (turnStartMs !== null && turnEndMs !== null) {
        startMs = Math.max(startMs, turnStartMs);
        endMs = Math.min(endMs, turnEndMs);
      }
      if (endMs > startMs) {
        (isStreamable ? streamableIntervals : nonGenerationIntervals).push([startMs, endMs]);
      }
    }
  }

  const mergedStreamable = mergeIntervalRanges(streamableIntervals);
  const mergedNonGeneration = mergeIntervalRanges(nonGenerationIntervals);
  const mergedStreamableMs = intervalDuration(mergedStreamable);
  let nonGenPauseMs = 0;
  let streamableIndex = 0;
  for (const [workStart, workEnd] of mergedNonGeneration) {
    let unstreamedMs = workEnd - workStart;
    while (
      streamableIndex < mergedStreamable.length &&
      mergedStreamable[streamableIndex]![1] <= workStart
    ) {
      streamableIndex += 1;
    }
    let overlapIndex = streamableIndex;
    while (overlapIndex < mergedStreamable.length) {
      const [streamStart, streamEnd] = mergedStreamable[overlapIndex]!;
      if (streamStart >= workEnd) break;
      unstreamedMs -= Math.max(0, Math.min(workEnd, streamEnd) - Math.max(workStart, streamStart));
      if (streamEnd <= workEnd) {
        overlapIndex += 1;
      } else {
        break;
      }
    }
    streamableIndex = overlapIndex;
    nonGenPauseMs += Math.max(0, unstreamedMs);
  }

  const wallModelMs =
    turnStartMs !== null && turnEndMs !== null && turnEndMs >= turnStartMs
      ? Math.max(0, turnEndMs - turnStartMs - nonGenPauseMs)
      : null;
  return { mergedStreamableMs, wallModelMs, hasNonGenerationWork };
}

function resolveModelActiveMs(
  turn: OrchestrationV2ProviderTurn,
  parts: TurnDurationParts,
  liveState: TurnLiveState | undefined,
): number | null {
  const completeLiveMs =
    liveState?.observedFromStart && liveState.activeGenerationMs >= MIN_AVG_DURATION_MS
      ? liveState.activeGenerationMs
      : null;
  if (parts.wallModelMs === null) {
    return Math.max(parts.mergedStreamableMs, completeLiveMs ?? 0) || null;
  }

  const hasExplicitZeroReasoning = turn.turnTokenUsage?.reasoningTokens === 0;
  if (
    hasExplicitZeroReasoning &&
    !parts.hasNonGenerationWork &&
    liveState?.observedFromStart &&
    liveState.ttftMs !== null
  ) {
    const prefillDeductedMs = Math.max(0, parts.wallModelMs - liveState.ttftMs);
    return Math.max(parts.mergedStreamableMs, completeLiveMs ?? 0, prefillDeductedMs) || null;
  }
  return Math.max(parts.wallModelMs, parts.mergedStreamableMs, completeLiveMs ?? 0) || null;
}

/**
 * Estimates model-generation duration from the whole turn, subtracting non-generation work
 * intervals except where they overlap streamable output.
 */
export function computeHistoricalTurnActiveMs(
  turn: OrchestrationV2ProviderTurn,
  turnItems: OrchestrationV2ThreadProjection["turnItems"],
): number | null {
  const itemsForTurn: OrchestrationV2TurnItem[] = [];
  for (const item of turnItems) {
    if (item.providerTurnId === turn.id) {
      itemsForTurn.push(item);
    }
  }
  return resolveModelActiveMs(turn, computeTurnDurationParts(turn, itemsForTurn), undefined);
}

function getOrCreateTurnState(
  state: ThreadMetricsState,
  turnId: ProviderTurnId,
  observedFromStart: boolean,
): TurnLiveState {
  let entry = state.turnStates.get(turnId);
  if (entry === undefined) {
    entry = {
      estimatedTokens: 0,
      activeGenerationMs: 0,
      lastDeltaAtMs: null,
      burstStartMs: null,
      burstTokens: 0,
      firstDeltaAtMs: null,
      ttftMs: null,
      observedFromStart,
    };
    state.turnStates.set(turnId, entry);
  }
  return entry;
}

function createEmptyThreadState(): ThreadMetricsState {
  return {
    itemCharCounts: new Map(),
    turnStates: new Map(),
    completedTurnActiveMs: new Map(),
    windowSamples: [],
    sparkline: [],
    lastSparklineSampleAtMs: 0,
    peakLiveTokPerSec: null,
    activeTurnId: null,
    activeProviderThreadId: null,
    initialized: false,
    detachedAtMs: null,
    lastProjection: null,
    lastTurnSummary: null,
  };
}

function resetProviderScopedState(
  state: ThreadMetricsState,
  nextProviderThreadId: ProviderThreadId | null,
): void {
  state.itemCharCounts.clear();
  state.turnStates.clear();
  state.completedTurnActiveMs.clear();
  state.windowSamples.length = 0;
  state.sparkline.length = 0;
  state.lastSparklineSampleAtMs = 0;
  state.peakLiveTokPerSec = null;
  state.activeTurnId = null;
  state.activeProviderThreadId = nextProviderThreadId;
  state.initialized = false;
  state.detachedAtMs = null;
  state.lastProjection = null;
  state.lastTurnSummary = null;
}

function pruneWindow(samples: DeltaSample[], nowMs: number): void {
  const cutoff = nowMs - SLIDING_WINDOW_MS;
  while (samples.length > 0 && samples[0]!.atMs < cutoff) {
    samples.shift();
  }
}

function baselineProjectionItems(
  state: ThreadMetricsState,
  projection: OrchestrationV2ThreadProjection,
  runningTurn: OrchestrationV2ProviderTurn | null,
): void {
  const turnsWithExistingOutput = new Set<ProviderTurnId>();
  for (const item of projection.turnItems) {
    const streamable = getStreamableItemText(item);
    if (streamable === null) continue;
    state.itemCharCounts.set(item.id, streamable.text.length);
    if (streamable.text.length > 0 && item.providerTurnId !== null) {
      turnsWithExistingOutput.add(item.providerTurnId);
    }
  }
  // If we attach while a turn already has streamed text, mark it as partially observed so its
  // partial live duration is never treated as whole-turn duration or TTFT.
  for (const turnId of turnsWithExistingOutput) {
    const turnState = getOrCreateTurnState(state, turnId, false);
    turnState.observedFromStart = false;
  }
  state.activeTurnId = runningTurn?.id ?? null;
  state.initialized = true;
}

export interface ThreadTokenMetricsTracker {
  observe: (
    threadKey: string,
    projection: OrchestrationV2ThreadProjection | null,
    nowMs: number,
  ) => ThreadTokenMetricsSnapshot | null;
  markDetached: (threadKey: string, nowMs: number) => void;
  resetThread: (threadKey: string) => void;
}

/**
 * Stateful, clock-injectable tracker that derives live sliding-window tok/s, peak tok/s,
 * exact-calibrated average tok/s, and prompt cache hit rate per thread.
 */
export function createThreadTokenMetricsTracker(): ThreadTokenMetricsTracker {
  const states = new Map<string, ThreadMetricsState>();

  const getState = (threadKey: string): ThreadMetricsState => {
    const existing = states.get(threadKey);
    if (existing !== undefined) {
      // Refresh LRU recency.
      states.delete(threadKey);
      states.set(threadKey, existing);
      return existing;
    }
    const created = createEmptyThreadState();
    states.set(threadKey, created);
    while (states.size > MAX_TRACKED_THREADS) {
      const oldestKey = states.keys().next().value;
      if (oldestKey !== undefined) states.delete(oldestKey);
    }
    return created;
  };

  return {
    resetThread(threadKey) {
      states.delete(threadKey);
    },

    markDetached(threadKey, nowMs) {
      const existing = states.get(threadKey);
      if (existing === undefined) return;
      if (existing.activeTurnId !== null) {
        existing.detachedAtMs = nowMs;
      }
    },

    observe(threadKey, projection, nowMs) {
      if (projection === null) return null;

      const state = getState(threadKey);
      const nextProviderThreadId = activeProviderThreadIdOf(projection);

      // Reset provider-scoped state (peak, sparkline, turn observations) on provider switch.
      if (
        state.initialized &&
        state.activeProviderThreadId !== null &&
        nextProviderThreadId !== state.activeProviderThreadId
      ) {
        resetProviderScopedState(state, nextProviderThreadId);
      } else if (state.activeProviderThreadId === null && nextProviderThreadId !== null) {
        state.activeProviderThreadId = nextProviderThreadId;
      }

      const projectionChanged = state.lastProjection !== projection;
      let summary = state.lastTurnSummary;

      if (projectionChanged || summary === null) {
        const turns = relevantProviderTurns(projection);
        const turnById = new Map<ProviderTurnId, OrchestrationV2ProviderTurn>();
        let runningTurn: OrchestrationV2ProviderTurn | null = null;
        for (const turn of turns) {
          turnById.set(turn.id, turn);
          if (turn.status === "running") {
            runningTurn = turn;
          }
        }

        if (!state.initialized) {
          baselineProjectionItems(state, projection, runningTurn);
        } else {
          // If the panel was detached during a running turn and missed time/deltas, mark that
          // running turn as partially observed and re-baseline its current text without spiking.
          const detachedWhileRunning =
            state.detachedAtMs !== null &&
            runningTurn !== null &&
            state.activeTurnId === runningTurn.id;
          let missedWhileDetached = false;
          if (detachedWhileRunning && state.detachedAtMs !== null && runningTurn !== null) {
            if (nowMs - state.detachedAtMs > GENERATION_GAP_CAP_MS) {
              missedWhileDetached = true;
            } else {
              for (const item of projection.turnItems) {
                const streamable = getStreamableItemText(item);
                if (streamable === null) continue;
                const prevLen = state.itemCharCounts.get(item.id) ?? 0;
                if (streamable.text.length > prevLen && item.providerTurnId === runningTurn.id) {
                  missedWhileDetached = true;
                  break;
                }
              }
            }
          }
          state.detachedAtMs = null;

          if (missedWhileDetached && runningTurn !== null) {
            const turnState = getOrCreateTurnState(state, runningTurn.id, false);
            turnState.observedFromStart = false;
            turnState.lastDeltaAtMs = null;
            turnState.burstStartMs = null;
            turnState.burstTokens = 0;
            state.windowSamples.length = 0;
            for (const item of projection.turnItems) {
              const streamable = getStreamableItemText(item);
              if (streamable !== null) {
                state.itemCharCounts.set(item.id, streamable.text.length);
              }
            }
          } else {
            // Clear sliding window when switching to a brand new running turn.
            if (runningTurn !== null && state.activeTurnId !== runningTurn.id) {
              state.windowSamples.length = 0;
              state.activeTurnId = runningTurn.id;
            } else if (runningTurn === null) {
              state.activeTurnId = null;
            }

            let turnDeltaTokens = 0;
            let deltaTurnId: ProviderTurnId | null = runningTurn?.id ?? null;

            for (const item of projection.turnItems) {
              const streamable = getStreamableItemText(item);
              if (streamable === null) continue;
              const prevLen = state.itemCharCounts.get(item.id);
              const nextLen = streamable.text.length;
              state.itemCharCounts.set(item.id, nextLen);

              const itemTurnId = item.providerTurnId;
              const itemTurn = itemTurnId !== null ? turnById.get(itemTurnId) : undefined;
              if (itemTurnId !== null && itemTurn === undefined) {
                // Skip items belonging to a retired or non-relevant provider turn.
                continue;
              }
              const isLiveItem =
                streamable.streaming || item.status === "running" || itemTurn?.status === "running";

              if (!isLiveItem) continue;

              const startOffset = prevLen ?? 0;
              if (nextLen > startOffset) {
                const addedSlice = streamable.text.slice(startOffset);
                const addedTokens = estimateTextTokens(addedSlice);
                if (addedTokens > 0) {
                  turnDeltaTokens += addedTokens;
                  if (itemTurnId !== null) {
                    deltaTurnId = itemTurnId;
                  }
                }
              }
            }

            if (turnDeltaTokens > 0 && deltaTurnId !== null) {
              const turnState = getOrCreateTurnState(state, deltaTurnId, true);
              turnState.estimatedTokens += turnDeltaTokens;

              if (turnState.firstDeltaAtMs === null) {
                turnState.firstDeltaAtMs = nowMs;
                if (turnState.observedFromStart) {
                  const turnMeta = turnById.get(deltaTurnId);
                  if (turnMeta?.startedAt != null) {
                    const ttft = nowMs - DateTime.toEpochMillis(turnMeta.startedAt);
                    if (ttft >= 0 && ttft < 10 * 60_000) {
                      turnState.ttftMs = ttft;
                    }
                  }
                }
              }

              if (
                turnState.lastDeltaAtMs !== null &&
                nowMs >= turnState.lastDeltaAtMs &&
                nowMs - turnState.lastDeltaAtMs <= GENERATION_GAP_CAP_MS
              ) {
                turnState.activeGenerationMs += nowMs - turnState.lastDeltaAtMs;
                turnState.burstTokens += turnDeltaTokens;
              } else {
                // New generation burst (first chunk or resumed after tool wait).
                state.windowSamples.length = 0;
                turnState.burstStartMs = nowMs;
                turnState.burstTokens = turnDeltaTokens;
              }
              turnState.lastDeltaAtMs = nowMs;
              state.windowSamples.push({ atMs: nowMs, tokens: turnDeltaTokens });
            }
          }
        }

        // Single-pass grouping of turn items by providerTurnId avoids O(turns * items) scans.
        const itemsByTurn = new Map<
          ProviderTurnId,
          { readonly items: OrchestrationV2TurnItem[]; maxUpdatedAtMs: number }
        >();
        for (const item of projection.turnItems) {
          const itemTurnId = item.providerTurnId;
          if (itemTurnId === null || !turnById.has(itemTurnId)) continue;
          const updatedAtMs = DateTime.toEpochMillis(item.updatedAt);
          let bucket = itemsByTurn.get(itemTurnId);
          if (bucket === undefined) {
            bucket = { items: [item], maxUpdatedAtMs: updatedAtMs };
            itemsByTurn.set(itemTurnId, bucket);
          } else {
            bucket.items.push(item);
            if (updatedAtMs > bucket.maxUpdatedAtMs) {
              bucket.maxUpdatedAtMs = updatedAtMs;
            }
          }
        }

        const resolveDurationParts = (turn: OrchestrationV2ProviderTurn): TurnDurationParts => {
          const bucket = itemsByTurn.get(turn.id);
          const itemCount = bucket?.items.length ?? 0;
          const maxUpdatedAtMs = bucket?.maxUpdatedAtMs ?? 0;
          const startedAtMs =
            turn.startedAt !== null ? DateTime.toEpochMillis(turn.startedAt) : null;
          const completedAtMs =
            turn.completedAt !== null ? DateTime.toEpochMillis(turn.completedAt) : null;

          if (turn.status !== "running") {
            const cached = state.completedTurnActiveMs.get(turn.id);
            if (
              cached !== undefined &&
              cached.itemCount === itemCount &&
              cached.maxUpdatedAtMs === maxUpdatedAtMs &&
              cached.startedAtMs === startedAtMs &&
              cached.completedAtMs === completedAtMs
            ) {
              return cached.durationParts;
            }
            const computed = computeTurnDurationParts(turn, bucket?.items ?? []);
            state.completedTurnActiveMs.set(turn.id, {
              itemCount,
              maxUpdatedAtMs,
              startedAtMs,
              completedAtMs,
              durationParts: computed,
            });
            return computed;
          }
          return computeTurnDurationParts(turn, bucket?.items ?? []);
        };

        let exactOutputSum = 0;
        let exactDurationMsSum = 0;
        let hasAnyCompleteExactOutput = false;
        let totalCompleteExactOutputTokens = 0;
        let maxHistoricalTurnRate: number | null = null;
        let uncalibratedEstOutputSum = 0;
        let uncalibratedEstDurationMsSum = 0;
        let latestTtftMs: number | null = null;

        for (const turn of turns) {
          const liveState = state.turnStates.get(turn.id);
          if (liveState !== undefined && liveState.ttftMs !== null) {
            latestTtftMs = liveState.ttftMs;
          }

          const completeExactOut = extractCompleteTurnOutputTokens(turn);
          if (completeExactOut !== null) {
            hasAnyCompleteExactOutput = true;
            totalCompleteExactOutputTokens += completeExactOut;

            if (completeExactOut > 0) {
              const durationMs = resolveModelActiveMs(turn, resolveDurationParts(turn), liveState);
              if (durationMs !== null && durationMs >= MIN_AVG_DURATION_MS) {
                exactOutputSum += completeExactOut;
                exactDurationMsSum += durationMs;
                const turnRate = completeExactOut / (durationMs / 1_000);
                if (
                  Number.isFinite(turnRate) &&
                  turnRate > 0 &&
                  durationMs >= MIN_PEAK_DURATION_MS &&
                  completeExactOut >= MIN_PEAK_TOKENS &&
                  (maxHistoricalTurnRate === null || turnRate > maxHistoricalTurnRate)
                ) {
                  maxHistoricalTurnRate = turnRate;
                }
              }
            }
            continue;
          }

          // Turn has no complete whole-turn provider usage (running, paused on tools, partial, or
          // unavailable): keep its observed estimated contribution across pauses and completion.
          if (
            liveState !== undefined &&
            liveState.estimatedTokens > 0 &&
            liveState.activeGenerationMs >= MIN_AVG_DURATION_MS
          ) {
            uncalibratedEstOutputSum += liveState.estimatedTokens;
            uncalibratedEstDurationMsSum += liveState.activeGenerationMs;
          }
        }

        summary = {
          turns,
          runningTurn,
          exactOutputSum,
          exactDurationMsSum,
          hasAnyCompleteExactOutput,
          totalCompleteExactOutputTokens,
          maxHistoricalTurnRate,
          uncalibratedEstOutputSum,
          uncalibratedEstDurationMsSum,
          latestTtftMs,
          cache: computeCacheHitMetricsFromTurns(turns),
        };
        state.lastProjection = projection;
        state.lastTurnSummary = summary;
      }

      pruneWindow(state.windowSamples, nowMs);

      const runningTurn = summary.runningTurn;
      const activeTurnState =
        runningTurn !== null ? (state.turnStates.get(runningTurn.id) ?? null) : null;
      const recentlyStreamed =
        activeTurnState !== null &&
        activeTurnState.lastDeltaAtMs !== null &&
        nowMs - activeTurnState.lastDeltaAtMs <= STALE_LIVE_MS;
      const isStreaming = runningTurn !== null && recentlyStreamed;

      let currentTokPerSec: number | null = null;
      if (isStreaming && state.windowSamples.length > 0 && activeTurnState !== null) {
        let windowTokens = 0;
        for (const sample of state.windowSamples) {
          windowTokens += sample.tokens;
        }
        const burstElapsedMs =
          activeTurnState.burstStartMs !== null ? nowMs - activeTurnState.burstStartMs : 0;
        const spanMs = Math.max(MIN_WINDOW_SPAN_MS, Math.min(SLIDING_WINDOW_MS, burstElapsedMs));
        const rate = windowTokens / (spanMs / 1_000);
        if (Number.isFinite(rate) && rate > 0) {
          currentTokPerSec = rate;
          if (
            burstElapsedMs >= MIN_PEAK_DURATION_MS &&
            activeTurnState.burstTokens >= MIN_PEAK_TOKENS &&
            (state.peakLiveTokPerSec === null || rate > state.peakLiveTokPerSec)
          ) {
            state.peakLiveTokPerSec = rate;
          }
          if (nowMs - state.lastSparklineSampleAtMs >= SPARKLINE_SAMPLE_INTERVAL_MS) {
            state.sparkline.push(rate);
            if (state.sparkline.length > MAX_SPARKLINE_POINTS) {
              state.sparkline.shift();
            }
            state.lastSparklineSampleAtMs = nowMs;
          }
        }
      }

      const combinedOutputTokens = summary.exactOutputSum + summary.uncalibratedEstOutputSum;
      const combinedDurationMs = summary.exactDurationMsSum + summary.uncalibratedEstDurationMsSum;

      let averageTokPerSec: number | null = null;
      let averageIsExact = false;
      let activeGenerationMs = 0;
      let totalOutputTokens: number | null = null;
      let totalOutputIsExact = false;

      if (combinedOutputTokens > 0 && combinedDurationMs >= MIN_AVG_DURATION_MS) {
        averageTokPerSec = combinedOutputTokens / (combinedDurationMs / 1_000);
        averageIsExact = summary.uncalibratedEstOutputSum === 0 && summary.exactOutputSum > 0;
        activeGenerationMs = combinedDurationMs;
        totalOutputTokens = averageIsExact
          ? summary.exactOutputSum
          : Math.round(combinedOutputTokens);
        totalOutputIsExact = averageIsExact;
      } else if (summary.hasAnyCompleteExactOutput && summary.totalCompleteExactOutputTokens > 0) {
        totalOutputTokens = summary.totalCompleteExactOutputTokens;
        totalOutputIsExact = true;
      }

      const peakTokPerSec =
        state.peakLiveTokPerSec !== null
          ? summary.maxHistoricalTurnRate !== null
            ? Math.max(state.peakLiveTokPerSec, summary.maxHistoricalTurnRate)
            : state.peakLiveTokPerSec
          : summary.maxHistoricalTurnRate;
      const peakIsExact =
        summary.maxHistoricalTurnRate !== null &&
        (state.peakLiveTokPerSec === null ||
          summary.maxHistoricalTurnRate >= state.peakLiveTokPerSec);

      if (
        !isStreaming &&
        currentTokPerSec === null &&
        averageTokPerSec === null &&
        peakTokPerSec === null &&
        summary.cache === null
      ) {
        return null;
      }

      return {
        isStreaming,
        currentTokPerSec,
        averageTokPerSec,
        averageIsExact,
        peakTokPerSec,
        peakIsExact,
        sparkline: [...state.sparkline],
        totalOutputTokens,
        totalOutputIsExact,
        activeGenerationMs,
        ttftMs: summary.latestTtftMs,
        cache: summary.cache,
      };
    },
  };
}

export function formatTokenRate(tokensPerSecond: number): string {
  if (!Number.isFinite(tokensPerSecond) || tokensPerSecond < 0) return "0 tok/s";
  if (tokensPerSecond >= 100) return `${Math.round(tokensPerSecond)} tok/s`;
  return `${tokensPerSecond.toFixed(1)} tok/s`;
}

export function formatCachePercent(rate: number): string {
  const pct = Math.max(0, Math.min(100, rate * 100));
  if (pct > 99 && pct < 100) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}
