import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  CommandId,
  type AntigravityConversationSummary,
  type EnvironmentId,
  type ProjectId,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { RefreshCwIcon, SearchIcon } from "lucide-react";
import { T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { newProjectId } from "../../lib/utils";
import { antigravitySessionsImport, antigravitySessionsList } from "../../state/agentSessions";
import { readProjects, waitForProject } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTime } from "../../timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  ANTIGRAVITY_AUTO_TARGET_PROJECT,
  conversationMatchesWorkspace,
  defaultTargetProjectId,
  extractConflictingProjectId,
  extractWorkspaceFolderName,
  filterAntigravityConversations,
  findMatchingAntigravityProject,
  planAntigravityImportBatches,
  resolveAntigravityInitialTarget,
  type AntigravityImportProjectOption,
  type AntigravityScopeFilter,
  type AntigravitySurfaceFilter,
  type AntigravityTargetSelection,
} from "./antigravityImport.logic";

export interface AntigravityImportDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<AntigravityImportProjectOption>;
  readonly initialProjectId?: ProjectId | null | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onImported?: (() => void) | undefined;
}

function selectionKey(
  conversation: Pick<AntigravityConversationSummary, "surface" | "conversationId">,
) {
  return `${conversation.surface}:${conversation.conversationId}`;
}

export function AntigravityImportDialog(props: AntigravityImportDialogProps) {
  const [importing, setImporting] = useState(false);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (importing && !nextOpen) return;
        props.onOpenChange(nextOpen);
      }}
    >
      {props.open ? (
        <AntigravityImportDialogContent
          key={`${props.environmentId}:${props.initialProjectId ?? ""}:${props.providerInstanceId ?? ""}`}
          environmentId={props.environmentId}
          projects={props.projects}
          initialProjectId={props.initialProjectId}
          providerInstanceId={props.providerInstanceId}
          onClose={() => props.onOpenChange(false)}
          onImportingChange={setImporting}
          onOpenThread={props.onOpenThread}
          onImported={props.onImported}
        />
      ) : null}
    </Dialog>
  );
}

function AntigravityImportDialogContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<AntigravityImportProjectOption>;
  readonly initialProjectId?: ProjectId | null | undefined;
  readonly providerInstanceId?: ProviderInstanceId | undefined;
  readonly onClose: () => void;
  readonly onImportingChange: (importing: boolean) => void;
  readonly onOpenThread?: ((threadId: ThreadId) => void) | undefined;
  readonly onImported?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRead = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  const [conversations, setConversations] = useState<ReadonlyArray<AntigravityConversationSummary>>(
    [],
  );
  const [resolvedInstanceId, setResolvedInstanceId] = useState<ProviderInstanceId | undefined>(
    props.providerInstanceId,
  );
  const [loading, setLoading] = useState(canRead);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [query, setQuery] = useState("");
  const [surfaceFilter, setSurfaceFilter] = useState<AntigravitySurfaceFilter>("all");
  const [scopeFilter, setScopeFilter] = useState<AntigravityScopeFilter>("all");
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [targetSelection, setTargetSelection] = useState<AntigravityTargetSelection>(() =>
    resolveAntigravityInitialTarget(props.projects, props.initialProjectId),
  );
  const [fallbackProjectId, setFallbackProjectId] = useState<ProjectId | null>(() =>
    defaultTargetProjectId(props.projects, props.initialProjectId, []),
  );

  const listCommand = useAtomCommand(antigravitySessionsList, { reportFailure: false });
  const importCommand = useAtomCommand(antigravitySessionsImport, { reportFailure: false });
  const createProjectCommand = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const requestGeneration = useRef(0);

  const effectiveTargetSelection: AntigravityTargetSelection =
    targetSelection === ANTIGRAVITY_AUTO_TARGET_PROJECT ||
    props.projects.some((project) => project.id === targetSelection)
      ? targetSelection
      : resolveAntigravityInitialTarget(props.projects, props.initialProjectId);
  if (effectiveTargetSelection !== targetSelection) {
    setTargetSelection(effectiveTargetSelection);
  }

  const effectiveFallbackProjectId =
    props.projects.find((project) => project.id === fallbackProjectId)?.id ??
    defaultTargetProjectId(props.projects, props.initialProjectId, []);
  if (effectiveFallbackProjectId !== fallbackProjectId) {
    setFallbackProjectId(effectiveFallbackProjectId);
  }

  const isAutoTarget = effectiveTargetSelection === ANTIGRAVITY_AUTO_TARGET_PROJECT;
  const activeProject = isAutoTarget
    ? null
    : (props.projects.find((project) => project.id === effectiveTargetSelection) ?? null);
  const fallbackProject =
    props.projects.find((project) => project.id === effectiveFallbackProjectId) ?? null;

  const fetchConversations = async () => {
    if (!readEnvironmentScope(props.environmentId, AuthOrchestrationReadScope)) return;
    const generation = ++requestGeneration.current;
    const result = await listCommand({
      environmentId: props.environmentId,
      input:
        props.providerInstanceId === undefined
          ? {}
          : { providerInstanceId: props.providerInstanceId },
    });
    if (generation !== requestGeneration.current) return;
    setLoading(false);
    if (result._tag === "Success") {
      setConversations(result.value.conversations);
      setResolvedInstanceId(result.value.providerInstanceId);
      setSelectedKeys((current) => {
        const importableKeys = new Set(
          result.value.conversations
            .filter((item) => item.importedThreadId === null)
            .map(selectionKey),
        );
        const retained = new Set<string>();
        for (const key of current) {
          if (importableKeys.has(key)) retained.add(key);
        }
        return retained;
      });
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setLoadError(
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt("Could not scan local Antigravity conversations."),
      );
    }
  };

  const loadConversations = async () => {
    if (!canRead) return;
    setLoading(true);
    setLoadError(null);
    await fetchConversations();
  };

  const isMountedRef = useRef(true);

  const loadOnMount = useEffectEvent(() => {
    void fetchConversations();
  });

  const resetImportingOnUnmount = useEffectEvent(() => {
    props.onImportingChange(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches Antigravity conversations on mount and cancels stale in-flight updates on unmount
  useEffect(() => {
    isMountedRef.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- State changes only after the RPC response arrives.
    loadOnMount();
    return () => {
      isMountedRef.current = false;
      requestGeneration.current += 1;
      resetImportingOnUnmount();
    };
  }, []);

  const effectiveScopeFilter: AntigravityScopeFilter =
    scopeFilter === "matching_project" && activeProject === null ? "all" : scopeFilter;

  const filteredConversations = filterAntigravityConversations(conversations, {
    query,
    surfaceFilter,
    scopeFilter: effectiveScopeFilter,
    projectWorkspaceRoot: activeProject?.workspaceRoot,
  });

  const selectableFiltered = filteredConversations.filter((item) => item.importedThreadId === null);
  const selectedConversations = conversations.filter((item) =>
    selectedKeys.has(selectionKey(item)),
  );
  const allFilteredSelected =
    selectableFiltered.length > 0 &&
    selectableFiltered.every((item) => selectedKeys.has(selectionKey(item)));
  const hasWorkspaceLessSelected = selectedConversations.some(
    (item) => item.workspacePath === null,
  );
  const currentImportPlan = planAntigravityImportBatches({
    selectedConversations,
    targetSelection: effectiveTargetSelection,
    fallbackProjectId: effectiveFallbackProjectId,
    projects: props.projects,
  });
  const hasUnassignedSelection = currentImportPlan.unassignedConversations.length > 0;

  const toggleConversation = (conversation: AntigravityConversationSummary) => {
    if (conversation.importedThreadId !== null) return;
    const key = selectionKey(conversation);
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAllFiltered = () => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (allFilteredSelected) {
        for (const item of selectableFiltered) {
          next.delete(selectionKey(item));
        }
      } else {
        for (const item of selectableFiltered) {
          next.add(selectionKey(item));
        }
      }
      return next;
    });
  };

  const handleImport = async () => {
    if (
      importing ||
      selectedConversations.length === 0 ||
      hasUnassignedSelection ||
      !readEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope)
    ) {
      return;
    }

    const liveProjects: Array<AntigravityImportProjectOption> = [...props.projects];
    const knownIds = new Set(liveProjects.map((project) => project.id));
    for (const project of readProjects()) {
      if (project.environmentId !== props.environmentId || knownIds.has(project.id)) continue;
      knownIds.add(project.id);
      liveProjects.push({
        id: project.id,
        title: project.title,
        workspaceRoot: project.workspaceRoot,
        trackedFolders: project.trackedFolders,
      });
    }

    const plan = planAntigravityImportBatches({
      selectedConversations,
      targetSelection: effectiveTargetSelection,
      fallbackProjectId: effectiveFallbackProjectId,
      projects: liveProjects,
    });
    if (plan.unassignedConversations.length > 0) return;

    setImporting(true);
    props.onImportingChange(true);
    let importedCount = 0;
    let updatedCount = 0;
    let alreadyImportedCount = 0;
    let failedCount = 0;
    let firstError: string | undefined;
    let firstOpened: {
      readonly projectId: ProjectId;
      readonly threadId: ThreadId;
      readonly createdProject: boolean;
    } | null = null;

    const batchesToImport: Array<{
      readonly projectId: ProjectId;
      readonly conversations: ReadonlyArray<AntigravityConversationSummary>;
      readonly createdProject: boolean;
    }> = plan.existingProjectBatches.map((batch) => ({
      ...batch,
      createdProject: false,
    }));

    try {
      for (const newBatch of plan.newProjectBatches) {
        const createdProjectId = newProjectId();
        const createResult = await createProjectCommand({
          environmentId: props.environmentId,
          input: {
            projectId: createdProjectId,
            commandId: CommandId.make(`antigravity:project:create:${createdProjectId}`),
            title: newBatch.title,
            workspaceRoot: newBatch.workspaceRoot,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (createResult._tag === "Success") {
          batchesToImport.push({
            projectId: createdProjectId,
            conversations: newBatch.conversations,
            createdProject: true,
          });
        } else if (!isAtomCommandInterrupted(createResult)) {
          const error = squashAtomCommandFailure(createResult);
          const refreshedProjects = readProjects()
            .filter((project) => project.environmentId === props.environmentId)
            .map((project) => ({
              id: project.id,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              trackedFolders: project.trackedFolders,
            }));
          const recoveredProjectId =
            extractConflictingProjectId(error) ??
            findMatchingAntigravityProject(refreshedProjects, newBatch.workspaceRoot)?.id ??
            null;
          if (recoveredProjectId !== null) {
            batchesToImport.push({
              projectId: recoveredProjectId,
              conversations: newBatch.conversations,
              createdProject: false,
            });
          } else {
            failedCount += newBatch.conversations.length;
            if (firstError === undefined) {
              firstError =
                error instanceof Error
                  ? (thrownErrorMessage(error, m) ?? error.message)
                  : gt("Could not create project for workspace folder.");
            }
          }
        } else {
          failedCount += newBatch.conversations.length;
        }
      }

      for (const batch of batchesToImport) {
        const [firstSelection, ...restSelections] = batch.conversations.map((item) => ({
          conversationId: item.conversationId,
          surface: item.surface,
        }));
        if (firstSelection === undefined) continue;
        const result = await importCommand({
          environmentId: props.environmentId,
          input: {
            projectId: batch.projectId,
            ...(resolvedInstanceId === undefined ? {} : { providerInstanceId: resolvedInstanceId }),
            selections: [firstSelection, ...restSelections],
          },
        });
        if (result._tag !== "Success") {
          failedCount += batch.conversations.length;
          if (!isAtomCommandInterrupted(result) && firstError === undefined) {
            const error = squashAtomCommandFailure(result);
            firstError =
              error instanceof Error
                ? (thrownErrorMessage(error, m) ?? error.message)
                : gt("The import request failed.");
          }
          continue;
        }

        importedCount += result.value.importedCount;
        updatedCount += result.value.updatedCount;
        alreadyImportedCount += result.value.alreadyImportedCount;
        failedCount += result.value.failedCount;
        if (firstError === undefined) {
          firstError = result.value.results.find((item) => item.error)?.error;
        }
        if (firstOpened === null) {
          const openedThreadId =
            result.value.results.find(
              (item) => item.status === "imported" || item.status === "updated",
            )?.threadId ??
            result.value.results.find((item) => item.threadId !== null)?.threadId ??
            null;
          if (openedThreadId !== null) {
            firstOpened = {
              projectId: batch.projectId,
              threadId: openedThreadId,
              createdProject: batch.createdProject,
            };
          }
        }
      }
    } finally {
      if (isMountedRef.current) {
        setImporting(false);
      }
      props.onImportingChange(false);
    }

    const importedTotal = importedCount + updatedCount;
    if (failedCount > 0 && importedTotal === 0) {
      toastManager.add({
        type: "error",
        title: gt("Could not import selected conversations"),
        ...(firstError === undefined ? {} : { description: firstError }),
      });
    } else {
      const description =
        failedCount > 0
          ? gt("{failed} failed to import.", { failed: failedCount })
          : alreadyImportedCount > 0 && importedTotal === 0
            ? gt("Selected conversations were already imported.")
            : undefined;
      toastManager.add({
        type: "success",
        title:
          importedTotal > 0
            ? gt(
                "{count, plural, one {Imported {count} Antigravity conversation} other {Imported {count} Antigravity conversations}}",
                { count: importedTotal },
              )
            : gt("Antigravity conversations synced"),
        ...(description === undefined ? {} : { description }),
      });
      if (importedTotal > 0) {
        props.onImported?.();
      }
    }

    if (!isMountedRef.current) return;
    setSelectedKeys(new Set());
    if (
      props.onOpenThread !== undefined &&
      firstOpened !== null &&
      selectedConversations.length === 1 &&
      failedCount === 0
    ) {
      if (firstOpened.createdProject) {
        await waitForProject(scopeProjectRef(props.environmentId, firstOpened.projectId)).catch(
          () => undefined,
        );
      }
      if (!isMountedRef.current) return;
      props.onClose();
      props.onOpenThread(firstOpened.threadId);
      return;
    }
    await loadConversations();
  };

  return (
    <DialogPopup className="max-w-2xl">
      <DialogHeader>
        <DialogTitle>
          <T>Import Antigravity conversations</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Browse local Antigravity IDE and CLI history, import conversations into a project, and
            keep User, Thinking, and Assistant context resumable.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex flex-1 items-center gap-2">
              <span className="shrink-0 text-xs font-medium text-muted-foreground">
                <T>Target project</T>
              </span>
              <Select<AntigravityTargetSelection>
                value={effectiveTargetSelection}
                disabled={!canOperate || importing}
                onValueChange={(value) => {
                  if (value !== null) setTargetSelection(value);
                }}
              >
                <SelectTrigger aria-label={gt("Target project")} className="flex-1" size="sm">
                  <SelectValue>
                    {isAutoTarget
                      ? gt("Auto-match by workspace")
                      : (activeProject?.title ?? gt("Auto-match by workspace"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={ANTIGRAVITY_AUTO_TARGET_PROJECT}>
                    <T>Auto-match by workspace</T>
                  </SelectItem>
                  {props.projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canRead || loading || importing}
              onClick={() => void loadConversations()}
            >
              <RefreshCwIcon className={loading ? "animate-spin" : undefined} />
              {loading ? gt("Scanning") : gt("Refresh")}
            </Button>
          </div>

          {isAutoTarget && hasWorkspaceLessSelected ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-2 text-xs">
              <span className="shrink-0 font-medium text-muted-foreground">
                <T>Workspace-less chats target</T>
              </span>
              {props.projects.length > 0 ? (
                <Select
                  value={effectiveFallbackProjectId ?? ""}
                  disabled={!canOperate || importing}
                  onValueChange={(value) => {
                    if (value !== null) setFallbackProjectId(value as ProjectId);
                  }}
                >
                  <SelectTrigger
                    aria-label={gt("Workspace-less chats target")}
                    className="flex-1"
                    size="sm"
                  >
                    <SelectValue>{fallbackProject?.title}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {props.projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : (
                <span className="text-muted-foreground">
                  <T>Add a project first to import workspace-less conversations.</T>
                </span>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-48 flex-1">
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon />
                </InputGroupAddon>
                <InputGroupInput
                  size="sm"
                  aria-label={gt("Search Antigravity conversations")}
                  placeholder={gt("Search by title, workspace, model, or ID")}
                  value={query}
                  onValueChange={setQuery}
                />
              </InputGroup>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={surfaceFilter === "all" ? "secondary" : "ghost-muted"}
                onClick={() => setSurfaceFilter("all")}
              >
                <T>All</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={surfaceFilter === "ide" ? "secondary" : "ghost-muted"}
                onClick={() => setSurfaceFilter("ide")}
              >
                <T>IDE</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant={surfaceFilter === "cli" ? "secondary" : "ghost-muted"}
                onClick={() => setSurfaceFilter("cli")}
              >
                <T>CLI</T>
              </Button>
            </div>
            <div className="flex items-center gap-1">
              {activeProject !== null ? (
                <Button
                  type="button"
                  size="xs"
                  variant={
                    effectiveScopeFilter === "matching_project" ? "secondary" : "ghost-muted"
                  }
                  onClick={() =>
                    setScopeFilter((current) =>
                      current === "matching_project" ? "all" : "matching_project",
                    )
                  }
                >
                  <T>This project</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant={effectiveScopeFilter === "no_workspace" ? "secondary" : "ghost-muted"}
                onClick={() =>
                  setScopeFilter((current) => (current === "no_workspace" ? "all" : "no_workspace"))
                }
              >
                <T>No workspace</T>
              </Button>
            </div>
          </div>

          {selectableFiltered.length > 0 ? (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                <T>
                  Showing <Var>{filteredConversations.length}</Var> of{" "}
                  <Var>{conversations.length}</Var> conversations
                </T>
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                disabled={importing}
                onClick={toggleSelectAllFiltered}
              >
                {allFilteredSelected ? gt("Clear visible") : gt("Select all visible")}
              </Button>
            </div>
          ) : null}

          {loadError !== null ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-xs text-destructive-foreground">
              {loadError}
            </div>
          ) : loading && conversations.length === 0 ? (
            <div className="flex h-56 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              <T>Scanning local Antigravity history</T>
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border text-center text-xs text-muted-foreground">
              <p className="font-medium text-foreground">
                {conversations.length === 0
                  ? gt("No Antigravity conversations found")
                  : gt("No matching conversations")}
              </p>
              <p>
                {conversations.length === 0
                  ? gt("Checked local Antigravity IDE and CLI directories for saved transcripts.")
                  : gt("Try clearing the search box or switching filters.")}
              </p>
            </div>
          ) : (
            <div className="max-h-96 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60">
              {filteredConversations.map((conversation) => {
                const key = selectionKey(conversation);
                const isImported = conversation.importedThreadId !== null;
                const checked = isImported || selectedKeys.has(key);
                const relative = formatRelativeTime(conversation.updatedAt, undefined, messages);
                const ageLabel =
                  relative === null
                    ? ""
                    : relative.suffix === null
                      ? gt("now", { $context: "relative time" })
                      : relative.value;
                const matchesSelectedProject =
                  activeProject !== null &&
                  conversationMatchesWorkspace(
                    conversation.workspacePath,
                    activeProject.workspaceRoot,
                  );
                const autoMatchedProject = isAutoTarget
                  ? findMatchingAntigravityProject(props.projects, conversation.workspacePath)
                  : null;

                return (
                  <div
                    key={key}
                    className="flex items-start gap-3 px-3 py-2.5 transition-colors hover:bg-muted/40"
                  >
                    <div className="pt-0.5">
                      <Checkbox
                        checked={checked}
                        disabled={isImported || importing}
                        aria-label={conversation.title}
                        onCheckedChange={() => toggleConversation(conversation)}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isImported || importing}
                      onClick={() => toggleConversation(conversation)}
                      className="min-w-0 flex-1 text-left outline-none disabled:cursor-default"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {conversation.title}
                        </span>
                        <Badge
                          size="sm"
                          variant={conversation.surface === "ide" ? "info" : "secondary"}
                        >
                          {conversation.surface === "ide" ? gt("IDE") : gt("CLI")}
                        </Badge>
                        {conversation.hasNativeDb ? (
                          <Badge size="sm" variant="outline">
                            <T>Native resume</T>
                          </Badge>
                        ) : null}
                        {!isImported && isAutoTarget && conversation.workspacePath !== null ? (
                          autoMatchedProject !== null ? (
                            <Badge size="sm" variant="success">
                              {autoMatchedProject.title}
                            </Badge>
                          ) : (
                            <Badge size="sm" variant="outline">
                              {gt("New project: {name}", {
                                name: extractWorkspaceFolderName(conversation.workspacePath),
                              })}
                            </Badge>
                          )
                        ) : null}
                        {!isAutoTarget && matchesSelectedProject ? (
                          <Badge size="sm" variant="success">
                            <T>Project match</T>
                          </Badge>
                        ) : null}
                      </div>
                      {conversation.preview && conversation.preview !== conversation.title ? (
                        <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                          {conversation.preview}
                        </p>
                      ) : null}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs text-muted-foreground">
                        <span className="truncate">
                          {conversation.workspacePath ?? gt("No workspace")}
                        </span>
                        <span>·</span>
                        <span>{gt("{count} steps", { count: conversation.stepCount })}</span>
                        {conversation.lastModel ? (
                          <>
                            <span>·</span>
                            <span>{conversation.lastModel}</span>
                          </>
                        ) : null}
                        <span>·</span>
                        <span>{ageLabel}</span>
                      </div>
                    </button>
                    {isImported && conversation.importedThreadId !== null ? (
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                        <Badge size="sm" variant="success">
                          <T>Imported</T>
                        </Badge>
                        {(() => {
                          const importedProject =
                            conversation.importedProjectId === null
                              ? null
                              : (props.projects.find(
                                  (project) => project.id === conversation.importedProjectId,
                                ) ?? null);
                          return importedProject !== null ? (
                            <Badge size="sm" variant="outline">
                              {importedProject.title}
                            </Badge>
                          ) : null;
                        })()}
                        {props.onOpenThread !== undefined ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              const targetThreadId = conversation.importedThreadId;
                              if (targetThreadId === null) return;
                              props.onClose();
                              props.onOpenThread?.(targetThreadId);
                            }}
                          >
                            <T context="verb, opens a thread">Open</T>
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </DialogPanel>

      <DialogFooter className="items-center sm:justify-between">
        <span className="text-xs text-muted-foreground">
          {selectedConversations.length > 0
            ? gt(
                "{count, plural, one {{count} conversation selected} other {{count} conversations selected}}",
                { count: selectedConversations.length },
              )
            : gt("Select one or more conversations to import")}
        </span>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={importing}
            onClick={props.onClose}
          >
            <T>Cancel</T>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={
              !canOperate ||
              importing ||
              hasUnassignedSelection ||
              selectedConversations.length === 0
            }
            onClick={() => void handleImport()}
          >
            {importing
              ? gt("Importing")
              : selectedConversations.length > 0
                ? gt("Import ({count})", { count: selectedConversations.length })
                : gt("Import", { $context: "verb" })}
          </Button>
        </div>
      </DialogFooter>
    </DialogPopup>
  );
}
