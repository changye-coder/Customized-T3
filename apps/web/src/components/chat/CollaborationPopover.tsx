import { Link } from "@tanstack/react-router";
import {
  CollaborationConfirmationPolicy,
  type EnvironmentId,
  type ModelSelection,
  type ProviderInstanceId,
  type ProviderInteractionMode,
} from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  formatModelSelectionEffort,
  readSelectedEffortValue,
} from "@t3tools/client-runtime/state/thread-execution";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, Settings2Icon } from "lucide-react";
import type { ComponentType, ReactElement, SVGProps } from "react";

import { cn } from "~/lib/utils";

import type { AppModelOption } from "../../modelSelection";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { COLLABORATION_POLICY_COPY } from "../collaborationPolicyCopy";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { useComposerMenuState } from "./useComposerMenuState";

export interface InteractionModeOption {
  readonly value: ProviderInteractionMode;
  readonly label: string;
  readonly accessibleName: string;
  readonly description: string;
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
}

export interface CollaborationPopoverProps {
  readonly trigger: ReactElement;
  readonly interactionMode: ProviderInteractionMode;
  readonly modes: ReadonlyArray<InteractionModeOption>;
  readonly description: string;
  readonly onInteractionModeChange: (mode: ProviderInteractionMode) => void;
  readonly environmentId: EnvironmentId;
  readonly policy: CollaborationConfirmationPolicy | null;
  readonly defaultPolicy: CollaborationConfirmationPolicy;
  readonly worker: ModelSelection | null;
  readonly plannerSwitch: { readonly name: string; readonly onSelect: () => void } | null;
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  readonly onPolicyChange: (policy: CollaborationConfirmationPolicy | null) => void;
}

export function CollaborationPopover(props: CollaborationPopoverProps) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useComposerMenuState();
  const isCollaborate = props.interactionMode === "collaborate";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip disabled={open}>
        <TooltipTrigger render={<PopoverTrigger render={props.trigger} />} />
        <TooltipPopup side="top">
          {isCollaborate
            ? gt`Click to configure confirmation policy and default worker.`
            : props.description}
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup
        side="top"
        align="start"
        padding="compact"
        width="md"
        {...composerFloatingLayerProps}
      >
        <div className="grid gap-2 py-1">
          <PopoverTitle>
            {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px equivalent in rem so it scales with interface font size */}
            <span className="text-[0.9375rem]">{gt`Interaction mode`}</span>
          </PopoverTitle>
          <div role="group" aria-label={gt`Interaction mode`} className="grid gap-1">
            {props.modes.map((mode) => {
              const selected = props.interactionMode === mode.value;
              const Icon = mode.icon;
              return (
                <button
                  key={mode.value}
                  type="button"
                  aria-label={mode.accessibleName}
                  aria-pressed={selected}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    selected
                      ? "bg-primary/12 text-foreground"
                      : "text-foreground/85 hover:bg-accent hover:text-foreground",
                  )}
                  onClick={() => {
                    if (!selected) {
                      props.onInteractionModeChange(mode.value);
                    }
                    if (mode.value !== "collaborate") {
                      setOpen(false);
                    }
                  }}
                >
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0",
                      selected ? "text-primary" : "text-muted-foreground",
                    )}
                  />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- 13px equivalent in rem so it scales with interface font size */}
                    <span className="text-[0.8125rem] leading-snug font-normal text-foreground">
                      {mode.label}
                    </span>
                    <span className="text-2xs leading-snug text-muted-foreground">
                      {mode.description}
                    </span>
                  </span>
                  {selected ? (
                    <CheckIcon
                      aria-hidden="true"
                      className="mt-0.5 ms-auto size-3.5 shrink-0 text-primary"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
          {isCollaborate ? (
            <div className="grid gap-2 border-t pt-2">
              <div className="text-xs font-medium text-foreground">
                <T>Confirmation policy</T>
              </div>
              <RadioGroup
                aria-label={gt`Confirmation policy`}
                value={props.policy ?? "inherit"}
                onValueChange={(value) =>
                  props.onPolicyChange(
                    value === "inherit" ? null : (value as CollaborationConfirmationPolicy),
                  )
                }
              >
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <Radio value="inherit" />
                  {gt`Use environment default (${{ policy: m(COLLABORATION_POLICY_COPY[props.defaultPolicy].label) }})`}
                </label>
                {CollaborationConfirmationPolicy.literals.map((policy) => {
                  const { label, description } = COLLABORATION_POLICY_COPY[policy];
                  return (
                    <label key={policy} className="flex cursor-pointer items-start gap-2 text-xs">
                      <span className="flex shrink-0 pt-0.5">
                        <Radio value={policy} aria-label={m(label)} />
                      </span>
                      <span className="grid gap-0.5">
                        <span className="font-medium">{m(label)}</span>
                        <span className="text-muted-foreground">{m(description)}</span>
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
              <div className="flex min-w-0 items-center gap-1.5 border-t pt-2">
                {props.worker === null ? (
                  <Link
                    to="/settings/collaboration"
                    search={{ machine: props.environmentId }}
                    className="text-xs text-muted-foreground hover:underline"
                  >
                    <T>Configure a default worker</T>
                  </Link>
                ) : (
                  <>
                    <CollaborationWorkerSummary
                      worker={props.worker}
                      instanceEntries={props.instanceEntries}
                      modelOptionsByInstance={props.modelOptionsByInstance}
                    />
                    <div className="ms-auto shrink-0">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={gt`Collaboration settings`}
                        render={
                          <Link
                            to="/settings/collaboration"
                            search={{ machine: props.environmentId }}
                          />
                        }
                      >
                        <Settings2Icon />
                      </Button>
                    </div>
                  </>
                )}
              </div>
              {props.plannerSwitch ? (
                <div className="flex border-t pt-2">
                  <PopoverClose
                    render={
                      <Button size="xs" variant="outline" onClick={props.plannerSwitch.onSelect} />
                    }
                  >
                    {gt`Switch to ${{ model: props.plannerSwitch.name }}`}
                  </PopoverClose>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function CollaborationWorkerSummary({
  worker,
  instanceEntries,
  modelOptionsByInstance,
}: {
  readonly worker: ModelSelection;
  readonly instanceEntries: CollaborationPopoverProps["instanceEntries"];
  readonly modelOptionsByInstance: CollaborationPopoverProps["modelOptionsByInstance"];
}) {
  const gt = useGT();
  const entry = instanceEntries.find((provider) => provider.instanceId === worker.instanceId);
  const model = entry?.models.find((candidate) => candidate.slug === worker.model);
  const option = modelOptionsByInstance
    .get(worker.instanceId)
    ?.find((candidate) => candidate.slug === worker.model);
  const effortLabel = worker.options?.length
    ? (formatModelSelectionEffort(worker, entry?.models) ??
      readSelectedEffortValue(worker, model?.capabilities?.optionDescriptors))
    : null;
  const modelLabel =
    option?.shortName ??
    (model ? resolveModelShortName(model, entry?.driverKind) : undefined) ??
    option?.name ??
    model?.name ??
    worker.model;

  return (
    <div className="flex min-w-0 items-center gap-1.5" aria-label={gt`Default worker`}>
      {entry ? (
        <ProviderInstanceIcon
          driverKind={entry.driverKind}
          displayName={entry.displayName}
          accentColor={entry.accentColor}
          acpRegistryAgentId={entry.acpRegistryAgentId}
          acpRegistryIconUrl={entry.acpRegistryIconUrl}
          showBadge={shouldShowInstanceBadge(entry, instanceEntries)}
          size="compact"
        />
      ) : null}
      <span className="truncate text-xs font-medium">{modelLabel}</span>
      {effortLabel ? (
        <Badge size="sm" variant="secondary">
          {effortLabel}
        </Badge>
      ) : null}
    </div>
  );
}
