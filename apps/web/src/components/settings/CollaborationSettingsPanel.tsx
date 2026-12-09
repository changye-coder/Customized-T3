import {
  AuthSettingsWriteScope,
  CollaborationConfirmationPolicy,
  type EnvironmentId,
  type ModelSelection,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../../modelSelection";
import {
  applyProviderInstanceSettings,
  deriveProviderInstanceEntries,
  NO_PROVIDER_MODEL_SELECTION,
} from "../../providerInstances";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { COLLABORATION_POLICY_COPY } from "../collaborationPolicyCopy";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function CollaborationSettingsPanel() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      {environment?.serverConfig ? (
        <CollaborationSettings environmentId={environment.environmentId} />
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>Connect to an environment to configure collaboration.</T>
        </p>
      )}
    </SettingsPageContainer>
  );
}

function CollaborationSettings({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const entries = applyProviderInstanceSettings(
    deriveProviderInstanceEntries(providers ?? []),
    settings,
    null,
  );
  const { defaultPlanner, defaultWorker, confirmationPolicy } = settings.collaboration;
  const isolationLabels = { shared: gt`Shared`, worktree: gt`Worktree` };
  const { description } = COLLABORATION_POLICY_COPY[confirmationPolicy];
  const renderModelPicker = (
    selection: ModelSelection | null,
    label: string,
    placeholder: string,
    onChange: (selection: ModelSelection) => void,
  ) => {
    const entry = entries.find((candidate) => candidate.instanceId === selection?.instanceId);
    const target = selection ?? NO_PROVIDER_MODEL_SELECTION;
    const options = new Map(
      entries.map((candidate) => [
        candidate.instanceId,
        getAppModelOptionsForInstance(
          settings,
          candidate,
          candidate.instanceId === target.instanceId ? target.model : null,
        ),
      ]),
    );
    return (
      <>
        <ProviderModelPicker
          environmentId={environmentId}
          activeInstanceId={target.instanceId}
          model={target.model}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={options}
          triggerAriaLabel={label}
          {...(selection ? {} : { triggerLabel: placeholder })}
          disabled={!canWrite}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onInstanceModelChange={(instanceId, model) =>
            onChange(pickModelSelection(target, instanceId, model))
          }
        />
        {selection && entry ? (
          <TraitsPicker
            provider={entry.driverKind}
            instanceId={entry.instanceId}
            models={entry.models}
            model={selection.model}
            modelOptions={selection.options}
            allowPromptInjectedEffort={false}
            disabled={!canWrite}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(options) =>
              onChange(createModelSelection(selection.instanceId, selection.model, options))
            }
          />
        ) : null}
      </>
    );
  };

  return (
    <SettingsSection title={gt`Collaboration`}>
      <SettingsRow
        {...setting("collaboration-default-planner")}
        serverScoped
        managedPaths={["collaboration.defaultPlanner"]}
        description={<T>New collaborative threads start with this coordinator model.</T>}
        control={
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {renderModelPicker(
              defaultPlanner,
              gt`Default planner model`,
              gt`Use current model`,
              (selection) => updateSettings({ collaboration: { defaultPlanner: selection } }),
            )}
            {defaultPlanner ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!canWrite}
                onClick={() => updateSettings({ collaboration: { defaultPlanner: null } })}
              >
                <T>Use current model</T>
              </Button>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        {...setting("collaboration-default-worker")}
        serverScoped
        managedPaths={["collaboration.defaultWorker"]}
        description={<T>Delegated implementation tasks use this model and workspace by default.</T>}
        control={
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {renderModelPicker(
              defaultWorker?.modelSelection ?? null,
              gt`Default worker model`,
              gt`Choose model`,
              (selection) =>
                updateSettings({
                  collaboration: {
                    defaultWorker: {
                      modelSelection: selection,
                      isolation: defaultWorker?.isolation ?? "shared",
                    },
                  },
                }),
            )}
            {defaultWorker ? (
              <>
                <Select
                  value={defaultWorker.isolation}
                  disabled={!canWrite}
                  onValueChange={(isolation) => {
                    if (isolation !== null) {
                      updateSettings({
                        collaboration: { defaultWorker: { ...defaultWorker, isolation } },
                      });
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt`Default worker isolation`}>
                    <SelectValue>{isolationLabels[defaultWorker.isolation]}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem value="shared">{isolationLabels.shared}</SelectItem>
                    <SelectItem value="worktree">{isolationLabels.worktree}</SelectItem>
                  </SelectPopup>
                </Select>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canWrite}
                  onClick={() => updateSettings({ collaboration: { defaultWorker: null } })}
                >
                  <T>Clear worker</T>
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      <SettingsRow
        {...setting("collaboration-confirmation-policy")}
        serverScoped
        managedPaths={["collaboration.confirmationPolicy"]}
        description={m(description)}
        control={
          <Select
            value={confirmationPolicy}
            disabled={!canWrite}
            onValueChange={(policy) => {
              if (policy !== null)
                updateSettings({ collaboration: { confirmationPolicy: policy } });
            }}
          >
            <SelectTrigger size="sm" aria-label={gt`Default confirmation policy`}>
              <SelectValue>{m(COLLABORATION_POLICY_COPY[confirmationPolicy].label)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {CollaborationConfirmationPolicy.literals.map((policy) => (
                <SelectItem key={policy} value={policy}>
                  {m(COLLABORATION_POLICY_COPY[policy].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
