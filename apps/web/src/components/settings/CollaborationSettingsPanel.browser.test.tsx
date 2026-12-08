import { DEFAULT_UNIFIED_SETTINGS, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../../test/render";
import { CollaborationSettingsPanel } from "./CollaborationSettingsPanel";

const state = vi.hoisted(() => ({
  canWrite: false,
  settings: null as unknown as typeof DEFAULT_UNIFIED_SETTINGS,
  update: vi.fn(),
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentSettings: () => state.settings,
  useUpdateEnvironmentSettings: () => state.update,
}));

vi.mock("../../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/session")>()),
  useEnvironmentScope: () => state.canWrite,
}));

vi.mock("./SettingsScopeContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./SettingsScopeContext")>()),
  useSettingsScope: () => ({
    environment: { environmentId: EnvironmentId.make("test-host"), serverConfig: {} },
  }),
}));

function setup(canWrite: boolean) {
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" };
  state.canWrite = canWrite;
  state.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    collaboration: {
      defaultPlanner: modelSelection,
      defaultWorker: { modelSelection, isolation: "shared" },
      confirmationPolicy: "adaptive",
    },
  };
  state.update.mockClear();
  return modelSelection;
}

it("saves partial collaboration defaults and allows clearing either configured model", async () => {
  const modelSelection = setup(true);
  await using screen = await render(<CollaborationSettingsPanel />);
  await userEvent.click(screen.getByRole("combobox", { name: "Default confirmation policy" }));
  await userEvent.click(page.getByRole("option", { name: "Confirm", exact: true }));
  expect(state.update).toHaveBeenLastCalledWith({
    collaboration: { confirmationPolicy: "confirm" },
  });

  await userEvent.click(screen.getByRole("combobox", { name: "Default worker isolation" }));
  await userEvent.click(page.getByRole("option", { name: "Worktree" }));
  expect(state.update).toHaveBeenLastCalledWith({
    collaboration: { defaultWorker: { modelSelection, isolation: "worktree" } },
  });

  await userEvent.click(screen.getByRole("button", { name: "Clear worker" }));
  expect(state.update).toHaveBeenLastCalledWith({ collaboration: { defaultWorker: null } });
  await userEvent.click(screen.getByRole("button", { name: "Use current model" }));
  expect(state.update).toHaveBeenLastCalledWith({ collaboration: { defaultPlanner: null } });
});

it("keeps saved defaults read-only without environment write permission", async () => {
  setup(false);
  await using screen = await render(<CollaborationSettingsPanel />);
  await expect
    .element(screen.getByRole("combobox", { name: "Default confirmation policy" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("combobox", { name: "Default worker isolation" }))
    .toBeDisabled();
  await expect
    .element(screen.getByRole("button", { name: "Default planner model" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Clear worker" })).toBeDisabled();
  expect(state.update).not.toHaveBeenCalled();
});
