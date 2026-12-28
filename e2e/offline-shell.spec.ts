import { expect, test } from "@playwright/test";

test("reloads a deep link offline and shows the reconnect control", async ({ context, page }) => {
  await page.goto("/home");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  try {
    await page.reload();
    await expect(page.getByRole("alert")).toHaveText("연결 상태를 확인하지 못했습니다.");
    await expect(page.getByRole("button", { name: "다시 시도" })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});
