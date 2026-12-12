import { assert, describe, it } from "@effect/vitest";
import { OrchestrationV2UserInputQuestion } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";
import * as AcpSchema from "effect-acp/schema";

import { parseElicitationForm, withOptionalChoices } from "./elicitationForm.ts";

const decodeElicitationSchema = Schema.decodeUnknownSync(AcpSchema.ElicitationSchema);
const decodeQuestion = Schema.decodeUnknownSync(OrchestrationV2UserInputQuestion);
const accepted = (content: Record<string, EffectAcpSchema.ElicitationContentValue>) => ({
  action: "accept",
  content,
});

describe("parseElicitationForm", () => {
  it("asks for explicit confirmation when the form has no fields", () => {
    const form = parseElicitationForm(
      decodeElicitationSchema({ type: "object", properties: {} }),
      "Run the push hooks?",
    );
    assert(form !== undefined);
    assert.lengthOf(form.questions, 1);
    const question = decodeQuestion(form.questions[0]);
    assert.strictEqual(question.question, "Run the push hooks?");
    assert.strictEqual(question.allowCustomAnswer, false);
    assert.deepStrictEqual(
      question.options.map(({ label }) => label),
      ["Confirm", "Cancel"],
    );
    assert.deepStrictEqual(form.respond({ [question.id]: "confirm" }), {
      action: "accept",
      content: {},
    });
    assert.deepStrictEqual(form.respond({ [question.id]: "cancel" }), { action: "decline" });
    assert.deepStrictEqual(form.respond({}), { action: "decline" });
  });

  for (const type of ["string", "array"] as const) {
    it.each([
      { values: [" padded ", "", "plain"], labels: ["padded", '""', "plain"] },
      { values: [" a", "a", "b"], labels: ['" a"', '"a"', "b"] },
      { values: [" a", "a", '"a"'], labels: ['" a"', '"a"', '"\\"a\\""'] },
    ])(
      `preserves ${type} enum values with distinct readable labels: $values`,
      ({ values, labels }) => {
        const form = parseElicitationForm(
          {
            type: "object",
            properties: {
              answer:
                type === "array"
                  ? { type, items: { type: "string", enum: values } }
                  : { type, enum: values },
            },
            required: ["answer"],
          },
          "Choose",
        );
        assert(form !== undefined);
        const question = form.questions[0];
        assert(question !== undefined);
        assert.deepStrictEqual(
          question.options.map((option) => option.label),
          labels,
        );
        assert.deepStrictEqual(
          question.options.map((option) => option.value),
          values,
        );
        assert.strictEqual(question.allowCustomAnswer, false);
        assert.strictEqual(question.multiSelect, type === "array" ? true : undefined);
        for (const value of values) {
          const answer = type === "array" ? [value] : value;
          assert.deepStrictEqual(form.respond({ answer }), accepted({ answer }));
        }
      },
    );
  }

  it("keeps a titled choice whose value and title are both empty", () => {
    const choices = [
      { const: "", title: "" },
      { const: "fast", title: "Fast" },
    ];
    const requestedSchema = decodeElicitationSchema({
      type: "object",
      required: ["mode", "tags"],
      properties: {
        mode: { type: "string", oneOf: choices },
        tags: { type: "array", items: { anyOf: choices } },
      },
    });
    const form = parseElicitationForm(requestedSchema, "Configure this run");
    assert(form !== undefined);
    assert.deepStrictEqual(
      form.questions.map((question) => question.options.map(({ label, value }) => [label, value])),
      [
        [
          ['""', ""],
          ["Fast", "fast"],
        ],
        [
          ['""', ""],
          ["Fast", "fast"],
        ],
      ],
    );
    assert.deepStrictEqual(
      form.respond({ mode: "", tags: [""] }),
      accepted({ mode: "", tags: [""] }),
    );
  });

  it("asks each question once when a choice has a free-text companion field", () => {
    // OMP's ask dialog follows each choice `q<n>` with a free-text `q<n>__other` field.
    const ask = (question: string, header: string) => ({
      type: "string",
      title: question,
      description: header,
      oneOf: [
        { const: "Yes", title: "Yes" },
        { const: "No", title: "No" },
      ],
    });
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          q0: ask("Use Postgres for the new service?", "Database"),
          q0__other: { type: "string", title: "Other (type your own)" },
          q1: ask("Deploy to staging first?", "Deploy"),
          q1__other: { type: "string", title: "Other (type your own)" },
        },
      },
      "Answer 2 questions",
    );
    assert(form !== undefined);
    assert.deepStrictEqual(
      form.questions.map((question) =>
        [question.header, question.question].some((text) => text.endsWith("?")),
      ),
      [true, true],
    );
    assert.deepStrictEqual(
      form.respond({ q0: "Yes", q1: "Only on Fridays" }),
      accepted({
        q0: "Yes",
        q1__other: "Only on Fridays",
      }),
    );

    // A single-underscore `<id>_other` companion folds the same way.
    const singleUnderscore = parseElicitationForm(
      {
        type: "object",
        properties: {
          q0: ask("Use Postgres for the new service?", "Database"),
          q0_other: { type: "string", title: "Other" },
        },
      },
      "Answer 1 question",
    );
    assert(singleUnderscore !== undefined);
    assert.deepStrictEqual(
      singleUnderscore.questions.map((question) => question.id),
      ["q0"],
    );
    assert.deepStrictEqual(
      singleUnderscore.respond({ q0: "Only on Fridays" }),
      accepted({
        q0_other: "Only on Fridays",
      }),
    );

    // With allowOther, typed text still goes to the folded companion, not the choice.
    const allowOther = parseElicitationForm(
      {
        type: "object",
        properties: {
          framework: { type: "string", enum: ["react", "vue"] },
          framework_other: { type: "string" },
        },
      },
      "Pick a framework",
      { allowOther: true },
    );
    assert(allowOther !== undefined);
    assert.deepStrictEqual(
      allowOther.respond({ framework: "svelte" }),
      accepted({ framework_other: "svelte" }),
    );

    // A multi-select answer can carry options and free text together, so both fields stay.
    const multi = parseElicitationForm(
      {
        type: "object",
        properties: {
          q0: { type: "array", title: "Databases?", items: { anyOf: [{ const: "Postgres" }] } },
          q0__other: { type: "string", title: "Other (type your own)" },
        },
      },
      "Databases?",
    );
    assert(multi !== undefined);
    assert.deepStrictEqual(
      multi.questions.map((question) => [question.id, question.required]),
      [
        ["q0", undefined],
        ["q0__other", false],
      ],
    );
    assert.deepStrictEqual(
      multi.respond({ q0: ["Postgres"], q0__other: "SQLite" }),
      accepted({
        q0: ["Postgres"],
        q0__other: "SQLite",
      }),
    );
  });

  it("requires a multi-select only for a required minimum and accepts none otherwise", () => {
    const items = { type: "string", enum: ["web", "mobile"] };
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          targets: { type: "array", minItems: 1, items },
          extras: { type: "array", items },
          platforms: { type: "array", minItems: 1, items },
          pair: { type: "array", minItems: 2, items },
        },
        required: ["targets", "pair"],
      },
      "Choose",
    );
    assert(form !== undefined);
    assert.deepStrictEqual(
      form.questions.map((question) => [question.id, question.required, question.minSelections]),
      [
        ["targets", true, undefined],
        ["extras", undefined, undefined],
        ["platforms", undefined, undefined],
        ["pair", true, 2],
      ],
    );
    assert.deepStrictEqual(form.respond({ targets: ["web"], pair: ["web"] }), {
      action: "cancel",
    });
    assert.deepStrictEqual(
      form.respond({ targets: ["web"], extras: [], platforms: [], pair: ["web", "mobile"] }),
      accepted({ targets: ["web"], extras: [], pair: ["web", "mobile"] }),
    );
  });

  it("marks optional number and integer fields as not required and omits blank answers", () => {
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          limit: { type: "integer" },
          ratio: { type: "number" },
          retries: { type: "integer" },
          threshold: { type: "number" },
        },
        required: ["retries", "threshold"],
      },
      "Configure limits",
    );
    assert(form !== undefined);
    assert.deepStrictEqual(
      form.questions.map((question) => [question.id, question.required]),
      [
        ["limit", false],
        ["ratio", false],
        ["retries", undefined],
        ["threshold", undefined],
      ],
    );
    assert.deepStrictEqual(
      form.respond({ limit: "", ratio: "", retries: "3", threshold: "0.5" }),
      accepted({
        retries: 3,
        threshold: 0.5,
      }),
    );
    assert.deepStrictEqual(form.respond({ limit: "", ratio: "", retries: "", threshold: "0.5" }), {
      action: "cancel",
    });
  });

  it("lets optional boolean and single-choice fields be skipped", () => {
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          extras: { type: "boolean" },
          mode: { type: "string", enum: ["", "fast"] },
          confirm: { type: "boolean" },
          tier: { type: "string", enum: ["free", "pro"] },
        },
        required: ["confirm", "tier"],
      },
      "Configure run",
    );
    assert(form !== undefined);
    assert.deepStrictEqual(
      form.questions.map((question) => [question.id, question.required]),
      [
        ["extras", false],
        ["mode", false],
        ["confirm", undefined],
        ["tier", undefined],
      ],
    );
    assert.deepStrictEqual(
      form.respond({ confirm: "true", tier: "pro" }),
      accepted({
        confirm: true,
        tier: "pro",
      }),
    );
    assert.deepStrictEqual(
      form.respond({ extras: "false", mode: "", confirm: "true", tier: "pro" }),
      accepted({ extras: false, mode: "", confirm: true, tier: "pro" }),
    );
    assert.deepStrictEqual(form.respond({ extras: "true", tier: "pro" }), { action: "cancel" });
  });

  it("omits a skipped optional text field that cannot be empty", () => {
    const form = parseElicitationForm(
      {
        type: "object",
        properties: {
          nickname: { type: "string", minLength: 1, default: "guest" },
          note: { type: "string" },
        },
      },
      "Who are you?",
    );
    assert(form !== undefined);
    assert.deepStrictEqual(form.respond({ nickname: "", note: "" }), accepted({ note: "" }));
    assert.deepStrictEqual(
      form.respond({ nickname: "sam", note: "" }),
      accepted({
        nickname: "sam",
        note: "",
      }),
    );

    const withCompanion = parseElicitationForm(
      {
        type: "object",
        properties: {
          q0: { type: "string", enum: ["Yes", "No"] },
          q0__other: { type: "string", minLength: 1 },
        },
      },
      "Proceed?",
    );
    assert(withCompanion !== undefined);
    assert.deepStrictEqual(withCompanion.respond({ q0: "" }), accepted({}));
  });
});

describe("withOptionalChoices", () => {
  const choice = (id: string) => ({
    id,
    header: id,
    question: id,
    options: [{ label: "Fast", description: "Fast", value: "fast" }],
  });
  const form = withOptionalChoices(
    {
      questions: [
        choice("mode"),
        choice("tier"),
        { ...choice("tags"), multiSelect: true },
        { ...choice("notes"), options: [] },
      ],
      respond: (answers) => ({ action: "accept", content: { answered: Object.keys(answers) } }),
    },
    {
      type: "object",
      properties: {
        mode: { type: "string" },
        tier: { type: "string" },
        tags: { type: "array" },
        notes: { type: "string" },
      },
      required: ["tier"],
    },
  );

  it("answers without a skipped choice and cancels without a required one", () => {
    assert.deepStrictEqual(form.respond({ tier: "fast" }), {
      action: "accept",
      content: { answered: ["tier"] },
    });
    assert.deepStrictEqual(form.respond({ mode: "fast" }), { action: "cancel" });
  });
});
