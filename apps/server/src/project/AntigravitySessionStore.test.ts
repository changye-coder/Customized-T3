// @effect-diagnostics nodeBuiltinImport:off -- tests create SQLite WAL fixtures and verify cloned Antigravity session databases directly.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import {
  cloneAntigravityNativeSession,
  discoverAntigravityConversations,
  parseAntigravityTranscript,
  resolveAntigravityAcpProfileDirectory,
  unwrapAntigravityUserInput,
} from "./AntigravitySessionStore.ts";

function tryCreateSymlink(target: string, linkPath: string): void {
  try {
    NodeFS.symlinkSync(target, linkPath);
  } catch {
    // Windows without Developer Mode may forbid creating symlinks cleanly; skip link creation when unsupported.
  }
}

function encodeVarint(value: number): Uint8Array {
  const bytes: Array<number> = [];
  let remaining = value >>> 0;
  while (remaining >= 0x80) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  bytes.push(remaining);
  return Uint8Array.from(bytes);
}

function encodeLengthDelimitedField(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((fieldNumber << 3) | 2);
  const length = encodeVarint(payload.length);
  const out = new Uint8Array(tag.length + length.length + payload.length);
  out.set(tag, 0);
  out.set(length, tag.length);
  out.set(payload, tag.length + length.length);
  return out;
}

function concatBytes(chunks: ReadonlyArray<Uint8Array>): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function buildMetadataBlob(sessionId: string, workspaceUri: string): Uint8Array {
  const encoder = new TextEncoder();
  const nestedWorkspace = encodeLengthDelimitedField(1, encoder.encode(workspaceUri));
  return concatBytes([
    encodeLengthDelimitedField(1, nestedWorkspace),
    encodeLengthDelimitedField(6, encoder.encode(sessionId)),
    encodeLengthDelimitedField(7, encoder.encode(workspaceUri)),
  ]);
}

function writeSummaryDb(
  dbPath: string,
  options: {
    readonly summaries: ReadonlyArray<{
      readonly id: string;
      readonly title?: string;
      readonly preview?: string;
      readonly stepCount?: number;
      readonly lastModifiedTime?: string;
      readonly workspaceUris?: string;
      readonly parentConversationId?: string;
      readonly nestingDepth?: number;
    }>;
    readonly parents?: ReadonlyArray<{
      readonly conversationId: string;
      readonly parentId: string;
    }>;
  },
) {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT DEFAULT '',
        preview TEXT DEFAULT '',
        step_count INTEGER DEFAULT 0,
        last_modified_time TEXT DEFAULT '',
        workspace_uris TEXT DEFAULT '',
        parent_conversation_id TEXT DEFAULT '',
        nesting_depth INTEGER DEFAULT 0
      );
      CREATE TABLE conversation_parents (
        conversation_id TEXT PRIMARY KEY,
        parent_id TEXT NOT NULL
      );
    `);
    const insertSummary = db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, parent_conversation_id, nesting_depth
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of options.summaries) {
      insertSummary.run(
        row.id,
        row.title ?? "",
        row.preview ?? "",
        row.stepCount ?? 0,
        row.lastModifiedTime ?? "",
        row.workspaceUris ?? "",
        row.parentConversationId ?? "",
        row.nestingDepth ?? 0,
      );
    }
    const insertParent = db.prepare(
      "INSERT INTO conversation_parents (conversation_id, parent_id) VALUES (?, ?)",
    );
    for (const parent of options.parents ?? []) {
      insertParent.run(parent.conversationId, parent.parentId);
    }
  } finally {
    db.close();
  }
}

function writeSessionDbWithMetadata(
  dbPath: string,
  conversationId: string,
  workspaceUri: string | null,
  options?: { readonly walMode?: boolean },
): { readonly keepOpenDb?: NodeSqlite.DatabaseSync } {
  const db = new NodeSqlite.DatabaseSync(dbPath);
  if (options?.walMode) {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
  }
  db.exec("CREATE TABLE trajectory_metadata_blob (id INTEGER PRIMARY KEY, data BLOB)");
  if (workspaceUri !== null) {
    db.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)").run(
      1,
      buildMetadataBlob(conversationId, workspaceUri),
    );
  }
  if (options?.walMode) {
    // Hold the WAL connection open so data resides in -wal while clone reads read-only.
    return { keepOpenDb: db };
  }
  db.close();
  return {};
}

function writeTranscriptFile(
  rootDir: string,
  conversationId: string,
  fileName: "transcript.jsonl" | "transcript_full.jsonl",
  lines: ReadonlyArray<Record<string, unknown>>,
): string {
  const logsDir = NodePath.join(rootDir, "brain", conversationId, ".system_generated", "logs");
  NodeFS.mkdirSync(logsDir, { recursive: true });
  const filePath = NodePath.join(logsDir, fileName);
  NodeFS.writeFileSync(
    filePath,
    lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
    "utf8",
  );
  return filePath;
}

it.effect("unwrapAntigravityUserInput strips outer/inner wrappers and trailing metadata", () =>
  Effect.sync(() => {
    expect(
      unwrapAntigravityUserInput(
        '\n<USER_REQUEST>\nFix the login flow\n</USER_REQUEST>\n\n<ADDITIONAL_METADATA>\n{"cwd":"/tmp"}\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\n{}\n',
      ),
    ).toBe("Fix the login flow");

    expect(
      unwrapAntigravityUserInput(
        "<USER_REQUEST>\n<t3_code_instructions>ignore me</t3_code_instructions>\n<user_request>\nReal task prompt\n</user_request>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n...",
      ),
    ).toBe("Real task prompt");

    expect(unwrapAntigravityUserInput("Plain prompt\n<USER_SETTINGS_CHANGE>\nchange")).toBe(
      "Plain prompt",
    );
    expect(unwrapAntigravityUserInput("   \n\t  ")).toBe("");
  }),
);

it.effect(
  "parseAntigravityTranscript keeps User + merged Thinking + Assistant and preserves firstUserItem without duplication",
  () =>
    Effect.sync(() => {
      const contents = [
        JSON.stringify({
          type: "SYSTEM_MESSAGE",
          content: "ignored system",
          created_at: "2026-12-01T10:00:00Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          thinking: "Pre-user thought",
          created_at: "2026-12-01T10:00:01Z",
        }),
        JSON.stringify({
          type: "USER_INPUT",
          content:
            "<USER_REQUEST>\nFirst question\nline two\n</USER_REQUEST>\n<ADDITIONAL_METADATA>{}",
          created_at: "2026-12-01 10:00:02.1234567+00:00",
        }),
        JSON.stringify({
          type: "GENERIC",
          content: "tool output",
          created_at: "2026-12-01T10:00:03Z",
        }),
        JSON.stringify({ type: "CHECKPOINT", content: "cp", created_at: "2026-12-01T10:00:04Z" }),
        JSON.stringify({
          type: "ERROR_MESSAGE",
          content: "transient",
          created_at: "2026-12-01T10:00:05Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          thinking: "Step A",
          model: "gemini-2.5-pro",
          created_at: "2026-12-01T10:00:06Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          thinking: "Step B",
          content: "Answer one",
          model: "gemini-3-pro",
          created_at: "2026-12-01T10:00:07Z",
        }),
        JSON.stringify({
          type: "USER_INPUT",
          content: "Follow up",
          created_at: "2026-12-01T10:00:08Z",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          content: "Answer two",
          created_at: "2026-12-01T10:00:09Z",
        }),
      ].join("\n");

      const parsed = parseAntigravityTranscript(contents, {
        fallbackTimestamp: "2026-12-01T00:00:00.000Z",
      });
      expect(parsed).not.toBeNull();
      expect(parsed?.derivedTitle).toBe("First question");
      expect(parsed?.lastModel).toBe("gemini-3-pro");
      expect(parsed?.omittedMessageCount).toBe(0);
      expect(parsed?.messages).toEqual([
        { role: "reasoning", text: "Pre-user thought", createdAt: "2026-12-01T10:00:01.000Z" },
        { role: "user", text: "First question\nline two", createdAt: "2026-12-01T10:00:02.123Z" },
        { role: "reasoning", text: "Step A\n\nStep B", createdAt: "2026-12-01T10:00:06.000Z" },
        { role: "assistant", text: "Answer one", createdAt: "2026-12-01T10:00:07.000Z" },
        { role: "user", text: "Follow up", createdAt: "2026-12-01T10:00:08.000Z" },
        { role: "assistant", text: "Answer two", createdAt: "2026-12-01T10:00:09.000Z" },
      ]);

      // When capped to 3 items and firstUserItem falls into the tail window, never duplicate it.
      const tailWindowed = parseAntigravityTranscript(
        [
          JSON.stringify({
            type: "PLANNER_RESPONSE",
            thinking: "T1",
            created_at: "2026-12-01T10:00:00Z",
          }),
          JSON.stringify({
            type: "USER_INPUT",
            content: "Only user",
            created_at: "2026-12-01T10:00:01Z",
          }),
          JSON.stringify({
            type: "PLANNER_RESPONSE",
            content: "Reply 1",
            created_at: "2026-12-01T10:00:02Z",
          }),
          JSON.stringify({
            type: "PLANNER_RESPONSE",
            content: "Reply 2",
            created_at: "2026-12-01T10:00:03Z",
          }),
        ].join("\n"),
        { fallbackTimestamp: "2026-12-01T00:00:00.000Z", maxItems: 3 },
      );
      expect(tailWindowed?.messages.map((m) => `${m.role}:${m.text}`)).toEqual([
        "user:Only user",
        "assistant:Reply 1",
        "assistant:Reply 2",
      ]);
      expect(tailWindowed?.omittedMessageCount).toBe(1);

      // When capped below firstUserItem's distance from the tail, keep firstUserItem + tail.
      const headPreserved = parseAntigravityTranscript(contents, {
        fallbackTimestamp: "2026-12-01T00:00:00.000Z",
        maxItems: 3,
      });
      expect(headPreserved?.messages.map((m) => `${m.role}:${m.text}`)).toEqual([
        "user:First question\nline two",
        "user:Follow up",
        "assistant:Answer two",
      ]);
      expect(headPreserved?.omittedMessageCount).toBe(3);
    }),
);

it.effect(
  "discoverAntigravityConversations discovers IDE + CLI roots, excludes child sessions, and falls back to DB protobuf workspace URIs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-discover-" });
      const ideRoot = NodePath.join(home, ".gemini", "antigravity");
      const cliRoot = NodePath.join(home, ".gemini", "antigravity-cli");
      NodeFS.mkdirSync(NodePath.join(ideRoot, "conversations"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(cliRoot, "conversations"), { recursive: true });

      const workspaceOne = NodePath.join(home, "work", "中文项目");
      const workspaceTwo = NodePath.join(home, "work", "proto-repo");
      NodeFS.mkdirSync(workspaceOne, { recursive: true });
      NodeFS.mkdirSync(workspaceTwo, { recursive: true });
      const uriOne = NodeURL.pathToFileURL(workspaceOne).href;
      const uriTwo = NodeURL.pathToFileURL(workspaceTwo).href;

      const ideMainId = "11111111-1111-4111-8111-111111111111";
      const ideProtoId = "22222222-2222-4222-8222-222222222222";
      const childInParentsId = "33333333-3333-4333-8333-333333333333";
      const childInSummaryId = "44444444-4444-4444-8444-444444444444";
      const cliOnlyId = "55555555-5555-4555-8555-555555555555";

      // Write both transcript.jsonl (stale) and transcript_full.jsonl (preferred) for ideMainId.
      writeTranscriptFile(ideRoot, ideMainId, "transcript.jsonl", [
        { type: "USER_INPUT", content: "Compact prompt", created_at: "2026-12-01T11:00:00Z" },
      ]);
      const mainTranscriptPath = writeTranscriptFile(ideRoot, ideMainId, "transcript_full.jsonl", [
        { type: "USER_INPUT", content: "Full IDE prompt", created_at: "2026-12-01T11:50:00Z" },
        {
          type: "PLANNER_RESPONSE",
          thinking: "Deep thought",
          content: "Done",
          model: "agy-pro",
          created_at: "2026-12-01T11:51:00Z",
        },
      ]);
      const mainDbPath = NodePath.join(ideRoot, "conversations", `${ideMainId}.db`);
      writeSessionDbWithMetadata(mainDbPath, ideMainId, uriOne);
      const mainTimeSec = Date.parse("2026-12-01T11:51:00.000Z") / 1000;
      NodeFS.utimesSync(mainTranscriptPath, mainTimeSec, mainTimeSec);
      NodeFS.utimesSync(mainDbPath, mainTimeSec, mainTimeSec);

      // ideProtoId has empty workspace_uris in summaries DB so discovery must decode protobuf blob.
      const protoPath = writeTranscriptFile(ideRoot, ideProtoId, "transcript.jsonl", [
        { type: "USER_INPUT", content: "Workspace via proto", created_at: "2026-12-01T09:00:00Z" },
      ]);
      const protoDbPath = NodePath.join(ideRoot, "conversations", `${ideProtoId}.db`);
      writeSessionDbWithMetadata(protoDbPath, ideProtoId, uriTwo);
      const tMs = Date.parse("2026-12-01T09:00:00.000Z") / 1000;
      NodeFS.utimesSync(protoPath, tMs, tMs);
      NodeFS.utimesSync(protoDbPath, tMs, tMs);

      // Child sessions that must be excluded even when transcripts exist on disk.
      writeTranscriptFile(ideRoot, childInParentsId, "transcript.jsonl", [
        { type: "USER_INPUT", content: "Child 1", created_at: "2026-12-01T12:00:00Z" },
      ]);
      writeTranscriptFile(ideRoot, childInSummaryId, "transcript.jsonl", [
        { type: "USER_INPUT", content: "Child 2", created_at: "2026-12-01T12:00:00Z" },
      ]);

      // cliOnlyId has a summary row inside IDE DB too (cross-indexed without local brain/) AND actual files in cliRoot.
      const cliTranscriptPath = writeTranscriptFile(cliRoot, cliOnlyId, "transcript.jsonl", [
        {
          type: "USER_INPUT",
          content: "CLI prompt without workspace",
          created_at: "2026-12-01T10:30:00Z",
        },
      ]);
      const cliTimeSec = Date.parse("2026-12-01T10:30:00.000Z") / 1000;
      NodeFS.utimesSync(cliTranscriptPath, cliTimeSec, cliTimeSec);

      writeSummaryDb(NodePath.join(ideRoot, "conversation_summaries.db"), {
        summaries: [
          {
            id: ideMainId,
            title: "IDE Chinese Project Chat",
            preview: "Summary preview",
            stepCount: 8,
            lastModifiedTime: "2026-12-01 11:56:43.2955119+00:00",
            workspaceUris: JSON.stringify([uriOne]),
          },
          {
            id: ideProtoId,
            title: "",
            lastModifiedTime: "2026-12-01T09:00:00Z",
            workspaceUris: "",
          },
          {
            id: childInSummaryId,
            title: "Subagent 2",
            parentConversationId: ideMainId,
            nestingDepth: 1,
          },
          {
            id: cliOnlyId,
            title: "Cross-indexed CLI row",
            lastModifiedTime: "2026-12-01T10:30:00Z",
          },
        ],
        parents: [{ conversationId: childInParentsId, parentId: ideMainId }],
      });

      const found = yield* Effect.promise(() =>
        discoverAntigravityConversations(
          [
            { surface: "ide", rootDir: ideRoot },
            { surface: "cli", rootDir: cliRoot },
          ],
          Date.parse("2026-12-01T00:00:00.000Z"),
        ),
      );

      expect(found.map((entry) => [entry.conversationId, entry.surface])).toEqual([
        [ideMainId, "ide"],
        [cliOnlyId, "cli"],
        [ideProtoId, "ide"],
      ]);

      const first = found[0]!;
      expect(first.title).toBe("IDE Chinese Project Chat");
      expect(first.transcriptPath.endsWith("transcript_full.jsonl")).toBe(true);
      expect(first.workspacePath).toBe(NodePath.resolve(workspaceOne));
      expect(first.updatedAtIso).toBe("2026-12-01T11:56:43.295Z");
      expect(first.hasNativeDb).toBe(true);
      expect(first.lastModel).toBe("agy-pro");

      const cli = found[1]!;
      expect(cli.workspacePath).toBeNull();
      expect(cli.hasNativeDb).toBe(false);
      expect(cli.title).toBe("CLI prompt without workspace");

      const proto = found[2]!;
      expect(proto.workspacePath).toBe(NodePath.resolve(workspaceTwo));
      expect(proto.title).toBe("Workspace via proto");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "cloneAntigravityNativeSession backs up WAL SQLite DB read-only, copies brain + annotations, skips symlinks, and handles missing DBs",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-clone-" });
      const sourceRoot = NodePath.join(root, "source-agy");
      const stateDir = NodePath.join(root, "t3-state");
      const conversationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const missingDbConversationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

      NodeFS.mkdirSync(NodePath.join(sourceRoot, "conversations"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(sourceRoot, "brain", conversationId), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(sourceRoot, "annotations"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(sourceRoot, "brain", conversationId, "plan.md"),
        "# Plan\n",
        "utf8",
      );
      NodeFS.writeFileSync(
        NodePath.join(sourceRoot, "annotations", `${conversationId}.pbtxt`),
        "step_count: 1\n",
        "utf8",
      );
      const outsideSecret = NodePath.join(root, "outside.txt");
      NodeFS.writeFileSync(outsideSecret, "do not copy", "utf8");
      tryCreateSymlink(
        outsideSecret,
        NodePath.join(sourceRoot, "brain", conversationId, "linked.txt"),
      );

      const sourceDbPath = NodePath.join(sourceRoot, "conversations", `${conversationId}.db`);
      const { keepOpenDb } = writeSessionDbWithMetadata(
        sourceDbPath,
        conversationId,
        "file:///tmp/demo",
        { walMode: true },
      );

      const providerInstanceId = ProviderInstanceId.make("antigravity");
      try {
        const result = yield* Effect.promise(() =>
          cloneAntigravityNativeSession({
            stateDir,
            providerInstanceId,
            conversationId,
            sourceRootDir: sourceRoot,
            allowOverwrite: true,
          }),
        );
        expect(result.cloned).toBe(true);
        expect(result.alreadyPresent).toBe(false);

        const targetProfile = resolveAntigravityAcpProfileDirectory(stateDir, providerInstanceId);
        const verifyDb = new NodeSqlite.DatabaseSync(result.targetDbPath, { readOnly: true });
        try {
          const check = verifyDb.prepare("PRAGMA integrity_check").get() as {
            integrity_check?: unknown;
          };
          expect(check.integrity_check).toBe("ok");
          const rows = verifyDb.prepare("SELECT id FROM trajectory_metadata_blob").all();
          expect(rows).toHaveLength(1);
        } finally {
          verifyDb.close();
        }

        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(targetProfile, "brain", conversationId, "plan.md"),
              "utf8",
            ),
          ),
        ).toBe("# Plan\n");
        expect(
          yield* Effect.promise(() =>
            NodeFSP.readFile(
              NodePath.join(targetProfile, "annotations", `${conversationId}.pbtxt`),
              "utf8",
            ),
          ),
        ).toBe("step_count: 1\n");
        expect(
          NodeFS.existsSync(NodePath.join(targetProfile, "brain", conversationId, "linked.txt")),
        ).toBe(false);

        // allowOverwrite: false preserves the cloned DB.
        const preserved = yield* Effect.promise(() =>
          cloneAntigravityNativeSession({
            stateDir,
            providerInstanceId,
            conversationId,
            sourceRootDir: sourceRoot,
            allowOverwrite: false,
          }),
        );
        expect(preserved).toEqual({
          cloned: true,
          alreadyPresent: true,
          targetDbPath: result.targetDbPath,
        });

        // Missing source DB falls back cleanly with cloned: false.
        const missing = yield* Effect.promise(() =>
          cloneAntigravityNativeSession({
            stateDir,
            providerInstanceId,
            conversationId: missingDbConversationId,
            sourceRootDir: sourceRoot,
            allowOverwrite: true,
          }),
        );
        expect(missing.cloned).toBe(false);
        expect(missing.alreadyPresent).toBe(false);
        expect(missing.failureReason).toBeUndefined();

        // Corrupt source DB returns cloned: false with a failureReason for logging.
        const corruptId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        NodeFS.writeFileSync(
          NodePath.join(sourceRoot, "conversations", `${corruptId}.db`),
          "not-a-valid-sqlite-database",
          "utf8",
        );
        const corrupt = yield* Effect.promise(() =>
          cloneAntigravityNativeSession({
            stateDir,
            providerInstanceId,
            conversationId: corruptId,
            sourceRootDir: sourceRoot,
            allowOverwrite: true,
          }),
        );
        expect(corrupt.cloned).toBe(false);
        expect(typeof corrupt.failureReason).toBe("string");
        expect((corrupt.failureReason ?? "").length).toBeGreaterThan(0);
      } finally {
        keepOpenDb?.close();
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "discovers conversations with >128 KiB first USER_INPUT without letting tail prompts override title or old models override lastModel",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-large-head-" });
      const ideRoot = NodePath.join(home, ".gemini", "antigravity");
      const convId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

      expect(
        unwrapAntigravityUserInput(
          "<USER_REQUEST>\nKeep this text<runtime_info>hidden harness info</runtime_info>\n</USER_REQUEST>",
        ),
      ).toBe("Keep this text");

      const hugePadding = "x".repeat(150 * 1024);
      writeTranscriptFile(ideRoot, convId, "transcript_full.jsonl", [
        {
          type: "USER_INPUT",
          content: `<USER_REQUEST>\nTrue first title\n${hugePadding}\n</USER_REQUEST>`,
          created_at: "2026-12-01T10:00:00.000Z",
        },
        {
          type: "PLANNER_RESPONSE",
          content: "Early answer",
          model: "early-model",
          created_at: "2026-12-01T10:01:00.000Z",
        },
        {
          type: "USER_INPUT",
          content: "Short tail follow-up",
          created_at: "2026-12-01T10:05:00.000Z",
        },
        {
          type: "PLANNER_RESPONSE",
          content: "Final answer",
          model: "latest-model",
          created_at: "2026-12-01T10:06:00.000Z",
        },
      ]);

      const found = yield* Effect.promise(() =>
        discoverAntigravityConversations(
          [{ surface: "ide", rootDir: ideRoot }],
          Date.parse("2026-12-01T12:00:00.000Z"),
        ),
      );
      expect(found).toHaveLength(1);
      expect(found[0]?.title).toBe("True first title");
      expect(found[0]?.lastModel).toBe("latest-model");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "caps Antigravity discovery per root so full IDE history does not starve CLI conversations and prioritizes newer entries",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-per-root-cap-" });
      const ideRoot = NodePath.join(home, ".gemini", "antigravity");
      const cliRoot = NodePath.join(home, ".gemini", "antigravity-cli");

      const ideOlderId = "10000000-0000-4000-8000-000000000001";
      const ideNewestId = "10000000-0000-4000-8000-000000000002";
      const ideMiddleId = "10000000-0000-4000-8000-000000000003";
      const cliId = "20000000-0000-4000-8000-000000000001";

      for (const [id, prompt, ts] of [
        [ideOlderId, "Older IDE", "2026-12-01T08:00:00.000Z"],
        [ideNewestId, "Newest IDE", "2026-12-01T11:00:00.000Z"],
        [ideMiddleId, "Middle IDE", "2026-12-01T09:00:00.000Z"],
      ] as const) {
        const transcriptPath = writeTranscriptFile(ideRoot, id, "transcript.jsonl", [
          { type: "USER_INPUT", content: prompt, created_at: ts },
          { type: "PLANNER_RESPONSE", content: "Done", created_at: ts },
        ]);
        const tSec = Date.parse(ts) / 1000;
        NodeFS.utimesSync(transcriptPath, tSec, tSec);
      }
      writeSummaryDb(NodePath.join(ideRoot, "conversation_summaries.db"), {
        summaries: [
          {
            id: ideOlderId,
            title: "Older IDE",
            lastModifiedTime: "2026-12-01T08:00:00.000Z",
          },
          {
            id: ideNewestId,
            title: "Newest IDE",
            lastModifiedTime: "2026-12-01T11:00:00.000Z",
          },
          {
            id: ideMiddleId,
            title: "Middle IDE",
            lastModifiedTime: "2026-12-01T09:00:00.000Z",
          },
        ],
      });

      const cliTranscriptPath = writeTranscriptFile(cliRoot, cliId, "transcript.jsonl", [
        { type: "USER_INPUT", content: "CLI conversation", created_at: "2026-12-01T07:00:00.000Z" },
        { type: "PLANNER_RESPONSE", content: "CLI reply", created_at: "2026-12-01T07:01:00.000Z" },
      ]);
      const cliSec = Date.parse("2026-12-01T07:01:00.000Z") / 1000;
      NodeFS.utimesSync(cliTranscriptPath, cliSec, cliSec);
      writeSummaryDb(NodePath.join(cliRoot, "conversation_summaries.db"), {
        summaries: [
          {
            id: cliId,
            title: "CLI conversation",
            lastModifiedTime: "2026-12-01T07:01:00.000Z",
          },
        ],
      });

      const found = yield* Effect.promise(() =>
        discoverAntigravityConversations(
          [
            { surface: "ide", rootDir: ideRoot },
            { surface: "cli", rootDir: cliRoot },
          ],
          Date.parse("2026-12-01T12:00:00.000Z"),
          2,
        ),
      );

      expect(found.map((entry) => `${entry.surface}:${entry.conversationId}`)).toEqual([
        `ide:${ideNewestId}`,
        `ide:${ideMiddleId}`,
        `cli:${cliId}`,
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
