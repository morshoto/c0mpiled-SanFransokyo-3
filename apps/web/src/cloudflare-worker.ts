interface WebAsset { type: string; data: string }
interface WebEnvironment {
  SIMULATION: Fetcher;
  GATEWAY_SECRET?: string;
  DEMO_LINK_TOKEN?: string;
}

const operations: Record<string, string> = {
  "/api/bootstrap": "GET",
  "/api/ws-ticket": "POST",
  "/api/control": "POST",
  "/api/artifacts": "GET",
  "/api/stream": "GET",
};
const searchCrawler = /\b(?:Googlebot|GoogleOther|bingbot|BingPreview|DuckDuckBot|Applebot|Baiduspider|YandexBot|Slurp|Sogou|PetalBot|SeznamBot|OAI-SearchBot|Claude-SearchBot|PerplexityBot)\b/i;
const privateHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "Referrer-Policy": "no-referrer",
};

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers: privateHeaders });
}

export function createWebWorker(assets: Record<string, WebAsset>) {
  return {
    async fetch(request: Request, env: WebEnvironment): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
        return new Response(request.method === "HEAD" ? null : "User-agent: *\nDisallow: /\n", {
          headers: { ...privateHeaders, "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      if (searchCrawler.test(request.headers.get("User-Agent") ?? "")) {
        return errorResponse("Search crawler access is disabled.", 403);
      }
      const token = env.DEMO_LINK_TOKEN;
      if (!token || !/^[a-f0-9]{32}$/.test(token)) return errorResponse("The demo link is being configured.", 503);
      const prefix = "/demo/" + token;
      if (url.pathname === prefix && (request.method === "GET" || request.method === "HEAD")) {
        return new Response(null, { status: 308, headers: { ...privateHeaders, Location: prefix + "/" } });
      }
      if (!url.pathname.startsWith(prefix + "/")) return errorResponse("Page not found.", 404);
      const path = url.pathname.slice(prefix.length);
      if (Object.hasOwn(operations, path)) {
        if (request.method !== operations[path]) return errorResponse("Method not allowed.", 405);
        if (!env.GATEWAY_SECRET) return errorResponse("The mission control service is being configured.", 503);
        if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return errorResponse("Invalid request origin.", 403);
        if (path === "/api/stream" && request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
          return errorResponse("WebSocket upgrade required.", 426);
        }
        const headers = new Headers({
          "Authorization": `Bearer ${env.GATEWAY_SECRET}`,
          "X-Orbit-Operator": "1",
        });
        for (const name of ["Content-Type", "Origin", "Upgrade", "Sec-WebSocket-Key", "Sec-WebSocket-Protocol", "Sec-WebSocket-Version"]) {
          const value = request.headers.get(name);
          if (value) headers.set(name, value);
        }
        if (path === "/api/ws-ticket") headers.set("X-Orbit-Stream-Path", prefix + "/api/stream");
        url.pathname = path;
        url.search = "";
        const forwarded = new Request(url, { method: request.method, headers, body: request.body, duplex: "half" } as RequestInit);
        const response = await env.SIMULATION.fetch(forwarded);
        if (response.status === 101) return response;
        const responseHeaders = new Headers(response.headers);
        for (const [name, value] of Object.entries(privateHeaders)) responseHeaders.set(name, value);
        return new Response(response.body, { status: response.status, headers: responseHeaders });
      }
      if (request.method !== "GET" && request.method !== "HEAD") return errorResponse("Method not allowed.", 405);
      const assetPath = path === "/" ? "/index.html" : path;
      const asset = Object.hasOwn(assets, assetPath) ? assets[assetPath] : undefined;
      if (!asset) return errorResponse("Page not found.", 404);
      const body = request.method === "HEAD" ? null : Uint8Array.from(atob(asset.data), (char) => char.charCodeAt(0));
      return new Response(body, {
        headers: {
          ...privateHeaders,
          "Content-Type": asset.type,
          "Cache-Control": assetPath === "/index.html" ? "no-store" : "private, max-age=31536000, immutable",
        },
      });
    },
  };
}
