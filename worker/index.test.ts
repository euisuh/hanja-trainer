import { describe, expect, it, vi } from "vitest";
import worker from "./index";

describe.each(["/api/v1/openapi.yaml", "/embed/hanja-card.js", "/datasets/cjk-v1.json"])("%s", (path) => {
  it.each([
    [200, "text/plain", 200, "asset"],
    [404, "text/plain", 404, "asset"],
    [200, "text/html; charset=utf-8", 404, ""],
  ])("serves asset status %s with CORS", async (status, contentType, expected, body) => {
    // SAFETY: Static asset dispatch only reads the request URL.
    const request = new Request(`https://test${path}`) as Parameters<typeof worker.fetch>[0];
    const fetch = vi.fn(() => Promise.resolve(new Response("asset", {
      status,
      headers: { "content-type": contentType },
    })));
    const env: Env = {
      ASSETS: { fetch, connect: () => { throw new Error("Unexpected socket access"); } },
      DICTIONARY_LIMIT: { limit: async () => ({ success: true }) },
      get DB(): D1Database { throw new Error("Unexpected database access"); },
      get AUDIO(): R2Bucket { throw new Error("Unexpected audio access"); },
    };
    const response = await worker.fetch(request, env);
    expect(fetch).toHaveBeenCalledWith(request);
    expect(response.status).toBe(expected);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.text()).toBe(body);
  });
});
