/* oxlint-disable anti-slop/no-runtime-typeof -- Validate untrusted JSON-RPC envelopes and tool inputs at the stdio boundary. */
const toneGroups = { a: "āáǎà", e: "ēéěè", i: "īíǐì", o: "ōóǒò", u: "ūúǔù", v: "üǖǘǚǜ" };
export function normalizeReading(reading) {
  const kana = reading.normalize("NFKC").trim().replace(/[ァ-ヶ]/gu, (kana) => String.fromCharCode(kana.charCodeAt(0) - 0x60)).replaceAll("-", "");
  const pinyin = kana.toLowerCase().replace(/u:/gu, "ü");
  if (!/^[a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+[0-5]?$/u.test(pinyin)) return kana;
  return Object.entries(toneGroups).reduce(
    (folded, [plain, marked]) => folded.replace(new RegExp(`[${marked}]`, "gu"), plain),
    pinyin.replace(/[0-5]$/u, ""),
  );
}

export const httpVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const tools = {
  lookup_reading: {
    description: "Find CJK character keys by exact Hangul sound, Japanese kana or Mandarin pinyin. Pass nextAfter as after for the next page.",
    properties: { reading: { type: "string", minLength: 1, maxLength: 80 }, after: { type: "string", maxLength: 16 } },
    required: ["reading"],
    path: () => "/api/v1/search",
  },
  compounds: {
    description: "List dictionary compounds and their source links for a character key or any track glyph (e.g. 学 resolves to 學).",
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
      if (!Object.hasOwn(tool.properties, key) || typeof value !== "string" || !value.isWellFormed()) return false;
      const rule = tool.properties[key];
      return (!rule.enum || rule.enum.includes(value))
        && value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity)
        && (!rule.pattern || new RegExp(rule.pattern, "u").test(value));
    });
}

export function dictionaryServer(origin, fetcher = globalThis.fetch, versions = [...httpVersions, "2024-11-05"], datasetSource = null) {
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
    if (message.method === "tools/list") return result({ tools: datasetSource ? listedTools.map((tool) => ({ ...tool, annotations: { ...tool.annotations, openWorldHint: false } })) : listedTools });
    if (message.method !== "tools/call") return error(-32601, "Method not found");

    const { name, arguments: args } = message.params ?? {};
    if (typeof name !== "string" || !Object.hasOwn(tools, name) || !validArguments(args, tools[name])) {
      return error(-32602, "Invalid dictionary tool or arguments");
    }
    const content = (text) => [{ type: "text", text }];
    const url = new globalThis.URL(tools[name].path(args), origin);
    if (name !== "compounds") {
      for (const [key, value] of Object.entries(args)) url.searchParams.set(key, value);
    }
    try {
      const response = await fetcher(url, { signal: globalThis.AbortSignal.timeout(10_000), redirect: "error" });
      if (!response.ok) return result({ isError: true, content: content(`Dictionary returned HTTP ${response.status}`) });
      const data = await response.json();
      return result({ content: content(JSON.stringify({ source: datasetSource ?? url.href, data })) });
    } catch {
      return result({ isError: true, content: content("Dictionary unavailable") });
    }
  };
}
