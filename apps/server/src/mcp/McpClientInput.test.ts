import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { CodexProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientInput from "./McpClientInput.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

const threadId = ThreadId.make("thread:mcp-approval");
const providerInstanceId = ProviderInstanceId.make("codex");
const invocation: McpInvocationContext.McpThreadInvocationScope = {
  environmentId: EnvironmentId.make("environment:mcp-approval"),
  requestNamespace: "mcp-approval",
  thread: { threadId, providerInstanceId, providerSessionId: "mcp-approval" },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 0,
};
const approval = {
  key: "push-hooks",
  state: "digest 1",
  message: "Run the push hooks?",
  pushHooks: {
    branch: "work",
    files: [".vite-hooks/_/pre-push"],
    commands: [{ name: "checks", command: "vp run check:changed" }],
  },
};
const clientContext = (elicitation: boolean): McpSchema.McpRequestContext["Service"] => ({
  clientId: 1,
  protocolVersion: "2026-07-28",
  clientCapabilities: new McpSchema.ClientCapabilities(elicitation ? { elicitation: {} } : {}),
});
const adapter = {
  instanceId: providerInstanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("The test does not launch a provider"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerNative = Layer.merge(
  McpProviderSessions.layer,
  ProviderReplayHarness.layerWithRegistry(
    { name: "mcp-client-input" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { runEffectWorker: false },
  ),
);
const ApprovalToolkit = Toolkit.make(
  Tool.make("ask", {
    description: "Asks the thread for approval.",
    success: Schema.Struct({ answer: Schema.String }),
  }),
);

const startMcpServer = Effect.fn("McpClientInput.test.startMcpServer")(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const sessions = yield* McpProviderSessions.McpProviderSessions;
  const routes = McpHttpServer.layerMcpTransport(
    McpHttpServer.toolkitRegistration(
      ApprovalToolkit,
      McpToolAccess.toLayer(ApprovalToolkit, {
        ask: McpToolAccess.reads(() =>
          McpClientInput.askApproval(approval).pipe(Effect.map((answer) => ({ answer }))),
        ),
      }),
    ),
  ).pipe(
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(Layer.succeed(Orchestrator.OrchestratorV2, orchestrator)),
    Layer.provide(Layer.succeed(McpProviderSessions.McpProviderSessions, sessions)),
    Layer.provide(
      Layer.mock(McpSessionRegistry.McpSessionRegistry)({
        resolve: (token) => Effect.succeed(token === "providerToken" ? invocation : undefined),
      }),
    ),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }));
  return yield* HttpClient.HttpClient;
});

it.effect.each([
  "accept",
  "decline",
  "interrupt",
  "disconnect",
  "thread.stop",
  "thread.archive",
  "thread.delete",
] as const)("settles the native MCP approval on %s", (action) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create"),
      threadId,
      projectId: ProjectId.make("project:mcp-approval"),
      title: "MCP approval",
      modelSelection: { instanceId: providerInstanceId, model: "test-model" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("send"),
      threadId,
      messageId: MessageId.make("message:mcp-approval"),
      text: "Open a PR",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const sequence = yield* orchestrator.getThreadEventSequence(threadId);
    const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
    const context = clientContext(action !== "accept");
    const injectServices = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
        Effect.provideService(McpClientInput.McpClientInput, {
          request,
          sessions,
          requestMcpApproval: orchestrator.requestMcpApproval,
        }),
        Effect.provideService(McpSchema.McpRequestContext, {
          ...context,
          requestState: approval.state,
          inputResponses: { [approval.key]: { action: "accept", content: {} } },
        }),
        Effect.provideService(McpSchema.McpServerClient, {
          clientId: context.clientId,
          protocolVersion: "2025-06-18",
          clientCapabilities: context.clientCapabilities,
          clientInfo: { name: "test", version: "1" },
          initializePayload: {
            protocolVersion: "2025-06-18",
            capabilities: context.clientCapabilities,
            clientInfo: { name: "test", version: "1" },
          },
          getClient: Effect.die("Native approvals must bypass MCP elicitation"),
        }),
      );
    expect(yield* injectServices(McpClientInput.answered(approval.key))).toBeUndefined();
    const ask = yield* (
      action === "disconnect"
        ? (yield* startMcpServer())
            .post("/mcp", {
              headers: {
                accept: "application/json, text/event-stream",
                authorization: "Bearer providerToken",
                "mcp-method": "tools/call",
                "mcp-name": "ask",
                "mcp-protocol-version": "2026-07-28",
              },
              body: HttpBody.jsonUnsafe({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: {
                  name: "ask",
                  arguments: {},
                  _meta: {
                    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                    "io.modelcontextprotocol/clientCapabilities": {},
                    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
                  },
                },
              }),
            })
            .pipe(
              Effect.flatMap((response) => response.text),
              Effect.flatMap((body) => Effect.die(new Error(body))),
            )
        : injectServices(McpClientInput.askApproval(approval))
    ).pipe(Effect.forkChild);
    const event = yield* orchestrator
      .streamStoredEventsFrom({ threadId, afterSequence: sequence, eventType: "turn-item.updated" })
      .pipe(
        Stream.map(({ event }) => event),
        Stream.filter(
          (event) =>
            event.type === "turn-item.updated" && event.payload.type === "approval_request",
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    if (event.type !== "turn-item.updated" || event.payload.type !== "approval_request") {
      throw new Error("Expected an approval card");
    }
    expect(event.payload).toMatchObject({
      prompt: approval.message,
      pushHooks: approval.pushHooks,
      options: [
        { decision: "cancel", label: "Cancel" },
        { decision: "decline", label: "Decline" },
        { decision: "accept", label: "Approve" },
      ],
      status: "waiting",
    });
    const { requestId } = event.payload;
    expect((yield* orchestrator.getThreadProjection(threadId)).runtimeRequests).toMatchObject([
      { id: requestId, status: "pending", responseCapability: { type: "mcp" } },
    ]);

    if (action === "interrupt" || action === "disconnect") {
      yield* Fiber.interrupt(ask);
      expect(Exit.isFailure(yield* Fiber.await(ask))).toBe(true);
      if (action === "disconnect") {
        yield* orchestrator
          .streamStoredEventsFrom({
            threadId,
            afterSequence: sequence,
            eventType: "runtime-request.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "runtime-request.updated" &&
                event.payload.id === requestId &&
                event.payload.status === "cancelled",
            ),
            Stream.runHead,
          );
      }
    } else {
      yield* orchestrator.dispatch(
        action === "accept" || action === "decline"
          ? {
              type: "runtime-request.respond",
              commandId: CommandId.make("answer"),
              threadId,
              requestId,
              decision: action,
            }
          : { type: action, commandId: CommandId.make(action), threadId },
      );
      expect(yield* Fiber.join(ask)).toBe(action === "accept" ? "accepted" : "declined");
    }
    const projection = yield* orchestrator.getThreadProjection(threadId);
    expect(projection.runtimeRequests.find((request) => request.id === requestId)?.status).toBe(
      action === "accept" || action === "decline" ? "resolved" : "cancelled",
    );
    if (action === "thread.delete") {
      expect(projection.thread.deletedAt).not.toBeNull();
    } else {
      expect(
        projection.turnItems.find(
          (item) => item.type === "approval_request" && item.requestId === requestId,
        )?.status,
      ).toBe(action === "accept" ? "completed" : "cancelled");
    }
    expect(yield* Ref.get(request)).toBeUndefined();
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(layerNative, NodeHttpServer.layerTest))),
);

it.effect.each(["provider", "external"] as const)(
  "preserves sessionless elicitation for a %s client",
  (caller) =>
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      if (caller === "provider") yield* sessions.showsApprovalRequests(providerInstanceId);
      const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
      const ask = (context: McpSchema.McpRequestContext["Service"]) =>
        McpClientInput.askApproval(approval).pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            caller === "external" ? { ...invocation, thread: undefined } : invocation,
          ),
          Effect.provideService(McpClientInput.McpClientInput, {
            request,
            sessions,
            requestMcpApproval: () => Effect.die("This client already handles elicitation"),
          }),
          Effect.provideService(McpSchema.McpRequestContext, context),
        );
      const context = clientContext(true);
      expect(yield* ask(context)).toBe("asked");
      const input = yield* Ref.get(request);
      expect(input?.inputRequests?.[approval.key]).toMatchObject({
        method: "elicitation/create",
        params: { message: approval.message, requestedSchema: { type: "object", properties: {} } },
      });
      const response = {
        ...context,
        requestState: input!.requestState!,
        inputResponses: { [approval.key]: { action: "accept", content: {} } },
      } as const;
      if (caller === "provider") {
        expect(yield* ask(response)).toBe("unconfirmed");
        yield* ask(context);
        const next = yield* Ref.get(request);
        yield* sessions.answerApprovalRequests(threadId, approval.message, true);
        expect(yield* ask({ ...response, requestState: next!.requestState! })).toBe("accepted");
      } else {
        expect(yield* ask(response)).toBe("accepted");
      }
    }).pipe(Effect.provide(McpProviderSessions.layer)),
);
