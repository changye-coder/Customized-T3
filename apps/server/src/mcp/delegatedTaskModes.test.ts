import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { resolveInteractionMode, taskPrompt } from "./delegatedTaskModes.ts";

describe("delegated task interaction modes", () => {
  it.effect.each([undefined, "inherit", "collaborate"] as const)(
    "resolves a Collaborate coordinator's %s request to default",
    (requested) =>
      Effect.gen(function* () {
        assert.equal(yield* resolveInteractionMode("collaborate", requested), "default");
      }),
  );

  it.effect("allows a coordinator to request a Plan worker", () =>
    Effect.gen(function* () {
      assert.equal(yield* resolveInteractionMode("collaborate", "plan"), "plan");
    }),
  );

  it.effect("rejects a Plan parent's request for a Collaborate worker", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveInteractionMode("plan", "collaborate"));
      assert.equal(error.code, "interaction_mode_escalation_denied");
    }),
  );

  it("adds the specialty even when the role is omitted", () => {
    assert.equal(
      taskPrompt({ task: "Run the targeted tests.", specialty: "React Native" }),
      "Your specialty for this task is React Native.\n\nRun the targeted tests.",
    );
    assert.equal(taskPrompt({ task: "Run the targeted tests." }), "Run the targeted tests.");
  });
});
