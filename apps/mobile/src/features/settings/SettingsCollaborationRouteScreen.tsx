import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { buildTraitsTriggerDisplay } from "@t3tools/client-runtime/model-traits";
import {
  AuthSettingsWriteScope,
  CollaborationConfirmationPolicy,
  isManagedSettingPath,
  type CollaborationSettings,
  type EnvironmentId,
  type ModelSelection,
  type ServerConfig,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { buildModelOptions, groupByProvider } from "../../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { COLLABORATION_POLICY_COPY } from "../threads/collaborationPolicyCopy";
import { ThreadSettingsPickerScreen } from "../threads/ThreadSettingsSheet";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { type SettingsTarget, useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useSettingsWriter } from "./useSettingsWriter";

type ModelRole = "defaultPlanner" | "defaultWorker";
type CollaborationPatch = NonNullable<ServerSettingsPatch["collaboration"]>;

function useCollaborationWriter(target: SettingsTarget) {
  const { environmentId, serverConfig } = target;
  const permitted = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const writeSettings = useSettingsWriter();
  const canWrite = (field: keyof CollaborationSettings) =>
    permitted &&
    !saving &&
    !isManagedSettingPath(serverConfig.managedPolicy, `collaboration.${field}`);
  const write = async (
    field: keyof CollaborationSettings,
    change: (current: CollaborationSettings) => CollaborationPatch,
  ) => {
    const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
    if (
      savingRef.current ||
      !config ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope) ||
      isManagedSettingPath(config.managedPolicy, `collaboration.${field}`)
    ) {
      return false;
    }
    const collaboration = change(config.settings.collaboration);
    if (Object.keys(collaboration).length === 0) return true;
    savingRef.current = true;
    setSaving(true);
    try {
      return await writeSettings(
        [{ environment: target }],
        [{ environmentId, patch: { collaboration } }],
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return { canWrite, write };
}

function useDefaultModelLabel(config: ServerConfig | null, selection: ModelSelection | null) {
  const m = useMessages();
  if (!selection) return undefined;
  const provider = config?.providers.find(
    (provider) => provider.instanceId === selection.instanceId,
  );
  const model = provider?.models.find((model) => model.slug === selection.model);
  const traits = buildTraitsTriggerDisplay(
    {
      descriptors: resolveProviderOptionDescriptors({
        capabilities: model?.capabilities,
        selections: selection.options,
      }),
      primarySelectDescriptorId: null,
      ultrathinkPromptControlled: false,
      modelSelection: selection,
    },
    m,
  ).label;
  return [model?.name ?? selection.model, traits].filter(Boolean).join(" · ");
}

function EnvironmentCollaborationSettings({ target }: { readonly target: SettingsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const config = useEnvironmentServerConfig(target.environmentId);
  const { canWrite, write } = useCollaborationWriter(target);
  const { defaultPlanner, defaultWorker, confirmationPolicy } =
    target.serverConfig.settings.collaboration;
  const plannerLabel = useDefaultModelLabel(config, defaultPlanner);
  const workerLabel = useDefaultModelLabel(config, defaultWorker?.modelSelection ?? null);
  const isolationLabels = { shared: gt`Shared`, worktree: gt`Worktree` };
  const openModel = (role: ModelRole) =>
    navigation.navigate("SettingsCollaborationModel", {
      environmentId: target.environmentId,
      role,
    });

  return (
    <View className="gap-5">
      <Text accessibilityRole="header" className="px-2 font-t3-medium text-foreground">
        {target.label}
      </Text>
      <SettingsSection footer={gt`New collaborative threads start with this coordinator model.`}>
        <SettingsRow
          icon="doc.text"
          label={gt`Default planner model`}
          value={plannerLabel ?? gt`Use current model`}
          valuePosition="below"
          disabled={!canWrite("defaultPlanner")}
          onPress={() => openModel("defaultPlanner")}
        />
        {defaultPlanner ? (
          <ListActionRow
            label={gt`Use current model`}
            disabled={!canWrite("defaultPlanner")}
            onPress={() => void write("defaultPlanner", () => ({ defaultPlanner: null }))}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection
        footer={gt`Delegated implementation tasks use this model and workspace by default.`}
      >
        <SettingsRow
          icon="hammer"
          label={gt`Default worker model`}
          value={workerLabel ?? gt`Choose model`}
          valuePosition="below"
          disabled={!canWrite("defaultWorker")}
          onPress={() => openModel("defaultWorker")}
        />
        {defaultWorker ? (
          <ListActionRow
            label={gt`Clear worker`}
            disabled={!canWrite("defaultWorker")}
            onPress={() => void write("defaultWorker", () => ({ defaultWorker: null }))}
          />
        ) : null}
      </SettingsSection>
      {defaultWorker ? (
        <SettingsSection title={gt`Default worker isolation`}>
          {(["shared", "worktree"] as const).map((isolation, index) => (
            <ListChoiceRow
              key={isolation}
              label={isolationLabels[isolation]}
              selected={defaultWorker.isolation === isolation}
              separated={index > 0}
              disabled={!canWrite("defaultWorker")}
              onPress={() =>
                void write("defaultWorker", (current) =>
                  current.defaultWorker && current.defaultWorker.isolation !== isolation
                    ? { defaultWorker: { ...current.defaultWorker, isolation } }
                    : {},
                )
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection title={gt`Default confirmation policy`}>
        {CollaborationConfirmationPolicy.literals.map((policy, index) => (
          <ListChoiceRow
            key={policy}
            label={m(COLLABORATION_POLICY_COPY[policy].label)}
            description={m(COLLABORATION_POLICY_COPY[policy].description)}
            selected={confirmationPolicy === policy}
            separated={index > 0}
            disabled={!canWrite("confirmationPolicy")}
            onPress={() =>
              void write("confirmationPolicy", (current) =>
                current.confirmationPolicy === policy ? {} : { confirmationPolicy: policy },
              )
            }
          />
        ))}
      </SettingsSection>
    </View>
  );
}

export function SettingsCollaborationRouteScreen() {
  const gt = useGT();
  const menu = useSettingsEnvironmentMenu();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  return (
    <SettingsScreen title={gt`Collaboration`} menus={[menu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-8 px-5 py-4"
      >
        {selectedTargets.length > 0 ? (
          selectedTargets.map((target) => (
            <EnvironmentCollaborationSettings key={target.environmentId} target={target} />
          ))
        ) : (
          <Text className="text-foreground-muted">
            <T>Connect to an environment to configure collaboration.</T>
          </Text>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

export function SettingsCollaborationModelRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly role: ModelRole }>) {
  const gt = useGT();
  const { availableTargets } = useSettingsEnvironmentFilter();
  const { environmentId, role } = route.params;
  const target = availableTargets.find((target) => target.environmentId === environmentId);
  const permitted = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const title = role === "defaultPlanner" ? gt`Default planner model` : gt`Default worker model`;
  if (
    !target ||
    !permitted ||
    isManagedSettingPath(target.serverConfig.managedPolicy, `collaboration.${role}`)
  ) {
    return (
      <SettingsScreen title={title}>
        <Text className="p-5 text-foreground-muted">
          <T>This setting is unavailable.</T>
        </Text>
      </SettingsScreen>
    );
  }
  return <CollaborationModelPicker target={target} role={role} title={title} />;
}

function collaborationModel(settings: CollaborationSettings, role: ModelRole) {
  return role === "defaultPlanner"
    ? settings.defaultPlanner
    : (settings.defaultWorker?.modelSelection ?? null);
}

function CollaborationModelPicker(props: {
  readonly target: SettingsTarget;
  readonly role: ModelRole;
  readonly title: string;
}) {
  const navigation = useNavigation();
  const { target, role } = props;
  const { write } = useCollaborationWriter(target);
  const config = useEnvironmentServerConfig(target.environmentId);
  const initial = collaborationModel(target.serverConfig.settings.collaboration, role);
  const [edited, setEdited] = useState<ModelSelection | null>(null);
  const selection = edited ?? initial;
  const editedRef = useRef<ModelSelection | null>(null);
  const select = (model: ModelSelection) => {
    editedRef.current = model;
    setEdited(model);
  };
  const models = buildModelOptions(config, selection, undefined, null);
  const current = models.find(
    (model) =>
      model.selection.instanceId === selection?.instanceId &&
      model.selection.model === selection.model,
  );
  const save = async () => {
    const next = editedRef.current;
    if (next === null) {
      navigation.goBack();
      return;
    }
    const saved = await write(role, (current) => {
      const savedModel = collaborationModel(current, role);
      if (savedModel && modelSelectionsEqual(savedModel, next)) return {};
      return role === "defaultPlanner"
        ? { defaultPlanner: next }
        : {
            defaultWorker: {
              modelSelection: next,
              isolation: current.defaultWorker?.isolation ?? "shared",
            },
          };
    });
    if (saved && navigation.isFocused()) navigation.goBack();
  };
  return (
    <ThreadSettingsPickerScreen
      environmentId={target.environmentId}
      projectId={null}
      cwd={null}
      providerGroups={groupByProvider(models)}
      selectedModel={selection}
      optionDescriptors={resolveProviderOptionDescriptors({
        capabilities: current?.capabilities,
        selections: selection?.options,
      })}
      onSelectModel={(option) => select(option.selection)}
      onUpdateOptionSelections={(options) => {
        if (selection) select({ ...selection, options });
      }}
      title={props.title}
      onClose={() => navigation.goBack()}
      onDone={() => void save()}
    />
  );
}
