import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { makeWindowsExeIconExtractor } from "./windowsExeIcon.ts";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";

const makeHandle = (exitCode = 0, output = "") => {
  const stdout = output ? Stream.make(new TextEncoder().encode(output)) : Stream.empty;
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(100),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(exitCode) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout,
    stderr: Stream.empty,
    all: stdout,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
};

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
    const spawner = ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        calls += 1;
        return makeHandle(0, `${SAMPLE_PNG_BASE64}\r\n`);
      }),
    );
    const extract = makeWindowsExeIconExtractor({
      platform: "win32",
      hostEnvironment: { SystemRoot: "C:\\Windows" },
      fileSystem,
      spawner,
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

it.effect("returns null when PowerShell exits non-zero", () =>
  Effect.gen(function* () {
    const fileSystem = FileSystem.makeNoop({
      stat: () => Effect.succeed(fakeFileInfo(1_700_000_000_000)),
    });
    const spawner = ChildProcessSpawner.make(() =>
      Effect.succeed(makeHandle(1, `${SAMPLE_PNG_BASE64}\r\n`)),
    );
    const extract = makeWindowsExeIconExtractor({
      platform: "win32",
      hostEnvironment: { SystemRoot: "C:\\Windows" },
      fileSystem,
      spawner,
    });

    assert.strictEqual(yield* extract("D:\\Apps\\DSH\\DeepSeek Harness.exe"), null);
  }),
);

it.effect("skips extraction on non-Windows platforms", () =>
  Effect.gen(function* () {
    let calls = 0;
    const fileSystem = FileSystem.makeNoop({
      stat: () => Effect.succeed(fakeFileInfo(1_700_000_000_000)),
    });
    const spawner = ChildProcessSpawner.make(() =>
      Effect.sync(() => {
        calls += 1;
        return makeHandle(0, SAMPLE_PNG_BASE64);
      }),
    );
    const extract = makeWindowsExeIconExtractor({
      platform: "linux",
      hostEnvironment: {},
      fileSystem,
      spawner,
    });

    assert.strictEqual(yield* extract("/usr/bin/agent.exe"), null);
    assert.strictEqual(calls, 0);
  }),
);

it.live("extracts a valid PNG icon from the real node.exe binary on Windows without hanging", () =>
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "win32") return;
    const hostEnvironment = yield* HostProcess.Environment;
    const executablePath = yield* HostProcess.ExecutablePath;
    const fileSystem = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const extract = makeWindowsExeIconExtractor({
      platform,
      hostEnvironment,
      fileSystem,
      spawner,
    });

    const iconUrl = yield* extract(executablePath);
    assert.isNotNull(iconUrl);
    assert.isTrue(iconUrl.startsWith("data:image/png;base64,"));
  }).pipe(Effect.provide(NodeServices.layer)),
);
