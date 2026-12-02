import type { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { buildThreadRouteParams } from "../../threadRoutes";
import { AntigravityImportDialog } from "../antigravity/AntigravityImportDialog";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

interface AntigravityImportProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly trackedFolders?: ReadonlyArray<{ readonly path: string }> | undefined;
}

export function AntigravitySessionImportSection(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly projects: ReadonlyArray<AntigravityImportProject>;
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const router = useRouter();
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div className="grid gap-3">
      <SettingsRow
        title={gt("Antigravity history")}
        description={gt("Import conversations from Antigravity IDE and CLI into T3 projects.")}
        control={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.readOnly}
            onClick={() => setDialogOpen(true)}
          >
            {gt("Import conversations")}
          </Button>
        }
      />
      <AntigravityImportDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        environmentId={props.environmentId}
        projects={props.projects}
        providerInstanceId={props.instanceId}
        onOpenThread={(threadId) => {
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(props.environmentId, threadId)),
          });
        }}
      />
    </div>
  );
}
