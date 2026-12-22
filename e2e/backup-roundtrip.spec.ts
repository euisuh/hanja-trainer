import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import type { DueReviewsResponse, StatsResponse } from "../shared/api";

const npx = process.platform === "win32" ? "npx.cmd" : "npx";

test.afterEach(() => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--file", "e2e/reset.sql"], { stdio: "pipe" });
});

test("downloads guest progress and restores it from Settings after sign-in", async ({ page }) => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--command",
    "DELETE FROM review_states WHERE profile_id = 1; UPDATE profile SET onboarded_at = 1 WHERE id = 1;"], { stdio: "pipe" });

  expect((await page.request.post("/api/demo/session")).ok()).toBe(true);
  // The session cookie is Secure and Playwright's request context withholds it over http://127.0.0.1, so replay it.
  const cookies = async () => (await page.context().cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");
  const get = async (url: string) => page.request.get(url, { headers: { cookie: await cookies() } });
  const profile = await (await get("/api/profile")).json();
  expect(profile.isGuest).toBe(true);
  const answers = ["一", "二", "三"].map((characterKey, cardIndex) => ({
    sessionId: "backup-roundtrip", cardIndex, characterKey, track: "kr",
    correct: true, skipped: false, elapsedMs: 500, mode: "review",
    answeredAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
  }));
  expect((await page.request.post("/api/reviews/batch", {
    data: answers, headers: { cookie: await cookies(), "x-hanja-profile-id": String(profile.id) },
  })).ok()).toBe(true);

  const due = async (): Promise<DueReviewsResponse> => {
    const response = await get("/api/reviews/due?tracks=kr");
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const answered = async () => {
    const response = await get("/api/stats");
    expect(response.ok()).toBe(true);
    const stats: StatsResponse = await response.json();
    return stats.answered;
  };
  const before = await due();
  expect(before.total).toBe(3);
  expect(await answered()).toBe(3);

  await page.goto("/settings");
  await expect(page.getByLabel("게스트 안내")).toContainText("30일");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "학습 기록 내보내기" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("hanja-progress.json");

  await page.getByRole("button", { name: "로그인으로 이동" }).click();
  const upload = page.getByLabel("학습 기록 가져오기");
  await expect(upload).toBeVisible();
  expect(await answered()).toBe(0);
  await upload.setInputFiles(await download.path());
  await expect(page.getByRole("status").filter({ hasText: "학습 기록을 가져왔습니다." })).toBeVisible();

  expect(await due()).toEqual(before);
  expect(await answered()).toBe(3);
});

test("opens an English Kanji entry page and can switch back to Korean", async ({ page }) => {
  expect((await page.request.post("/api/pin", { data: { pin: "1234" }, headers: { "x-hanja-profile-id": "1" } })).ok()).toBe(true);
  await page.context().clearCookies();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/kanji");
  await expect(page.getByRole("heading", { name: "Learn Japanese Kanji" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.getByRole("button", { name: "한국어" }).click();
  await expect(page.getByRole("heading", { name: "한 글자, 세 발음" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
});
