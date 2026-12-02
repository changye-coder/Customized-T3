import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId } from "@t3tools/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { LayersIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { AntigravityImportDialog } from "../antigravity/AntigravityImportDialog";
import { Button } from "../ui/button";
import { ProjectActionsSettings } from "./ProjectActionsSettings";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingsPageContainer, SettingsRow } from "./settingsLayout";
import { ALL_ENVIRONMENTS_VALUE, selectEnvironmentAxis } from "./settingsScopeAxis";

export function ProjectsSettings() {
  const gt = useGT();
  const router = useRouter();
  const projects = useProjects();
  const [antigravityDialogOpen, setAntigravityDialogOpen] = useState(false);
  const { search: value, scope, selectScope, environment } = useSettingsScope();
  const environmentProjects =
    environment === null || environment === undefined
      ? []
      : projects
          .filter((project) => project.environmentId === environment.environmentId)
          .map((project) => ({
            id: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            trackedFolders: project.trackedFolders,
          }));
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon />
              <T>Show all environments</T>
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;
  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {environment ? (
        <div className="shrink-0 border-b border-border/60 px-6 py-3">
          <SettingsRow
            title={gt("Import projects and their threads")}
            description={environment.label}
            control={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setAntigravityDialogOpen(true)}
                >
                  <T>Import Antigravity</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  render={<Link to="/welcome" hash={`projects:${environment.environmentId}`} />}
                >
                  <T context="verb, opens a page">Open</T>
                </Button>
              </div>
            }
          />
          <AntigravityImportDialog
            open={antigravityDialogOpen}
            onOpenChange={setAntigravityDialogOpen}
            environmentId={environment.environmentId}
            projects={environmentProjects}
            initialProjectId={
              scope.kind === "project"
                ? scope.group.memberProjects.find(
                    (member) => member.environmentId === environment.environmentId,
                  )?.id
                : undefined
            }
            onOpenThread={(threadId) => {
              void router.navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(scopeThreadRef(environment.environmentId, threadId)),
              });
            }}
          />
        </div>
      ) : null}
      {value.project && projectScope ? (
        <ProjectSettingsPanel
          projectKey={value.project}
          environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
          checkoutKey={value.checkout ?? null}
          unavailable={unavailable}
        />
      ) : unavailable ? (
        unavailable
      ) : (
        <SettingsPageContainer className="gap-6">
          <ProjectActionsSettings />
          <SettingsScopeNotice inline target="project">
            {gt("Choose a project to manage its name, icon, checkouts and actions.")}
          </SettingsScopeNotice>
        </SettingsPageContainer>
      )}
    </div>
  );
}
