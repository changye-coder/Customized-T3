import Constants from "expo-constants";

const relayUrl: unknown = Constants.expoConfig?.extra?.relay?.url;
const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;

export const crashReportingAvailable = typeof relayUrl === "string" && relayUrl.trim() !== "";

interface PromiseRejectionTracker {
  readonly enablePromiseRejectionTracker?: (options: {
    readonly allRejections: boolean;
    readonly onUnhandled: (id: number, rejection: unknown) => void;
  }) => void;
}

type ObserveApi = {
  readonly configure: (config: {
    readonly dispatchingEnabled: boolean;
    readonly environment?: string;
  }) => void;
  readonly dispatchEvents: () => Promise<void>;
  readonly reportError: (error: unknown) => void;
};

let observeApiPromise: Promise<ObserveApi | null> | null = null;
function loadObserveApi(): Promise<ObserveApi | null> {
  if (!crashReportingAvailable) return Promise.resolve(null);
  if (observeApiPromise === null) {
    observeApiPromise = import("expo-observe")
      .then((mod) => mod.Observe as ObserveApi)
      .catch(() => null);
  }
  return observeApiPromise;
}

let latestConfiguration = 0;
let latestSave = 0;
let crashReportsSending = false;

export const crashReportsEnabled = () => crashReportsSending;

export function reportCrashError(error: unknown): void {
  if (!crashReportingAvailable || !crashReportsSending) return;
  void loadObserveApi().then((observe) => {
    if (crashReportsSending) {
      observe?.reportError(error);
    }
  });
}

// React Native tracks unhandled rejections only in development, for LogBox; Observe has no hook.
// Only register when crash reporting is available in this build; direct-only builds never load Observe.
if (crashReportingAvailable && typeof __DEV__ !== "undefined" && !__DEV__) {
  const hermes: PromiseRejectionTracker | undefined = Reflect.get(globalThis, "HermesInternal");
  hermes?.enablePromiseRejectionTracker?.({
    allRejections: true,
    onUnhandled: (_id, rejection) => {
      reportCrashError(rejection);
    },
  });
}

// While sending is off, a dispatch pass drops what it finds, so one runs before turning it back on.
// Best effort: Observe skips the pass while it is backing off from a failed send.
export async function setCrashReportsEnabled(enabled: boolean) {
  const configuration = ++latestConfiguration;
  const dispatchingEnabled = crashReportingAvailable && enabled;
  crashReportsSending = dispatchingEnabled;
  const observe = await loadObserveApi();
  if (observe === null || configuration !== latestConfiguration) return;
  if (dispatchingEnabled) {
    await observe.dispatchEvents();
    if (configuration !== latestConfiguration) return;
  }
  observe.configure({
    dispatchingEnabled,
    ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
  });
}

/**
 * Serializes crash-report preference writes across mounts.
 * Fail-closed: turning off stops sending immediately and never re-enables on a failed save.
 */
export async function saveCrashReportsPreference(
  value: boolean,
  save: () => Promise<{ readonly _tag: string; readonly cause?: unknown }>,
): Promise<boolean> {
  const sequence = ++latestSave;
  if (!value) {
    await setCrashReportsEnabled(false);
  }
  const result = await save();
  if (sequence !== latestSave) return result._tag !== "Failure";
  if (result._tag === "Failure") {
    console.warn("[diagnostics] could not save the crash report setting", result.cause);
    return false;
  }
  if (value) {
    await setCrashReportsEnabled(true);
  }
  return true;
}

if (crashReportingAvailable) {
  // Keep crash reporting disabled until saved explicit opt-in loads.
  void loadObserveApi().then((observe) => {
    if (latestConfiguration === 0) {
      observe?.configure({
        dispatchingEnabled: false,
        ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
      });
    }
  });
  const changedSinceLoad = () => latestConfiguration !== 0 || latestSave !== 0;
  void import("../../persistence/imperative")
    .then(({ loadPreferences }) => loadPreferences())
    .then(
      (preferences) =>
        changedSinceLoad()
          ? undefined
          : setCrashReportsEnabled(preferences.crashReportsEnabled === true),
      (error: unknown) => console.warn("[observe] could not read the crash report setting", error),
    )
    .catch((error: unknown) => {
      console.warn("[observe] could not apply the crash report setting", error);
    });
}
