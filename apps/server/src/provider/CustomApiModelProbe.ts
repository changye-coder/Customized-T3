import {
  CustomApiModelProbeError,
  type CustomApiModelProbeEngine,
  type CustomApiModelProbeInput,
  type CustomApiModelProbeResult,
  type CustomApiProbedModel,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeUnknownJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const PROBE_TIMEOUT_MS = 12_000;
const TOTAL_PROBE_TIMEOUT_MS = 20_000;
const MAX_PROBED_MODELS = 500;
const MAX_PROBE_RESPONSE_BYTES = 2 * 1024 * 1024;

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/u, "");
}

function appendUnique(list: string[], candidate: string): void {
  if (!list.includes(candidate)) {
    list.push(candidate);
  }
}

/**
 * Builds candidate `/models` URLs for Anthropic- and OpenAI-compatible gateways.
 * Many Chinese providers expose Anthropic chat at `/anthropic` or `/apps/anthropic`
 * while serving `/models` on their OpenAI-compatible path (`/v1/models`, `/api/paas/v4/models`,
 * or `/compatible-mode/v1/models`).
 */
export function buildCustomApiModelsCandidateUrls(
  engine: CustomApiModelProbeEngine,
  rawBaseUrl: string,
): ReadonlyArray<string> | null {
  const trimmed = stripTrailingSlashes(rawBaseUrl.trim());
  const parsed = URL.parse(trimmed);
  if (
    parsed === null ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname.length === 0
  ) {
    return null;
  }

  const origin = parsed.origin;
  const pathname = stripTrailingSlashes(parsed.pathname);
  const normalizedBase = `${origin}${pathname}`;
  const candidates: string[] = [];

  if (engine === "claudeAgent") {
    if (/\/v1\/messages$/iu.test(pathname)) {
      appendUnique(candidates, `${origin}${pathname.replace(/\/v1\/messages$/iu, "/v1/models")}`);
    } else if (/\/v\d+$/iu.test(pathname)) {
      appendUnique(candidates, `${normalizedBase}/models`);
    } else {
      appendUnique(candidates, `${normalizedBase}/v1/models`);
    }

    if (parsed.hostname === "open.bigmodel.cn" && /\/api\/anthropic$/iu.test(pathname)) {
      appendUnique(candidates, `${origin}/api/paas/v4/models`);
    }
    // Only probe same-origin fallbacks so the API key is never sent to a host the user did not enter.
    if (parsed.hostname === "dashscope.aliyuncs.com") {
      appendUnique(candidates, `${origin}/compatible-mode/v1/models`);
    }

    if (/\/apps\/anthropic$/iu.test(pathname)) {
      const root = `${origin}${pathname.replace(/\/apps\/anthropic$/iu, "")}`;
      appendUnique(candidates, `${root}/compatible-mode/v1/models`);
      appendUnique(candidates, `${root}/v1/models`);
    } else if (/\/api\/anthropic$/iu.test(pathname)) {
      const root = `${origin}${pathname.replace(/\/api\/anthropic$/iu, "")}`;
      appendUnique(candidates, `${root}/api/v1/models`);
      appendUnique(candidates, `${root}/v1/models`);
    } else if (/\/anthropic$/iu.test(pathname)) {
      const root = `${origin}${pathname.replace(/\/anthropic$/iu, "")}`;
      appendUnique(candidates, `${root}/v1/models`);
      appendUnique(candidates, `${root}/models`);
    }

    if (!/\/v1\/messages$/iu.test(pathname)) {
      appendUnique(candidates, `${normalizedBase}/models`);
    }
    return candidates;
  }

  if (/\/models$/iu.test(pathname)) {
    appendUnique(candidates, normalizedBase);
  } else if (/\/v\d+$/iu.test(pathname) || /\/compatible-mode\/v\d+$/iu.test(pathname)) {
    appendUnique(candidates, `${normalizedBase}/models`);
  } else {
    appendUnique(candidates, `${normalizedBase}/models`);
    appendUnique(candidates, `${normalizedBase}/v1/models`);
  }
  return candidates;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseProbedModelsPayload(payload: unknown): ReadonlyArray<CustomApiProbedModel> {
  const rawItems: ReadonlyArray<unknown> = Array.isArray(payload)
    ? payload
    : payload !== null && typeof payload === "object"
      ? Array.isArray((payload as { readonly data?: unknown }).data)
        ? (payload as { readonly data: ReadonlyArray<unknown> }).data
        : Array.isArray((payload as { readonly models?: unknown }).models)
          ? (payload as { readonly models: ReadonlyArray<unknown> }).models
          : []
      : [];

  const seen = new Set<string>();
  const models: CustomApiProbedModel[] = [];

  for (const item of rawItems) {
    if (models.length >= MAX_PROBED_MODELS) break;
    if (typeof item === "string") {
      const id = item.trim();
      if (id.length === 0 || seen.has(id)) continue;
      seen.add(id);
      models.push({ id });
      continue;
    }
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = readNonEmptyString(record.id) ?? readNonEmptyString(record.name);
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      readNonEmptyString(record.display_name) ??
      readNonEmptyString(record.displayName) ??
      (readNonEmptyString(record.id) !== undefined ? readNonEmptyString(record.name) : undefined);
    const ownedBy = readNonEmptyString(record.owned_by) ?? readNonEmptyString(record.ownedBy);
    models.push({
      id,
      ...(displayName !== undefined && displayName !== id ? { name: displayName } : {}),
      ...(ownedBy !== undefined ? { ownedBy } : {}),
    });
  }

  return models;
}

function extractResponseErrorMessage(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  if (typeof record.message === "string" && record.message.trim().length > 0) {
    return record.message.trim();
  }
  const nestedError = record.error;
  if (typeof nestedError === "string" && nestedError.trim().length > 0) {
    return nestedError.trim();
  }
  if (nestedError !== null && typeof nestedError === "object") {
    const nestedMessage = (nestedError as Record<string, unknown>).message;
    if (typeof nestedMessage === "string" && nestedMessage.trim().length > 0) {
      return nestedMessage.trim();
    }
  }
  return undefined;
}

/** Reads up to `maxBytes` from a Response stream, canceling immediately if the body overflows. */
async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string | null> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const probeCustomApiModels = Effect.fn("CustomApiModelProbe.probe")(function* (
  input: CustomApiModelProbeInput,
  fetcher: FetchLike = globalThis.fetch,
): Effect.fn.Return<CustomApiModelProbeResult, CustomApiModelProbeError> {
  const candidates = buildCustomApiModelsCandidateUrls(input.engine, input.baseUrl);
  if (candidates === null || candidates.length === 0) {
    return yield* new CustomApiModelProbeError({
      detail: "Enter a valid http:// or https:// API base URL.",
    });
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${input.apiKey}`,
    ...(input.engine === "claudeAgent"
      ? {
          "x-api-key": input.apiKey,
          "anthropic-version": "2023-06-01",
        }
      : {}),
  };

  let authFailure: { readonly status: number; readonly detail: string } | null = null;
  let lastFailure: { readonly status?: number; readonly detail: string } | null = null;
  const deadlineMs = (yield* Clock.currentTimeMillis) + TOTAL_PROBE_TIMEOUT_MS;

  for (const url of candidates) {
    const remainingMs = deadlineMs - (yield* Clock.currentTimeMillis);
    if (remainingMs <= 0) {
      lastFailure ??= { detail: "Timed out while fetching models from this endpoint." };
      break;
    }
    const perRequestTimeoutMs = Math.min(PROBE_TIMEOUT_MS, remainingMs);
    const attempt = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetcher(url, {
          method: "GET",
          headers,
          signal: AbortSignal.any([signal, AbortSignal.timeout(perRequestTimeoutMs)]),
        });
        const text = await readBoundedResponseText(response, MAX_PROBE_RESPONSE_BYTES);
        if (text === null) {
          return {
            ok: false,
            status: response.status,
            json: undefined,
            oversized: true,
          };
        }
        const json = text.length > 0 ? Option.getOrUndefined(decodeUnknownJson(text)) : undefined;
        return { ok: response.ok, status: response.status, json, oversized: false };
      },
      catch: (cause) =>
        new CustomApiModelProbeError({
          detail:
            cause instanceof Error && cause.message.trim().length > 0
              ? `Network request failed: ${cause.message.trim()}`
              : "Network request failed while fetching models.",
          cause,
        }),
    }).pipe(Effect.result);

    if (attempt._tag === "Failure") {
      lastFailure = { detail: attempt.failure.detail };
      continue;
    }

    const { ok, status, json, oversized } = attempt.success;
    if (oversized) {
      lastFailure = {
        status,
        detail: "The endpoint response exceeded the 2 MB size limit.",
      };
      continue;
    }
    if (ok) {
      const models = parseProbedModelsPayload(json);
      if (models.length > 0) {
        return { models, probedUrl: url };
      }
      lastFailure = {
        status,
        detail: "The endpoint responded successfully, but returned no models.",
      };
      continue;
    }

    const remoteMessage = extractResponseErrorMessage(json);
    const detail = remoteMessage
      ? `HTTP ${status}: ${remoteMessage}`
      : `Endpoint returned HTTP ${status}.`;
    if (status === 401 || status === 403) {
      authFailure = { status, detail };
    }
    lastFailure = { status, detail };
  }

  if (authFailure !== null) {
    return yield* new CustomApiModelProbeError({
      detail: `Authentication failed (${authFailure.detail}). Check your API key.`,
      status: authFailure.status,
    });
  }

  return yield* new CustomApiModelProbeError({
    detail:
      lastFailure?.detail ??
      "Could not fetch models from this endpoint. You can still add model IDs manually.",
    ...(lastFailure?.status !== undefined ? { status: lastFailure.status } : {}),
  });
});
