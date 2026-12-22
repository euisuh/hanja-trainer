import { afterEach, expect, it, vi } from "vitest";
import { installSpeechPack, startRecognition } from "./recognition";

afterEach(() => vi.unstubAllGlobals());

it("checks for a local pack before starting and installs only on request", async () => {
  const start = vi.fn();
  const install = vi.fn(async () => true);
  const available = vi.fn<() => Promise<string>>().mockResolvedValueOnce("downloadable").mockResolvedValueOnce("available");
  class Recognizer {
    static available = available;
    static install = install;
    processLocally = false;
    start = start;
    abort = vi.fn();
  }
  vi.stubGlobal("window", { SpeechRecognition: Recognizer });
  const done = vi.fn();
  expect(startRecognition("ja-JP", done)).not.toBeNull();
  await vi.waitFor(() => expect(done).toHaveBeenCalledWith({ status: "language-not-supported", downloadable: true }));
  expect(start).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(await installSpeechPack("ja-JP")).toBe(true);
  expect(install).toHaveBeenCalledWith({ langs: ["ja-JP"], processLocally: true });
  startRecognition("ja-JP", done);
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(available).toHaveBeenCalledWith({ langs: ["ja-JP"], processLocally: true });
});

it("never starts delayed recognition after the recording has stopped", async () => {
  const start = vi.fn();
  class Recognizer {
    static available = async () => "available";
    processLocally = false;
    start = start;
  }
  vi.stubGlobal("window", { SpeechRecognition: Recognizer });
  const done = vi.fn();
  startRecognition("ja-JP", done)?.stop();
  await Promise.resolve();
  expect(start).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledExactlyOnceWith({ status: "error" });
});
