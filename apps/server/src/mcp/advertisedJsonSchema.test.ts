import { expect, it } from "@effect/vitest";
import { EnvironmentThemeFile, OrchestratorMcpAskUserInput } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import { advertisedJsonSchema } from "./advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";

it("drops JSON noise and non-string enums, merges tagged unions, and keeps null where it is required", () => {
  const Every = Schema.Struct({ ms: Schema.Int });
  const tool = Tool.make("example", {
    parameters: Schema.Struct({
      threadId: Schema.optional(Schema.NullOr(Schema.String)),
      beforeRunId: Schema.NullOr(Schema.String),
      limit: Schema.optional(Schema.Int),
      version: EnvironmentThemeFile.fields.version,
      every: Schema.Union([Every, Schema.fromJsonString(Every)]),
      target: Schema.optional(
        Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
            Schema.Struct({ kind: Schema.Literal("number"), number: Schema.Int }),
          ]),
        ),
      ),
    }),
  });

  expect(advertisedJsonSchema(tool)).toEqual({
    type: "object",
    properties: {
      threadId: { type: "string" },
      beforeRunId: { anyOf: [{ type: "string" }, { type: "null" }] },
      limit: { type: "integer" },
      version: { type: "number", description: "Must be 1 when set." },
      every: { type: "object", properties: { ms: { type: "integer" } }, required: ["ms"] },
      target: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["url", "number"] },
          url: { type: "string" },
          number: { type: "integer" },
        },
        required: ["kind"],
      },
    },
    required: ["beforeRunId", "every"],
  });

  const isTheme = Schema.is(EnvironmentThemeFile);
  const theme = { name: "Example", appearance: "dark" };
  expect(isTheme(theme)).toBe(true);
  expect(isTheme({ ...theme, version: 1 })).toBe(true);
  expect(isTheme({ ...theme, version: 2 })).toBe(false);
  expect(isTheme({ ...theme, version: "1" })).toBe(false);
});

it("advertises only string enum values, which Gemini requires", () => {
  const enumValues: Array<unknown> = [];
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (typeof node !== "object" || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "enum" && Array.isArray(value)) enumValues.push(...value);
      else collect(value);
    }
  };
  collect(advertisedJsonSchema(ThemeToolkit.tools.t3_theme_set));

  expect(enumValues.filter((value) => typeof value !== "string")).toEqual([]);
});

it("advertises cleanup with a required task ID and optional branch control", () => {
  expect(advertisedJsonSchema(OrchestratorToolkit.tools.task_cleanup)).toEqual({
    type: "object",
    properties: {
      taskId: { type: "string" },
      deleteBranch: { type: "boolean" },
    },
    required: ["taskId"],
  });
});

it("advertises bounded question and option lists with plain object items", () => {
  expect(advertisedJsonSchema(OrchestratorToolkit.tools.t3_ask_user)).toMatchObject({
    type: "object",
    required: ["questions"],
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          required: ["header", "question", "options"],
          properties: {
            options: {
              type: "array",
              minItems: 1,
              maxItems: 6,
              items: { type: "object", required: ["label"] },
            },
          },
        },
      },
    },
  });
  const isInput = Schema.is(OrchestratorMcpAskUserInput);
  const question = { header: "Choices", question: "Continue?", options: [{ label: "Yes" }] };
  expect(isInput({ questions: [question] })).toBe(true);
  expect(isInput({ questions: [] })).toBe(false);
  expect(isInput({ questions: Array.from({ length: 5 }, () => question) })).toBe(false);
  expect(isInput({ questions: [{ ...question, options: [] }] })).toBe(false);
  expect(
    isInput({
      questions: [{ ...question, options: Array.from({ length: 7 }, () => ({ label: "Yes" })) }],
    }),
  ).toBe(false);
});

const advertisedOptions = (
  tool: Parameters<typeof advertisedJsonSchema>[0],
  path: ReadonlyArray<string>,
) => {
  let node: unknown = advertisedJsonSchema(tool);
  for (const key of path) {
    node =
      typeof node === "object" && node !== null && "properties" in node
        ? (node as { properties?: Record<string, unknown> }).properties?.[key]
        : undefined;
  }
  return node;
};

const optionObjectMap = {
  type: "object",
  additionalProperties: { anyOf: [{ type: "string" }, { type: "boolean" }] },
};

it("advertises target.options and modelSelection.options as an object map, not an array-or-object union", () => {
  const delegate = advertisedOptions(OrchestratorToolkit.tools.delegate_task, [
    "target",
    "options",
  ]);
  expect(delegate).toEqual({
    description:
      "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    ...optionObjectMap,
  });
  expect(delegate).not.toHaveProperty("anyOf");

  for (const tool of [
    ProjectToolkit.tools.t3_thread_launch,
    ThreadToolkit.tools.t3_thread_configure,
  ]) {
    const options = advertisedOptions(tool, ["modelSelection", "options"]);
    expect(options, tool.name).toMatchObject({ type: "object" });
    expect(options, tool.name).not.toHaveProperty("anyOf");
    expect(options, tool.name).not.toHaveProperty("items");
  }
});

it("advertises instanceId as a required string wherever an agent picks a model", () => {
  for (const [tool, key] of [
    [ProjectToolkit.tools.t3_thread_launch, "modelSelection"],
    [ThreadToolkit.tools.t3_thread_configure, "modelSelection"],
    [ProjectToolkit.tools.t3_project_create, "defaultModelSelection"],
    [ProjectToolkit.tools.t3_project_update, "defaultModelSelection"],
  ] as const) {
    const selection = advertisedOptions(tool, [key]);
    expect(selection, tool.name).toMatchObject({
      properties: { instanceId: { type: "string" }, model: { type: "string" } },
      required: ["instanceId", "model"],
    });
    expect(selection, tool.name).not.toHaveProperty("properties.provider");

    const fields: Record<string, Schema.Codec<unknown, unknown>> = tool.parametersSchema.fields;
    const decode = Schema.decodeUnknownSync(Schema.toCodecJson(fields[key]!));
    expect(decode({ provider: "codex", model: "gpt-6-astra" }), tool.name).toEqual({
      instanceId: "codex",
      model: "gpt-6-astra",
    });
  }
});

it("advertises null for t3_queue beforeRunId, which moves a queued message to the end", () => {
  const schema = advertisedJsonSchema(ThreadToolkit.tools.t3_queue) as {
    properties: Record<string, unknown>;
  };
  expect(schema.properties.beforeRunId).toEqual({
    anyOf: [{ type: "string" }, { type: "null" }],
  });
});
