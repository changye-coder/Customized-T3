import type { OrchestrationV2ThreadProjection, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useLocale } from "gt-react";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { useSyncExternalStore } from "react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import {
  createThreadTokenMetricsTracker,
  formatCachePercent,
  formatTokenRate,
  type ThreadTokenMetricsSnapshot,
} from "./threadTokenMetrics.logic";
import { UsageRow } from "./ThreadDetailsUsage";

const NOTIFY_THROTTLE_MS = 100;
const DECAY_TICK_MS = 150;
const MAX_FALLBACK_SNAPSHOTS = 16;

const sharedTracker = createThreadTokenMetricsTracker();

interface SubscriptionEntry {
  readonly ref: ScopedThreadRef;
  readonly key: string;
  readonly listeners: Set<() => void>;
  snapshot: ThreadTokenMetricsSnapshot | null;
  lastProjection: OrchestrationV2ThreadProjection | null;
  unsubscribeAtom: (() => void) | null;
  throttleTimer: ReturnType<typeof setTimeout> | null;
  decayTimer: ReturnType<typeof setInterval> | null;
  lastNotifyAtMs: number;
}

interface FallbackCacheEntry {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly snapshot: ThreadTokenMetricsSnapshot | null;
}

const subscriptions = new Map<string, SubscriptionEntry>();
const fallbackSnapshots = new Map<string, FallbackCacheEntry>();

function scopeKey(ref: ScopedThreadRef): string {
  return `${ref.environmentId}:${ref.threadId}`;
}

function snapshotsEqual(
  left: ThreadTokenMetricsSnapshot | null,
  right: ThreadTokenMetricsSnapshot | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.isStreaming === right.isStreaming &&
    left.currentTokPerSec === right.currentTokPerSec &&
    left.averageTokPerSec === right.averageTokPerSec &&
    left.averageIsExact === right.averageIsExact &&
    left.peakTokPerSec === right.peakTokPerSec &&
    left.peakIsExact === right.peakIsExact &&
    left.totalOutputTokens === right.totalOutputTokens &&
    left.totalOutputIsExact === right.totalOutputIsExact &&
    left.activeGenerationMs === right.activeGenerationMs &&
    left.ttftMs === right.ttftMs &&
    left.sparkline.length === right.sparkline.length &&
    left.sparkline.every((value, index) => value === right.sparkline[index]) &&
    left.cache?.latestHitRate === right.cache?.latestHitRate &&
    left.cache?.latestCachedTokens === right.cache?.latestCachedTokens &&
    left.cache?.latestInputTokens === right.cache?.latestInputTokens &&
    left.cache?.sessionHitRate === right.cache?.sessionHitRate &&
    left.cache?.sessionCachedTokens === right.cache?.sessionCachedTokens &&
    left.cache?.sessionInputTokens === right.cache?.sessionInputTokens &&
    left.cache?.turnCount === right.cache?.turnCount
  );
}

function syncDecayTimer(entry: SubscriptionEntry): void {
  const shouldTick = entry.snapshot?.isStreaming === true && entry.listeners.size > 0;
  if (shouldTick && entry.decayTimer === null) {
    entry.decayTimer = setInterval(() => {
      const currentThread = appAtomRegistry.get(environmentThreadDetails.threadAtom(entry.ref));
      const projection = currentThread?.projection ?? null;
      entry.lastProjection = projection;
      const next = sharedTracker.observe(entry.key, projection, Date.now());
      if (!snapshotsEqual(entry.snapshot, next)) {
        entry.snapshot = next;
        entry.lastNotifyAtMs = Date.now();
        for (const listener of entry.listeners) listener();
      }
      syncDecayTimer(entry);
    }, DECAY_TICK_MS);
  } else if (!shouldTick && entry.decayTimer !== null) {
    clearInterval(entry.decayTimer);
    entry.decayTimer = null;
  }
}

function flushNotify(entry: SubscriptionEntry): void {
  if (entry.throttleTimer !== null) {
    clearTimeout(entry.throttleTimer);
    entry.throttleTimer = null;
  }
  entry.lastNotifyAtMs = Date.now();
  for (const listener of entry.listeners) listener();
  syncDecayTimer(entry);
}

function setFallbackCache(
  key: string,
  projection: OrchestrationV2ThreadProjection | null,
  snapshot: ThreadTokenMetricsSnapshot | null,
): void {
  fallbackSnapshots.delete(key);
  fallbackSnapshots.set(key, { projection, snapshot });
  while (fallbackSnapshots.size > MAX_FALLBACK_SNAPSHOTS) {
    const oldest = fallbackSnapshots.keys().next().value;
    if (oldest !== undefined) fallbackSnapshots.delete(oldest);
  }
}

function acquireSubscription(ref: ScopedThreadRef): SubscriptionEntry {
  const key = scopeKey(ref);
  let entry = subscriptions.get(key);
  if (entry !== undefined) return entry;

  const initialThread = appAtomRegistry.get(environmentThreadDetails.threadAtom(ref));
  const initialProjection = initialThread?.projection ?? null;
  const cachedFallback = fallbackSnapshots.get(key);
  const initialSnapshot =
    cachedFallback !== undefined && cachedFallback.projection === initialProjection
      ? cachedFallback.snapshot
      : sharedTracker.observe(key, initialProjection, Date.now());
  fallbackSnapshots.delete(key);

  entry = {
    ref,
    key,
    listeners: new Set(),
    snapshot: initialSnapshot,
    lastProjection: initialProjection,
    unsubscribeAtom: null,
    throttleTimer: null,
    decayTimer: null,
    lastNotifyAtMs: 0,
  };
  subscriptions.set(key, entry);
  return entry;
}

function startSubscription(entry: SubscriptionEntry): void {
  if (entry.unsubscribeAtom !== null) return;
  const atom = environmentThreadDetails.threadAtom(entry.ref);
  entry.unsubscribeAtom = appAtomRegistry.subscribe(atom, (thread) => {
    const nowMs = Date.now();
    const projection = thread?.projection ?? null;
    entry.lastProjection = projection;
    const prev = entry.snapshot;
    const next = sharedTracker.observe(entry.key, projection, nowMs);
    if (snapshotsEqual(prev, next)) return;

    entry.snapshot = next;
    const importantTransition =
      (prev === null) !== (next === null) ||
      prev?.isStreaming !== next?.isStreaming ||
      prev?.averageIsExact !== next?.averageIsExact ||
      prev?.totalOutputIsExact !== next?.totalOutputIsExact ||
      (next?.totalOutputIsExact === true && prev?.totalOutputTokens !== next?.totalOutputTokens) ||
      (prev?.averageTokPerSec === null) !== (next?.averageTokPerSec === null) ||
      prev?.cache?.turnCount !== next?.cache?.turnCount;

    const elapsed = nowMs - entry.lastNotifyAtMs;
    if (importantTransition || elapsed >= NOTIFY_THROTTLE_MS) {
      flushNotify(entry);
    } else if (entry.throttleTimer === null) {
      entry.throttleTimer = setTimeout(() => {
        flushNotify(entry);
      }, NOTIFY_THROTTLE_MS - elapsed);
    }
  });
  // Re-sample once immediately if the projection changed between acquire and subscribe.
  const latestThread = appAtomRegistry.get(atom);
  const latestProjection = latestThread?.projection ?? null;
  if (latestProjection !== entry.lastProjection) {
    entry.lastProjection = latestProjection;
    const refreshed = sharedTracker.observe(entry.key, latestProjection, Date.now());
    if (!snapshotsEqual(entry.snapshot, refreshed)) {
      entry.snapshot = refreshed;
    }
  }
  syncDecayTimer(entry);
}

function stopSubscriptionIfUnused(entry: SubscriptionEntry): void {
  if (entry.listeners.size > 0) return;
  if (entry.unsubscribeAtom !== null) {
    entry.unsubscribeAtom();
    entry.unsubscribeAtom = null;
  }
  if (entry.throttleTimer !== null) {
    clearTimeout(entry.throttleTimer);
    entry.throttleTimer = null;
  }
  if (entry.decayTimer !== null) {
    clearInterval(entry.decayTimer);
    entry.decayTimer = null;
  }
  sharedTracker.markDetached(entry.key, Date.now());
  setFallbackCache(entry.key, entry.lastProjection, entry.snapshot);
  subscriptions.delete(entry.key);
}

export function subscribeThreadMetrics(ref: ScopedThreadRef, listener: () => void): () => void {
  const entry = acquireSubscription(ref);
  entry.listeners.add(listener);
  startSubscription(entry);
  return () => {
    entry.listeners.delete(listener);
    stopSubscriptionIfUnused(entry);
  };
}

/**
 * Pure cached snapshot read for `useSyncExternalStore`. Never advances time-dependent state on
 * repeated reads of an unchanged projection, preserving referential identity across remounts.
 */
export function readThreadMetricsSnapshot(ref: ScopedThreadRef): ThreadTokenMetricsSnapshot | null {
  const key = scopeKey(ref);
  const existing = subscriptions.get(key);
  if (existing !== undefined) return existing.snapshot;
  const currentThread = appAtomRegistry.get(environmentThreadDetails.threadAtom(ref));
  const projection = currentThread?.projection ?? null;
  const cached = fallbackSnapshots.get(key);
  if (cached !== undefined && cached.projection === projection) {
    return cached.snapshot;
  }
  const next = sharedTracker.observe(key, projection, Date.now());
  const stable =
    cached !== undefined && snapshotsEqual(cached.snapshot, next) ? cached.snapshot : next;
  setFallbackCache(key, projection, stable);
  return stable;
}

const NOOP_SUBSCRIBE = () => () => {};
const NULL_SNAPSHOT = () => null;

/**
 * Subscribes to a thread's live projection outside of parent renders and returns a throttled
 * snapshot of output token throughput (live/avg/peak) and exact prompt cache hit rates.
 */
export function useThreadTokenMetrics(
  threadRef: ScopedThreadRef | null,
): ThreadTokenMetricsSnapshot | null {
  const environmentId = threadRef?.environmentId ?? null;
  const threadId = threadRef?.threadId ?? null;
  const scopedRef: ScopedThreadRef | null =
    environmentId !== null && threadId !== null ? { environmentId, threadId } : null;

  const subscribe =
    scopedRef === null
      ? NOOP_SUBSCRIBE
      : (listener: () => void) => subscribeThreadMetrics(scopedRef, listener);

  const getSnapshot =
    scopedRef === null ? NULL_SNAPSHOT : () => readThreadMetricsSnapshot(scopedRef);

  return useSyncExternalStore(subscribe, getSnapshot, NULL_SNAPSHOT);
}

function formatSecondsNumber(ms: number): string {
  const sec = ms / 1_000;
  return sec >= 10 ? sec.toFixed(1) : sec.toFixed(2);
}

function ThroughputSparkline({ samples }: { readonly samples: ReadonlyArray<number> }) {
  if (samples.length < 2) return null;
  const width = 36;
  const height = 11;
  const maxVal = Math.max(...samples, 1);
  const stepX = width / (samples.length - 1);
  const points = samples
    .map((value, index) => {
      const x = (index * stepX).toFixed(1);
      const y = (height - 1 - (Math.max(0, value) / maxVal) * (height - 2)).toFixed(1);
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 text-muted-foreground/80"
      aria-hidden
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
      />
    </svg>
  );
}

/**
 * Renders real-time token throughput (current, average, peak) and prompt cache hit rate rows
 * using the exact same 3-column grid layout as ThreadDetailsContext's Context row.
 */
export function ThreadDetailsTokenMetricsRows({
  metrics,
}: {
  readonly metrics: ThreadTokenMetricsSnapshot | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  if (metrics === null) return null;

  const primaryRate = metrics.currentTokPerSec ?? metrics.averageTokPerSec ?? metrics.peakTokPerSec;
  const primaryIsEstimated =
    metrics.currentTokPerSec !== null
      ? true
      : metrics.averageTokPerSec !== null
        ? !metrics.averageIsExact
        : !metrics.peakIsExact;

  const scaleCeiling = Math.max(
    metrics.peakTokPerSec ?? 0,
    metrics.currentTokPerSec ?? 0,
    metrics.averageTokPerSec ?? 0,
  );
  const speedFill =
    primaryRate !== null && scaleCeiling > 0
      ? Math.round(Math.max(6, Math.min(100, (primaryRate / scaleCeiling) * 100)))
      : null;

  const speedValue =
    primaryRate !== null ? `${primaryIsEstimated ? "~" : ""}${formatTokenRate(primaryRate)}` : null;

  const avgFormatted =
    metrics.averageTokPerSec !== null
      ? `${metrics.averageIsExact ? "" : "~"}${formatTokenRate(metrics.averageTokPerSec)}`
      : null;
  const avgCompact =
    metrics.averageTokPerSec !== null
      ? `${metrics.averageIsExact ? "" : "~"}${formatTokenRate(metrics.averageTokPerSec).replace(" tok/s", "")}`
      : null;
  const peakFormatted =
    metrics.peakTokPerSec !== null
      ? `${metrics.peakIsExact ? "" : "~"}${formatTokenRate(metrics.peakTokPerSec)}`
      : null;

  const speedSubline =
    avgCompact !== null && peakFormatted !== null
      ? gt`Avg ${{ avg: avgCompact }} · Peak ${{ peak: peakFormatted }}`
      : avgFormatted !== null
        ? gt`Avg ${{ avg: avgFormatted }}`
        : peakFormatted !== null
          ? gt`Peak ${{ peak: peakFormatted }}`
          : null;

  const cache = metrics.cache;
  const cacheFill = cache !== null ? Math.round(cache.latestHitRate * 100) : null;
  const cacheValue = cache !== null ? formatCachePercent(cache.latestHitRate) : null;

  return (
    <>
      {primaryRate !== null && speedValue !== null ? (
        <>
          <UsageRow
            label={gt({ context: "token output throughput label in thread details" })`Speed`}
            fill={speedFill}
            tone={null}
            muted={!metrics.isStreaming}
            value={speedValue}
            ariaValue={speedValue}
            tooltip={
              <>
                <span className="text-foreground">
                  {metrics.isStreaming && metrics.currentTokPerSec !== null
                    ? gt`Live speed: ~${{ rate: formatTokenRate(metrics.currentTokPerSec) }} (1s window)`
                    : avgFormatted !== null
                      ? metrics.averageIsExact
                        ? gt`Average speed: ${{ rate: avgFormatted }} (exact)`
                        : gt`Average speed: ${{ rate: avgFormatted }} (est.)`
                      : gt`Token throughput`}
                </span>
                {avgFormatted !== null ? (
                  <span className="text-muted-foreground">
                    {metrics.averageIsExact
                      ? gt`Avg: ${{ rate: avgFormatted }} (provider-calibrated)`
                      : gt`Avg: ${{ rate: avgFormatted }} (live est.)`}
                  </span>
                ) : null}
                {peakFormatted !== null ? (
                  <span className="text-muted-foreground">
                    {gt`Peak: ${{ rate: peakFormatted }}`}
                  </span>
                ) : null}
                {metrics.ttftMs !== null ? (
                  <span className="text-muted-foreground">
                    {gt`TTFT: ${{ duration: gt`${{ seconds: formatSecondsNumber(metrics.ttftMs) }}s` }}`}
                  </span>
                ) : null}
                {metrics.totalOutputTokens !== null && metrics.activeGenerationMs > 0 ? (
                  <span className="text-muted-foreground">
                    {gt`${{
                      tokens: `${metrics.totalOutputIsExact ? "" : "~"}${metrics.totalOutputTokens.toLocaleString(locale)}`,
                    }} output tokens · ${{ duration: gt`${{ seconds: formatSecondsNumber(metrics.activeGenerationMs) }}s` }} active`}
                  </span>
                ) : null}
              </>
            }
          />
          {speedSubline !== null ? (
            <div className="col-span-3 flex items-center justify-between gap-2 px-2.5 pb-1 text-2xs leading-tight text-muted-foreground tabular-nums">
              <span className="flex min-w-0 items-center gap-1.5 truncate">
                {metrics.isStreaming ? (
                  <span
                    aria-hidden
                    className="inline-block size-1.5 shrink-0 animate-pulse rounded-full bg-success"
                  />
                ) : null}
                <span className="truncate">{speedSubline}</span>
              </span>
              <ThroughputSparkline samples={metrics.sparkline} />
            </div>
          ) : null}
        </>
      ) : null}
      {cache !== null && cacheValue !== null ? (
        <UsageRow
          label={gt({ context: "prompt cache hit rate label in thread details" })`Cache`}
          fill={cacheFill}
          tone={null}
          muted
          value={cacheValue}
          ariaValue={gt`Cache hit rate ${{ percent: cacheValue }}`}
          tooltip={
            <>
              <span className="text-foreground">
                {gt`Latest turn cache hit: ${{ percent: cacheValue }}`}
              </span>
              <span className="text-muted-foreground">
                {gt`${{ cached: formatContextWindowTokens(cache.latestCachedTokens, formattingLocale) }} cached of ${{ input: formatContextWindowTokens(cache.latestInputTokens, formattingLocale) }} input tokens`}
              </span>
              {cache.turnCount > 1 ? (
                <span className="text-muted-foreground">
                  {gt`Session total: ${{ percent: formatCachePercent(cache.sessionHitRate) }} (${{ cached: formatContextWindowTokens(cache.sessionCachedTokens, formattingLocale) }} / ${{ input: formatContextWindowTokens(cache.sessionInputTokens, formattingLocale) }} · ${{ turns: cache.turnCount }} turns)`}
                </span>
              ) : null}
            </>
          }
        />
      ) : null}
    </>
  );
}
