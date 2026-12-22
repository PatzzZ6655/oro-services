export type DictationFailKind = "denied" | "network" | "unsupported" | "failed";

export function speechErrorKind(code: string): DictationFailKind | "ignore" {
  if (code === "not-allowed" || code === "service-not-allowed") return "denied";
  if (code === "network") return "network";
  if (code === "aborted" || code === "no-speech") return "ignore";
  return "failed";
}

export function dictationFailMessage(kind: DictationFailKind): string {
  if (kind === "unsupported") return "This browser cannot dictate. Press Win+H to type with your voice.";
  if (kind === "denied") return "Microphone is blocked. Allow it for this site, or press Win+H to type with your voice.";
  if (kind === "network") return "Dictation needs the network. Press Win+H to type with your voice.";
  return "Dictation could not start. Press Win+H to type with your voice.";
}

export function appendDictation(current: string, said: string): string {
  const next = said.trim();
  if (!next) return current;
  const prior = current.trim();
  return prior ? `${prior} ${next}` : next;
}

export function isPhoneDictation(
  nav: { userAgent?: string } | undefined = typeof navigator === "undefined" ? undefined : navigator,
  media: { matchMedia?: (query: string) => { matches: boolean } } | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  const ua = nav?.userAgent ?? "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
  return media?.matchMedia?.("(hover: none) and (pointer: coarse)")?.matches === true;
}

type SpeechHost = {
  SpeechRecognition?: new () => BrowserSpeechRecognition;
  webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
};

export type BrowserSpeechRecognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal?: boolean } & ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
};

export function speechRecognitionCtor(host: SpeechHost | undefined = typeof window === "undefined" ? undefined : (window as SpeechHost)): (new () => BrowserSpeechRecognition) | null {
  if (!host) return null;
  return host.SpeechRecognition || host.webkitSpeechRecognition || null;
}
