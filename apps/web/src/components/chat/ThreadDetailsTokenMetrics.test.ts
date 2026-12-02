import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { readThreadMetricsSnapshot, subscribeThreadMetrics } from "./ThreadDetailsTokenMetrics";

const PROVIDER_THREAD = ProviderThreadId.make("provider-thread-stability");
const TURN_ID = ProviderTurnId.make("turn-stability");
const NODE_ID = NodeId.make("node-stability");

function makeStreamingProjection(text: string): OrchestrationV2ThreadProjection {
  const base = makeThreadProjectionFixture();
  const start = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  return {
    ...base,
    thread: { ...base.thread, activeProviderThreadId: PROVIDER_THREAD },
    providerThreads: [
      {
        id: PROVIDER_THREAD,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: null,
        appThreadId: null,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: null,
        lastRunOrdinal: null,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage: null,
        nativeMetadata: null,
        goal: null,
        createdAt: start,
        updatedAt: start,
      },
    ],
    providerTurns: [
      {
        id: TURN_ID,
        providerThreadId: PROVIDER_THREAD,
        nodeId: NODE_ID,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: start,
        completedAt: null,
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("item-stability"),
        threadId: base.thread.id,
        runId: null,
        nodeId: NODE_ID,
        providerThreadId: PROVIDER_THREAD,
        providerTurnId: TURN_ID,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "running",
        title: null,
        startedAt: start,
        completedAt: null,
        updatedAt: start,
        type: "assistant_message",
        messageId: MessageId.make("msg-stability"),
        text,
        streaming: true,
      },
    ],
  };
}

describe("ThreadDetailsTokenMetrics store snapshot stability", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps referentially identical fallback snapshots across time after unsubscribing mid-burst", () => {
    vi.useFakeTimers();
    const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
    vi.setSystemTime(baseMs);

    const ref = {
      environmentId: EnvironmentId.make("env-stability"),
      threadId: ThreadId.make("thread-stability"),
    };

    let currentProjection = makeStreamingProjection("");
    const listenerBox: { current: ((value: unknown) => void) | null } = { current: null };

    vi.spyOn(appAtomRegistry, "get").mockImplementation(
      () => ({ projection: currentProjection }) as never,
    );
    vi.spyOn(appAtomRegistry, "subscribe").mockImplementation(((
      _atom: unknown,
      fn: (v: unknown) => void,
    ) => {
      listenerBox.current = fn;
      return () => {
        listenerBox.current = null;
      };
    }) as never);

    // Subscribe and produce a live streaming burst.
    const unsubscribe = subscribeThreadMetrics(ref, () => {});
    vi.setSystemTime(baseMs + 500);
    currentProjection = makeStreamingProjection("a".repeat(120));
    listenerBox.current?.({ projection: currentProjection });

    vi.setSystemTime(baseMs + 1_200);
    currentProjection = makeStreamingProjection("a".repeat(260));
    listenerBox.current?.({ projection: currentProjection });

    const liveSnap = readThreadMetricsSnapshot(ref);
    expect(liveSnap?.isStreaming).toBe(true);
    expect(liveSnap?.currentTokPerSec).toBeGreaterThan(0);

    // Unsubscribe mid-burst, then read consecutive fallback snapshots 1ms and 50ms apart with
    // unchanged projection: Object.is identity MUST hold so useSyncExternalStore never loops.
    unsubscribe();
    vi.setSystemTime(baseMs + 1_201);
    const snapA = readThreadMetricsSnapshot(ref);
    vi.setSystemTime(baseMs + 1_250);
    const snapB = readThreadMetricsSnapshot(ref);

    expect(snapA).not.toBeNull();
    expect(Object.is(snapA, snapB)).toBe(true);
    expect(snapA?.currentTokPerSec).toBe(snapB?.currentTokPerSec);
  });
});
