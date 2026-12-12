export type StageMain = "new" | "quote" | "booking" | "work" | "invoicing" | "aftercare" | "closed";

const english: Record<StageMain, string> = {
  new: "New",
  quote: "Quote",
  booking: "Booking",
  work: "Work",
  invoicing: "Invoicing",
  aftercare: "Aftercare",
  closed: "Closed",
};

const chinese: Record<StageMain, string> = {
  new: "新单",
  quote: "报价",
  booking: "约时间",
  work: "施工",
  invoicing: "开票",
  aftercare: "售后",
  closed: "结束",
};

/** Display group for an existing Notion Status. It does not rename the option. */
export function stageOf(status: string): { main: StageMain; sub: string } {
  const name = status.trim();
  if (!name || name === "Draft" || name === "New Work Order") return { main: "new", sub: name === "Draft" ? "Draft" : "" };
  if (/^quoting/i.test(name) || name === "Quote (Approved)" || /^variation \d/i.test(name)) {
    return { main: "quote", sub: piece(name) };
  }
  if (/^contacting tenant/i.test(name) || name === "Time Confirming" || name === "Scheduled" || name === "Job Key Appointing" || name === "Awaiting Approval") {
    return { main: "booking", sub: piece(name) };
  }
  if (/^in progress/i.test(name) || name === "Return Visit") return { main: "work", sub: piece(name) };
  if (name === "Mark as Job Finish" || /^invoicing/i.test(name) || name === "Overdued") return { main: "invoicing", sub: piece(name) };
  if (/^aftercare/i.test(name)) return { main: "aftercare", sub: piece(name) };
  return { main: "closed", sub: piece(name) };
}

function piece(name: string): string {
  const paren = /\(([^)]+)\)/.exec(name)?.[1]?.trim() ?? "";
  const received = /_received$/i.test(name);
  if (paren) return received ? `${paren} received` : paren;
  const number = /(?:contacting tenant|variation)\s+(\d+)/i.exec(name)?.[1] ?? "";
  return number;
}

/** Main · Sub. A contacting chase with an open row shows the attempt, for example Quote · Contacting tenant 2/3. */
export function stageLine(status: string, options?: { language?: "en" | "zh"; chaseStep?: number }): string {
  const stage = stageOf(status);
  const main = (options?.language === "zh" ? chinese : english)[stage.main];
  const attempt = contactingAttempt(status, options?.chaseStep);
  if (attempt) {
    const words = options?.language === "zh" ? `联系租客 ${attempt}` : `Contacting tenant ${attempt}`;
    return `${main} · ${words}`;
  }
  return stage.sub ? `${main} · ${stage.sub}` : main;
}

function contactingAttempt(status: string, step: number | undefined): string {
  if (!/contacting tenant/i.test(status)) return "";
  if (step !== 1 && step !== 2 && step !== 3) return "";
  return `${step}/3`;
}
