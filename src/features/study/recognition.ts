export type RecognitionResult = { status: "ok"; transcript: string } | { status: "denied" | "error" } | { status: "language-not-supported"; downloadable: boolean };

type RecognitionAlternative = { transcript: string };
type RecognitionEvent = { results: ArrayLike<ArrayLike<RecognitionAlternative>> };
type Recognizer = {
  processLocally?: boolean;
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};
type LocalOptions = { langs: string[]; processLocally: true };
type RecognizerConstructor = {
  new (): Recognizer;
  available?: (options: LocalOptions) => Promise<"available" | "downloadable" | "downloading" | "unavailable">;
  install?: (options: LocalOptions) => Promise<boolean>;
};

type RecognitionWindow = Window & { SpeechRecognition?: RecognizerConstructor; webkitSpeechRecognition?: RecognizerConstructor };

function constructor(): RecognizerConstructor | undefined {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Browser API capability probe.
  if (typeof window === "undefined") return undefined;
  // SAFETY: The standard and webkit-prefixed constructors are optional Window members missing from lib.dom.
  const scope = window as RecognitionWindow;
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

export async function installSpeechPack(lang: string): Promise<boolean> {
  try {
    return await constructor()?.install?.({ langs: [lang], processLocally: true }) ?? false;
  } catch {
    return false;
  }
}

export type ActiveRecognition = { stop: () => void; abort: () => void };

// Use only browser recognition that can guarantee on-device processing.
// onDone fires once, with the transcript or a quiet failure; never throws.
export function startRecognition(lang: string, onDone: (result: RecognitionResult) => void): ActiveRecognition | null {
  const Constructor = constructor();
  if (!Constructor?.available) return null;
  let recognizer: Recognizer;
  try {
    recognizer = new Constructor();
    if (!("processLocally" in recognizer)) return null;
    recognizer.processLocally = true;
    if (recognizer.processLocally !== true) return null;
  } catch { return null; }
  let transcript = "";
  let failure: RecognitionResult | null = null;
  let started = false;
  let finished = false;
  const finish = (result: RecognitionResult) => { if (!finished) { finished = true; onDone(result); } };
  recognizer.lang = lang;
  recognizer.interimResults = false;
  recognizer.maxAlternatives = 1;
  recognizer.onresult = (event) => {
    transcript = Array.from(event.results, (result) => result[0]?.transcript ?? "").join("");
  };
  recognizer.onerror = (event) => {
    // "no-speech" and "aborted" mean nothing was heard: an empty transcript, not a failure.
    if (event.error === "not-allowed" || event.error === "service-not-allowed") failure = { status: "denied" };
    else if (event.error === "language-not-supported") failure = { status: "language-not-supported", downloadable: false };
    else if (event.error !== "no-speech" && event.error !== "aborted") failure = { status: "error" };
  };
  recognizer.onend = () => finish(failure ?? { status: "ok", transcript });
  const available = async () => {
    try {
      const status = await Constructor.available?.({ langs: [lang], processLocally: true });
      if (finished) return;
      if (status !== "available") {
        finish(status === "unavailable" ? { status: "error" } : { status: "language-not-supported", downloadable: status === "downloadable" && Boolean(Constructor.install) });
        return;
      }
      recognizer.start();
      started = true;
    } catch { finish({ status: "error" }); }
  };
  void available();
  return {
    stop: () => { try { if (started) recognizer.stop(); else finish({ status: "error" }); } catch { finish({ status: "error" }); } },
    abort: () => { finished = true; recognizer.onend = null; try { recognizer.abort(); } catch { /* Already stopped. */ } },
  };
}
