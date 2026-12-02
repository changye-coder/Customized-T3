import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const AgentSessionSource = Schema.Literals(["claudeAgent", "codex", "pi", "antigravity"]);
export type AgentSessionSource = typeof AgentSessionSource.Type;

export const AgentSessionImportSource = Schema.Struct({
  provider: AgentSessionSource,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  filePath: TrimmedNonEmptyString,
  size: NonNegativeInt,
  mtimeMs: Schema.NullOr(Schema.Number),
  device: Schema.Number,
  // A decimal string keeps file IDs above 2^53 (common on NTFS) exact. Older
  // records stored a number.
  inode: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  birthtimeMs: Schema.NullOr(Schema.Number),
});
export type AgentSessionImportSource = typeof AgentSessionImportSource.Type;

export const AgentSessionScanInput = Schema.Struct({});
export type AgentSessionScanInput = typeof AgentSessionScanInput.Type;

export const AgentSessionProjectGit = Schema.Struct({
  remoteKey: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
});
export type AgentSessionProjectGit = typeof AgentSessionProjectGit.Type;

export const AgentSessionProjectCandidate = Schema.Struct({
  path: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  projectId: Schema.optional(ProjectId),
  sources: Schema.Array(AgentSessionSource),
  threadCount: NonNegativeInt,
  lastActiveAt: Schema.NullOr(IsoDateTime),
  alreadyImported: Schema.Boolean,
  git: Schema.optionalKey(Schema.NullOr(AgentSessionProjectGit)),
});
export type AgentSessionProjectCandidate = typeof AgentSessionProjectCandidate.Type;

export const AgentSessionScanResult = Schema.Struct({
  candidates: Schema.Array(AgentSessionProjectCandidate),
  scannedAt: IsoDateTime,
  truncated: Schema.optional(Schema.Boolean),
});
export type AgentSessionScanResult = typeof AgentSessionScanResult.Type;

export const AgentSessionImportInput = Schema.Struct({
  projectId: ProjectId,
  expectedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type AgentSessionImportInput = typeof AgentSessionImportInput.Type;

export class AgentSessionImportProjectNotFoundError extends Schema.TaggedError<AgentSessionImportProjectNotFoundError>()(
  "AgentSessionImportProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist.`;
  }
}

export class AgentSessionImportProjectChangedError extends Schema.TaggedError<AgentSessionImportProjectChangedError>()(
  "AgentSessionImportProjectChangedError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' changed directories. Scan for projects again before importing history.`;
  }
}

export const AgentSessionImportResult = Schema.Struct({
  importedCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type AgentSessionImportResult = typeof AgentSessionImportResult.Type;

export class AgentSessionScanError extends Schema.TaggedError<AgentSessionScanError>()(
  "AgentSessionScanError",
  {
    operation: Schema.Literals(["read-settings", "read-projects"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to scan agent sessions during ${this.operation}.`;
  }
}

export const AntigravityConversationSurface = Schema.Literals(["ide", "cli"]);
export type AntigravityConversationSurface = typeof AntigravityConversationSurface.Type;

export const AntigravityConversationSummary = Schema.Struct({
  conversationId: TrimmedNonEmptyString,
  surface: AntigravityConversationSurface,
  title: TrimmedNonEmptyString,
  preview: Schema.String,
  workspacePath: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
  stepCount: NonNegativeInt,
  lastModel: Schema.NullOr(Schema.String),
  hasNativeDb: Schema.Boolean,
  importedThreadId: Schema.NullOr(ThreadId),
  importedProjectId: Schema.NullOr(ProjectId),
});
export type AntigravityConversationSummary = typeof AntigravityConversationSummary.Type;

export const AntigravitySessionsListInput = Schema.Struct({
  providerInstanceId: Schema.optional(ProviderInstanceId),
});
export type AntigravitySessionsListInput = typeof AntigravitySessionsListInput.Type;

export const AntigravitySessionsListResult = Schema.Struct({
  conversations: Schema.Array(AntigravityConversationSummary),
  providerInstanceId: ProviderInstanceId,
  scannedAt: IsoDateTime,
});
export type AntigravitySessionsListResult = typeof AntigravitySessionsListResult.Type;

export const AntigravitySessionSelection = Schema.Struct({
  conversationId: TrimmedNonEmptyString,
  surface: AntigravityConversationSurface,
});
export type AntigravitySessionSelection = typeof AntigravitySessionSelection.Type;

export const AntigravitySessionsImportInput = Schema.Struct({
  projectId: ProjectId,
  providerInstanceId: Schema.optional(ProviderInstanceId),
  selections: Schema.NonEmptyArray(AntigravitySessionSelection),
});
export type AntigravitySessionsImportInput = typeof AntigravitySessionsImportInput.Type;

export const AntigravitySessionImportItemResult = Schema.Struct({
  conversationId: TrimmedNonEmptyString,
  surface: AntigravityConversationSurface,
  threadId: Schema.NullOr(ThreadId),
  status: Schema.Literals(["imported", "updated", "already_imported", "failed"]),
  nativeResumable: Schema.Boolean,
  error: Schema.optional(Schema.String),
});
export type AntigravitySessionImportItemResult = typeof AntigravitySessionImportItemResult.Type;

export const AntigravitySessionsImportResult = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  results: Schema.Array(AntigravitySessionImportItemResult),
  importedCount: NonNegativeInt,
  updatedCount: NonNegativeInt,
  alreadyImportedCount: NonNegativeInt,
  failedCount: NonNegativeInt,
});
export type AntigravitySessionsImportResult = typeof AntigravitySessionsImportResult.Type;
