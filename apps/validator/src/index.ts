import { z } from "zod";
import { planSchema } from "../../../packages/contracts/src/index.ts";
import { testPlan, TestInputError } from "../../../packages/factory/src/index.ts";
import { worldSchema } from "./world-schema.ts";

const MAX_BODY_BYTES = 256 * 1024;
const inputSchema = z.strictObject({
  plan: planSchema,
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  world: worldSchema,
});

function error(status: number, message: string, extraHeaders: Record<string, string> = {}): Response {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store", ...extraHeaders } });
}

async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let result = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      result += decoder.decode(chunk.value, { stream: true });
    }
    return result + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== "/test") return error(404, "Unknown validator endpoint");
    if (request.method !== "POST") return error(405, "POST is required", { Allow: "POST" });
    const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/json") return error(415, "application/json is required");
    if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return error(413, "Validation request is too large");

    let payload: unknown;
    try {
      const body = await readBody(request);
      if (body === null) return error(413, "Validation request is too large");
      payload = JSON.parse(body);
    } catch {
      return error(400, "Invalid JSON body");
    }
    const input = inputSchema.safeParse(payload);
    if (!input.success) return error(400, "Expected a bounded simulation state, runbook and SHA-256 plan hash");
    try {
      const report = await testPlan(input.data);
      return Response.json(report, { headers: { "Cache-Control": "no-store" } });
    } catch (failure) {
      if (failure instanceof TestInputError) return error(422, failure.message);
      return error(500, "Dry run could not complete");
    }
  },
};
