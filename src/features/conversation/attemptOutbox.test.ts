import { afterEach, expect, it, vi } from "vitest";
import { conversationAttemptStatus, enqueuePendingConversationAttempt, resetConversationAttemptOutboxForTests, retryPendingConversationAttempts } from "./attemptOutbox";

afterEach(() => {
  vi.restoreAllMocks();
  resetConversationAttemptOutboxForTests();
  vi.unstubAllGlobals();
});

it("persists an unsaved conversation attempt on retry and clears the storage warning", () => {
  const entries = new Map<string, string>();
  const storage = {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  vi.stubGlobal("localStorage", storage);
  const persist = vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });
  const attempt = { clientAttemptId: "after-quota", chunkId: 1, role: "hear", grade: "good", answeredAt: Date.now() } as const;
  const key = "hanja-trainer:pending-conversation-attempts:entry:1%3Aafter-quota";

  enqueuePendingConversationAttempt(1, attempt);
  expect(conversationAttemptStatus(1)).toMatchObject({ pendingCount: 1, storageFailed: true });
  expect(localStorage.getItem(key)).toBeNull();
  persist.mockRestore();

  retryPendingConversationAttempts(1);
  expect(localStorage.getItem(key)).toBe(JSON.stringify({ profileId: 1, input: attempt }));
  expect(conversationAttemptStatus(1)).toMatchObject({ pendingCount: 1, storageFailed: false });
});
