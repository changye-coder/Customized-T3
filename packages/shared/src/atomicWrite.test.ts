import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as TestClock from "effect/testing/TestClock";

import { retryWindowsRenameLock, writeFileStringAtomically } from "./atomicWrite.ts";
import * as HostProcess from "./HostProcess.ts";

it.layer(NodeServices.layer)("writeFileStringAtomically", (it) => {
  it.effect("streams iterable contents across write batches", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "cache.json");
      yield* fs.writeFileString(filePath, "a much longer previous document");
      const chunks = ["é".repeat(700_000), "🙂".repeat(400_000), "end"];

      yield* writeFileStringAtomically({ filePath, contents: chunks.values() });

      assert.strictEqual(yield* fs.readFileString(filePath), chunks.join(""));
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["cache.json"]);
    }),
  );

  it.effect("keeps a symlinked file linked and rewrites its destination", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const destination = path.join(root, "dotfiles", "settings.json");
      const link = path.join(root, "home", "settings.json");
      yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
      yield* fs.makeDirectory(path.dirname(link), { recursive: true });
      yield* fs.writeFileString(destination, "before");
      yield* fs.symlink(destination, link);

      yield* writeFileStringAtomically({ filePath: link, contents: "after" });

      assert.strictEqual(yield* fs.readLink(link), destination);
      assert.strictEqual(yield* fs.readFileString(destination), "after");
    }),
  );

  it.effect("does not replace a newer save that landed while the lock was held", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "settings.json");
      yield* fs.writeFileString(filePath, "before");
      const firstAttempt = yield* Deferred.make<void>();
      let attempts = 0;
      const lockedOnce = FileSystem.make({
        ...fs,
        rename: (from, to) =>
          Effect.suspend(() => {
            attempts += 1;
            return attempts === 1
              ? Deferred.succeed(firstAttempt, undefined).pipe(
                  Effect.andThen(Effect.fail(renameError("EBUSY", to))),
                )
              : fs.rename(from, to);
          }),
      });

      const stale = yield* writeFileStringAtomically({ filePath, contents: "stale" }).pipe(
        Effect.provideService(FileSystem.FileSystem, lockedOnce),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.exit,
        Effect.forkChild,
      );
      yield* Deferred.await(firstAttempt);
      yield* writeFileStringAtomically({ filePath, contents: "newer" });

      yield* TestClock.adjust("100 millis");
      assert.isTrue(Exit.isFailure(yield* Fiber.join(stale)));
      assert.strictEqual(yield* fs.readFileString(filePath), "newer");
      assert.deepStrictEqual(yield* fs.readDirectory(root), ["settings.json"]);
    }),
  );

  // Read-only and unreadable targets still save, since the mode lands after the temp file opens.
  it.effect.each(HostProcess.Platform.defaultValue() === "win32" ? [] : ["644", "444", "000"])(
    "keeps the %s permissions of the file it replaces",
    (octal) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
        const filePath = path.join(root, "settings.json");
        const mode = Number.parseInt(octal, 8);
        yield* fs.writeFileString(filePath, "before");
        yield* fs.chmod(filePath, mode);

        yield* writeFileStringAtomically({ filePath, contents: "after" });

        assert.strictEqual((yield* fs.stat(filePath)).mode & 0o777, mode);
        yield* fs.chmod(filePath, 0o600);
        assert.strictEqual(yield* fs.readFileString(filePath), "after");
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "creates a new file readable only by its owner",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
        const filePath = path.join(root, "settings.json");

        yield* writeFileStringAtomically({ filePath, contents: "fresh" });

        assert.strictEqual(((yield* fs.stat(filePath)).mode & 0o777).toString(8), "600");
      }),
  );

  it.effect("syncs the contents before the rename and the directory after it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-atomic-write-" });
      const filePath = path.join(root, "settings.json");
      const events: Array<string> = [];
      const recording = FileSystem.make({
        ...fs,
        open: (openedPath, options) =>
          fs.open(openedPath, options).pipe(
            // The real handle keeps its methods on its prototype, so it is extended, not spread.
            Effect.map((file): FileSystem.File =>
              Object.create(file, {
                sync: {
                  value: file.sync.pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        events.push(openedPath === root ? "sync directory" : "sync temp file");
                      }),
                    ),
                  ),
                },
              }),
            ),
          ),
        rename: (from, to) =>
          fs
            .rename(from, to)
            .pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  events.push(from === filePath ? "rename target" : "rename temp file"),
                ),
              ),
            ),
      });

      yield* writeFileStringAtomically({ filePath, contents: "after" }).pipe(
        Effect.provideService(FileSystem.FileSystem, recording),
      );

      assert.strictEqual(yield* fs.readFileString(filePath), "after");
      // Windows cannot open a directory to sync it.
      assert.deepStrictEqual(
        events,
        HostProcess.Platform.defaultValue() === "win32"
          ? ["sync temp file", "rename temp file"]
          : ["sync temp file", "rename temp file", "sync directory"],
      );
    }),
  );
});

const renameError = (code: string, path: string) =>
  PlatformError.systemError({
    _tag: "Unknown",
    module: "FileSystem",
    method: "rename",
    pathOrDescriptor: path,
    cause: Object.assign(new Error(`${code}, rename`), { code }),
  });

it.effect("retryWindowsRenameLock retries transient EPERM/EBUSY locks on Windows", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const fiber = yield* Effect.suspend(() => {
      attempts += 1;
      if (attempts === 1) return Effect.fail(renameError("EPERM", "C:\\tmp\\a"));
      if (attempts === 2) return Effect.fail(renameError("EBUSY", "C:\\tmp\\a"));
      return Effect.succeed("renamed");
    }).pipe(retryWindowsRenameLock("win32"), Effect.forkChild);

    yield* TestClock.adjust("500 millis");
    const result = yield* Fiber.join(fiber);

    assert.strictEqual(result, "renamed");
    assert.strictEqual(attempts, 3);
  }),
);

it.effect("retryWindowsRenameLock does not retry non-Windows platforms or ENOENT", () =>
  Effect.gen(function* () {
    let linuxAttempts = 0;
    const linuxFailure = yield* Effect.suspend(() => {
      linuxAttempts += 1;
      return Effect.fail(renameError("EPERM", "/tmp/a"));
    }).pipe(retryWindowsRenameLock("linux"), Effect.flip);

    let enoentAttempts = 0;
    const enoentFailure = yield* Effect.suspend(() => {
      enoentAttempts += 1;
      return Effect.fail(
        PlatformError.systemError({
          _tag: "NotFound",
          module: "FileSystem",
          method: "rename",
          pathOrDescriptor: "C:\\tmp\\missing",
          cause: Object.assign(new Error("ENOENT, rename"), { code: "ENOENT" }),
        }),
      );
    }).pipe(retryWindowsRenameLock("win32"), Effect.flip);

    assert.strictEqual(linuxAttempts, 1);
    assert.strictEqual(enoentAttempts, 1);
    assert.strictEqual(linuxFailure.reason._tag, "Unknown");
    assert.strictEqual(enoentFailure.reason._tag, "NotFound");
  }),
);
