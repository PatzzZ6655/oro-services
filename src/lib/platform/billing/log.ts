/** Logs the error class only. The message can hold a payload, a secret, or a name. */
export function logBillingShadow(error: unknown): void {
  const name = error instanceof Error ? error.name : "Error";
  console.error(`billing shadow ${name}`);
}
