// @effect-diagnostics nodeBuiltinImport:off -- node:sqlite and fs/promises back up external Antigravity sessions read-only.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import type { AntigravityConversationSurface, ProviderInstanceId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

import { protoFields } from "../provider/acp/AntigravityChildWork.ts";

const ANTIGRAVITY_CONVERSATION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_ANTIGRAVITY_IMPORTED_ITEMS = 400;
const MAX_ANTIGRAVITY_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
const MAX_ANTIGRAVITY_MESSAGE_CHARS = 128 * 1024;
const MAX_ANTIGRAVITY_RETAINED_CHARS = 8 * 1024 * 1024;
const MAX_ANTIGRAVITY_METADATA_BLOB_BYTES = 1024 * 1024;
const MAX_ANTIGRAVITY_SCAN_CONVERSATIONS_PER_ROOT = 2_000;
const SNIPPET_HEAD_BYTES = 128 * 1024;
const SNIPPET_TAIL_BYTES = 32 * 1024;
const MAX_SUMMARY_PREVIEW_CHARS = 240;

const TRAJECTORY_WORKSPACES = 1;
const WORKSPACE_URI = 1;
const TRAJECTORY_SESSION_ID = 6;
const TRAJECTORY_WORKSPACE_URIS = 7;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const titleGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export interface AntigravityExternalRoot {
  readonly surface: AntigravityConversationSurface;
  readonly rootDir: string;
}

export interface AntigravityTranscriptIdentity {
  readonly filePath: string;
  readonly size: number;
  readonly mtimeMs: number | null;
  readonly device: number;
  readonly inode: string | null;
  readonly birthtimeMs: number | null;
}

export interface DiscoveredAntigravityConversation {
  readonly conversationId: string;
  readonly surface: AntigravityConversationSurface;
  readonly rootDir: string;
  readonly transcriptPath: string;
  readonly dbPath: string | null;
  readonly brainDir: string;
  readonly annotationsPath: string | null;
  readonly title: string;
  readonly preview: string;
  readonly workspacePath: string | null;
  readonly updatedAtMs: number;
  readonly updatedAtIso: string;
  readonly stepCount: number;
  readonly lastModel: string | null;
  readonly hasNativeDb: boolean;
  readonly identity: AntigravityTranscriptIdentity;
}

export interface AntigravityParsedMessage {
  readonly role: "user" | "assistant" | "reasoning";
  readonly text: string;
  readonly createdAt: string;
}

export interface ParsedAntigravityTranscript {
  readonly messages: ReadonlyArray<AntigravityParsedMessage>;
  readonly firstUserText: string;
  readonly derivedTitle: string | undefined;
  readonly lastModel: string | null;
  readonly omittedMessageCount: number;
}

interface SummaryDbRow {
  readonly conversationId: string;
  readonly title: string;
  readonly preview: string;
  readonly stepCount: number;
  readonly lastModifiedTime: string;
  readonly workspaceUris: string;
  readonly parentConversationId: string;
  readonly nestingDepth: number;
}

interface RawTranscriptLine {
  readonly type?: unknown;
  readonly status?: unknown;
  readonly created_at?: unknown;
  readonly content?: unknown;
  readonly thinking?: unknown;
  readonly model?: unknown;
}

export function resolveAntigravityExternalRoots(
  userHome: string,
): ReadonlyArray<AntigravityExternalRoot> {
  const geminiDir = NodePath.join(userHome, ".gemini");
  return [
    { surface: "ide", rootDir: NodePath.join(geminiDir, "antigravity") },
    { surface: "cli", rootDir: NodePath.join(geminiDir, "antigravity-cli") },
  ];
}

function trimBlankEdges(text: string): string {
  return text.replace(/^(?:\s*\r?\n)+/, "").trimEnd();
}

function sliceUtf16Safe(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text.toWellFormed();
  let end = maxUnits;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end).toWellFormed();
}

function boundText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text.toWellFormed();
  const suffix = "\n...[truncated]";
  const budget = Math.max(0, maxChars - suffix.length);
  return `${sliceUtf16Safe(text, budget).trimEnd()}${suffix}`;
}

/**
 * Unwraps Antigravity prompt envelopes (`<USER_REQUEST>...</USER_REQUEST>`, optional inner
 * `<user_request>`, and trailing `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>`) via linear index scans.
 */
export function unwrapAntigravityUserInput(raw: string): string {
  let text = trimBlankEdges(raw);
  if (text.length === 0) return "";

  const openTag = "<USER_REQUEST>";
  const closeTag = "</USER_REQUEST>";
  const trimmedStart = text.trimStart();
  if (trimmedStart.startsWith(openTag)) {
    let bodyStart = openTag.length;
    if (trimmedStart[bodyStart] === "\r") bodyStart += 1;
    if (trimmedStart[bodyStart] === "\n") bodyStart += 1;

    const metaIndex = trimmedStart.indexOf("<ADDITIONAL_METADATA>", bodyStart);
    const settingsIndex = trimmedStart.indexOf("<USER_SETTINGS_CHANGE>", bodyStart);
    const searchBound =
      metaIndex !== -1 && settingsIndex !== -1
        ? Math.min(metaIndex, settingsIndex)
        : metaIndex !== -1
          ? metaIndex
          : settingsIndex !== -1
            ? settingsIndex
            : trimmedStart.length;
    const closeIndex = trimmedStart.lastIndexOf(closeTag, searchBound);
    if (closeIndex >= bodyStart) {
      text = trimmedStart.slice(bodyStart, closeIndex);
    }
  } else {
    const metaIndex = text.indexOf("\n<ADDITIONAL_METADATA>");
    const settingsIndex = text.indexOf("\n<USER_SETTINGS_CHANGE>");
    const cutAt =
      metaIndex !== -1 && settingsIndex !== -1
        ? Math.min(metaIndex, settingsIndex)
        : metaIndex !== -1
          ? metaIndex
          : settingsIndex;
    if (cutAt !== -1) {
      text = text.slice(0, cutAt);
    }
  }

  const innerTrimmed = text.trimStart();
  if (
    innerTrimmed.startsWith("<user_request>") ||
    innerTrimmed.startsWith("<t3_code_instructions>")
  ) {
    const innerOpen = innerTrimmed.indexOf("<user_request>");
    const innerClose = innerTrimmed.lastIndexOf("</user_request>");
    if (innerOpen !== -1 && innerClose > innerOpen) {
      let innerStart = innerOpen + "<user_request>".length;
      if (innerTrimmed[innerStart] === "\r") innerStart += 1;
      if (innerTrimmed[innerStart] === "\n") innerStart += 1;
      text = innerTrimmed.slice(innerStart, innerClose);
    }
  }

  const runtimeInfoOpen = text.lastIndexOf("<runtime_info>");
  const runtimeInfoClose = text.lastIndexOf("</runtime_info>");
  if (
    runtimeInfoOpen !== -1 &&
    runtimeInfoClose > runtimeInfoOpen &&
    text.slice(runtimeInfoClose + "</runtime_info>".length).trim().length === 0
  ) {
    text = text.slice(0, runtimeInfoOpen);
  }

  return trimBlankEdges(text).trim();
}

function deriveAntigravityTitle(text: string): string | undefined {
  const firstLine =
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  if (firstLine.length === 0) return undefined;
  if (firstLine.length <= 100) return firstLine;
  let title = "";
  for (const { segment } of titleGraphemes.segment(firstLine)) {
    if (title.length + segment.length > 100) break;
    title += segment;
  }
  return title.trim() || undefined;
}

function parseAntigravityTimestampMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const isoCandidate =
    trimmed.includes(" ") && !trimmed.includes("T") ? trimmed.replace(" ", "T") : trimmed;
  // SQLite datetime values can carry 7 fractional digits; keep up to milliseconds so JS Date.parse succeeds.
  const normalized = isoCandidate.replace(/\.(\d{3})\d+(?=(?:Z|[+-]\d{2}:\d{2})$)/, ".$1");
  const parsed = DateTime.make(normalized);
  if (Option.isSome(parsed)) return DateTime.toEpochMillis(parsed.value);
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeAntigravityTimestamp(value: string | undefined, fallbackIso: string): string {
  const ms = parseAntigravityTimestampMs(value);
  return ms === null ? fallbackIso : DateTime.formatIso(DateTime.makeUnsafe(ms));
}

function fileUrlToResolvedPath(uri: string): string | null {
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith("file://")) return null;
  try {
    return NodePath.resolve(NodeURL.fileURLToPath(trimmed));
  } catch {
    return null;
  }
}

function parseWorkspaceUrisJson(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item === "string") {
            const resolved = fileUrlToResolvedPath(item);
            if (resolved !== null) return resolved;
          }
        }
      }
    } catch {
      return null;
    }
    return null;
  }
  return fileUrlToResolvedPath(trimmed);
}

function readWorkspacePathFromSessionDb(
  dbPath: string,
  expectedConversationId: string,
): string | null {
  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 200");
    const rows = database
      .prepare("SELECT data FROM trajectory_metadata_blob WHERE length(data) <= ? LIMIT 2")
      .all(MAX_ANTIGRAVITY_METADATA_BLOB_BYTES);
    if (rows.length !== 1) return null;
    const row = rows[0];
    if (
      row === null ||
      typeof row !== "object" ||
      !("data" in row) ||
      !(row.data instanceof Uint8Array)
    ) {
      return null;
    }
    let sessionId: string | undefined;
    const workspaceUris: Array<string> = [];
    for (const [field, value] of protoFields(row.data)) {
      if (field === TRAJECTORY_SESSION_ID && sessionId === undefined) {
        const decoded = utf8Decoder.decode(value).trim();
        if (decoded.length > 0) sessionId = decoded;
      } else if (field === TRAJECTORY_WORKSPACES) {
        for (const [nestedField, nestedValue] of protoFields(value)) {
          if (nestedField !== WORKSPACE_URI) continue;
          const uri = utf8Decoder.decode(nestedValue).trim();
          if (uri.length > 0) workspaceUris.push(uri);
        }
      } else if (field === TRAJECTORY_WORKSPACE_URIS) {
        const uri = utf8Decoder.decode(value).trim();
        if (uri.length > 0) workspaceUris.push(uri);
      }
    }
    if (sessionId !== undefined && sessionId !== expectedConversationId) return null;
    for (const uri of workspaceUris) {
      const resolved = fileUrlToResolvedPath(uri);
      if (resolved !== null) return resolved;
    }
    return null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

export function parseAntigravityTranscript(
  contents: string,
  options: {
    readonly fallbackTimestamp: string;
    readonly maxItems?: number;
  },
): ParsedAntigravityTranscript | null {
  const maxItems = Math.max(2, options.maxItems ?? MAX_ANTIGRAVITY_IMPORTED_ITEMS);
  const messages: Array<AntigravityParsedMessage> = [];
  let firstUserItem: AntigravityParsedMessage | null = null;
  let lastModel: string | null = null;
  let totalMessageCount = 0;

  for (const rawLine of contents.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    let parsed: RawTranscriptLine;
    try {
      const value: unknown = JSON.parse(line);
      if (typeof value !== "object" || value === null) continue;
      parsed = value as RawTranscriptLine;
    } catch {
      continue;
    }

    const type = typeof parsed.type === "string" ? parsed.type : "";
    const createdAt = normalizeAntigravityTimestamp(
      typeof parsed.created_at === "string" ? parsed.created_at : undefined,
      options.fallbackTimestamp,
    );

    if (type === "USER_INPUT") {
      if (typeof parsed.content !== "string") continue;
      const unwrapped = unwrapAntigravityUserInput(parsed.content);
      if (unwrapped.length === 0) continue;
      const item: AntigravityParsedMessage = {
        role: "user",
        text: boundText(unwrapped, MAX_ANTIGRAVITY_MESSAGE_CHARS),
        createdAt,
      };
      firstUserItem ??= item;
      totalMessageCount += 1;
      messages.push(item);
      continue;
    }

    if (type === "PLANNER_RESPONSE") {
      if (typeof parsed.model === "string" && parsed.model.trim().length > 0) {
        lastModel = parsed.model.trim();
      }
      const thinking =
        typeof parsed.thinking === "string" ? trimBlankEdges(parsed.thinking).trim() : "";
      if (thinking.length > 0) {
        const previous = messages.at(-1);
        if (previous !== undefined && previous.role === "reasoning") {
          const merged = boundText(
            `${previous.text}\n\n${thinking}`,
            MAX_ANTIGRAVITY_MESSAGE_CHARS,
          );
          messages[messages.length - 1] = { ...previous, text: merged };
        } else {
          totalMessageCount += 1;
          messages.push({
            role: "reasoning",
            text: boundText(thinking, MAX_ANTIGRAVITY_MESSAGE_CHARS),
            createdAt,
          });
        }
      }
      const content =
        typeof parsed.content === "string" ? trimBlankEdges(parsed.content).trim() : "";
      if (content.length > 0) {
        totalMessageCount += 1;
        messages.push({
          role: "assistant",
          text: boundText(content, MAX_ANTIGRAVITY_MESSAGE_CHARS),
          createdAt,
        });
      }
    }
  }

  if (firstUserItem === null || messages.length === 0) return null;

  const firstUserIndex = messages.indexOf(firstUserItem);
  let retained: Array<AntigravityParsedMessage>;
  if (messages.length <= maxItems) {
    retained = messages;
  } else if (firstUserIndex >= messages.length - maxItems) {
    retained = messages.slice(messages.length - maxItems);
  } else {
    retained = [firstUserItem, ...messages.slice(-(maxItems - 1))];
  }

  let totalChars = retained.reduce((sum, item) => sum + item.text.length, 0);
  while (totalChars > MAX_ANTIGRAVITY_RETAINED_CHARS && retained.length > 2) {
    // Keep the first user message intact while evicting the oldest remaining item.
    const evictIndex = retained.indexOf(firstUserItem) === 0 ? 1 : 0;
    const evicted = retained.splice(evictIndex, 1)[0];
    if (evicted !== undefined) totalChars -= evicted.text.length;
  }

  return {
    messages: retained,
    firstUserText: firstUserItem.text,
    derivedTitle: deriveAntigravityTitle(firstUserItem.text),
    lastModel,
    omittedMessageCount: Math.max(0, totalMessageCount - retained.length),
  };
}

function lstatNonSymlinkFile(filePath: string): NodeFS.Stats | null {
  try {
    const info = NodeFS.lstatSync(filePath);
    if (info.isSymbolicLink() || !info.isFile()) return null;
    return info;
  } catch {
    return null;
  }
}

function lstatNonSymlinkDir(dirPath: string): NodeFS.Stats | null {
  try {
    const info = NodeFS.lstatSync(dirPath);
    if (info.isSymbolicLink() || !info.isDirectory()) return null;
    return info;
  } catch {
    return null;
  }
}

function toTranscriptIdentity(
  filePath: string,
  stats: NodeFS.Stats,
): AntigravityTranscriptIdentity {
  return {
    filePath,
    size: Number(stats.size),
    mtimeMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null,
    device: Number(stats.dev),
    inode: Number.isFinite(stats.ino) ? String(stats.ino) : null,
    birthtimeMs: Number.isFinite(stats.birthtimeMs) ? stats.birthtimeMs : null,
  };
}

function readSummariesIndex(rootDir: string): {
  readonly rows: ReadonlyMap<string, SummaryDbRow>;
  readonly childIds: ReadonlySet<string>;
} {
  const rows = new Map<string, SummaryDbRow>();
  const childIds = new Set<string>();
  const summaryDbPath = NodePath.join(rootDir, "conversation_summaries.db");
  if (lstatNonSymlinkFile(summaryDbPath) === null) {
    return { rows, childIds };
  }

  let database: NodeSqlite.DatabaseSync | undefined;
  try {
    database = new NodeSqlite.DatabaseSync(summaryDbPath, { readOnly: true });
    database.exec("PRAGMA busy_timeout = 200");
    try {
      const parentRows = database
        .prepare("SELECT conversation_id, parent_id FROM conversation_parents")
        .all() as ReadonlyArray<{ conversation_id?: unknown; parent_id?: unknown }>;
      for (const row of parentRows) {
        if (
          typeof row.conversation_id === "string" &&
          typeof row.parent_id === "string" &&
          row.parent_id.trim().length > 0
        ) {
          childIds.add(row.conversation_id.trim());
        }
      }
    } catch {
      // Older or custom DBs may not contain conversation_parents.
    }

    const summaryRows = database
      .prepare(
        `SELECT conversation_id, title, preview, step_count, last_modified_time,
                workspace_uris, parent_conversation_id, nesting_depth
         FROM conversation_summaries
         ORDER BY last_modified_time DESC
         LIMIT ?`,
      )
      .all(MAX_ANTIGRAVITY_SCAN_CONVERSATIONS_PER_ROOT * 2) as ReadonlyArray<
      Record<string, unknown>
    >;

    for (const row of summaryRows) {
      const conversationId =
        typeof row.conversation_id === "string" ? row.conversation_id.trim() : "";
      if (!ANTIGRAVITY_CONVERSATION_ID_PATTERN.test(conversationId)) continue;
      const parentConversationId =
        typeof row.parent_conversation_id === "string" ? row.parent_conversation_id.trim() : "";
      const nestingDepth = typeof row.nesting_depth === "number" ? row.nesting_depth : 0;
      if (parentConversationId.length > 0 || nestingDepth > 0) {
        childIds.add(conversationId);
      }
      rows.set(conversationId, {
        conversationId,
        title: typeof row.title === "string" ? row.title.trim() : "",
        preview: typeof row.preview === "string" ? row.preview.trim() : "",
        stepCount: typeof row.step_count === "number" && row.step_count >= 0 ? row.step_count : 0,
        lastModifiedTime: typeof row.last_modified_time === "string" ? row.last_modified_time : "",
        workspaceUris: typeof row.workspace_uris === "string" ? row.workspace_uris : "",
        parentConversationId,
        nestingDepth,
      });
    }
  } catch {
    // Missing or unreadable summary DB still falls back to scanning brain/ directly.
  } finally {
    database?.close();
  }
  return { rows, childIds };
}

function readTranscriptSnippet(
  filePath: string,
  fileSize: number,
): {
  readonly firstUserText: string | null;
  readonly lastModel: string | null;
  readonly lineCount: number;
} {
  let fd: number | undefined;
  try {
    fd = NodeFS.openSync(filePath, "r");
    const headBytes = Math.min(fileSize, SNIPPET_HEAD_BYTES);
    const headBuffer = Buffer.allocUnsafe(headBytes);
    const headRead = NodeFS.readSync(fd, headBuffer, 0, headBytes, 0);
    const headText = headBuffer.subarray(0, headRead).toString("utf8");

    let tailText = "";
    if (fileSize > headRead) {
      const tailOffset = Math.max(headRead, fileSize - SNIPPET_TAIL_BYTES);
      const tailBytes = fileSize - tailOffset;
      const tailBuffer = Buffer.allocUnsafe(tailBytes);
      const tailRead = NodeFS.readSync(fd, tailBuffer, 0, tailBytes, tailOffset);
      tailText = tailBuffer.subarray(0, tailRead).toString("utf8");
      const firstNewline = tailText.indexOf("\n");
      if (firstNewline !== -1) tailText = tailText.slice(firstNewline + 1);
    }

    let firstUserText: string | null = null;
    let lastModel: string | null = null;
    let lineCount = 0;

    const scanLines = (
      chunk: string,
      options: { readonly countLines: boolean; readonly updateModel: boolean },
    ) => {
      if (chunk.length === 0) return;
      for (const rawLine of chunk.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0) continue;
        if (options.countLines) lineCount += 1;
        let parsed: RawTranscriptLine;
        try {
          const value: unknown = JSON.parse(line);
          if (typeof value !== "object" || value === null) continue;
          parsed = value as RawTranscriptLine;
        } catch {
          continue;
        }
        if (
          firstUserText === null &&
          parsed.type === "USER_INPUT" &&
          typeof parsed.content === "string"
        ) {
          const unwrapped = unwrapAntigravityUserInput(parsed.content);
          if (unwrapped.length > 0) firstUserText = unwrapped;
        }
        if (
          options.updateModel &&
          typeof parsed.model === "string" &&
          parsed.model.trim().length > 0
        ) {
          lastModel = parsed.model.trim();
        }
      }
    };

    scanLines(headText, { countLines: true, updateModel: true });

    // If the first USER_INPUT JSON record exceeded SNIPPET_HEAD_BYTES, widen the head read up to 4 MiB
    // BEFORE scanning the tail so a later follow-up prompt in tailText never masquerades as firstUserText
    // and earlier models never overwrite tailText's latest model.
    if (
      firstUserText === null &&
      fileSize > headRead &&
      fileSize <= MAX_ANTIGRAVITY_TRANSCRIPT_BYTES
    ) {
      const extendedBytes = Math.min(fileSize, 4 * 1024 * 1024);
      if (extendedBytes > headRead) {
        const extendedBuffer = Buffer.allocUnsafe(extendedBytes);
        const extendedRead = NodeFS.readSync(fd, extendedBuffer, 0, extendedBytes, 0);
        scanLines(extendedBuffer.subarray(0, extendedRead).toString("utf8"), {
          countLines: false,
          updateModel: false,
        });
      }
    }

    scanLines(tailText, { countLines: true, updateModel: true });

    return { firstUserText, lastModel, lineCount };
  } catch {
    return { firstUserText: null, lastModel: null, lineCount: 0 };
  } finally {
    if (fd !== undefined) {
      try {
        NodeFS.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
}

function compactPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_SUMMARY_PREVIEW_CHARS) return collapsed.toWellFormed();
  return `${sliceUtf16Safe(collapsed, MAX_SUMMARY_PREVIEW_CHARS - 1).trimEnd()}…`;
}

export async function discoverAntigravityConversations(
  roots: ReadonlyArray<AntigravityExternalRoot>,
  fallbackNowMs = 0,
  maxConversationsPerRoot = MAX_ANTIGRAVITY_SCAN_CONVERSATIONS_PER_ROOT,
): Promise<ReadonlyArray<DiscoveredAntigravityConversation>> {
  const byId = new Map<string, DiscoveredAntigravityConversation>();

  for (const root of roots) {
    if (lstatNonSymlinkDir(root.rootDir) === null) continue;
    const brainRoot = NodePath.join(root.rootDir, "brain");
    if (lstatNonSymlinkDir(brainRoot) === null) continue;

    const { rows: summaryRows, childIds } = readSummariesIndex(root.rootDir);
    const candidateIds = new Set<string>();
    for (const id of summaryRows.keys()) {
      candidateIds.add(id);
    }
    try {
      for (const entry of NodeFS.readdirSync(brainRoot, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          !entry.isSymbolicLink() &&
          ANTIGRAVITY_CONVERSATION_ID_PATTERN.test(entry.name)
        ) {
          candidateIds.add(entry.name);
        }
      }
    } catch {
      // ignore unreadable brain dir
    }

    const orderedCandidateIds = Array.from(candidateIds).toSorted((left, right) => {
      const leftTime = parseAntigravityTimestampMs(summaryRows.get(left)?.lastModifiedTime) ?? -1;
      const rightTime = parseAntigravityTimestampMs(summaryRows.get(right)?.lastModifiedTime) ?? -1;
      return rightTime - leftTime || left.localeCompare(right);
    });

    let discoveredInRoot = 0;
    for (const conversationId of orderedCandidateIds) {
      if (discoveredInRoot >= maxConversationsPerRoot) break;
      if (childIds.has(conversationId)) continue;

      const convBrainDir = NodePath.join(brainRoot, conversationId);
      if (lstatNonSymlinkDir(convBrainDir) === null) continue;

      const logsDir = NodePath.join(convBrainDir, ".system_generated", "logs");
      const fullTranscriptPath = NodePath.join(logsDir, "transcript_full.jsonl");
      const compactTranscriptPath = NodePath.join(logsDir, "transcript.jsonl");
      const fullStats = lstatNonSymlinkFile(fullTranscriptPath);
      const compactStats = fullStats === null ? lstatNonSymlinkFile(compactTranscriptPath) : null;
      const transcriptStats = fullStats ?? compactStats;
      const transcriptPath = fullStats !== null ? fullTranscriptPath : compactTranscriptPath;
      if (transcriptStats === null || Number(transcriptStats.size) === 0) continue;

      const snippet = readTranscriptSnippet(transcriptPath, Number(transcriptStats.size));
      if (snippet.firstUserText === null) continue;

      const dbCandidate = NodePath.join(root.rootDir, "conversations", `${conversationId}.db`);
      const dbStats = lstatNonSymlinkFile(dbCandidate);
      const hasNativeDb = dbStats !== null;
      const dbPath = hasNativeDb ? dbCandidate : null;

      const annotationCandidate = NodePath.join(
        root.rootDir,
        "annotations",
        `${conversationId}.pbtxt`,
      );
      const annotationsPath =
        lstatNonSymlinkFile(annotationCandidate) !== null ? annotationCandidate : null;

      const summary = summaryRows.get(conversationId);
      const workspacePath =
        parseWorkspaceUrisJson(summary?.workspaceUris) ??
        (dbPath !== null ? readWorkspacePathFromSessionDb(dbPath, conversationId) : null);

      const summaryTimeMs = parseAntigravityTimestampMs(summary?.lastModifiedTime);
      const fileMtimeMs = Number.isFinite(transcriptStats.mtimeMs) ? transcriptStats.mtimeMs : 0;
      const dbMtimeMs = dbStats !== null && Number.isFinite(dbStats.mtimeMs) ? dbStats.mtimeMs : 0;
      const updatedAtMs = Math.max(summaryTimeMs ?? 0, fileMtimeMs, dbMtimeMs);
      const safeUpdatedAtMs = updatedAtMs > 0 ? updatedAtMs : fallbackNowMs;
      const updatedAtIso = DateTime.formatIso(DateTime.makeUnsafe(safeUpdatedAtMs));

      const title =
        (summary?.title && summary.title.length > 0 ? summary.title : undefined) ??
        deriveAntigravityTitle(snippet.firstUserText) ??
        "Imported Antigravity conversation";
      const previewSource =
        summary?.preview && summary.preview.length > 0 && summary.preview !== summary.title
          ? summary.preview
          : snippet.firstUserText;

      const discovered: DiscoveredAntigravityConversation = {
        conversationId,
        surface: root.surface,
        rootDir: root.rootDir,
        transcriptPath,
        dbPath,
        brainDir: convBrainDir,
        annotationsPath,
        title,
        preview: compactPreview(previewSource),
        workspacePath,
        updatedAtMs: safeUpdatedAtMs,
        updatedAtIso,
        stepCount: Math.max(summary?.stepCount ?? 0, snippet.lineCount),
        lastModel: snippet.lastModel,
        hasNativeDb,
        identity: toTranscriptIdentity(transcriptPath, transcriptStats),
      };

      discoveredInRoot += 1;
      const existing = byId.get(conversationId);
      if (
        existing === undefined ||
        (!existing.hasNativeDb && discovered.hasNativeDb) ||
        (existing.hasNativeDb === discovered.hasNativeDb &&
          existing.surface === "cli" &&
          discovered.surface === "ide")
      ) {
        byId.set(conversationId, discovered);
      }
    }
  }

  return Array.from(byId.values()).toSorted(
    (left, right) =>
      right.updatedAtMs - left.updatedAtMs ||
      left.conversationId.localeCompare(right.conversationId),
  );
}

export async function readAntigravityTranscriptText(
  transcriptPath: string,
  expectedIdentity?: AntigravityTranscriptIdentity,
): Promise<string | null> {
  const stats = lstatNonSymlinkFile(transcriptPath);
  if (stats === null || Number(stats.size) > MAX_ANTIGRAVITY_TRANSCRIPT_BYTES) {
    return null;
  }
  if (expectedIdentity !== undefined) {
    const current = toTranscriptIdentity(transcriptPath, stats);
    if (
      current.size !== expectedIdentity.size ||
      current.mtimeMs !== expectedIdentity.mtimeMs ||
      current.device !== expectedIdentity.device ||
      current.inode !== expectedIdentity.inode
    ) {
      return null;
    }
  }
  try {
    return await NodeFSP.readFile(transcriptPath, "utf8");
  } catch {
    return null;
  }
}

export function resolveAntigravityAcpProfileDirectory(
  stateDir: string,
  providerInstanceId: ProviderInstanceId,
): string {
  const key = NodeCrypto.createHash("sha256").update(providerInstanceId).digest("hex");
  return NodePath.join(stateDir, "providers", "antigravity", key, "antigravity-acp");
}

async function copyDirectoryWithoutSymlinks(
  sourceDir: string,
  targetDir: string,
  remainingDepth = 16,
): Promise<void> {
  if (remainingDepth <= 0) return;
  const sourceInfo = await NodeFSP.lstat(sourceDir).catch(() => null);
  if (sourceInfo === null || sourceInfo.isSymbolicLink() || !sourceInfo.isDirectory()) return;
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const entries = await NodeFSP.readdir(sourceDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const srcPath = NodePath.join(sourceDir, entry.name);
    const dstPath = NodePath.join(targetDir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await copyDirectoryWithoutSymlinks(srcPath, dstPath, remainingDepth - 1);
    } else if (entry.isFile()) {
      await NodeFSP.copyFile(srcPath, dstPath).catch(() => undefined);
    }
  }
}

export async function cloneAntigravityNativeSession(input: {
  readonly stateDir: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly conversationId: string;
  readonly sourceRootDir: string;
  readonly allowOverwrite: boolean;
}): Promise<{
  readonly cloned: boolean;
  readonly alreadyPresent: boolean;
  readonly targetDbPath: string;
  readonly failureReason?: string | undefined;
}> {
  const targetAcpDir = resolveAntigravityAcpProfileDirectory(
    input.stateDir,
    input.providerInstanceId,
  );
  const targetConversationsDir = NodePath.join(targetAcpDir, "conversations");
  const targetDbPath = NodePath.join(targetConversationsDir, `${input.conversationId}.db`);

  if (!ANTIGRAVITY_CONVERSATION_ID_PATTERN.test(input.conversationId)) {
    return { cloned: false, alreadyPresent: false, targetDbPath };
  }

  const sourceDbPath = NodePath.join(
    input.sourceRootDir,
    "conversations",
    `${input.conversationId}.db`,
  );
  if (lstatNonSymlinkFile(sourceDbPath) === null) {
    return { cloned: false, alreadyPresent: false, targetDbPath };
  }

  const existingTargetDb = lstatNonSymlinkFile(targetDbPath);
  if (existingTargetDb !== null && !input.allowOverwrite) {
    return { cloned: true, alreadyPresent: true, targetDbPath };
  }

  const tempDbPath = NodePath.join(
    targetConversationsDir,
    `tmp-${NodeCrypto.randomUUID().slice(0, 8)}.db`,
  );
  let sourceDb: NodeSqlite.DatabaseSync | undefined;
  let verifyDb: NodeSqlite.DatabaseSync | undefined;
  try {
    await NodeFSP.mkdir(targetConversationsDir, { recursive: true });

    sourceDb = new NodeSqlite.DatabaseSync(sourceDbPath, { readOnly: true });
    sourceDb.exec("PRAGMA busy_timeout = 500");
    await NodeSqlite.backup(sourceDb, tempDbPath);
    sourceDb.close();
    sourceDb = undefined;

    verifyDb = new NodeSqlite.DatabaseSync(tempDbPath, { readOnly: true });
    const integrity = verifyDb.prepare("PRAGMA integrity_check").get() as
      | { readonly integrity_check?: unknown }
      | undefined;
    verifyDb.close();
    verifyDb = undefined;
    if (integrity?.integrity_check !== "ok") {
      throw new Error(
        `Cloned Antigravity SQLite integrity check failed: ${String(integrity?.integrity_check)}`,
      );
    }

    for (const suffix of ["-wal", "-shm", "-journal"]) {
      await NodeFSP.rm(`${targetDbPath}${suffix}`, { force: true }).catch(() => undefined);
    }
    try {
      await NodeFSP.rename(tempDbPath, targetDbPath);
    } catch {
      await NodeFSP.copyFile(tempDbPath, targetDbPath);
      await NodeFSP.rm(tempDbPath, { force: true }).catch(() => undefined);
    }

    const sourceBrainDir = NodePath.join(input.sourceRootDir, "brain", input.conversationId);
    const targetBrainDir = NodePath.join(targetAcpDir, "brain", input.conversationId);
    if (input.allowOverwrite || lstatNonSymlinkDir(targetBrainDir) === null) {
      await copyDirectoryWithoutSymlinks(sourceBrainDir, targetBrainDir);
    }

    const sourceAnnotation = NodePath.join(
      input.sourceRootDir,
      "annotations",
      `${input.conversationId}.pbtxt`,
    );
    if (lstatNonSymlinkFile(sourceAnnotation) !== null) {
      const targetAnnotationsDir = NodePath.join(targetAcpDir, "annotations");
      await NodeFSP.mkdir(targetAnnotationsDir, { recursive: true });
      await NodeFSP.copyFile(
        sourceAnnotation,
        NodePath.join(targetAnnotationsDir, `${input.conversationId}.pbtxt`),
      ).catch(() => undefined);
    }

    return { cloned: true, alreadyPresent: false, targetDbPath };
  } catch (cause) {
    return {
      cloned: false,
      alreadyPresent: false,
      targetDbPath,
      failureReason: cause instanceof Error ? cause.message : String(cause),
    };
  } finally {
    try {
      sourceDb?.close();
    } catch {
      // ignore
    }
    try {
      verifyDb?.close();
    } catch {
      // ignore
    }
    for (const tempCandidate of [
      tempDbPath,
      `${tempDbPath}-wal`,
      `${tempDbPath}-shm`,
      `${tempDbPath}-journal`,
    ]) {
      await NodeFSP.rm(tempCandidate, { force: true }).catch(() => undefined);
    }
  }
}
