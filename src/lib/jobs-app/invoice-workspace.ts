/** Desktop editor chrome only; document creation and delivery remain in the existing wizard. */
export const invoiceWorkspaceStages = [
  { id: "type", label: "Invoice type" },
  { id: "context", label: "Job and number" },
  { id: "dictate", label: "Work notes" },
  { id: "edit", label: "Invoice details" },
  { id: "ready", label: "Document ready" },
] as const;

export type InvoiceWorkspaceState = {
  step: typeof invoiceWorkspaceStages[number]["id"];
  busy: boolean;
  dirty: boolean;
};

export function invoiceWorkspaceClose(state: InvoiceWorkspaceState): "busy" | "confirm" | "close" {
  return state.busy ? "busy" : state.dirty ? "confirm" : "close";
}
