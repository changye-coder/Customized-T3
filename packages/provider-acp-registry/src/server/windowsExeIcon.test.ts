import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeWindowsExeIconExtractor } from "./windowsExeIcon.ts";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";

const fakeFileInfo = (mtimeMs: number): FileSystem.File.Info =>
  ({
    type: "File",
    size: BigInt(4096),
    mtime: Option.some(DateTime.toDateUtc(DateTime.makeUnsafe(mtimeMs))),
    atime: Option.none(),
    birthtime: Option.none(),
    dev: 0n,
    ino: Option.none(),
    mode: 0o644,
    nlink: Option.none(),
    uid: Option.none(),
    gid: Option.none(),
    rdev: Option.none(),
    blksize: Option.none(),
    blocks: Option.none(),
  }) as unknown as FileSystem.File.Info;

it.effect("extracts and caches Windows .exe icons as PNG data URLs", () =>
  Effect.gen(function* () {
    let calls = 0;
    const fileSystem = FileSystem.makeNoop({
      stat: () => Effect.succeed(fakeFileInfo(1_700_000_000_000)),
    });
    const spawner = ChildProcessSpawner.make(() => Effect.die("stream spawn unused in test"));
    const stubSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"] = {
      ...spawner,
      string: () =>
        Effect.sync(() => {
          calls += 1;
          return `${SAMPLE_PNG_BASE64}\r\n`;
        }),
    };
    const extract = makeWindowsExeIconExtractor({
      platform: "win32",
      hostEnvironment: { SystemRoot: "C:\\Windows" },
      fileSystem,
      spawner: stubSpawner,
    });

    const first = yield* extract("D:\\Apps\\DSH\\DeepSeek Harness.exe");
    const second = yield* extract("D:\\Apps\\DSH\\DeepSeek Harness.exe");
    const nonExe = yield* extract("D:\\Apps\\DSH\\dsh.cmd");

    assert.strictEqual(first, `data:image/png;base64,${SAMPLE_PNG_BASE64}`);
    assert.strictEqual(second, first);
    assert.strictEqual(nonExe, null);
    assert.strictEqual(calls, 1);
  }),
);

it.effect("skips extraction on non-Windows platforms", () =>
  Effect.gen(function* () {
    let calls = 0;
    const fileSystem = FileSystem.makeNoop({
      stat: () => Effect.succeed(fakeFileInfo(1_700_000_000_000)),
    });
    const spawner = ChildProcessSpawner.make(() => Effect.die("stream spawn unused in test"));
    const stubSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"] = {
      ...spawner,
      string: () =>
        Effect.sync(() => {
          calls += 1;
          return SAMPLE_PNG_BASE64;
        }),
    };
    const extract = makeWindowsExeIconExtractor({
      platform: "linux",
      hostEnvironment: {},
      fileSystem,
      spawner: stubSpawner,
    });

    assert.strictEqual(yield* extract("/usr/bin/agent.exe"), null);
    assert.strictEqual(calls, 0);
  }),
);
