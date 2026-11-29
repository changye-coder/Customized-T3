import { describe, expect, it, vi } from "vite-plus/test";

describe("diagnosticsSetting", () => {
  it("stays disabled by default when connectionTracesEnabled is unset", async () => {
    vi.resetModules();
    const loadPreferences = vi.fn(async () => ({}));
    vi.doMock("../../persistence/imperative", () => ({ loadPreferences }));
    const mod = await import("./diagnosticsSetting");
    await vi.waitFor(() => expect(loadPreferences).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mod.connectionTracesEnabled()).toBe(false);
  });

  it("enables only when connectionTracesEnabled is explicitly true", async () => {
    vi.resetModules();
    const loadPreferences = vi.fn(async () => ({ connectionTracesEnabled: true }));
    vi.doMock("../../persistence/imperative", () => ({ loadPreferences }));
    const mod = await import("./diagnosticsSetting");
    await vi.waitFor(() => expect(mod.connectionTracesEnabled()).toBe(true));
  });

  it("stays off on a failed opt-out and does not let an earlier overlapping enable win", async () => {
    vi.resetModules();
    const loadPreferences = vi.fn(async () => ({ connectionTracesEnabled: true }));
    vi.doMock("../../persistence/imperative", () => ({ loadPreferences }));
    const mod = await import("./diagnosticsSetting");
    await vi.waitFor(() => expect(mod.connectionTracesEnabled()).toBe(true));

    let resolveEnable!: (value: { readonly _tag: string }) => void;
    const enablePromise = mod.saveConnectionTracesPreference(
      true,
      () =>
        new Promise((resolve) => {
          resolveEnable = resolve;
        }),
    );
    const disableOk = await mod.saveConnectionTracesPreference(false, async () => ({
      _tag: "Failure",
      cause: new Error("disk full"),
    }));
    expect(disableOk).toBe(false);
    expect(mod.connectionTracesEnabled()).toBe(false);

    resolveEnable({ _tag: "Success" });
    await enablePromise;
    expect(mod.connectionTracesEnabled()).toBe(false);
  });

  it("does not let late preference hydration overwrite a user opt-out", async () => {
    vi.resetModules();
    let resolveLoad!: (value: { readonly connectionTracesEnabled?: boolean }) => void;
    vi.doMock("../../persistence/imperative", () => ({
      loadPreferences: () =>
        new Promise((resolve) => {
          resolveLoad = resolve;
        }),
    }));
    const mod = await import("./diagnosticsSetting");
    await mod.saveConnectionTracesPreference(false, async () => ({ _tag: "Success" }));
    await vi.waitFor(() => expect(resolveLoad).toBeTypeOf("function"));
    resolveLoad({ connectionTracesEnabled: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(mod.connectionTracesEnabled()).toBe(false);
  });
});
