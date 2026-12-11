import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { FetchHttpClient } from "effect/http";

import { downloadText } from "./fullFileText";
import { RENDERED_MAX_LINES } from "./largeTextProtocol";

const encoder = new TextEncoder();

const downloadChunks = (chunks: ReadonlyArray<Uint8Array>) =>
  downloadText("http://localhost/assets/file.ts").pipe(
    Stream.runLast,
    Effect.map(Option.getOrThrow),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.Fetch, () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of chunks) {
                controller.enqueue(chunk.slice());
              }
              controller.close();
            },
          }),
        ),
      ),
    ),
  );

const download = (file: Uint8Array) => downloadChunks([file]);

describe("downloadText", () => {
  it.effect(
    "drops a leading byte order mark as the preview read does, and keeps a later U+FEFF",
    () =>
      Effect.gen(function* () {
        const whole = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("one\n﻿two\n")]);
        expect((yield* download(whole)).text).toBe("one\n﻿two\n");
      }),
  );

  it.effect(
    "reads a file as GB18030 once a later chunk is not UTF-8, as the preview read does",
    () =>
      Effect.gen(function* () {
        const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]);
        const utf8 = encoder.encode("中文");
        const cases = [
          { chunks: [encoder.encode("ascii\n"), gbk], text: "ascii\n中文" },
          {
            chunks: [encoder.encode("ascii\n"), gbk.subarray(0, 1), gbk.subarray(1)],
            text: "ascii\n中文",
          },
          {
            chunks: [new Uint8Array([...encoder.encode("ab"), 0xd6]), gbk.subarray(1)],
            text: "ab中文",
          },
          { chunks: [gbk], text: "中文" },
          { chunks: [encoder.encode("ascii\n"), gbk.subarray(0, 1)], text: "ascii\n\ufffd" },
          { chunks: [utf8.subarray(0, 2), utf8.subarray(2)], text: "中文" },
        ];
        for (const { chunks, text } of cases) {
          expect((yield* downloadChunks(chunks)).text).toBe(text);
        }
      }),
  );

  it.effect("reads the same text wherever the chunks split a file that is not UTF-8", () =>
    Effect.gen(function* () {
      const files = [
        // A GBK file whose first bytes look like a UTF-8 byte order mark.
        new Uint8Array([0xef, 0xbb, 0xbf, 0x40, 0x0a, 0xd6, 0xd0, 0xce, 0xc4]),
        // Valid UTF-8 with a later byte that is neither UTF-8 nor GB18030.
        new Uint8Array([...encoder.encode("café\n"), 0xff, 0x0a]),
      ];
      for (const file of files) {
        const whole = (yield* download(file)).text;
        for (let at = 1; at < file.length; at += 1) {
          const split = yield* downloadChunks([file.subarray(0, at), file.subarray(at)]);
          expect(split.text).toBe(whole);
        }
      }
      expect((yield* download(files[0]!)).text).toBe("锘緻\n中文");
      expect((yield* download(files[1]!)).text).toBe("café\n\ufffd\n");
      const gbkThenInvalid = yield* downloadChunks([
        encoder.encode("café\n"),
        new Uint8Array([0xd6, 0xd0]),
        new Uint8Array([0xff]),
      ]);
      expect(gbkThenInvalid.text).toBe("café\n\ufffd\ufffd\ufffd");
    }),
  );

  it.effect("stops at the first text past the lines the main thread can lay out", () =>
    Effect.gen(function* () {
      const file = yield* download(encoder.encode("\n".repeat(RENDERED_MAX_LINES + 10)));
      expect(file.lines).toBeGreaterThan(RENDERED_MAX_LINES);
    }),
  );

  it.effect("reads GBK split across chunks whole, and other text that is not UTF-8 as before", () =>
    Effect.gen(function* () {
      const read = (...chunks: Array<ArrayLike<number>>) =>
        downloadChunks(chunks.map((chunk) => Uint8Array.from(chunk)));
      expect((yield* read([0x41, 0xd6], [0xd0, 0xce, 0xc4, 0x0a])).text).toBe("A中文\n");
      expect((yield* read([0x63, 0x61, 0x66, 0xe9, 0x20, 0x78])).text).toBe("caf\uFFFD x");
    }),
  );

  it.effect("keeps the signed asset URL out of spans", () =>
    Effect.gen(function* () {
      const spans: Array<string> = [];
      const tracer = Tracer.make({
        span: (options) => {
          spans.push(options.name);
          return new Tracer.NativeSpan(options);
        },
      });
      yield* download(encoder.encode("text\n")).pipe(Effect.withTracer(tracer));
      expect(spans).toEqual([]);
    }),
  );
});
