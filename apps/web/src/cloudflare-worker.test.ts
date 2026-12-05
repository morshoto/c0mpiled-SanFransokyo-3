import { describe, expect, it } from "vitest";
import { createWebWorker } from "./cloudflare-worker.ts";

const origin = "https://orbit-foundry.example.test";
const demoToken = "9a".repeat(16);
const review = origin + "/demo/" + demoToken;
const worker = createWebWorker({
  "/index.html": { type: "text/html", data: btoa("<h1>ORBIT FOUNDRY</h1>") },
});

function setup() {
  let captured: Request | undefined;
  return {
    env: {
      DEMO_LINK_TOKEN: demoToken,
      GATEWAY_SECRET: "test-service-secret",
      SIMULATION: {
        fetch(request: Request) {
          captured = request;
          return Promise.resolve(Response.json({ ok: true }));
        },
      } as unknown as Fetcher,
    },
    captured: () => captured,
  };
}

describe("Cloudflare web entrypoint", () => {
  it("serves the intended review link without sign-in and keeps other paths unavailable", async () => {
    const { env } = setup();
    expect((await worker.fetch(new Request(origin), env)).status).toBe(404);
    expect((await worker.fetch(new Request(origin + "/api/bootstrap"), env)).status).toBe(404);
    expect((await worker.fetch(new Request(review + "-other/"), env)).status).toBe(404);
    expect((await worker.fetch(new Request(review), env)).status).toBe(308);
    const page = await worker.fetch(new Request(review + "/"), env);
    expect(await page.text()).toContain("ORBIT FOUNDRY");
    expect(page.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(page.headers.get("Referrer-Policy")).toBe("no-referrer");
    const robots = await worker.fetch(new Request(origin + "/robots.txt"), env);
    expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");
  });

  it.each(["Googlebot", "OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"])("rejects %s before serving the app or forwarding API requests", async (bot) => {
    const { env, captured } = setup();
    const headers = { "User-Agent": `Mozilla/5.0 (compatible; ${bot}/1.0)` };
    expect((await worker.fetch(new Request(review + "/", { headers }), env)).status).toBe(403);
    expect((await worker.fetch(new Request(review + "/api/bootstrap", { headers }), env)).status).toBe(403);
    expect(captured()).toBeUndefined();
  });

  it("relays same-origin controls using the private binding and strips browser credentials", async () => {
    const { env, captured } = setup();
    const body = JSON.stringify({ action: "start", mode: "RULES" });
    const request = new Request(review + "/api/control", {
      method: "POST",
      headers: { Origin: origin, Cookie: "CF_Authorization=example", Authorization: "caller-supplied", "Content-Type": "application/json" },
      body,
    });
    expect((await worker.fetch(request, env)).status).toBe(200);
    expect(captured()?.headers.get("Authorization")).toBe("Bearer test-service-secret");
    expect(captured()?.headers.get("X-Orbit-Operator")).toBe("1");
    expect(captured()?.headers.has("Cookie")).toBe(false);
    expect(await captured()?.text()).toBe(body);
    expect(new URL(captured()!.url).pathname).toBe("/api/control");
  });

  it("rejects cross-origin controls and forwards the review path for single-use stream tickets", async () => {
    const { env, captured } = setup();
    const rejected = await worker.fetch(new Request(review + "/api/control", {
      method: "POST", headers: { Origin: "https://other.example.test" }, body: "{}",
    }), env);
    expect(rejected.status).toBe(403);
    expect(captured()).toBeUndefined();
    expect((await worker.fetch(new Request(review + "/api/stream"), env)).status).toBe(426);
    const ticket = await worker.fetch(new Request(review + "/api/ws-ticket", {
      method: "POST", headers: { Origin: origin },
    }), env);
    expect(ticket.status).toBe(200);
    expect(captured()?.headers.get("X-Orbit-Stream-Path")).toBe("/demo/" + demoToken + "/api/stream");
    const upgraded = await worker.fetch(new Request(review + "/api/stream", {
      headers: { Upgrade: "websocket", Origin: origin, "Sec-WebSocket-Protocol": "orbit.v1, test-ticket" },
    }), env);
    expect(upgraded.status).toBe(200);
    expect(captured()?.headers.get("Sec-WebSocket-Protocol")).toBe("orbit.v1, test-ticket");
    expect(new URL(captured()!.url).origin).toBe(origin);
  });
});
