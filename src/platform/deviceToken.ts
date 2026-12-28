import { Capacitor } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import { createWriteQueue } from "./writeQueue";

// Native shells cannot hold the HttpOnly hanja_device cookie, so they keep the signed device
// token(s) from unlock/recover responses and send them as x-hanja-device. That is what makes
// the app a trusted device for its profiles, so anonymous PIN guesses never disable its unlock.
// One token per profile; unlike the session token they survive sign-out and last about 400 days.
// ponytail: Preferences is app-sandboxed but unencrypted; move to Keychain/Keystore if tokens need hardening.
const KEY = "hanja-trainer:device-tokens";
let tokens = Object.fromEntries<string>([]);
const writes = createWriteQueue();

export function deviceHeader(): string | null {
  const values = Object.values(tokens);
  return values.length > 0 ? values.join(",") : null;
}

export function rememberDeviceToken(token: string, now = Date.now()) {
  const [profileId, expiry] = token.split(".");
  if (!/^\d+$/u.test(profileId ?? "") || Number(expiry) <= now) return;
  tokens = { ...tokens, [profileId]: token };
  if (!Capacitor.isNativePlatform()) return;
  const value = JSON.stringify(tokens);
  writes.enqueue(() => Preferences.set({ key: KEY, value }), "Could not save the device token to native storage.");
}

// Call before rendering the app. Tokens added since launch win over the saved ones; expired ones are dropped.
export async function loadDeviceTokens(now = Date.now()): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { value } = await Preferences.get({ key: KEY });
    const saved: unknown = value ? JSON.parse(value) : {};
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate the stored JSON object before enumerating its entries.
    if (typeof saved !== "object" || saved === null) return;
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Validate each persisted value before reading its expiry.
    const live = Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === "string" && Number(entry[1].split(".")[1]) > now);
    tokens = { ...Object.fromEntries(live), ...tokens };
  } catch { console.warn("Could not read the saved device tokens."); }
}
