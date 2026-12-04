import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { EyeIcon, EyeOffIcon, GlobeIcon } from "lucide-react";
import { useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel } from "../ui/wizard";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import {
  buildCustomApiProviderInstanceConfig,
  claudeBaseUrlEndsWithV1,
  CUSTOM_API_PROVIDER_PRESETS,
  formatPresetModelsText,
  isValidHttpBaseUrl,
  parsePresetModelList,
  type CodexWireApi,
  type CustomApiEngine,
  type CustomApiProviderPreset,
} from "./customApiProviderPresets";

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export function CustomApiProviderPresetPicker({
  disabled,
  onSelectPreset,
}: {
  readonly disabled: boolean;
  readonly onSelectPreset: (preset: CustomApiProviderPreset) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="mt-4 grid gap-2 border-t border-border/70 pt-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>Chinese & custom model APIs</T>
          </span>
        </div>
        <Badge size="sm" variant="outline">
          {gt`Claude / Codex`}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Quickly add DeepSeek, GLM, Kimi, MiniMax, Qwen, SiliconFlow, OpenRouter, or any
          Anthropic/OpenAI-compatible endpoint with an API key.
        </T>
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {CUSTOM_API_PROVIDER_PRESETS.map((preset) => {
          const label = m(preset.label);
          const subtitle = m(preset.subtitle);
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelectPreset(preset)}
              className="flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-2.5 text-left outline-none ring-1 ring-black/5 transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/6"
            >
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: preset.accentColor }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{label}</span>
                <span className="block truncate text-2xs text-muted-foreground">{subtitle}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CustomApiProviderPresetWizard({
  preset,
  environmentId,
  environmentLabel,
  existingIds,
  allowClaude,
  allowCodex,
  onBack,
  onCancel,
  onCreated,
}: {
  readonly preset: CustomApiProviderPreset;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly existingIds: ReadonlySet<string>;
  readonly allowClaude: boolean;
  readonly allowCodex: boolean;
  readonly onBack: () => void;
  readonly onCancel: () => void;
  readonly onCreated: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);

  const initialEngine: CustomApiEngine = allowClaude ? "claudeAgent" : "codex";
  const resolvedPresetLabel = m(preset.label);
  const [engine, setEngine] = useState<CustomApiEngine>(initialEngine);
  const [displayName, setDisplayName] = useState<string>(resolvedPresetLabel);
  const [instanceIdOverride, setInstanceIdOverride] = useState<string | null>(null);
  const [accentColor, setAccentColor] = useState<string>(preset.accentColor);
  const [baseUrl, setBaseUrl] = useState<string>(preset.endpoints[initialEngine].baseUrl);
  const [apiKey, setApiKey] = useState<string>("");
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [modelsText, setModelsText] = useState<string>(() =>
    formatPresetModelsText(preset.endpoints[initialEngine].models),
  );
  const [wireApi, setWireApi] = useState<CodexWireApi>("responses");
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const activeEndpoint = preset.endpoints[engine];
  const parsedModels = parsePresetModelList(modelsText, activeEndpoint.models);
  const driverKind = ProviderDriverKind.make(engine);

  const instanceId =
    instanceIdOverride ??
    deriveAvailableInstanceId(
      (candidateLabel) =>
        deriveInstanceId(driverKind, candidateLabel) || `${engine}_${preset.slug}`,
      displayName.trim() || preset.slug,
      existingIds,
    );

  const instanceIdError =
    instanceId.length === 0
      ? gt`Instance ID is required.`
      : instanceId.length > 64
        ? gt`Instance ID must be 64 characters or fewer.`
        : !INSTANCE_ID_PATTERN.test(instanceId)
          ? gt`Instance ID must start with a letter and use only letters, digits, '-', or '_'.`
          : existingIds.has(instanceId)
            ? gt`An instance named '${{ id: instanceId }}' already exists.`
            : null;

  const baseUrlError = !isValidHttpBaseUrl(baseUrl)
    ? gt`Enter a valid http:// or https:// API base URL.`
    : null;
  const apiKeyError = apiKey.trim().length === 0 ? gt`API key is required.` : null;
  const showClaudeV1Warning = engine === "claudeAgent" && claudeBaseUrlEndsWithV1(baseUrl);

  const handleEngineChange = (nextEngine: CustomApiEngine) => {
    if (nextEngine === engine) return;
    const prevEndpoint = preset.endpoints[engine];
    const nextEndpoint = preset.endpoints[nextEngine];
    setEngine(nextEngine);
    if (baseUrl.trim() === "" || baseUrl.trim() === prevEndpoint.baseUrl) {
      setBaseUrl(nextEndpoint.baseUrl);
    }
    const prevDefaultModelsText = formatPresetModelsText(prevEndpoint.models);
    if (modelsText.trim() === "" || modelsText.trim() === prevDefaultModelsText) {
      setModelsText(formatPresetModelsText(nextEndpoint.models));
    }
    setInstanceIdOverride(null);
  };

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope) || isSaving) return;
    setHasAttemptedSubmit(true);
    if (instanceIdError !== null || baseUrlError !== null || apiKeyError !== null) return;

    const normalizedAccentColor = normalizeProviderAccentColor(accentColor) ?? preset.accentColor;
    const nextInstance = buildCustomApiProviderInstanceConfig({
      preset,
      engine,
      displayName: displayName.trim() || resolvedPresetLabel,
      accentColor: normalizedAccentColor,
      baseUrl,
      apiKey,
      modelsText,
      wireApi,
    });
    const brandedId = ProviderInstanceId.make(instanceId);
    setIsSaving(true);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: brandedId,
      instance: nextInstance,
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setIsSaving(false);
      toastManager.add({
        type: "error",
        title: gt`Could not add provider instance`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }

    toastManager.add({
      type: "success",
      title: gt`Provider instance added`,
      description: gt`${{ provider: displayName.trim() || resolvedPresetLabel }} instance '${{ instanceId }}' was added.`,
    });
    onCreated(brandedId, driverKind);
  };

  return (
    <>
      <WizardHeader
        title={gt`Configure ${{ provider: resolvedPresetLabel }}`}
        description={
          <T>
            Connect an API-compatible model provider on <Var>{environmentLabel}</Var>.
          </T>
        }
      />

      <WizardPanel>
        <div className="grid gap-4">
          <SettingsGroup variant="plain">
            <SettingsRow
              title={gt`Agent engine`}
              description={
                engine === "claudeAgent"
                  ? gt`Uses Claude Code CLI with Anthropic Messages API compatibility (recommended for official Chinese Coding endpoints).`
                  : gt`Uses Codex CLI with an OpenAI-compatible custom provider.`
              }
              control={
                <div className="inline-flex rounded-md border border-border/70 bg-muted/40 p-0.5">
                  {allowClaude ? (
                    <button
                      type="button"
                      onClick={() => handleEngineChange("claudeAgent")}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                        engine === "claudeAgent"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {gt`Claude (Anthropic)`}
                    </button>
                  ) : null}
                  {allowCodex ? (
                    <button
                      type="button"
                      onClick={() => handleEngineChange("codex")}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                        engine === "codex"
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {gt`Codex (OpenAI)`}
                    </button>
                  ) : null}
                </div>
              }
            />

            <SettingsRow
              title={
                <label htmlFor="custom-preset-label">
                  {gt({ context: "noun, display name" })`Label`}
                </label>
              }
              description={gt`Shown in the provider and model picker.`}
              control={
                <Input
                  id="custom-preset-label"
                  size="sm"
                  className="w-full @min-[32rem]/settings-row:w-64"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              }
            />

            <SettingsRow
              title={<label htmlFor="custom-preset-instance-id">{gt`Instance ID`}</label>}
              description={gt`Letters, digits, '-', or '_'.`}
              status={
                hasAttemptedSubmit && instanceIdError ? (
                  <span role="alert" className="text-destructive">
                    {instanceIdError}
                  </span>
                ) : undefined
              }
              control={
                <Input
                  id="custom-preset-instance-id"
                  size="sm"
                  className="w-full @min-[32rem]/settings-row:w-64"
                  value={instanceId}
                  onChange={(event) => setInstanceIdOverride(event.target.value)}
                  aria-invalid={hasAttemptedSubmit && instanceIdError !== null}
                />
              }
            />

            <SettingsRow
              title={gt`Accent color`}
              description={gt`Optional marker shown in the picker.`}
              control={
                <ProviderAccentColorPicker
                  displayName={displayName || resolvedPresetLabel}
                  value={accentColor || undefined}
                  onCommit={(value) => setAccentColor(value)}
                  layout="inline"
                />
              }
            />

            <SettingsRow
              title={<label htmlFor="custom-preset-base-url">{gt`API Base URL`}</label>}
              description={
                engine === "claudeAgent"
                  ? gt`Anthropic-compatible endpoint root (do not append /v1/messages).`
                  : gt`OpenAI-compatible endpoint URL (typically ends with /v1 or /v4).`
              }
              status={
                hasAttemptedSubmit && baseUrlError ? (
                  <span role="alert" className="text-destructive">
                    {baseUrlError}
                  </span>
                ) : showClaudeV1Warning ? (
                  <span className="text-warning-foreground">
                    {gt`Claude Code appends /v1/messages automatically; remove trailing /v1 if requests return 404.`}
                  </span>
                ) : undefined
              }
              control={
                <Input
                  id="custom-preset-base-url"
                  size="sm"
                  className="w-full @min-[32rem]/settings-row:w-72"
                  placeholder={activeEndpoint.baseUrlPlaceholder}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  aria-invalid={hasAttemptedSubmit && baseUrlError !== null}
                />
              }
            />

            <SettingsRow
              title={<label htmlFor="custom-preset-api-key">{gt`API Key`}</label>}
              description={gt`Stored as a sensitive instance environment variable.`}
              status={
                hasAttemptedSubmit && apiKeyError ? (
                  <span role="alert" className="text-destructive">
                    {apiKeyError}
                  </span>
                ) : undefined
              }
              control={
                <div className="flex w-full items-center gap-1.5 @min-[32rem]/settings-row:w-72">
                  <Input
                    id="custom-preset-api-key"
                    type={showApiKey ? "text" : "password"}
                    size="sm"
                    className="min-w-0 flex-1"
                    placeholder="sk-..."
                    autoComplete="off"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    aria-invalid={hasAttemptedSubmit && apiKeyError !== null}
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="outline"
                    aria-label={showApiKey ? gt`Hide API key` : gt`Show API key`}
                    onClick={() => setShowApiKey((visible) => !visible)}
                  >
                    {showApiKey ? (
                      <EyeOffIcon className="size-3.5" />
                    ) : (
                      <EyeIcon className="size-3.5" />
                    )}
                  </Button>
                </div>
              }
            />

            {engine === "codex" ? (
              <SettingsRow
                title={gt`Codex wire API`}
                description={gt`Recent Codex CLI builds require Responses API compatibility; use Chat only with older CLIs or gateways.`}
                control={
                  <Select
                    value={wireApi}
                    onValueChange={(value) => {
                      if (value === "responses" || value === "chat") setWireApi(value);
                    }}
                  >
                    <SelectTrigger size="sm" className="w-full @min-[32rem]/settings-row:w-44">
                      <SelectValue>{wireApi === "responses" ? "responses" : "chat"}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end">
                      <SelectItem value="responses">responses</SelectItem>
                      <SelectItem value="chat">chat</SelectItem>
                    </SelectPopup>
                  </Select>
                }
              />
            ) : null}

            <SettingsRow
              title={<label htmlFor="custom-preset-models">{gt`Models`}</label>}
              description={gt`One model ID per line (the first model is used as the default).`}
              status={
                parsedModels.length > 0 ? (
                  <span className="text-muted-foreground">
                    {gt`${{ count: parsedModels.length }} configured · Default: ${{ model: parsedModels[0]!.slug }}`}
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    {gt`Optional. Leave empty to use the engine's reported models.`}
                  </span>
                )
              }
              control={
                <Textarea
                  id="custom-preset-models"
                  size="sm"
                  rows={3}
                  className="w-full @min-[32rem]/settings-row:w-72"
                  placeholder={gt`e.g. deepseek-chat`}
                  value={modelsText}
                  onChange={(event) => setModelsText(event.target.value)}
                />
              }
            />
          </SettingsGroup>

          {engine === "codex" ? (
            <Alert variant="info">
              <AlertDescription>
                <T>
                  Codex CLI connects via the OpenAI Responses API protocol. If a domestic endpoint
                  only supports /chat/completions, use the Claude (Anthropic) engine above or point
                  Base URL to a Responses-compatible gateway.
                </T>
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      </WizardPanel>

      <WizardFooter>
        <Button variant="outline" size="sm" disabled={isSaving} onClick={onBack}>
          {gt`Back`}
        </Button>
        <div className="flex items-center gap-2">
          <Button variant="ghost-muted" size="sm" disabled={isSaving} onClick={onCancel}>
            {gt`Cancel`}
          </Button>
          <Button
            size="sm"
            disabled={isSaving || !canManageProviders}
            onClick={() => void handleSave()}
          >
            {isSaving ? gt`Adding...` : gt`Add instance`}
          </Button>
        </div>
      </WizardFooter>
    </>
  );
}
