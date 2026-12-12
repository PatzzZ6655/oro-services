import { actionHint, stepActionHint, type ActionHintId } from "@/lib/job-action-hints";

export function ActionHint({ id }: { id: ActionHintId }) {
  return <p className="text-xs leading-snug text-neutral-500">{actionHint(id)}</p>;
}

export function StepHint({ stepId }: { stepId: string }) {
  const text = stepActionHint(stepId);
  if (!text) return null;
  return <p className="text-xs leading-snug text-neutral-500">{text}</p>;
}
