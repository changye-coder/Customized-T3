import type {
  CollaborationConfirmationPolicy,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  ServerProvider,
  ServerConfig,
} from "@t3tools/contracts";

import { buildModelOptions } from "./modelOptions";

export function resolveProviderInteractionMode(
  provider: Pick<ServerProvider, "showInteractionModeToggle"> | undefined,
  mode: ProviderInteractionMode,
): ProviderInteractionMode {
  return mode === "plan" && provider?.showInteractionModeToggle === false ? "default" : mode;
}

export function threadInteractionModeChange(
  thread: {
    readonly interactionMode: ProviderInteractionMode;
    readonly collaborationPolicy?: CollaborationConfirmationPolicy;
  },
  interactionMode: ProviderInteractionMode,
  collaborationPolicy: CollaborationConfirmationPolicy | null | undefined,
) {
  const policyChanged =
    collaborationPolicy !== undefined &&
    collaborationPolicy !== (thread.collaborationPolicy ?? null);
  if (interactionMode === thread.interactionMode && !policyChanged) return null;
  return {
    interactionMode,
    ...(policyChanged ? { collaborationPolicy } : {}),
  };
}

export function collaborationPlannerForModeChange(input: {
  readonly config: ServerConfig | null;
  readonly projectId: ProjectId;
  readonly previousMode: ProviderInteractionMode;
  readonly mode: ProviderInteractionMode;
  readonly hasStarted: boolean;
  readonly lockedInstanceId?: ModelSelection["instanceId"] | undefined;
}): ModelSelection | null {
  if (input.mode !== "collaborate" || input.previousMode === input.mode || input.hasStarted) {
    return null;
  }
  const planner = input.config?.settings.collaboration.defaultPlanner;
  if (!planner) return null;
  const option = buildModelOptions(
    input.config,
    null,
    input.lockedInstanceId,
    input.projectId,
    true,
  ).find(
    (candidate) =>
      candidate.selection.instanceId === planner.instanceId &&
      candidate.selection.model === planner.model,
  );
  const requiresUpdate = option?.providerUpdateRequired?.updateRequiredModels?.some(
    (model) => model.slug === planner.model,
  );
  return option && !option.isUnavailable && !requiresUpdate ? planner : null;
}
