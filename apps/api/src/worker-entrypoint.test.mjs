import { describe, expect, test } from "bun:test";
import { auditStatement } from "./audit";
import * as entrypointModule from "./worker-entrypoint";
import worker, { fetchEdgeEverApp } from "./worker-entrypoint";
import {
  createWorkerOutboundWebhookSession,
  OUTBOUND_WEBHOOK_SUPPRESS_HEADER,
} from "./outbound-webhook";

describe("worker-entrypoint", () => {
  test("re-exports upstream named exports and preserves CORS preflight suppression header", async () => {
    expect(typeof fetchEdgeEverApp).toBe("function");
    expect(typeof entrypointModule.callMcpTool).toBe("function");

    const preflight = await worker.fetch(
      new Request("https://edgeever.example.net/api/v1/memos", {
        method: "OPTIONS",
        headers: {
          Origin: "https://edgeever.example.net",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": `Content-Type, ${OUTBOUND_WEBHOOK_SUPPRESS_HEADER}`,
        },
      }),
      {
        DB: {
          prepare: () => {
            throw new Error("unused");
          },
          batch: async () => [],
        },
        RESOURCES: {
          get: async () => null,
          put: async () => undefined,
          createMultipartUpload: async () => {
            throw new Error("unused");
          },
          resumeMultipartUpload: () => {
            throw new Error("unused");
          },
          delete: async () => undefined,
        },
        ASSETS: {
          fetch: async () => new Response("asset"),
        },
      },
      {
        waitUntil: () => undefined,
        passThroughOnException: () => undefined,
      },
    );

    const allowHeaders = preflight.headers.get("Access-Control-Allow-Headers") ?? "";
    expect(allowHeaders.toLowerCase()).toContain(OUTBOUND_WEBHOOK_SUPPRESS_HEADER);
  });

  test("wraps Worker DB binding directly to deliver outbound webhooks on committed audit writes", async () => {
    const deliveries = [];
    const waitUntilPromises = [];
    const executed = [];

    class FakeD1Statement {
      constructor(sql, bindings = []) {
        this.sql = sql;
        this.bindings = bindings;
      }

      bind(...values) {
        return new FakeD1Statement(this.sql, values);
      }

      async first() {
        return null;
      }

      async all() {
        return { results: [], success: true, meta: { changes: 0 } };
      }

      async run() {
        executed.push(this);
        return { results: [], success: true, meta: { changes: 1 } };
      }
    }

    const session = createWorkerOutboundWebhookSession(
      new Request("https://edgeever.example.net/api/v1/memos", { method: "POST" }),
      {
        DB: {
          prepare: (sql) => new FakeD1Statement(sql),
          batch: async (stmts) => {
            for (const stmt of stmts) {
              if (!(stmt instanceof FakeD1Statement)) {
                throw new TypeError("Expected unwrapped D1 statement");
              }
            }
            executed.push(...stmts);
            return stmts.map(() => ({ results: [], success: true, meta: { changes: 1 } }));
          },
        },
        EDGE_EVER_WEBHOOK_URL: "https://sync.example.net/webhook/edgeever",
        EDGE_EVER_WEBHOOK_SECRET: "worker-secret",
        webhookFetch: async (url, init) => {
          deliveries.push({ url: String(url), init });
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      },
    );

    await session.env.DB.batch([
      auditStatement(
        session.env.DB,
        "user",
        "usr_1",
        "memo.update",
        "memo",
        "memo_abc",
        { revision: 2 },
      ),
    ]);

    session.flush(
      {
        waitUntil(promise) {
          waitUntilPromises.push(promise);
        },
      },
      200,
    );

    await Promise.all(waitUntilPromises);
    expect(executed).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].url).toBe("https://sync.example.net/webhook/edgeever");
  });
});
