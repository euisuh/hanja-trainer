import { routeApiRequest } from "./api/router";
import { serveAudio } from "./audio";

export default {
  async fetch(request, env, ctx?: ExecutionContext): Promise<Response> {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/audio/")) return serveAudio(request, env.AUDIO);
    if (pathname.startsWith("/api/v1/")) {
      const key = request.headers.get("cf-connecting-ip") ?? "unknown";
      if (!(await env.DICTIONARY_LIMIT.limit({ key })).success) {
        return Response.json({ error: "rate_limited" }, { status: 429, headers: {
          "access-control-allow-origin": "*", "cache-control": "no-store", "retry-after": "60",
        } });
      }
    }
    if (pathname === "/api/v1/openapi.yaml" || pathname === "/embed/hanja-card.js") {
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      headers.set("access-control-allow-origin", "*");
      if (asset.ok && headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "text/html") {
        return new Response(null, { status: 404, headers: { "access-control-allow-origin": "*" } });
      }
      return new Response(asset.body, { status: asset.status, headers });
    }
    if (pathname.startsWith("/api/")) {
      return routeApiRequest(request, env, Date.now(), ctx);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
