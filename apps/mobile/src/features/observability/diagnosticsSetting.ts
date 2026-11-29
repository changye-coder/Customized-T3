// Start off and remain off by default unless the user explicitly enables connection traces.
let sending = false;
let changedSinceLoad = false;
let latestSave = 0;

export const connectionTracesEnabled = () => sending;
export function setConnectionTracesEnabled(enabled: boolean): void {
  changedSinceLoad = true;
  sending = enabled;
}

/**
 * Serializes connection-trace preference writes across mounts.
 * Fail-closed: turning off stops sending immediately and never re-enables on a failed save.
 */
export async function saveConnectionTracesPreference(
  value: boolean,
  save: () => Promise<{ readonly _tag: string; readonly cause?: unknown }>,
): Promise<boolean> {
  const sequence = ++latestSave;
  if (!value) setConnectionTracesEnabled(false);
  const result = await save();
  if (sequence !== latestSave) return result._tag !== "Failure";
  if (result._tag === "Failure") {
    console.warn("[diagnostics] could not save the connection traces setting", result.cause);
    return false;
  }
  if (value) setConnectionTracesEnabled(true);
  return true;
}

// Imported lazily so the persistence graph never runs ahead of the imports `index.ts` orders first.
void import("../../persistence/imperative")
  .then(({ loadPreferences }) => loadPreferences())
  .then((preferences) => {
    if (!changedSinceLoad && latestSave === 0) {
      sending = preferences.connectionTracesEnabled === true;
    }
  })
  .catch((error: unknown) => {
    console.warn("[tracing] could not read the connection traces setting", error);
  });
