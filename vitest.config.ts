import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

export default defineConfig((env) => mergeConfig(viteConfig(env), {
  test: {
    // scripts/** runs under node:test, and e2e/** under Playwright.
    include: ["src/**/*.test.{ts,tsx}", "shared/**/*.test.{ts,tsx}", "worker/**/*.test.{ts,tsx}"],
    environment: "node",
  },
}));
