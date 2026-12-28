import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "@fontsource-variable/noto-sans-kr";
import "@fontsource-variable/noto-serif-jp";
import "@fontsource-variable/noto-serif-kr";
import "@fontsource-variable/noto-serif-sc";
import "./design/talk.css";
import { loadDeviceTokens } from "./platform/deviceToken";
import { loadSessionToken } from "./platform/sessionToken";
import { restoreOutboxStorage } from "./platform/storage";

async function main() {
  // Both are best-effort and bounded: a hung native bridge must never block first render.
  const bounded = (load: Promise<void>) => Promise.race([load, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  await Promise.all([restoreOutboxStorage(), bounded(loadSessionToken()), bounded(loadDeviceTokens())]);
  const { App } = await import("./App");
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
}

void main();

if (import.meta.env.PROD && !import.meta.env.VITE_API_ORIGIN && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => console.warn("Could not install the offline app shell."));
}
