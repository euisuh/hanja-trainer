/* oxlint-disable anti-slop/no-runtime-typeof -- Validate untrusted JSON-RPC envelopes and tool inputs at the stdio boundary. */
import { argv, env, stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { URL, pathToFileURL } from "node:url";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const tools = {
  lookup_reading: {
    description: "Find CJK character keys by exact Hangul sound, Japanese kana or Mandarin pinyin.",
    properties: { reading: { type: "string", minLength: 1, maxLength: 80 } },
    required: ["reading"],
    path: () => "/api/v1/search",
  },
  compounds: {
    description: "List dictionary compounds and their source links for a canonical character key.",
    properties: { key: { type: "string", minLength: 1, maxLength: 16, pattern: "^[^/]+$" } },
    required: ["key"],
    path: ({ key }) => `/api/v1/characters/${encodeURIComponent(key)}/compounds`,
  },
  level_list: {
    description: "List curriculum characters by track and level. Pass nextAfter as after for the next page.",
    properties: {
      track: { type: "string", enum: ["kr", "jp", "cn"] },
      level: { type: "string", minLength: 1, maxLength: 24 },
      after: { type: "string", maxLength: 16 },
    },
    required: ["track", "level"],
    path: () => "/api/v1/characters",
  },
};

const listedTools = Object.entries(tools).map(([name, { description, properties, required }]) => ({
  name, description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: true },
}));

function validArguments(args, tool) {
  return args && typeof args === "object" && !Array.isArray(args)
    && tool.required.every((key) => Object.hasOwn(args, key))
    && Object.entries(args).every(([key, value]) => {
      if (!Object.hasOwn(tool.properties, key) || typeof value !== "string") return false;
      const rule = tool.properties[key];
      return (!rule.enum || rule.enum.includes(value))
        && value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity)
        && (!rule.pattern || new RegExp(rule.pattern, "u").test(value));
    });
}

export function dictionaryServer(origin, fetcher = globalThis.fetch) {
  return async function handle(message) {
    const id = message?.id ?? null;
    const reply = (result) => ({ jsonrpc: "2.0", id, ...result });
    const error = (code, message) => reply({ error: { code, message } });
    const result = (value) => reply({ result: value });
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string"
      || (Object.hasOwn(message, "id") && typeof id !== "string" && !Number.isInteger(id))) {
      return error(-32600, "Invalid request");
    }
    if (!Object.hasOwn(message, "id")) return undefined;

    if (message.method === "initialize") {
      const requested = message.params?.protocolVersion;
      if (typeof requested !== "string") return error(-32602, "Missing protocol version");
      return result({
        protocolVersion: versions.includes(requested) ? requested : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: "hanja-trainer-dictionary", version: "0.2.0" },
      });
    }
    if (message.method === "ping") return result({});
    if (message.method === "tools/list") return result({ tools: listedTools });
    if (message.method !== "tools/call") return error(-32601, "Method not found");

    const { name, arguments: args } = message.params ?? {};
    if (typeof name !== "string" || !Object.hasOwn(tools, name) || !validArguments(args, tools[name])) {
      return error(-32602, "Invalid dictionary tool or arguments");
    }
    const content = (text) => [{ type: "text", text }];
    const url = new URL(tools[name].path(args), origin);
    if (name !== "compounds") {
      for (const [key, value] of Object.entries(args)) url.searchParams.set(key, value);
    }
    try {
      const response = await fetcher(url, { signal: globalThis.AbortSignal.timeout(10_000), redirect: "error" });
      if (!response.ok) return result({ isError: true, content: content(`Dictionary returned HTTP ${response.status}`) });
      const data = await response.json();
      return result({ content: content(JSON.stringify({ source: url.href, data })) });
    } catch {
      return result({ isError: true, content: content("Dictionary unavailable") });
    }
  };
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  const origin = new URL(env.HANJA_API_ORIGIN ?? "https://hanja.uiseoya.com");
  const handle = dictionaryServer(origin);
  const lines = createInterface({ input: stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      continue;
    }
    const response = await handle(message);
    if (response) stdout.write(JSON.stringify(response) + "\n");
  }
}
