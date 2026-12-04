import { describe, expect, it } from "vite-plus/test";
import { createModelCapabilities } from "@t3tools/shared/model";

import { resolveClaudeModelsForCustomEndpoint } from "./ClaudeProvider.ts";
import { resolveCodexModelsForEndpoint } from "./CodexProvider.ts";

describe("custom endpoint model resolution", () => {
  const defaultCaps = createModelCapabilities({ optionDescriptors: [] });

  it("keeps built-in Claude models when using official Anthropic API or when customModels is empty", () => {
    const builtIn = [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        isDefault: true,
        capabilities: defaultCaps,
      },
    ];
    const official = resolveClaudeModelsForCustomEndpoint({
      builtInModels: builtIn,
      reportedModels: [],
      customModels: [{ slug: "deepseek-chat", name: "DeepSeek Chat" }],
      customApiEndpoint: false,
    });
    expect(official.map((model) => model.slug)).toEqual(["claude-opus-5-5", "deepseek-chat"]);
    expect(official[0]?.isDefault).toBe(true);

    const customProxyNoModels = resolveClaudeModelsForCustomEndpoint({
      builtInModels: builtIn,
      reportedModels: [],
      customModels: [],
      customApiEndpoint: true,
    });
    expect(customProxyNoModels.map((model) => model.slug)).toEqual(["claude-opus-5-5"]);
  });

  it("prefers configured custom models and ANTHROPIC_MODEL default on custom Anthropic endpoints", () => {
    const builtIn = [
      {
        slug: "claude-opus-5-5",
        name: "Claude Opus 5.5",
        isCustom: false,
        isDefault: true,
        capabilities: defaultCaps,
      },
    ];
    const resolved = resolveClaudeModelsForCustomEndpoint({
      builtInModels: builtIn,
      reportedModels: [],
      customModels: [
        { slug: "deepseek-chat", name: "DeepSeek Chat" },
        { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      ],
      customApiEndpoint: true,
      configuredModel: "deepseek-reasoner",
    });

    expect(resolved.map((model) => model.slug)).toEqual(["deepseek-chat", "deepseek-reasoner"]);
    expect(resolved.find((model) => model.slug === "deepseek-reasoner")?.isDefault).toBe(true);
    expect(resolved.find((model) => model.slug === "deepseek-chat")?.isDefault).toBeUndefined();
  });

  it("prefers configured custom models on custom Codex endpoints instead of built-in GPT models", () => {
    const snapshotModels = [
      {
        slug: "gpt-6-astra",
        name: "GPT-6 Astra",
        isCustom: false,
        isDefault: true,
        capabilities: defaultCaps,
      },
    ];
    const resolved = resolveCodexModelsForEndpoint({
      snapshotModels,
      customModels: [
        { slug: "qwen3-coder-plus", name: "Qwen3 Coder Plus" },
        { slug: "qwen3-max", name: "Qwen3 Max" },
      ],
      customEndpoint: "https://dashscope.aliyuncs.com",
      configuredModel: "qwen3-max",
    });

    expect(resolved.map((model) => model.slug)).toEqual(["qwen3-coder-plus", "qwen3-max"]);
    expect(resolved.find((model) => model.slug === "qwen3-max")?.isDefault).toBe(true);
    expect(resolved.find((model) => model.slug === "qwen3-coder-plus")?.isDefault).toBeUndefined();

    const nativeOpenAi = resolveCodexModelsForEndpoint({
      snapshotModels,
      customModels: [{ slug: "qwen3-coder-plus" }],
      customEndpoint: undefined,
    });
    expect(nativeOpenAi.map((model) => model.slug)).toEqual(["gpt-6-astra", "qwen3-coder-plus"]);
    expect(nativeOpenAi[0]?.isDefault).toBe(true);
  });
});
