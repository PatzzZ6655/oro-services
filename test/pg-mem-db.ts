import { DataType, newDb as createPgMemDb, type IMemoryDb } from "pg-mem";

/** pg-mem lacks PostgreSQL `~`. Register the same anchored-match semantics the production SQL uses. */
export function registerPgMemRegex(db: IMemoryDb): void {
  db.public.registerOperator({
    operator: "~",
    left: DataType.text,
    right: DataType.text,
    returns: DataType.bool,
    implementation: (value: string | null, pattern: string | null) => {
      if (value == null || pattern == null) return null;
      return new RegExp(pattern).test(value);
    },
  });
}

export function newDb(options?: Parameters<typeof createPgMemDb>[0]): IMemoryDb {
  const db = createPgMemDb(options);
  registerPgMemRegex(db);
  return db;
}
