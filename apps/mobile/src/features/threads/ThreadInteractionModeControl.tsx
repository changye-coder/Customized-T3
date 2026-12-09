import type { MenuAction } from "@react-native-menu/menu";
import {
  CollaborationConfirmationPolicy,
  DEFAULT_COLLABORATION_CONFIRMATION_POLICY,
  ProviderInteractionMode,
  type ServerConfig,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { msg, useGT, useMessages } from "gt-react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { Menu } from "../../components/ui/Menu";
import { collaborationPlannerForModeChange } from "../../lib/threadInteractionMode";
import { updateComposerDraftSettings } from "../../state/use-composer-drafts";
import { COLLABORATION_POLICY_COPY } from "./collaborationPolicyCopy";

const MODES = {
  default: { label: msg({ context: "verb, agent interaction mode" })`Build`, icon: "hammer" },
  plan: { label: msg({ context: "verb, agent interaction mode" })`Plan`, icon: "doc.text" },
  collaborate: { label: msg("Collaborate"), icon: "person.2" },
} as const;

export function ThreadInteractionModeControl(props: {
  readonly thread: EnvironmentThreadShell;
  readonly serverConfig: ServerConfig | null;
  readonly draftKey: string;
  readonly isDraft: boolean;
  readonly supportsPlanMode: boolean;
  readonly canSwitchProvider: boolean;
  readonly disabled: boolean;
  readonly iconOnly: boolean;
  readonly size: "regular" | "large";
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread } = props;
  const { interactionMode, collaborationPolicy } = thread;
  const presentation = MODES[interactionMode];
  const label = m(presentation.label);
  const accessibilityLabel = gt`Interaction mode, ${{ mode: label }}`;
  const trigger = (
    <ComposerInlineControl
      size={props.size}
      icon={presentation.icon}
      iconOnly={props.iconOnly}
      label={label}
      accessibilityLabel={accessibilityLabel}
      disabled={props.disabled}
      static
    />
  );
  if (props.disabled) return trigger;

  const actions: MenuAction[] = ProviderInteractionMode.literals
    .filter((mode) => mode !== "plan" || props.supportsPlanMode || mode === interactionMode)
    .map((mode) => ({
      id: mode,
      title: m(MODES[mode].label),
      state: mode === interactionMode ? "on" : "off",
    }));
  if (interactionMode === "collaborate") {
    const defaultPolicy =
      props.serverConfig?.settings.collaboration.confirmationPolicy ??
      DEFAULT_COLLABORATION_CONFIRMATION_POLICY;
    const policyLabel = m(COLLABORATION_POLICY_COPY[collaborationPolicy ?? defaultPolicy].label);
    actions.push({
      id: "collaboration-policy",
      title: gt`Confirmation policy`,
      subtitle: policyLabel,
      subactions: [
        {
          id: "inherit",
          title: gt`Use environment default`,
          state: collaborationPolicy === undefined ? "on" : "off",
        },
        ...CollaborationConfirmationPolicy.literals.map((policy): MenuAction => ({
          id: policy,
          title: m(COLLABORATION_POLICY_COPY[policy].label),
          state: policy === collaborationPolicy ? "on" : "off",
        })),
      ],
    });
  }
  return (
    <Menu
      accessibilityLabel={accessibilityLabel}
      actions={actions}
      onPressAction={({ nativeEvent: { event } }) => {
        const mode = ProviderInteractionMode.literals.find((mode) => mode === event);
        if (mode) {
          if (mode === interactionMode) return;
          const planner = collaborationPlannerForModeChange({
            config: props.serverConfig,
            projectId: thread.projectId,
            previousMode: interactionMode,
            mode,
            hasStarted:
              !props.isDraft &&
              (thread.latestRun !== null ||
                thread.runtime !== null ||
                thread.latestUserMessageAt !== null ||
                thread.itemCount > 0),
            lockedInstanceId: props.canSwitchProvider
              ? undefined
              : thread.modelSelection.instanceId,
          });
          updateComposerDraftSettings(props.draftKey, {
            interactionMode: mode,
            ...(planner ? { modelSelection: planner } : {}),
          });
          return;
        }
        if (interactionMode !== "collaborate") return;
        const policy = CollaborationConfirmationPolicy.literals.find((policy) => policy === event);
        if ((event === "inherit" || policy) && policy !== collaborationPolicy) {
          updateComposerDraftSettings(props.draftKey, { collaborationPolicy: policy ?? null });
        }
      }}
    >
      {trigger}
    </Menu>
  );
}
