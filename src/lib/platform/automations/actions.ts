import type { PlannedAction, ShadowAction } from "@/lib/platform/automations/types";

export type ActionEnv = { PLATFORM_AUTOMATION_LIVE?: string };

/** Dry-run only. A live flag still does not send, because no live adapter is implemented. */
export function planAction(action: ShadowAction, env: ActionEnv = {}): PlannedAction {
  const live = (env.PLATFORM_AUTOMATION_LIVE ?? process.env.PLATFORM_AUTOMATION_LIVE) === "1";
  return {
    ...action,
    executed: false,
    reason: live ? "The live adapter is not implemented." : "Shadow mode is on. Nothing was sent.",
  };
}

export function planActions(actions: readonly ShadowAction[], env?: ActionEnv): PlannedAction[] {
  return actions.map((action) => planAction(action, env));
}
