import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import {
  buildCustomApiModelsCandidateUrls,
  parseProbedModelsPayload,
  probeCustomApiModels,
} from "./CustomApiModelProbe.ts";

describe("CustomApiModelProbe", () => {
  it("builds Anthropic-to-OpenAI fallback model URLs for Chinese vendors", () => {
    assert.deepEqual(
      buildCustomApiModelsCandidateUrls("claudeAgent", "https://api.deepseek.com/anthropic"),
      [
        "https://api.deepseek.com/anthropic/v1/models",
        "https://api.deepseek.com/v1/models",
        "https://api.deepseek.com/models",
        "https://api.deepseek.com/anthropic/models",
      ],
    );

    assert.deepEqual(
      buildCustomApiModelsCandidateUrls("claudeAgent", "https://open.bigmodel.cn/api/anthropic"),
      [
        "https://open.bigmodel.cn/api/anthropic/v1/models",
        "https://open.bigmodel.cn/api/paas/v4/models",
        "https://open.bigmodel.cn/api/v1/models",
        "https://open.bigmodel.cn/v1/models",
        "https://open.bigmodel.cn/api/anthropic/models",
      ],
    );

    assert.deepEqual(
      buildCustomApiModelsCandidateUrls(
        "claudeAgent",
        "https://coding.dashscope.aliyuncs.com/apps/anthropic",
      ),
      [
        "https://coding.dashscope.aliyuncs.com/apps/anthropic/v1/models",
        "https://coding.dashscope.aliyuncs.com/compatible-mode/v1/models",
        "https://coding.dashscope.aliyuncs.com/v1/models",
        "https://coding.dashscope.aliyuncs.com/apps/anthropic/models",
      ],
    );

    assert.deepEqual(
      buildCustomApiModelsCandidateUrls("claudeAgent", "https://api.example.com/v1/messages"),
      ["https://api.example.com/v1/models"],
    );
  });

  it("parses OpenAI and Anthropic models payloads and deduplicates by id", () => {
    const parsed = parseProbedModelsPayload({
      data: [
        { id: "deepseek-chat", owned_by: "deepseek" },
        { id: "deepseek-reasoner", display_name: "DeepSeek Reasoner", owned_by: "deepseek" },
        { id: "deepseek-chat" },
      ],
    });
    assert.deepEqual(parsed, [
      { id: "deepseek-chat", ownedBy: "deepseek" },
      { id: "deepseek-reasoner", name: "DeepSeek Reasoner", ownedBy: "deepseek" },
    ]);
  });

  it.effect("falls back from /anthropic/v1/models 404 to /v1/models 200", () =>
    Effect.gen(function* () {
      const requested: string[] = [];
      const result = yield* probeCustomApiModels(
        {
          engine: "claudeAgent",
          baseUrl: "https://api.deepseek.com/anthropic",
          apiKey: "sk-test-key",
        },
        async (url) => {
          requested.push(url);
          if (url === "https://api.deepseek.com/anthropic/v1/models") {
            return new Response(JSON.stringify({ error: { message: "Not Found" } }), {
              status: 404,
            });
          }
          return new Response(
            JSON.stringify({
              data: [
                { id: "deepseek-chat", owned_by: "deepseek" },
                { id: "deepseek-reasoner", owned_by: "deepseek" },
              ],
            }),
            { status: 200 },
          );
        },
      );

      assert.deepEqual(requested, [
        "https://api.deepseek.com/anthropic/v1/models",
        "https://api.deepseek.com/v1/models",
      ]);
      assert.strictEqual(result.probedUrl, "https://api.deepseek.com/v1/models");
      assert.deepEqual(
        result.models.map((model) => model.id),
        ["deepseek-chat", "deepseek-reasoner"],
      );
    }),
  );

  it.effect("reports authentication error when all endpoints reject the API key", () =>
    Effect.gen(function* () {
      let seenHeaders: Record<string, string> | undefined;
      const outcome = yield* probeCustomApiModels(
        {
          engine: "codex",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: "sk-bad-key",
        },
        async (_url, init) => {
          seenHeaders = init?.headers as Record<string, string>;
          return new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
            status: 401,
          });
        },
      ).pipe(Effect.result);

      assert.strictEqual(seenHeaders?.Authorization, "Bearer sk-bad-key");
      assert.strictEqual(seenHeaders?.["x-api-key"], undefined);
      assert.strictEqual(seenHeaders?.["anthropic-version"], undefined);
      assert.isTrue(Result.isFailure(outcome));
      if (Result.isFailure(outcome)) {
        assert.strictEqual(outcome.failure.status, 401);
        assert.include(outcome.failure.detail, "Authentication failed");
      }
    }),
  );

  it.effect(
    "cancels streaming responses that exceed the 2 MB size cap without content-length",
    () =>
      Effect.gen(function* () {
        let cancelled = false;
        const chunk = new Uint8Array(600 * 1024);
        let emitted = 0;
        const outcome = yield* probeCustomApiModels(
          {
            engine: "codex",
            baseUrl: "https://api.example.com/v1",
            apiKey: "sk-test",
          },
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  emitted += 1;
                  if (emitted <= 10) {
                    controller.enqueue(chunk);
                  } else {
                    controller.close();
                  }
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { status: 200 },
            ),
        ).pipe(Effect.result);

        assert.isTrue(cancelled);
        assert.isTrue(Result.isFailure(outcome));
        if (Result.isFailure(outcome)) {
          assert.include(outcome.failure.detail, "size limit");
        }
      }),
  );
});
