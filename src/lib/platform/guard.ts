function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase().replace(/-pooler(?=\.)/, "");
  } catch {
    return "";
  }
}

/** The copy may write a Neon test branch. It must not write production. */
export function assertCopyTarget(target: string, production = ""): void {
  const next = target.trim();
  if (!next) throw new Error("Set PLATFORM_DATABASE_URL to a Neon test branch.");
  const prod = production.trim();
  if (!prod) return;
  if (next === prod || hostOf(next) === hostOf(prod)) throw new Error("Refusing to write the production database.");
}
