import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  type CustomApiProbedModel,
  type CustomModelEntry,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCircle2Icon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { m as resolveMessage } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { WizardFooter, WizardHeader, WizardPanel } from "../ui/wizard";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import {
  buildCustomApiProviderInstanceConfig,
  claudeBaseUrlEndsWithV1,
  CUSTOM_API_PROVIDER_PRESETS,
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
  const probeModelsCommand = useAtomCommand(serverEnvironment.probeCustomApiModels, {
    reportFailure: false,
  });

  const initialEngine: CustomApiEngine = allowClaude ? "claudeAgent" : "codex";
  const resolvedPresetLabel = m(preset.label);
  const [engine, setEngine] = useState<CustomApiEngine>(initialEngine);
  const [displayName, setDisplayName] = useState<string>(resolvedPresetLabel);
  const [instanceIdOverride, setInstanceIdOverride] = useState<string | null>(null);
  const [accentColor, setAccentColor] = useState<string>(preset.accentColor);
  const [baseUrl, setBaseUrl] = useState<string>(preset.endpoints[initialEngine].baseUrl);
  const [apiKey, setApiKey] = useState<string>("");
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [wireApi, setWireApi] = useState<CodexWireApi>("responses");

  // Live-discovered & user-selected models (starts empty — never pre-fills Claude defaults).
  const probeRequestIdRef = useRef<number>(0);
  const [probedModels, setProbedModels] = useState<ReadonlyArray<CustomApiProbedModel>>([]);
  const [probedUrl, setProbedUrl] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [isProbing, setIsProbing] = useState<boolean>(false);
  const [modelSearch, setModelSearch] = useState<string>("");
  const [manualModelInput, setManualModelInput] = useState<string>("");
  const [selectedModels, setSelectedModels] = useState<ReadonlyArray<CustomModelEntry>>([]);
  const [defaultModelSlug, setDefaultModelSlug] = useState<string | null>(null);

  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const activeEndpoint = preset.endpoints[engine];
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
  const modelsError =
    selectedModels.length === 0
      ? gt`Fetch and select at least one model to import, or add a model ID manually.`
      : null;
  const showClaudeV1Warning = engine === "claudeAgent" && claudeBaseUrlEndsWithV1(baseUrl);

  const selectedSlugSet = new Set(selectedModels.map((model) => model.slug));
  const effectiveDefaultSlug =
    defaultModelSlug && selectedSlugSet.has(defaultModelSlug)
      ? defaultModelSlug
      : (selectedModels[0]?.slug ?? null);

  const normalizedSearch = modelSearch.trim().toLowerCase();
  const visibleProbedModels =
    normalizedSearch.length === 0
      ? probedModels
      : probedModels.filter(
          (model) =>
            model.id.toLowerCase().includes(normalizedSearch) ||
            (model.name?.toLowerCase().includes(normalizedSearch) ?? false) ||
            (model.ownedBy?.toLowerCase().includes(normalizedSearch) ?? false),
        );

  const allVisibleSelected =
    visibleProbedModels.length > 0 &&
    visibleProbedModels.every((model) => selectedSlugSet.has(model.id));

  const handleEngineChange = (nextEngine: CustomApiEngine) => {
    if (nextEngine === engine) return;
    probeRequestIdRef.current += 1;
    const prevEndpoint = preset.endpoints[engine];
    const nextEndpoint = preset.endpoints[nextEngine];
    setEngine(nextEngine);
    if (baseUrl.trim() === "" || baseUrl.trim() === prevEndpoint.baseUrl) {
      setBaseUrl(nextEndpoint.baseUrl);
    }
    setIsProbing(false);
    setProbedModels([]);
    setProbedUrl(null);
    setProbeError(null);
    setModelSearch("");
    setSelectedModels([]);
    setDefaultModelSlug(null);
    setInstanceIdOverride(null);
  };

  const toggleModelSelection = (entry: CustomModelEntry) => {
    const exists = selectedModels.some((model) => model.slug === entry.slug);
    if (exists) {
      const next = selectedModels.filter((model) => model.slug !== entry.slug);
      setSelectedModels(next);
      if (defaultModelSlug === entry.slug) {
        setDefaultModelSlug(next[0]?.slug ?? null);
      }
      return;
    }
    const next = [...selectedModels, entry];
    setSelectedModels(next);
    if (defaultModelSlug === null) {
      setDefaultModelSlug(entry.slug);
    }
  };

  const toggleAllVisibleProbed = () => {
    if (allVisibleSelected) {
      const visibleIds = new Set(visibleProbedModels.map((model) => model.id));
      const next = selectedModels.filter((model) => !visibleIds.has(model.slug));
      setSelectedModels(next);
      if (defaultModelSlug && !next.some((model) => model.slug === defaultModelSlug)) {
        setDefaultModelSlug(next[0]?.slug ?? null);
      }
      return;
    }
    const existing = new Set(selectedModels.map((model) => model.slug));
    const additions: CustomModelEntry[] = [];
    for (const model of visibleProbedModels) {
      if (existing.has(model.id)) continue;
      existing.add(model.id);
      additions.push(model.name ? { slug: model.id, name: model.name } : { slug: model.id });
    }
    const next = [...selectedModels, ...additions];
    setSelectedModels(next);
    if (defaultModelSlug === null && next[0]) {
      setDefaultModelSlug(next[0].slug);
    }
  };

  const handleAddManualModel = () => {
    const parsedEntries = parsePresetModelList(manualModelInput, activeEndpoint.models);
    if (parsedEntries.length === 0) return;
    const existing = new Set(selectedModels.map((model) => model.slug));
    const additions = parsedEntries.filter((entry) => !existing.has(entry.slug));
    if (additions.length > 0) {
      const next = [...selectedModels, ...additions];
      setSelectedModels(next);
      if (defaultModelSlug === null && next[0]) {
        setDefaultModelSlug(next[0].slug);
      }
    }
    setManualModelInput("");
  };

  const handleLoadSuggestedModels = () => {
    const suggested: CustomApiProbedModel[] = activeEndpoint.models.map((model) => ({
      id: model.slug,
      name: model.name,
    }));
    if (suggested.length === 0) return;
    setProbedModels((current) => {
      const existing = new Set(current.map((item) => item.id));
      return [...current, ...suggested.filter((item) => !existing.has(item.id))];
    });
  };

  const handleFetchModels = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope) || isProbing) return;
    if (baseUrlError !== null || apiKeyError !== null) {
      setHasAttemptedSubmit(true);
      return;
    }
    const requestId = probeRequestIdRef.current + 1;
    probeRequestIdRef.current = requestId;
    setIsProbing(true);
    setProbeError(null);
    const result = await probeModelsCommand({
      environmentId,
      input: {
        engine,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
      },
    });
    if (probeRequestIdRef.current !== requestId) {
      return;
    }
    setIsProbing(false);
    if (result._tag === "Success") {
      setProbedModels(result.value.models);
      setProbedUrl(result.value.probedUrl);
      setModelSearch("");
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setProbeError(
        error instanceof Error
          ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
          : gt`Could not fetch models from this endpoint.`,
      );
    }
  };

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope) || isSaving) return;
    setHasAttemptedSubmit(true);
    if (
      instanceIdError !== null ||
      baseUrlError !== null ||
      apiKeyError !== null ||
      modelsError !== null
    ) {
      return;
    }

    const normalizedAccentColor = normalizeProviderAccentColor(accentColor) ?? preset.accentColor;
    const nextInstance = buildCustomApiProviderInstanceConfig({
      preset,
      engine,
      displayName: displayName.trim() || resolvedPresetLabel,
      accentColor: normalizedAccentColor,
      baseUrl,
      apiKey,
      selectedModels,
      defaultModelSlug: effectiveDefaultSlug ?? undefined,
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
                  onChange={(event) => {
                    probeRequestIdRef.current += 1;
                    setIsProbing(false);
                    setBaseUrl(event.target.value);
                    setProbedUrl(null);
                    setProbeError(null);
                  }}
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
                    onChange={(event) => {
                      probeRequestIdRef.current += 1;
                      setIsProbing(false);
                      setApiKey(event.target.value);
                      setProbeError(null);
                    }}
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
          </SettingsGroup>

          <div className="grid gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium text-foreground">{gt`Models to import`}</div>
                <p className="text-xs text-muted-foreground">
                  {gt`Fetch reachable models from this API and choose only the ones you want to import.`}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                {activeEndpoint.models.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={isProbing || isSaving}
                    onClick={handleLoadSuggestedModels}
                  >
                    {gt`Suggested models`}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canManageProviders || isProbing || isSaving}
                  onClick={() => void handleFetchModels()}
                >
                  {isProbing ? (
                    <Spinner className="size-3.5" />
                  ) : (
                    <RefreshCwIcon className="size-3.5" />
                  )}
                  {isProbing ? gt`Fetching models...` : gt`Test & fetch models`}
                </Button>
              </div>
            </div>

            {probedUrl ? (
              <div className="flex items-center gap-1.5 text-xs text-success-foreground">
                <CheckCircle2Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">
                  {gt`Connected · Found ${{ count: probedModels.length }} models`}
                </span>
              </div>
            ) : null}

            {probeError ? (
              <Alert variant="error">
                <AlertDescription>{probeError}</AlertDescription>
              </Alert>
            ) : null}

            {probedModels.length > 0 ? (
              <div className="grid gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-40 flex-1">
                    <InputGroup>
                      <InputGroupAddon align="inline-start">
                        <SearchIcon />
                      </InputGroupAddon>
                      <InputGroupInput
                        size="sm"
                        aria-label={gt`Filter fetched models`}
                        placeholder={gt`Filter models by ID or name`}
                        value={modelSearch}
                        onValueChange={setModelSearch}
                      />
                    </InputGroup>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={visibleProbedModels.length === 0}
                    onClick={toggleAllVisibleProbed}
                  >
                    {allVisibleSelected ? gt`Clear visible` : gt`Select all visible`}
                  </Button>
                </div>

                <div className="max-h-48 divide-y divide-border/50 overflow-y-auto rounded-md border border-border/60 bg-background">
                  {visibleProbedModels.length === 0 ? (
                    <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                      {gt`No matching models.`}
                    </div>
                  ) : (
                    visibleProbedModels.map((model) => {
                      const checked = selectedSlugSet.has(model.id);
                      const isDefault = effectiveDefaultSlug === model.id;
                      const entry: CustomModelEntry = model.name
                        ? { slug: model.id, name: model.name }
                        : { slug: model.id };
                      return (
                        <div
                          key={model.id}
                          className="flex items-center gap-2.5 px-2.5 py-1.5 text-xs hover:bg-muted/40"
                        >
                          <Checkbox
                            checked={checked}
                            aria-label={model.id}
                            onCheckedChange={() => toggleModelSelection(entry)}
                          />
                          <button
                            type="button"
                            onClick={() => toggleModelSelection(entry)}
                            className="min-w-0 flex-1 text-left outline-none"
                          >
                            <span className="block truncate font-mono text-foreground">
                              {model.id}
                            </span>
                            {model.name && model.name !== model.id ? (
                              <span className="block truncate text-2xs text-muted-foreground">
                                {model.name}
                              </span>
                            ) : null}
                          </button>
                          {model.ownedBy ? (
                            <Badge size="sm" variant="outline">
                              {model.ownedBy}
                            </Badge>
                          ) : null}
                          {checked ? (
                            <Button
                              type="button"
                              size="xs"
                              variant={isDefault ? "secondary" : "ghost-muted"}
                              onClick={() => setDefaultModelSlug(model.id)}
                            >
                              <StarIcon className="size-3" />
                              {isDefault ? gt`Default` : gt`Set default`}
                            </Button>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            ) : null}

            <div className="flex items-center gap-2">
              <Input
                size="sm"
                className="min-w-0 flex-1"
                aria-label={gt`Add model ID manually`}
                placeholder={gt`Add a model ID manually (e.g. deepseek-chat)`}
                value={manualModelInput}
                onChange={(event) => setManualModelInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    handleAddManualModel();
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={manualModelInput.trim().length === 0}
                onClick={handleAddManualModel}
              >
                <PlusIcon className="size-3.5" />
                {gt`Add`}
              </Button>
            </div>

            {selectedModels.length > 0 ? (
              <div className="grid gap-1.5">
                <div className="text-xs text-muted-foreground">
                  {gt`${{ count: selectedModels.length }} selected · Default: ${{ model: effectiveDefaultSlug ?? selectedModels[0]!.slug }}`}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectedModels.map((model) => {
                    const isDefault = effectiveDefaultSlug === model.slug;
                    return (
                      <span
                        key={model.slug}
                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background px-2 py-0.5 text-xs"
                      >
                        <button
                          type="button"
                          aria-label={isDefault ? gt`Default` : gt`Set default`}
                          onClick={() => setDefaultModelSlug(model.slug)}
                          className="inline-flex items-center gap-1 text-foreground hover:text-primary"
                        >
                          {isDefault ? (
                            <StarIcon className="size-3 text-primary" aria-hidden />
                          ) : null}
                          <span className="max-w-48 truncate font-mono">{model.slug}</span>
                        </button>
                        <button
                          type="button"
                          aria-label={gt`Remove ${{ model: model.slug }}`}
                          onClick={() => toggleModelSelection(model)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : hasAttemptedSubmit && modelsError ? (
              <p role="alert" className="text-xs text-destructive">
                {modelsError}
              </p>
            ) : null}
          </div>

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
