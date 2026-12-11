import { describe, expect, it } from "vite-plus/test";

import { modelShortName } from "./modelShortName.ts";

describe("modelShortName", () => {
  it.each([
    ["Claude Opus 5.5", ["Claude "], "Opus 5.5"],
    ["GPT-6.1-Sol", ["GPT-"], "6.1 Sol"],
    ["Grok 4 Pro", [], undefined],
    ["GPT-5.5", ["GPT-"], undefined],
    ["Gemini 3.1 Pro", ["Gemini "], "3.1 Pro"],
    ["DeepSeek-V3.2-Speciale", [], "V3.2 Speciale"],
    ["DeepSeek V4 Pro", ["DeepSeek "], "V4 Pro"],
    ["DeepSeek V4 Pro", [], undefined],
  ] as const)("gives %s on families %j the short name %s", (name, families, expected) => {
    expect(modelShortName(name, families)).toBe(expected);
  });
});
