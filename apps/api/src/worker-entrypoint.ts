import type { WorkerBindings } from "./api-context";
import upstreamWorker from "./index";
import {
  createWorkerOutboundWebhookSession,
  OUTBOUND_WEBHOOK_SUPPRESS_HEADER,
  type OutboundWebhookEnv,
} from "./outbound-webhook";

export * from "./index";

const appendCorsAllowHeader = (response: Response, headerName: string): Response => {
  const existing = response.headers.get("Access-Control-Allow-Headers");
  if (!existing) return response;

  const normalized = headerName.toLowerCase();
  const alreadyPresent = existing
    .split(",")
    .some((part) => part.trim().toLowerCase() === normalized);
  if (alreadyPresent) return response;

  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Headers", `${existing}, ${headerName}`);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

const worker = {
  ...upstreamWorker,
  async fetch(
    request: Request,
    env: WorkerBindings & OutboundWebhookEnv,
    ctx: ExecutionContext,
  ): Promise<Response> {
    if (request.method === "OPTIONS") {
      const preflight = await upstreamWorker.fetch(request, env, ctx);
      return appendCorsAllowHeader(preflight, OUTBOUND_WEBHOOK_SUPPRESS_HEADER);
    }

    const webhookSession = createWorkerOutboundWebhookSession(request, env);
    const response = await upstreamWorker.fetch(request, webhookSession.env, ctx);
    webhookSession.flush(ctx, response.status);
    return response;
  },
};

export default worker;
