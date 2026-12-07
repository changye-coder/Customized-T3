import { resolveCustomProviderIconDataUrl } from "@t3tools/contracts";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const ICON_EXTRACT_TIMEOUT = Duration.seconds(5);
const MAX_CACHED_EXE_ICONS = 64;
const WINDOWS_EXE_ICON_SCRIPT = [
  "Add-Type -AssemblyName System.Drawing",
  "$icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:J3_ICON_EXE_PATH)",
  "if ($null -ne $icon) {",
  "  try {",
  "    $bmp = $icon.ToBitmap()",
  "    try {",
  "      $ms = New-Object System.IO.MemoryStream",
  "      try {",
  "        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)",
  "        [Convert]::ToBase64String($ms.ToArray())",
  "      } finally { $ms.Dispose() }",
  "    } finally { $bmp.Dispose() }",
  "  } finally { $icon.Dispose() }",
  "}",
].join("; ");

export function makeWindowsExeIconExtractor(input: {
  readonly platform: NodeJS.Platform;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly fileSystem: FileSystem.FileSystem;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) {
  const cache = new Map<string, string | null>();
  const setCache = (key: string, value: string | null) => {
    if (cache.size >= MAX_CACHED_EXE_ICONS && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, value);
  };

  return Effect.fn("AcpRegistry.extractWindowsExeIcon")(function* (
    executablePath: string,
  ): Effect.fn.Return<string | null> {
    if (input.platform !== "win32" || !/\.exe$/i.test(executablePath.trim())) {
      return null;
    }

    const stat = yield* input.fileSystem.stat(executablePath).pipe(Effect.option);
    if (Option.isNone(stat) || stat.value.type !== "File") {
      return null;
    }
    const mtimeMs = Option.getOrUndefined(stat.value.mtime)?.getTime() ?? 0;
    const cacheKey = `${executablePath.toLowerCase()}\0${stat.value.size}\0${mtimeMs}`;
    if (cache.has(cacheKey)) {
      return cache.get(cacheKey) ?? null;
    }

    const powerShell = windowsPowerShellPath(input.hostEnvironment);
    const extracted = yield* input.spawner
      .string(
        ChildProcess.make(
          powerShell,
          ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_EXE_ICON_SCRIPT],
          {
            stdin: "ignore",
            stderr: "ignore",
            env: {
              ...input.hostEnvironment,
              J3_ICON_EXE_PATH: executablePath,
            },
          },
        ),
      )
      .pipe(
        Effect.timeoutOption(ICON_EXTRACT_TIMEOUT),
        Effect.map((output) => {
          if (Option.isNone(output)) return null;
          const base64 = output.value.trim();
          if (base64.length === 0) return null;
          return resolveCustomProviderIconDataUrl(`data:image/png;base64,${base64}`);
        }),
        Effect.orElseSucceed(() => null),
      );

    setCache(cacheKey, extracted);
    return extracted;
  });
}
