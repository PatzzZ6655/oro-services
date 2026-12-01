export const testBranchId = "br-soft-paper-a7pdzxfd";
export const productionBranchId = "br-dry-field-a79cq56f";

export const actionTypes = ["email", "sms-draft", "slack-post", "doc-generate", "calendar", "notion-mirror"] as const;
export type ActionType = (typeof actionTypes)[number];

export type ShadowAction = {
  type: ActionType;
  summary: string;
  payload: Record<string, string>;
};

export type PlannedAction = ShadowAction & {
  executed: false;
  reason: string;
};

export type FlowResult = {
  id: string;
  flow: string;
  actions: PlannedAction[];
  errors: string[];
};

export type CompareRow = {
  id: string;
  flow: string;
  engine: string;
  observed: string;
  match: boolean;
  reason: string;
};

export function hookPrefix(value: string): string {
  const match = /hook\/([A-Za-z0-9]+)/.exec(value);
  const id = match?.[1] ?? "";
  return id.slice(0, 6);
}

export function assertShadowBranch(branchId: string): void {
  if (branchId === productionBranchId) throw new Error("Refusing the production Neon branch.");
  if (branchId !== testBranchId) throw new Error("Shadow runs only use the platform test branch.");
}

/** A URL that names the production branch is refused before any connection. */
export function platformDatabaseDecision(url: string): "missing" | "refused" | "check" {
  const trimmed = url.trim();
  if (!trimmed) return "missing";
  if (trimmed.includes(productionBranchId)) return "refused";
  return "check";
}
