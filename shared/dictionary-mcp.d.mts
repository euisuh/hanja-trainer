export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export function normalizeReading(reading: string): string;
export const httpVersions: string[];
export function dictionaryServer(
  origin: string | URL,
  fetcher?: (url: URL, init: RequestInit) => Promise<Response>,
  versions?: string[],
  datasetSource?: string,
): (message: JsonValue) => Promise<object | undefined>;
