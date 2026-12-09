import { createFileRoute } from "@tanstack/react-router";
import { CollaborationSettingsPanel } from "../components/settings/CollaborationSettingsPanel";

export const Route = createFileRoute("/_chat/settings/collaboration")({
  component: CollaborationSettingsPanel,
});
