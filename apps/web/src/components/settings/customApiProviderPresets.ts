import {
  ProviderDriverKind,
  type CustomModelEntry,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts";
import { msg } from "gt-react";

export type CustomApiEngine = "claudeAgent" | "codex";
export type CodexWireApi = "responses" | "chat";

export interface CustomApiPresetModel {
  readonly slug: string;
  readonly name: string;
}

export interface CustomApiPresetEndpoint {
  readonly baseUrl: string;
  readonly baseUrlPlaceholder: string;
  readonly envKeyName?: string;
  readonly models: ReadonlyArray<CustomApiPresetModel>;
  readonly fastModelSlug?: string;
}

export interface CustomApiProviderPreset {
  readonly id: string;
  readonly slug: string;
  readonly label: string;
  readonly subtitle: string;
  readonly accentColor: string;
  readonly endpoints: {
    readonly claudeAgent: CustomApiPresetEndpoint;
    readonly codex: CustomApiPresetEndpoint;
  };
}

export const CUSTOM_API_PROVIDER_PRESETS: ReadonlyArray<CustomApiProviderPreset> = [
  {
    id: "deepseek",
    slug: "deepseek",
    label: msg("DeepSeek"),
    subtitle: msg("DeepSeek Chat / Reasoner"),
    accentColor: "#3b82f6",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://api.deepseek.com/anthropic",
        baseUrlPlaceholder: "https://api.deepseek.com/anthropic",
        models: [
          { slug: "deepseek-chat", name: "DeepSeek Chat" },
          { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
        ],
        fastModelSlug: "deepseek-chat",
      },
      codex: {
        baseUrl: "https://api.deepseek.com/v1",
        baseUrlPlaceholder: "https://api.deepseek.com/v1",
        envKeyName: "DEEPSEEK_API_KEY",
        models: [
          { slug: "deepseek-chat", name: "DeepSeek Chat" },
          { slug: "deepseek-reasoner", name: "DeepSeek Reasoner" },
        ],
      },
    },
  },
  {
    id: "zhipu",
    slug: "zhipu",
    label: msg("Zhipu GLM"),
    subtitle: msg("BigModel / Coding Plan"),
    accentColor: "#6366f1",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://open.bigmodel.cn/api/anthropic",
        baseUrlPlaceholder: "https://open.bigmodel.cn/api/anthropic",
        models: [
          { slug: "glm-5", name: "GLM-5" },
          { slug: "glm-4.7", name: "GLM-4.7" },
          { slug: "glm-4.5-air", name: "GLM-4.5 Air" },
        ],
        fastModelSlug: "glm-4.5-air",
      },
      codex: {
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        baseUrlPlaceholder: "https://open.bigmodel.cn/api/paas/v4",
        envKeyName: "BIGMODEL_API_KEY",
        models: [
          { slug: "glm-5", name: "GLM-5" },
          { slug: "glm-4.7", name: "GLM-4.7" },
        ],
      },
    },
  },
  {
    id: "kimi",
    slug: "kimi",
    label: msg("Kimi"),
    subtitle: msg("Moonshot / Kimi Coding"),
    accentColor: "#0ea5e9",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://api.moonshot.cn/anthropic",
        baseUrlPlaceholder: "https://api.moonshot.cn/anthropic",
        models: [
          { slug: "kimi-k2.5", name: "Kimi K2.5" },
          { slug: "kimi-k2-thinking", name: "Kimi K2 Thinking" },
          { slug: "kimi-for-coding", name: "Kimi for Coding" },
        ],
        fastModelSlug: "kimi-k2.5",
      },
      codex: {
        baseUrl: "https://api.moonshot.cn/v1",
        baseUrlPlaceholder: "https://api.moonshot.cn/v1",
        envKeyName: "MOONSHOT_API_KEY",
        models: [
          { slug: "kimi-k2.5", name: "Kimi K2.5" },
          { slug: "kimi-k2-thinking", name: "Kimi K2 Thinking" },
        ],
      },
    },
  },
  {
    id: "minimax",
    slug: "minimax",
    label: msg("MiniMax"),
    subtitle: msg("MiniMax M2.5 / Coding Plan"),
    accentColor: "#ec4899",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://api.minimaxi.com/anthropic",
        baseUrlPlaceholder: "https://api.minimaxi.com/anthropic",
        models: [
          { slug: "MiniMax-M2.5", name: "MiniMax M2.5" },
          { slug: "MiniMax-M2.1", name: "MiniMax M2.1" },
        ],
        fastModelSlug: "MiniMax-M2.5",
      },
      codex: {
        baseUrl: "https://api.minimaxi.com/v1",
        baseUrlPlaceholder: "https://api.minimaxi.com/v1",
        envKeyName: "MINIMAX_API_KEY",
        models: [
          { slug: "MiniMax-M2.5", name: "MiniMax M2.5" },
          { slug: "MiniMax-M2.1", name: "MiniMax M2.1" },
        ],
      },
    },
  },
  {
    id: "dashscope",
    slug: "qwen",
    label: msg("Alibaba DashScope (Qwen)"),
    subtitle: msg("DashScope / Qwen3 Coder"),
    accentColor: "#f97316",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://dashscope.aliyuncs.com/apps/anthropic",
        baseUrlPlaceholder: "https://dashscope.aliyuncs.com/apps/anthropic",
        models: [
          { slug: "qwen3-coder-plus", name: "Qwen3 Coder Plus" },
          { slug: "qwen3-max", name: "Qwen3 Max" },
          { slug: "qwen3.5-plus", name: "Qwen3.5 Plus" },
        ],
        fastModelSlug: "qwen3-coder-plus",
      },
      codex: {
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        baseUrlPlaceholder: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        envKeyName: "DASHSCOPE_API_KEY",
        models: [
          { slug: "qwen3-coder-plus", name: "Qwen3 Coder Plus" },
          { slug: "qwen3-max", name: "Qwen3 Max" },
          { slug: "qwen3.5-plus", name: "Qwen3.5 Plus" },
        ],
      },
    },
  },
  {
    id: "siliconflow",
    slug: "siliconflow",
    label: msg("SiliconFlow"),
    subtitle: msg("DeepSeek / Qwen / GLM"),
    accentColor: "#8b5cf6",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://api.siliconflow.cn",
        baseUrlPlaceholder: "https://api.siliconflow.cn",
        models: [
          { slug: "deepseek-ai/DeepSeek-V3.2", name: "DeepSeek V3.2" },
          { slug: "Qwen/Qwen3-Coder-480B-A35B-Instruct", name: "Qwen3 Coder 480B" },
          { slug: "zai-org/GLM-4.7", name: "GLM-4.7" },
        ],
        fastModelSlug: "deepseek-ai/DeepSeek-V3.2",
      },
      codex: {
        baseUrl: "https://api.siliconflow.cn/v1",
        baseUrlPlaceholder: "https://api.siliconflow.cn/v1",
        envKeyName: "SILICONFLOW_API_KEY",
        models: [
          { slug: "deepseek-ai/DeepSeek-V3.2", name: "DeepSeek V3.2" },
          { slug: "Qwen/Qwen3-Coder-480B-A35B-Instruct", name: "Qwen3 Coder 480B" },
        ],
      },
    },
  },
  {
    id: "openrouter",
    slug: "openrouter",
    label: msg("OpenRouter"),
    subtitle: msg("Multi-provider gateway"),
    accentColor: "#10b981",
    endpoints: {
      claudeAgent: {
        baseUrl: "https://openrouter.ai/api",
        baseUrlPlaceholder: "https://openrouter.ai/api",
        models: [
          { slug: "deepseek/deepseek-chat-v3.1", name: "DeepSeek V3.1" },
          { slug: "qwen/qwen3-coder", name: "Qwen3 Coder" },
          { slug: "z-ai/glm-4.7", name: "GLM-4.7" },
          { slug: "moonshotai/kimi-k2", name: "Kimi K2" },
        ],
        fastModelSlug: "deepseek/deepseek-chat-v3.1",
      },
      codex: {
        baseUrl: "https://openrouter.ai/api/v1",
        baseUrlPlaceholder: "https://openrouter.ai/api/v1",
        envKeyName: "OPENROUTER_API_KEY",
        models: [
          { slug: "deepseek/deepseek-chat-v3.1", name: "DeepSeek V3.1" },
          { slug: "qwen/qwen3-coder", name: "Qwen3 Coder" },
          { slug: "openai/gpt-5.4", name: "GPT-5.4" },
        ],
      },
    },
  },
  {
    id: "custom",
    slug: "custom",
    label: msg("Custom API"),
    subtitle: msg("Anthropic / OpenAI compatible"),
    accentColor: "#64748b",
    endpoints: {
      claudeAgent: {
        baseUrl: "",
        baseUrlPlaceholder: "https://api.example.com/anthropic",
        models: [],
      },
      codex: {
        baseUrl: "",
        baseUrlPlaceholder: "https://api.example.com/v1",
        envKeyName: "CUSTOM_OPENAI_API_KEY",
        models: [],
      },
    },
  },
];

/**
 * Parses newline- or comma-separated model IDs, optionally carrying a display name via `slug | Name`.
 * Preserves preset display names when the slug matches a known preset model.
 */
export function parsePresetModelList(
  raw: string,
  knownModels: ReadonlyArray<CustomApiPresetModel> = [],
): ReadonlyArray<CustomModelEntry> {
  const knownBySlug = new Map(knownModels.map((model) => [model.slug, model.name]));
  const seen = new Set<string>();
  const entries: CustomModelEntry[] = [];

  for (const segment of raw.split(/[\r\n,]+/u)) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) continue;
    const pipeIndex = trimmed.indexOf("|");
    const slug = (pipeIndex === -1 ? trimmed : trimmed.slice(0, pipeIndex)).trim();
    const explicitName = pipeIndex === -1 ? "" : trimmed.slice(pipeIndex + 1).trim();
    if (slug.length === 0 || seen.has(slug)) continue;
    seen.add(slug);
    const name = explicitName || knownBySlug.get(slug);
    entries.push(name ? { slug, name } : { slug });
  }

  return entries;
}

export function isValidHttpBaseUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  const parsed = URL.parse(trimmed);
  return (
    parsed !== null &&
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.hostname.length > 0
  );
}

/** Claude Code appends `/v1/messages` automatically; warn if the user pasted `/v1` or `/v1/messages`. */
export function claudeBaseUrlEndsWithV1(raw: string): boolean {
  const parsed = URL.parse(raw.trim());
  if (!parsed) return false;
  const pathname = parsed.pathname.replace(/\/+$/u, "");
  return /\/v1(?:\/messages)?$/iu.test(pathname);
}

/** Produces a CLI token that `@t3tools/shared/cliArgs#tokenizeCliArgs` round-trips verbatim. */
function quoteTokenForCliArgs(token: string): string {
  if (!token.includes("'")) {
    return `'${token}'`;
  }
  const escaped = token
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("$", "\\$")
    .replaceAll("`", "\\`");
  return `"${escaped}"`;
}

function formatTomlStringLiteral(value: string): string {
  const cleaned = value.replaceAll("\r", "").replaceAll("\n", " ").trim();
  return JSON.stringify(cleaned);
}

function sanitizeCodexProviderKey(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return cleaned.length > 0 && /^[a-z]/u.test(cleaned) ? cleaned : "custom_api";
}

function sanitizeEnvVarName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  return cleaned.length > 0 && /^[A-Z_]/u.test(cleaned) ? cleaned : fallback;
}

export function buildCodexCustomProviderLaunchArgs(input: {
  readonly providerKey: string;
  readonly providerName: string;
  readonly baseUrl: string;
  readonly envKey: string;
  readonly wireApi: CodexWireApi;
  readonly defaultModel?: string | undefined;
}): string {
  const key = sanitizeCodexProviderKey(input.providerKey);
  const envKey = sanitizeEnvVarName(input.envKey, "CUSTOM_OPENAI_API_KEY");
  const entries: ReadonlyArray<readonly [string, string]> = [
    ["model_provider", formatTomlStringLiteral(key)],
    [`model_providers.${key}.name`, formatTomlStringLiteral(input.providerName.trim() || key)],
    [`model_providers.${key}.base_url`, formatTomlStringLiteral(input.baseUrl.trim())],
    [`model_providers.${key}.env_key`, formatTomlStringLiteral(envKey)],
    [`model_providers.${key}.wire_api`, formatTomlStringLiteral(input.wireApi)],
    ...(input.defaultModel?.trim()
      ? ([["model", formatTomlStringLiteral(input.defaultModel.trim())]] as const)
      : []),
  ];
  return entries
    .map(([configKey, tomlValue]) => `-c ${quoteTokenForCliArgs(`${configKey}=${tomlValue}`)}`)
    .join(" ");
}

export interface BuildCustomApiInstanceInput {
  readonly preset: CustomApiProviderPreset;
  readonly engine: CustomApiEngine;
  readonly displayName: string;
  readonly accentColor: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly selectedModels: ReadonlyArray<CustomModelEntry>;
  readonly defaultModelSlug?: string | undefined;
  readonly wireApi?: CodexWireApi;
}

export function buildCustomApiProviderInstanceConfig(
  input: BuildCustomApiInstanceInput,
): ProviderInstanceConfig {
  const endpoint = input.preset.endpoints[input.engine];
  const dedupedModels: CustomModelEntry[] = [];
  const seen = new Set<string>();
  for (const entry of input.selectedModels) {
    const slug = entry.slug.trim();
    if (slug.length === 0 || seen.has(slug)) continue;
    seen.add(slug);
    const name = entry.name?.trim();
    dedupedModels.push(name && name !== slug ? { slug, name } : { slug });
  }

  const trimmedDefault = input.defaultModelSlug?.trim();
  const orderedModels =
    trimmedDefault && dedupedModels.some((model) => model.slug === trimmedDefault)
      ? [
          ...dedupedModels.filter((model) => model.slug === trimmedDefault),
          ...dedupedModels.filter((model) => model.slug !== trimmedDefault),
        ]
      : dedupedModels;

  const trimmedBaseUrl = input.baseUrl.trim();
  const trimmedApiKey = input.apiKey.trim();
  const trimmedLabel = input.displayName.trim() || input.preset.label;
  const primaryModel = orderedModels[0]?.slug;

  if (input.engine === "claudeAgent") {
    const fastModel =
      (endpoint.fastModelSlug &&
      orderedModels.some((model) => model.slug === endpoint.fastModelSlug)
        ? endpoint.fastModelSlug
        : undefined) ?? primaryModel;
    // Official api.anthropic.com uses x-api-key; third-party coding endpoints use Bearer auth.
    const credentialEnvName =
      URL.parse(trimmedBaseUrl)?.hostname === "api.anthropic.com"
        ? "ANTHROPIC_API_KEY"
        : "ANTHROPIC_AUTH_TOKEN";
    const environment: ProviderInstanceEnvironmentVariable[] = [
      { name: "ANTHROPIC_BASE_URL", value: trimmedBaseUrl, sensitive: false },
      { name: credentialEnvName, value: trimmedApiKey, sensitive: true },
      ...(primaryModel
        ? [
            { name: "ANTHROPIC_MODEL", value: primaryModel, sensitive: false },
            { name: "ANTHROPIC_DEFAULT_SONNET_MODEL", value: primaryModel, sensitive: false },
            { name: "ANTHROPIC_DEFAULT_OPUS_MODEL", value: primaryModel, sensitive: false },
          ]
        : []),
      ...(fastModel
        ? [
            { name: "ANTHROPIC_SMALL_FAST_MODEL", value: fastModel, sensitive: false },
            { name: "ANTHROPIC_DEFAULT_HAIKU_MODEL", value: fastModel, sensitive: false },
          ]
        : []),
      { name: "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", value: "1", sensitive: false },
    ];
    return {
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      displayName: trimmedLabel,
      ...(input.accentColor ? { accentColor: input.accentColor } : {}),
      environment,
      ...(orderedModels.length > 0 ? { config: { customModels: orderedModels } } : {}),
    };
  }

  const envKey = sanitizeEnvVarName(
    endpoint.envKeyName ?? `${input.preset.slug}_API_KEY`,
    "CUSTOM_OPENAI_API_KEY",
  );
  const launchArgs = buildCodexCustomProviderLaunchArgs({
    providerKey: input.preset.slug,
    providerName: trimmedLabel,
    baseUrl: trimmedBaseUrl,
    envKey,
    wireApi: input.wireApi ?? "responses",
    defaultModel: primaryModel,
  });
  return {
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    displayName: trimmedLabel,
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
    environment: [{ name: envKey, value: trimmedApiKey, sensitive: true }],
    config: {
      setupMode: "existing",
      launchArgs,
      ...(orderedModels.length > 0 ? { customModels: orderedModels } : {}),
    },
  };
}
