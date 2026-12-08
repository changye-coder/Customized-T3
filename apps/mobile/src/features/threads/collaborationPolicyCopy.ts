import type { CollaborationConfirmationPolicy } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react-native";

export const COLLABORATION_POLICY_COPY = {
  confirm: {
    label: msg({ context: "collaboration confirmation policy" })`Confirm`,
    description: msg("Present a plan and wait for confirmation before delegating implementation."),
  },
  adaptive: {
    label: msg("Adaptive"),
    description: msg("Delegate clear tasks directly; confirm on tradeoffs or high-risk changes."),
  },
  autonomous: {
    label: msg("Autonomous"),
    description: msg("Make decisions and keep running autonomously; suited for overnight tasks."),
  },
} satisfies Record<CollaborationConfirmationPolicy, { label: string | Msg; description: string }>;
