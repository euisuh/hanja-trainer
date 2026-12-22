import { expect, test } from "@playwright/test";

test("the embed demo renders three dictionary entries without signing in", async ({ page }) => {
  await page.goto("/embed/");
  for (const key of ["學", "日", "國"]) {
    const card = page.locator(`hanja-card[key="${key}"]`);
    await expect(card.getByText("Korean", { exact: true })).toBeVisible();
    await expect(card.getByText("Japanese", { exact: true })).toBeVisible();
    await expect(card.getByText("Mandarin", { exact: true })).toBeVisible();
  }
  await expect(page.locator('hanja-card[key="學"] dd[lang="ja"]')).toContainText("学");
});
