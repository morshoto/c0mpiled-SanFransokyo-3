interface SiteAsset { type: string; data: string }
interface SiteEnvironment {
  BACKEND_ORIGIN?: string;
  GATEWAY_SECRET?: string;
  SITES_OPERATOR_USER_ID?: string;
  SITES_OPERATOR_EMAIL?: string;
}

const routes: Record<string, string> = {
  "/api/bootstrap": "GET",
  "/api/ws-ticket": "POST",
  "/api/control": "POST",
  "/api/artifacts": "GET",
};
const privateHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status, headers: privateHeaders });
}

export function createSiteGateway(assets: Record<string, SiteAsset>) {
  return {
    async fetch(request: Request, env: SiteEnvironment): Promise<Response> {
      const url = new URL(request.url);
      if (Object.hasOwn(routes, url.pathname)) {
        if (request.method !== routes[url.pathname]) return errorResponse("Method not allowed.", 405);
        const identity = request.headers.get("oai-authenticated-user-id");
        if (!identity) return errorResponse("Sign in through Sites to access this city.", 401);
        if (!env.BACKEND_ORIGIN || !env.GATEWAY_SECRET) return errorResponse("The simulation endpoint is being configured.", 503);
        const email = request.headers.get("oai-authenticated-user-email")?.toLowerCase();
        const operator = env.SITES_OPERATOR_USER_ID
          ? identity === env.SITES_OPERATOR_USER_ID
          : !!email && email === env.SITES_OPERATOR_EMAIL?.toLowerCase();
        if (url.pathname === "/api/control" && !operator) return errorResponse("Operator access is required.", 403);
        if (request.method === "POST" && request.headers.get("Origin") !== url.origin) return errorResponse("Invalid request origin.", 403);
        const bridge = new URL(url.pathname, env.BACKEND_ORIGIN);
        if (bridge.protocol !== "https:") return errorResponse("The simulation endpoint requires HTTPS.", 503);
        const length = Number(request.headers.get("Content-Length") ?? 0);
        if (length > 4096) return errorResponse("The command exceeds the request limit.", 413);
        try {
          const upstream = await fetch(bridge, {
            method: request.method,
            body: request.body,
            headers: {
              "Authorization": `Bearer ${env.GATEWAY_SECRET}`,
              "Content-Type": "application/json",
              "X-Orbit-Operator": operator ? "1" : "0",
            },
            redirect: "error",
          });
          return new Response(upstream.body, {
            status: upstream.status,
            headers: { ...privateHeaders, "Content-Type": upstream.headers.get("Content-Type") ?? "application/json" },
          });
        } catch {
          return errorResponse("The simulation endpoint is unavailable.", 502);
        }
      }
      if (url.pathname === "/api/whoami" && request.method === "GET") {
        const identity = request.headers.get("oai-authenticated-user-id");
        return identity ? Response.json({ id: identity }, { headers: privateHeaders }) : errorResponse("Sign in to Sites.", 401);
      }
      if (request.method !== "GET" && request.method !== "HEAD") return errorResponse("Method not allowed.", 405);
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if (!asset) return errorResponse("Page not found.", 404);
      const body = request.method === "HEAD" ? null : Uint8Array.from(atob(asset.data), (char) => char.charCodeAt(0));
      return new Response(body, {
        headers: {
          "Content-Type": asset.type,
          "Cache-Control": path === "/index.html" ? "no-store" : "private, max-age=31536000, immutable",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      });
    },
  };
}
