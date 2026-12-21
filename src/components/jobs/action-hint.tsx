import { actionHint, stepActionHint, type ActionHintId } from "@/lib/job-action-hints";

export function ActionHint({ id, text }: { id?: ActionHintId; text?: string }) {
  const line = (text ?? (id ? actionHint(id) : "")).trim();
  if (!line) return null;
  return <p className="text-xs leading-snug text-slate-500">{line}</p>;
}

export function StepHint({ stepId }: { stepId: string }) {
  const text = stepActionHint(stepId);
  if (!text) return null;
  return <p className="text-xs leading-snug text-slate-500">{text}</p>;
}
