import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

async function browserRequest(page: Page, path: string, method: string, body?: { profileId: number; code: string; pin: string } | { name: string; pin: string }, profileId = 1) {
  return page.evaluate(async ({ requestPath, requestMethod, requestBody, requestProfile }) => {
    const headers = new Headers({ "x-hanja-profile-id": String(requestProfile) });
    const options: RequestInit = { method: requestMethod, headers };
    if (requestBody !== undefined) {
      headers.set("content-type", "application/json");
      options.body = JSON.stringify(requestBody);
    }
    const response = await fetch(requestPath, options);
    const body: unknown = await response.json();
    return { status: response.status, body };
  }, { requestPath: path, requestMethod: method, requestBody: body, requestProfile: profileId });
}

const npx = process.platform === "win32" ? "npx.cmd" : "npx";

// These tests set a PIN; clear it so later specs see an unlocked, single-profile database.
test.afterEach(() => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--file", "e2e/reset.sql"], { cwd: process.cwd(), stdio: "pipe" });
});

test("device PIN gates direct API calls and unlocks by keyboard and mouse", async ({ page }) => {
  await page.route("**/api/pin/state", async (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "temporary" } }) }));
  await page.goto("/settings");
  await expect(page.getByRole("alert")).toHaveText("연결 상태를 확인하지 못했습니다.");
  await expect(page.getByRole("heading", { name: "설정" })).toHaveCount(0);
  await page.unroute("**/api/pin/state");
  await page.getByRole("button", { name: "다시 시도" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "설정" })).toBeVisible();
  await page.getByRole("button", { name: "PIN 설정" }).click();
  await page.keyboard.type("1234");
  await expect(page.getByText("새 PIN 확인")).toBeVisible();
  await page.keyboard.type("1234");
  await expect(page.locator(".pin-recovery code")).toHaveText(/^[A-HJ-NP-Z2-9]{10}$/u);
  await page.getByRole("button", { name: "확인했습니다" }).click();
  await expect(page.getByRole("heading", { name: "기기 잠금" })).toBeVisible();

  for (const direct of [
    await page.request.get("/api/stats"),
    await page.request.post("/api/session/start", { data: { mode: "lesson", tracks: ["kr"] }, headers: { "x-hanja-profile-id": "1" } }),
  ]) {
    expect(direct.status()).toBe(401);
    expect(await direct.json()).toMatchObject({ error: { code: "profile_required" } });
  }

  await page.reload();
  const pad = page.getByRole("group", { name: /PIN 키패드/u });
  await expect(pad).toBeFocused();
  await page.keyboard.type("12");
  await page.keyboard.press("Backspace");
  await expect(pad).toHaveAttribute("aria-label", /1자리 입력됨/u);
  await page.keyboard.press("Escape");
  await expect(pad).toHaveAttribute("aria-label", /0자리 입력됨/u);
  await page.keyboard.press("Enter");
  await page.keyboard.type("0000");
  await expect(page.locator(".pin-message")).toHaveText("PIN이 올바르지 않습니다.");
  await page.keyboard.type("1234");
  await expect(page.getByRole("heading", { name: "설정" })).toBeVisible();

  await page.getByRole("button", { name: "PIN 변경" }).click();
  await page.keyboard.type("1234");
  await page.keyboard.type("5678");
  await page.keyboard.type("5678");
  await expect(page.getByRole("heading", { name: "기기 잠금" })).toBeVisible();

  await page.goto("/stats");
  for (const digit of ["5", "6", "7", "8"]) await page.getByRole("button", { name: digit, exact: true }).click();
  await expect(page.getByRole("heading", { name: "통계" })).toBeVisible();

  await page.goto("/settings");
  await page.getByRole("button", { name: "PIN 해제" }).click();
  await page.keyboard.type("5678");
  await expect(page.getByRole("button", { name: "PIN 설정" })).toBeVisible();
});

test("admin recovery is one-time and unavailable to non-admin profiles", async ({ page }) => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--command", "UPDATE profile SET onboarded_at = 1 WHERE id = 1"], { cwd: process.cwd(), stdio: "pipe" });
  await page.goto("/settings");
  await page.getByRole("button", { name: "PIN 설정" }).click();
  await page.keyboard.type("1234");
  await page.keyboard.type("1234");
  const recoveryCode = await page.locator(".pin-recovery code").innerText();
  expect(recoveryCode).toMatch(/^[A-HJ-NP-Z2-9]{10}$/u);
  await page.getByRole("button", { name: "확인했습니다" }).click();
  await expect(page.getByRole("group", { name: /PIN 키패드/u })).toBeFocused();
  await page.keyboard.type("1234");
  await expect(page.getByRole("heading", { name: "설정" })).toBeVisible();

  const created = await browserRequest(page, "/api/profiles", "POST", { name: "아이", pin: "4321" });
  expect(created.status).toBe(201);
  // SAFETY: Asserted successful profile creation, whose response carries the ID.
  const childId = (created.body as { id: number }).id;

  await test.step("Settings does not treat a failed PIN lookup as PIN disabled", async () => {
    await page.route("**/api/pin/state", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "temporary" } }) }));
    await page.reload();
    const pinSettings = page.locator(".pin-setting");
    await expect(pinSettings.getByRole("alert")).toHaveText("잠금 상태를 확인하지 못했습니다.");
    await expect(pinSettings.getByRole("button", { name: /^PIN (설정|변경|해제)$/u })).toHaveCount(0);
    await page.unroute("**/api/pin/state");
    await pinSettings.getByRole("button", { name: "다시 시도" }).click();
    await expect(pinSettings.getByRole("button", { name: "PIN 변경" })).toBeVisible();
    await expect(pinSettings.getByRole("alert")).toHaveCount(0);
  });

  await page.getByRole("button", { name: "프로필 전환" }).click();
  await expect(page.getByRole("heading", { name: "누가 학습하나요?" })).toBeVisible();

  await page.getByRole("button", { name: "아이, PIN 필요" }).click();
  await expect(page.getByRole("heading", { name: "아이" })).toBeVisible();
  await expect(page.getByRole("button", { name: "PIN을 잊으셨나요?" })).toHaveCount(0);
  await page.getByRole("button", { name: "프로필 선택" }).click();
  await page.getByRole("button", { name: "나, PIN 필요" }).click();
  await page.getByRole("button", { name: "PIN을 잊으셨나요?" }).click();
  await page.getByRole("textbox", { name: "복구 코드를 입력하세요." }).fill(recoveryCode);
  await page.getByLabel("새 4자리 PIN").fill("4321");
  await page.getByRole("button", { name: "PIN 재설정" }).click();
  // Recovery issues the next one-time code immediately.
  await expect(page.locator(".pin-recovery code")).toHaveText(/^[A-HJ-NP-Z2-9]{10}$/u);
  await page.locator(".pin-recovery").getByRole("button").click();
  await expect.poll(async () => (await browserRequest(page, "/api/profile", "GET")).status).toBe(200);
  await expect(page.locator(".unlock-screen, .profile-picker")).toHaveCount(0);
  await page.getByRole("button", { name: "프로필 전환" }).click();
  await expect(page.getByRole("heading", { name: "누가 학습하나요?" })).toBeVisible();
  await page.getByRole("button", { name: "나, PIN 필요" }).click();
  for (const digit of "4321") await page.getByRole("button", { name: digit, exact: true }).click();
  await expect.poll(async () => (await browserRequest(page, "/api/profile", "GET")).status).toBe(200);
  await expect(page.locator(".unlock-screen, .profile-picker")).toHaveCount(0);
  expect((await browserRequest(page, `/api/profiles/${childId}`, "DELETE")).status).toBe(200);

  const reused = await browserRequest(page, "/api/pin/recover", "POST", { profileId: 1, code: recoveryCode, pin: "5678" });
  expect(reused.status).toBe(401);
  expect(reused.body).toMatchObject({ error: { code: "invalid_pin" } });
});

test("a locked PIN does not block admin recovery", async ({ page }) => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--command", "UPDATE profile SET onboarded_at = 1 WHERE id = 1"], { cwd: process.cwd(), stdio: "pipe" });
  await page.goto("/settings");
  await page.getByRole("button", { name: "PIN 설정" }).click();
  await page.keyboard.type("1234");
  await page.keyboard.type("1234");
  const recoveryCode = await page.locator(".pin-recovery code").innerText();
  await page.getByRole("button", { name: "확인했습니다" }).click();
  const pad = page.getByRole("group", { name: /PIN 키패드/u });
  await expect(pad).toBeFocused();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.keyboard.type("0000");
    await expect(page.locator(".pin-message")).not.toHaveText("");
    if (attempt < 4) await expect(pad).toBeFocused();
  }
  await expect(page.locator(".pin-message")).toContainText("초 후 다시 시도할 수 있습니다.");
  const forgot = page.getByRole("button", { name: "PIN을 잊으셨나요?" });
  await expect(forgot).toBeEnabled();
  await forgot.click();
  await page.getByRole("textbox", { name: "복구 코드를 입력하세요." }).fill(recoveryCode);
  await page.getByLabel("새 4자리 PIN").fill("4321");
  await page.getByRole("button", { name: "PIN 재설정" }).click();
  await expect(page.locator(".pin-recovery code")).toHaveText(/^[A-HJ-NP-Z2-9]{10}$/u);
});

test("a child whose PIN was disabled asks the admin, who resets it in settings", async ({ page }) => {
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--command", "UPDATE profile SET onboarded_at = 1 WHERE id = 1"], { cwd: process.cwd(), stdio: "pipe" });
  await page.goto("/settings");
  await page.getByRole("button", { name: "PIN 설정" }).click();
  await page.keyboard.type("1234");
  await page.keyboard.type("1234");
  await expect(page.locator(".pin-recovery code")).toHaveText(/^[A-HJ-NP-Z2-9]{10}$/u);
  await page.getByRole("button", { name: "확인했습니다" }).click();
  await expect(page.getByRole("group", { name: /PIN 키패드/u })).toBeFocused();
  await page.keyboard.type("1234");
  await expect(page.getByRole("heading", { name: "설정" })).toBeVisible();

  const created = await browserRequest(page, "/api/profiles", "POST", { name: "아이", pin: "4321" });
  expect(created.status).toBe(201);
  // SAFETY: Asserted successful profile creation, whose response carries the ID.
  const childId = (created.body as { id: number }).id;
  execFileSync(npx, ["wrangler", "d1", "execute", "hanja", "--local", "--command", `UPDATE profile SET untrusted_pin_failures = 11 WHERE id = ${childId}`], { cwd: process.cwd(), stdio: "pipe" });

  const digits = async (pin: string) => { for (const digit of pin) await page.getByRole("button", { name: digit, exact: true }).click(); };
  await page.getByRole("button", { name: "프로필 전환" }).click();
  await page.getByRole("button", { name: "아이, PIN 필요" }).click();
  await digits("4321");
  // No recovery form: only the admin has a recovery code.
  await expect(page.getByText("관리자에게 PIN 재설정을 요청하세요.").first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "복구 코드를 입력하세요." })).toHaveCount(0);

  await page.getByRole("button", { name: "프로필 선택" }).click();
  await page.getByRole("button", { name: "나, PIN 필요" }).click();
  await digits("1234");
  await expect(page).toHaveURL(/\/home$/u);
  await page.goto("/settings");
  await page.getByRole("button", { name: "아이 PIN 재설정" }).click();
  await digits("5678");
  await digits("5678");
  await expect(page.locator(".profile-setting__message")).toHaveText("아이의 PIN을 재설정했습니다.");

  await page.getByRole("button", { name: "프로필 전환" }).click();
  await page.getByRole("button", { name: "아이, PIN 필요" }).click();
  await digits("5678");
  await expect(page.locator(".unlock-screen, .profile-picker")).toHaveCount(0);
  // page.request does not carry the browser's session cookie; fetch inside the page.
  await expect.poll(async () => (await browserRequest(page, "/api/profile", "GET", undefined, childId)).status).toBe(200);
  expect((await browserRequest(page, "/api/profile", "GET", undefined, childId)).body).toMatchObject({ id: childId });
});
