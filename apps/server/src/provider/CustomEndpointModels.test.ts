import { describe, expect, it } from "@effect/vitest";
import { ClaudeSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { createModelCapabilities } from "@t3tools/shared/model";

import {
  buildClaudeCapabilitiesProbeQueryOptions,
  makePendingClaudeProvider,
  resolveClaudeModelsForCustomEndpoint,
} from "./ClaudeProvider.ts";
import {
  makeClaudeInstanceSettingsEnv,
  writeClaudeTempSettingsFile,
} from "./Drivers/ClaudeHome.ts";
import { makeClaudeQueryOptions } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { resolveCodexModelsForEndpoint } from "./CodexProvider.ts";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";

const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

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
      reportedModels: [
        {
          slug: "unselected-gateway-model",
          name: "Unselected Gateway Model",
          isCustom: false,
          capabilities: defaultCaps,
        },
      ],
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

  it.effect(
    "does not expose built-in Claude models in pending snapshot for custom Anthropic endpoints",
    () =>
      Effect.gen(function* () {
        const pending = yield* makePendingClaudeProvider(
          decodeClaudeSettings({
            enabled: true,
            binaryPath: "claude",
            customModels: [
              { slug: "deepseek-chat", name: "DeepSeek Chat" },
              { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
            ],
          }),
          undefined,
          {
            ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
            ANTHROPIC_MODEL: "deepseek-reasoner",
          },
        );

        expect(pending.models.map((model) => model.slug)).toEqual([
          "deepseek-chat",
          "deepseek-reasoner",
        ]);
        expect(pending.models.find((model) => model.slug === "deepseek-reasoner")?.isDefault).toBe(
          true,
        );
      }),
  );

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

  it.effect(
    "builds Claude settings.env overrides from instance env and guards against stale auth/backend collisions",
    () =>
      Effect.gen(function* () {
        expect(yield* makeClaudeInstanceSettingsEnv(undefined)).toBeUndefined();
        expect(yield* makeClaudeInstanceSettingsEnv([])).toBeUndefined();

        const tokenOverrides = yield* makeClaudeInstanceSettingsEnv([
          {
            name: "ANTHROPIC_BASE_URL",
            value: "https://api.deepseek.com/anthropic",
            sensitive: false,
          },
          { name: "ANTHROPIC_AUTH_TOKEN", value: "sk-deepseek", sensitive: true },
          { name: "CLAUDE_CONFIG_DIR", value: "~/.claude-alt", sensitive: false },
        ]);
        expect(tokenOverrides).toEqual({
          ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
          ANTHROPIC_AUTH_TOKEN: "sk-deepseek",
          ANTHROPIC_API_KEY: "",
          CLAUDE_CODE_OAUTH_TOKEN: "",
          CLAUDE_CODE_USE_BEDROCK: "",
          CLAUDE_CODE_USE_VERTEX: "",
        });

        const apiKeyOverrides = yield* makeClaudeInstanceSettingsEnv([
          { name: "ANTHROPIC_API_KEY", value: "sk-ant-custom", sensitive: true },
        ]);
        expect(apiKeyOverrides).toEqual({
          ANTHROPIC_API_KEY: "sk-ant-custom",
          ANTHROPIC_AUTH_TOKEN: "",
          CLAUDE_CODE_OAUTH_TOKEN: "",
          CLAUDE_CODE_USE_BEDROCK: "",
          CLAUDE_CODE_USE_VERTEX: "",
        });

        const fileSystem = yield* FileSystem.FileSystem;
        const tempSettings = yield* writeClaudeTempSettingsFile({
          disableAllHooks: true,
          env: tokenOverrides,
        });
        expect(yield* fileSystem.exists(tempSettings.filePath)).toBe(true);
        const contents = yield* fileSystem.readFileString(tempSettings.filePath);
        expect(contents).toContain("https://api.deepseek.com/anthropic");
        yield* tempSettings.cleanup;
        expect(yield* fileSystem.exists(tempSettings.filePath)).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it("forwards instance env overrides into Claude probe temp file path and query settings.env", () => {
    const tokenOverrides = {
      ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
      ANTHROPIC_AUTH_TOKEN: "sk-deepseek",
      ANTHROPIC_API_KEY: "",
    } as const;

    const probeOptions = buildClaudeCapabilitiesProbeQueryOptions({
      executablePath: "claude",
      abortController: new AbortController(),
      environment: {},
      settingsFilePath: "/tmp/t3code-claude-settings-test.json",
      cwd: undefined,
      managedMcpConfig: false,
      spawnVia: undefined,
    });
    expect(probeOptions.settings).toBe("/tmp/t3code-claude-settings-test.json");

    const queryOptions = makeClaudeQueryOptions({
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent_deepseek"),
        model: "deepseek-flash",
      },
      nativeThreadId: "thread-1",
      resume: false,
      cwd: null,
      instanceEnvironmentOverrides: tokenOverrides,
      sdkSettings: {
        env: {
          ANTHROPIC_MODEL: "explicit-launch-arg-model",
        },
      },
    });
    expect(queryOptions.settings).toMatchObject({
      env: {
        ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
        ANTHROPIC_AUTH_TOKEN: "sk-deepseek",
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_MODEL: "explicit-launch-arg-model",
      },
    });
  });
});
