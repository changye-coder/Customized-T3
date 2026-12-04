import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { describe, expect, it } from "vite-plus/test";

import {
  buildCodexCustomProviderLaunchArgs,
  buildCustomApiProviderInstanceConfig,
  claudeBaseUrlEndsWithV1,
  CUSTOM_API_PROVIDER_PRESETS,
  isValidHttpBaseUrl,
  parsePresetModelList,
} from "./customApiProviderPresets";

describe("customApiProviderPresets", () => {
  it("exposes all expected Chinese, gateway, and custom presets", () => {
    expect(CUSTOM_API_PROVIDER_PRESETS.map((preset) => preset.id)).toEqual([
      "deepseek",
      "zhipu",
      "kimi",
      "minimax",
      "dashscope",
      "siliconflow",
      "openrouter",
      "custom",
    ]);
  });

  it("parses newline/comma-separated models with dedupe and preset display names", () => {
    const deepseek = CUSTOM_API_PROVIDER_PRESETS.find((preset) => preset.id === "deepseek")!;
    const parsed = parsePresetModelList(
      "deepseek-chat, deepseek-reasoner\ndeepseek-chat\nmy-model | My Custom Model",
      deepseek.endpoints.claudeAgent.models,
    );
    expect(parsed).toEqual([
      { slug: "deepseek-chat", name: "DeepSeek Chat" },
      { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      { slug: "my-model", name: "My Custom Model" },
    ]);
  });

  it("validates HTTP/HTTPS base URLs and detects Claude trailing /v1", () => {
    expect(isValidHttpBaseUrl("https://api.deepseek.com/anthropic")).toBe(true);
    expect(isValidHttpBaseUrl("http://127.0.0.1:4000/v1")).toBe(true);
    expect(isValidHttpBaseUrl("not-a-url")).toBe(false);
    expect(isValidHttpBaseUrl("ftp://example.com")).toBe(false);

    expect(claudeBaseUrlEndsWithV1("https://api.deepseek.com/anthropic")).toBe(false);
    expect(claudeBaseUrlEndsWithV1("https://api.example.com/v1")).toBe(true);
    expect(claudeBaseUrlEndsWithV1("https://api.example.com/v1/messages/")).toBe(true);
  });

  it("builds a Claude (Anthropic-compatible) instance with sensitive token and user-selected default/fast models", () => {
    const zhipu = CUSTOM_API_PROVIDER_PRESETS.find((preset) => preset.id === "zhipu")!;
    const instance = buildCustomApiProviderInstanceConfig({
      preset: zhipu,
      engine: "claudeAgent",
      displayName: "智谱 GLM",
      accentColor: "#6366f1",
      baseUrl: "https://open.bigmodel.cn/api/anthropic",
      apiKey: "sk-zhipu-secret",
      selectedModels: [
        { slug: "glm-4.7", name: "GLM-4.7" },
        { slug: "glm-5", name: "GLM-5" },
        { slug: "glm-4.5-air", name: "GLM-4.5 Air" },
      ],
      defaultModelSlug: "glm-5",
    });

    expect(instance.driver).toBe("claudeAgent");
    expect(instance.displayName).toBe("智谱 GLM");
    expect(instance.enabled).toBe(true);
    expect(instance.environment).toEqual([
      {
        name: "ANTHROPIC_BASE_URL",
        value: "https://open.bigmodel.cn/api/anthropic",
        sensitive: false,
      },
      { name: "ANTHROPIC_AUTH_TOKEN", value: "sk-zhipu-secret", sensitive: true },
      { name: "ANTHROPIC_MODEL", value: "glm-5", sensitive: false },
      { name: "ANTHROPIC_DEFAULT_SONNET_MODEL", value: "glm-5", sensitive: false },
      { name: "ANTHROPIC_DEFAULT_OPUS_MODEL", value: "glm-5", sensitive: false },
      { name: "ANTHROPIC_SMALL_FAST_MODEL", value: "glm-4.5-air", sensitive: false },
      { name: "ANTHROPIC_DEFAULT_HAIKU_MODEL", value: "glm-4.5-air", sensitive: false },
      { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", sensitive: false },
    ]);
    expect(instance.config).toEqual({
      customModels: [
        { slug: "glm-5", name: "GLM-5" },
        { slug: "glm-4.7", name: "GLM-4.7" },
        { slug: "glm-4.5-air", name: "GLM-4.5 Air" },
      ],
    });
  });

  it("builds a Codex (OpenAI-compatible) instance with TOML-valid launchArgs that round-trip tokenizeCliArgs", () => {
    const deepseek = CUSTOM_API_PROVIDER_PRESETS.find((preset) => preset.id === "deepseek")!;
    const instance = buildCustomApiProviderInstanceConfig({
      preset: deepseek,
      engine: "codex",
      displayName: "DeepSeek (Codex)",
      accentColor: "#3b82f6",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-deepseek-secret",
      selectedModels: [
        { slug: "deepseek-chat", name: "DeepSeek Chat" },
        { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
      ],
      defaultModelSlug: "deepseek-chat",
      wireApi: "responses",
    });

    expect(instance.driver).toBe("codex");
    expect(instance.environment).toEqual([
      { name: "DEEPSEEK_API_KEY", value: "sk-deepseek-secret", sensitive: true },
    ]);
    const config = instance.config as {
      setupMode: string;
      launchArgs: string;
      customModels: ReadonlyArray<{ slug: string; name?: string }>;
    };
    expect(config.setupMode).toBe("existing");
    expect(config.customModels).toEqual([
      { slug: "deepseek-chat", name: "DeepSeek Chat" },
      { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
    ]);

    const tokens = tokenizeCliArgs(config.launchArgs);
    expect(tokens).toEqual([
      "-c",
      'model_provider="deepseek"',
      "-c",
      'model_providers.deepseek.name="DeepSeek (Codex)"',
      "-c",
      'model_providers.deepseek.base_url="https://api.deepseek.com/v1"',
      "-c",
      'model_providers.deepseek.env_key="DEEPSEEK_API_KEY"',
      "-c",
      'model_providers.deepseek.wire_api="responses"',
      "-c",
      'model="deepseek-chat"',
    ]);
  });

  it("safely quotes Codex launchArgs even when the display name contains quotes", () => {
    const launchArgs = buildCodexCustomProviderLaunchArgs({
      providerKey: "my-custom",
      providerName: `O'Reilly "API"`,
      baseUrl: "https://gateway.example.com/v1",
      envKey: "MY_API_KEY",
      wireApi: "chat",
      defaultModel: "qwen3-coder-plus",
    });
    const tokens = tokenizeCliArgs(launchArgs);
    expect(tokens).toContain('model_provider="my_custom"');
    expect(tokens).toContain('model_providers.my_custom.name="O\'Reilly \\"API\\""');
    expect(tokens).toContain('model_providers.my_custom.wire_api="chat"');
    expect(tokens).toContain('model="qwen3-coder-plus"');
  });
});
