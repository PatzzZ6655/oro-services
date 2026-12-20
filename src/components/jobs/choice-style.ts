/** Shared selected look for option buttons. Black fill, white label. */
export function choiceButtonClass(on: boolean, tone: "jobs" | "desk" = "jobs", off = false): string {
  if (tone === "desk") {
    if (off) {
      return "choice-btn inline-flex min-h-11 w-fit items-center rounded-xl border border-slate-200 bg-white px-3 text-left text-sm font-semibold text-slate-400";
    }
    return on
      ? "choice-btn choice-on inline-flex min-h-11 w-fit items-center rounded-xl border border-black bg-black px-3 text-left text-sm font-semibold text-white"
      : "choice-btn inline-flex min-h-11 w-fit items-center rounded-xl border border-slate-200 bg-white px-3 text-left text-sm font-semibold text-slate-900";
  }
  if (off) {
    return "choice-btn min-h-14 rounded-2xl border border-neutral-300 text-lg font-semibold text-neutral-500";
  }
  return on
    ? "choice-btn choice-on min-h-14 rounded-2xl border border-black bg-black text-lg font-semibold text-white"
    : "choice-btn min-h-14 rounded-2xl border border-black bg-white text-lg font-semibold text-black";
}
