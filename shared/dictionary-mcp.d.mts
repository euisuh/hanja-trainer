export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export const httpVersions: string[];
export function dictionaryServer(
  origin: string | URL,
  fetcher?: (url: URL, init: RequestInit) => Promise<Response>,
  versions?: string[],
): (message: JsonValue) => Promise<object | undefined>;
