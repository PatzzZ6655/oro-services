import { safetyCards, safetyKinds, type SafetyKind } from "@/lib/reports/safety";

/** Opens the form only. Nothing is filed until the form itself is submitted. */
export const safetyHints: Record<SafetyKind | "training", string> = {
  swms: "打开安全工作方法表。打开本身不提交。",
  "take-5": "打开开工前检查。打开本身不提交。",
  "confined-space": "打开受限空间许可。打开本身不提交。",
  "hot-work": "打开动火许可。打开本身不提交。",
  heights: "打开高处作业检查。打开本身不提交。",
  induction: "打开现场入场表。打开本身不提交。",
  toolbox: "打开班前会记录。打开本身不提交。",
  incident: "打开事故记录。打开本身不提交。",
  hazard: "打开隐患记录。打开本身不提交。",
  "plant-prestart": "打开设备开工检查。打开本身不提交。",
  training: "打开证照和到期日。打开本身不改。",
};

export const safetyLinks: { kind: SafetyKind | "training"; href: string; title: string; hint: string }[] = [
  ...safetyCards.map((card) => ({
    kind: card.kind,
    href: `/internal/reports/${card.kind}`,
    title: card.title,
    hint: safetyHints[card.kind],
  })),
  { kind: "training", href: "/internal/training", title: "Training and licences", hint: safetyHints.training },
];

export function safetyLinkKinds(): string[] {
  return safetyLinks.map((link) => link.kind);
}

export function everySafetyKindLinked(): boolean {
  return safetyKinds.every((kind) => safetyLinks.some((link) => link.kind === kind));
}
