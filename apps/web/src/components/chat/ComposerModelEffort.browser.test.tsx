import {
  EnvironmentId,
  type CollaborationConfirmationPolicy,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInteractionMode,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { ComposerEffortColumn, describeComposerEffort } from "./ComposerModelEffort";
import { ComposerInteractionModeControl } from "./ComposerControlsBar";
import type { TraitsSelectionInput } from "./TraitsPicker";

// Shaped like Devin over ACP: its session mode comes first, and its reasoning id is its own.
const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "fusion",
    name: "Fusion (Claude Opus 5.5 Medium + SWE-2 High)",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "mode",
          label: "Session Mode",
          type: "select",
          currentValue: "bypass",
          options: [
            { id: "code", label: "Code" },
            { id: "plan", label: "Plan" },
            { id: "bypass", label: "Bypass Permissions" },
          ],
        },
        {
          id: "thought_level",
          label: "Thinking",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        {
          id: "speed",
          label: "Speed",
          type: "select",
          currentValue: "standard",
          options: [
            { id: "standard", label: "Standard" },
            { id: "fast", label: "Fast" },
          ],
        },
        { id: "auto_approve", label: "Auto-approve tools", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function traitsInput(
  modelOptions: ReadonlyArray<ProviderOptionSelection>,
  onModelOptionsChange: (next: ReadonlyArray<ProviderOptionSelection> | undefined) => void,
): TraitsSelectionInput {
  return {
    provider: ProviderDriverKind.make("acpRegistry"),
    instanceId: ProviderInstanceId.make("devin"),
    models,
    model: "fusion",
    modelOptions,
    onModelOptionsChange,
  };
}

function Column() {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  const traits = traitsInput(options, (next) => setOptions(next ?? []));
  return (
    <>
      <div data-model-picker-effort>
        <ComposerEffortColumn traits={traits} />
      </div>
      <p role="status">{describeComposerEffort(traits, "bars", "sm").suffix}</p>
    </>
  );
}

function InteractionModeControl({ supportsPlanMode = true }: { supportsPlanMode?: boolean }) {
  const [mode, setMode] = useState<ProviderInteractionMode>("default");
  const [policy, setPolicy] = useState<CollaborationConfirmationPolicy | null>(null);
  const [plannerSwitched, setPlannerSwitched] = useState(false);
  const worker = {
    instanceId: ProviderInstanceId.make("worker"),
    model: "gpt-6.2-sol",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  return (
    <ComposerInteractionModeControl
      interactionMode={mode}
      supportsPlanMode={supportsPlanMode}
      size="sm"
      onChange={setMode}
      collaboration={{
        environmentId: EnvironmentId.make("test-host"),
        policy,
        defaultPolicy: "adaptive",
        worker: plannerSwitched ? null : worker,
        instanceEntries: [],
        modelOptionsByInstance: new Map([
          [
            worker.instanceId,
            [{ slug: worker.model, name: "GPT-6.2 Sol", shortName: "6.2 Sol", isCustom: false }],
          ],
        ]),
        plannerSwitch: plannerSwitched
          ? null
          : {
              name: "4 Neon",
              onSelect: () => setPlannerSwitched(true),
            },
        onPolicyChange: setPolicy,
      }}
    />
  );
}

it("switches modes and edits a collaboration override from the compact dropdown", async () => {
  await using screen = await render(
    <div className="@container/composer-surface fixed bottom-12 start-12 w-80">
      <InteractionModeControl />
    </div>,
  );
  const buildTrigger = screen.getByRole("button", { name: "Build mode" });
  await expect.element(buildTrigger).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Plan mode" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Collaborate mode" }))
    .not.toBeInTheDocument();

  const buildDescription = page.getByText("The agent can act within the selected permissions.");
  await userEvent.hover(buildTrigger);
  await expect.element(buildDescription).toBeVisible();

  await userEvent.click(buildTrigger);
  const popup = page.getByRole("dialog", { name: "Interaction mode" });
  await expect.element(popup).toBeVisible();
  await expect
    .element(popup.getByRole("button", { name: "Build mode" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(popup.getByRole("button", { name: "Plan mode" }))
    .toHaveAttribute("aria-pressed", "false");
  await expect
    .element(popup.getByRole("radiogroup", { name: "Confirmation policy" }))
    .not.toBeInTheDocument();

  await userEvent.click(popup.getByRole("button", { name: "Plan mode" }));
  await expect.element(popup).not.toBeInTheDocument();
  const planTrigger = screen.getByRole("button", { name: "Plan mode" });
  await expect.element(planTrigger).toBeVisible();
  await expect.element(planTrigger).toHaveClass(/bg-input\/40/);
  await expect.element(planTrigger).not.toHaveClass(/bg-primary/);
  await expect.element(planTrigger).not.toHaveClass(/border-primary/);
  expect(planTrigger.element().querySelector(".lucide-chevron-up")).toBeNull();

  await userEvent.click(planTrigger);
  await expect.element(popup).toBeVisible();
  await userEvent.click(popup.getByRole("button", { name: "Collaborate mode" }));
  await expect.element(popup).toBeVisible();
  const collaborateTriggerOpen = screen.getByRole("button", {
    name: "Collaborate mode",
    expanded: true,
  });
  await expect.element(collaborateTriggerOpen).toHaveClass(/bg-input\/40/);
  await expect.element(collaborateTriggerOpen).not.toHaveClass(/bg-primary/);
  await expect.element(collaborateTriggerOpen).not.toHaveClass(/border-primary/);
  expect(collaborateTriggerOpen.element().querySelector(".lucide-chevron-up")).toBeNull();

  const inherited = popup.getByRole("radio", { name: "Use environment default (Adaptive)" });
  const autonomous = popup.getByRole("radio", { name: "Autonomous" });
  await expect.element(inherited).toBeChecked();
  await userEvent.click(autonomous);
  await expect.element(autonomous).toBeChecked();
  await userEvent.click(inherited);
  await expect.element(inherited).toBeChecked();
  await expect.element(popup.getByText("6.2 Sol")).toBeVisible();
  await expect.element(popup.getByText("high", { exact: true })).toBeVisible();
  await expect
    .element(popup.getByRole("link", { name: "Collaboration settings" }))
    .toHaveAttribute("href", "/settings/collaboration?machine=test-host");
  await userEvent.click(popup.getByRole("button", { name: "Switch to 4 Neon" }));
  await expect.element(popup).not.toBeInTheDocument();

  const collaborateTrigger = screen.getByRole("button", {
    name: "Collaborate mode",
    expanded: false,
  });
  await expect.element(collaborateTrigger).toHaveClass(/bg-input\/40/);
  await expect.element(collaborateTrigger).not.toHaveClass(/bg-primary/);
  await expect.element(collaborateTrigger).not.toHaveClass(/border-primary/);
  const configureHint = page.getByText(
    "Click to configure confirmation policy and default worker.",
  );
  await userEvent.unhover(collaborateTrigger);
  await userEvent.hover(collaborateTrigger);
  await expect.element(configureHint).toBeVisible();

  await userEvent.click(collaborateTrigger);
  await expect.element(popup).toBeVisible();
  await expect.element(configureHint).not.toBeInTheDocument();
  await expect
    .element(popup.getByRole("link", { name: "Configure a default worker" }))
    .toBeVisible();
  await expect
    .element(popup.getByRole("button", { name: "Switch to 4 Neon" }))
    .not.toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  await expect.element(popup).not.toBeInTheDocument();

  await userEvent.click(collaborateTrigger);
  await expect.element(popup).toBeVisible();
  await userEvent.click(popup.getByRole("button", { name: "Build mode" }));
  await expect.element(popup).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Build mode" })).toBeVisible();
});

it("hides Plan mode in the dropdown when the provider does not support it", async () => {
  await using screen = await render(
    <div className="@container/composer-surface fixed bottom-12 start-12 w-80">
      <InteractionModeControl supportsPlanMode={false} />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Build mode" }));
  const popup = page.getByRole("dialog", { name: "Interaction mode" });
  await expect.element(popup).toBeVisible();
  await expect.element(popup.getByRole("button", { name: "Build mode" })).toBeVisible();
  await expect.element(popup.getByRole("button", { name: "Plan mode" })).not.toBeInTheDocument();
  await expect.element(popup.getByRole("button", { name: "Collaborate mode" })).toBeVisible();
});

it("draws an agent's reasoning as bars and keeps its mode out of the levels", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  const status = screen.getByRole("status");
  expect(status.element().querySelector("[data-composer-effort-glyph]")).not.toBeNull();
  await expect.element(status).toHaveTextContent("");

  const levels = screen.getByRole("radiogroup", { name: "Thinking" });
  await expect.element(levels.getByRole("radio")).toHaveLength(3);
  await expect.element(screen.getByRole("radio", { name: "Plan" })).not.toBeInTheDocument();

  // Up and Down walk from the levels through the option rows without opening their menus.
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
  const speed = screen.getByRole("button", { name: "Speed: Standard" });
  await expect.element(speed).toHaveFocus();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(page.getByRole("menuitemradio", { name: "Standard" })).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
  await expect.element(speed).toHaveFocus();

  await userEvent.click(screen.getByText("Auto-approve tools"));
  await expect
    .element(screen.getByRole("switch", { name: "Auto-approve tools" }))
    .toHaveAttribute("aria-checked", "true");

  await userEvent.click(screen.getByRole("button", { name: "Session Mode: Bypass Permissions" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Plan" }));
  await expect
    .element(screen.getByRole("button", { name: "Session Mode: Plan" }))
    .toBeInTheDocument();
  await expect.element(page.getByRole("menuitemradio")).not.toBeInTheDocument();
});

it("focuses a reasoning level by its first letter without selecting it", async () => {
  await using screen = await render(<Column />, { router: false }); // no routes involved
  await userEvent.tab();
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("l");
  await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  await expect
    .element(screen.getByRole("radio", { name: "Medium" }))
    .toHaveAttribute("aria-checked", "true");
  for (const key of ["{Control>}h{/Control}", "{Meta>}h{/Meta}", "{Alt>}h{/Alt}", "{Delete}"]) {
    await userEvent.keyboard(key);
    await expect.element(screen.getByRole("radio", { name: "Low" })).toHaveFocus();
  }
  await userEvent.keyboard("H");
  await expect.element(screen.getByRole("radio", { name: "High" })).toHaveFocus();
  // Wraps past the last level back to the first match.
  await userEvent.keyboard("m");
  await expect.element(screen.getByRole("radio", { name: "Medium" })).toHaveFocus();
  await userEvent.keyboard("h{Enter}");
  await expect
    .element(screen.getByRole("radio", { name: "High" }))
    .toHaveAttribute("aria-checked", "true");
});
