import { afterEach, describe, expect, it, vi } from "vite-plus/test";

describe("observe crash reporting defaults", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never loads expo-observe in direct-only builds without a relay URL", async () => {
    vi.resetModules();
    vi.stubGlobal("__DEV__", false);
    const observeFactory = vi.fn(() => ({
      Observe: { configure: vi.fn(), dispatchEvents: vi.fn(), reportError: vi.fn() },
    }));
    vi.doMock("expo-constants", () => ({
      default: {
        expoConfig: {
          extra: { appVariant: "production", relay: { url: null } },
        },
      },
    }));
    vi.doMock("expo-observe", observeFactory);

    const mod = await import("./observe");
    await Promise.resolve();
    mod.reportCrashError(new Error("render failure"));
    await Promise.resolve();
    expect(mod.crashReportingAvailable).toBe(false);
    expect(mod.crashReportsEnabled()).toBe(false);
    expect(observeFactory).not.toHaveBeenCalled();
  });

  it("disables dispatching by default when crashReportsEnabled is unset", async () => {
    vi.resetModules();
    vi.stubGlobal("__DEV__", false);
    const configure = vi.fn();
    const dispatchEvents = vi.fn(async () => {});
    const reportError = vi.fn();
    const loadPreferences = vi.fn(async () => ({}));

    vi.doMock("expo-constants", () => ({
      default: {
        expoConfig: {
          extra: {
            appVariant: "production",
            relay: { url: "https://relay.example.test" },
          },
        },
      },
    }));
    vi.doMock("expo-observe", () => ({
      Observe: { configure, dispatchEvents, reportError },
    }));
    vi.doMock("../../persistence/imperative", () => ({ loadPreferences }));

    const mod = await import("./observe");
    await vi.waitFor(() => expect(loadPreferences).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(configure).toHaveBeenCalledWith({
        dispatchingEnabled: false,
        environment: "production",
      }),
    );
    expect(mod.crashReportsEnabled()).toBe(false);
    expect(dispatchEvents).not.toHaveBeenCalled();
  });

  it("enables dispatching only when crashReportsEnabled is explicitly true and stays off on failed opt-out", async () => {
    vi.resetModules();
    vi.stubGlobal("__DEV__", false);
    const configure = vi.fn();
    const dispatchEvents = vi.fn(async () => {});
    const reportError = vi.fn();
    const loadPreferences = vi.fn(async () => ({ crashReportsEnabled: true }));

    vi.doMock("expo-constants", () => ({
      default: {
        expoConfig: {
          extra: {
            appVariant: "production",
            relay: { url: "https://relay.example.test" },
          },
        },
      },
    }));
    vi.doMock("expo-observe", () => ({
      Observe: { configure, dispatchEvents, reportError },
    }));
    vi.doMock("../../persistence/imperative", () => ({ loadPreferences }));

    const mod = await import("./observe");
    await vi.waitFor(() =>
      expect(configure).toHaveBeenLastCalledWith({
        dispatchingEnabled: true,
        environment: "production",
      }),
    );
    expect(dispatchEvents).toHaveBeenCalledTimes(1);
    expect(mod.crashReportsEnabled()).toBe(true);

    const optedInError = new Error("opted in");
    mod.reportCrashError(optedInError);
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledWith(optedInError));

    const saved = await mod.saveCrashReportsPreference(false, async () => ({
      _tag: "Failure",
      cause: new Error("storage failed"),
    }));
    expect(saved).toBe(false);
    expect(mod.crashReportsEnabled()).toBe(false);
    expect(configure).toHaveBeenLastCalledWith({
      dispatchingEnabled: false,
      environment: "production",
    });
    mod.reportCrashError(new Error("after opt out"));
    await Promise.resolve();
    expect(reportError).toHaveBeenCalledTimes(1);
  });
});
