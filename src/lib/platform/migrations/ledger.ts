import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Exact migration filename, for example `063_schema_migration_ledger.sql`. */
export const MIGRATION_ID_PATTERN = /^[0-9]{3}_[A-Za-z0-9._-]+\.sql$/;

/** Lowercase hex SHA-256 digest. */
export const MIGRATION_CHECKSUM_PATTERN = /^[0-9a-f]{64}$/;

export const SCHEMA_MIGRATIONS_INSERT_SQL = `
INSERT INTO platform.schema_migrations (migration_id, checksum, applied_by, notes)
VALUES ($1, $2, $3, $4)
ON CONFLICT (migration_id) DO NOTHING
`.trim();

export type MigrationLedgerErrorCode =
  | "duplicate_migration_id"
  | "invalid_migration_id"
  | "malformed_checksum"
  | "checksum_mismatch"
  | "invalid_applied_by"
  | "unexecuted_registration";

export class MigrationLedgerError extends Error {
  readonly code: MigrationLedgerErrorCode;

  constructor(code: MigrationLedgerErrorCode, message: string) {
    super(message);
    this.name = "MigrationLedgerError";
    this.code = code;
  }
}

export type MigrationFileInput = {
  migrationId: string;
  content?: string | Buffer;
  checksum?: string;
};

export type MigrationLedgerEntry = {
  migrationId: string;
  checksum: string;
  appliedAt?: string;
  appliedBy?: string;
  notes?: string | null;
};

export type ResolvedMigrationFile = {
  migrationId: string;
  checksum: string;
};

export type MigrationChecksumConflict = {
  migrationId: string;
  recordedChecksum: string;
  fileChecksum: string;
};

export type MigrationVerificationOk = {
  ok: true;
  pending: ResolvedMigrationFile[];
  alreadyApplied: ResolvedMigrationFile[];
  conflicts: [];
};

export type MigrationVerificationConflict = {
  ok: false;
  reason: "checksum_mismatch";
  pending: ResolvedMigrationFile[];
  alreadyApplied: ResolvedMigrationFile[];
  conflicts: MigrationChecksumConflict[];
};

export type MigrationVerificationResult = MigrationVerificationOk | MigrationVerificationConflict;

export type SchemaMigrationRegistration = {
  migrationId: string;
  checksum: string;
  appliedBy: string;
  notes: string | null;
  sql: string;
  params: [string, string, string, string | null];
};

export type LedgerRegistrationPlan = {
  inserts: SchemaMigrationRegistration[];
  skippedAlreadyApplied: ResolvedMigrationFile[];
};

const CREDENTIAL_MARKERS = [
  "postgres://",
  "postgresql://",
  "password=",
  "pwd=",
];

/** SHA-256 lowercase hex of migration file content. Strings are hashed as UTF-8. */
export function computeMigrationChecksum(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export function isMigrationId(value: string): boolean {
  return MIGRATION_ID_PATTERN.test(value);
}

export function isMigrationChecksum(value: string): boolean {
  return MIGRATION_CHECKSUM_PATTERN.test(value);
}

export function defaultMigrationsDirectory(cwd: string = process.cwd()): string {
  return join(cwd, "db/migrations");
}

/** Read-only listing of `db/migrations/*.sql`. Does not execute SQL. */
export function listMigrationSqlFilenames(directory: string = defaultMigrationsDirectory()): string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));
}

/** Read-only load of migration files and checksums. Does not execute SQL. */
export function readMigrationSqlFiles(directory: string = defaultMigrationsDirectory()): ResolvedMigrationFile[] {
  return listMigrationSqlFilenames(directory).map((migrationId) => {
    const content = readFileSync(join(directory, migrationId));
    return {
      migrationId,
      checksum: computeMigrationChecksum(content),
    };
  });
}

export function verifyMigrationLedger(
  files: MigrationFileInput[],
  recorded: MigrationLedgerEntry[],
): MigrationVerificationResult {
  const resolvedFiles = resolveMigrationFiles(files);
  const recordedById = indexRecordedEntries(recorded);

  const pending: ResolvedMigrationFile[] = [];
  const alreadyApplied: ResolvedMigrationFile[] = [];
  const conflicts: MigrationChecksumConflict[] = [];

  for (const file of resolvedFiles) {
    const existing = recordedById.get(file.migrationId);
    if (!existing) {
      pending.push(file);
      continue;
    }
    if (existing.checksum === file.checksum) {
      alreadyApplied.push(file);
      continue;
    }
    conflicts.push({
      migrationId: file.migrationId,
      recordedChecksum: existing.checksum,
      fileChecksum: file.checksum,
    });
  }

  if (conflicts.length > 0) {
    return {
      ok: false,
      reason: "checksum_mismatch",
      pending,
      alreadyApplied,
      conflicts,
    };
  }

  return {
    ok: true,
    pending,
    alreadyApplied,
    conflicts: [],
  };
}

/** Fail closed when verification found a checksum conflict. */
export function assertMigrationLedgerVerified(result: MigrationVerificationResult): asserts result is MigrationVerificationOk {
  if (result.ok) return;
  const conflict = result.conflicts[0];
  const detail = conflict
    ? `${conflict.migrationId} recorded ${conflict.recordedChecksum} but file is ${conflict.fileChecksum}`
    : "checksum mismatch";
  throw new MigrationLedgerError(
    "checksum_mismatch",
    `Refusing to proceed: schema migration ledger checksum mismatch (${detail}).`,
  );
}

/**
 * Reject recording a different checksum for an already-applied migration_id.
 * Same id + same checksum is an idempotent no-op.
 */
export function assertCanRecordMigration(
  migrationId: string,
  checksum: string,
  recorded: MigrationLedgerEntry[],
): "insert" | "skip" {
  const id = requireMigrationId(migrationId);
  const digest = requireChecksum(checksum, id);
  const existing = indexRecordedEntries(recorded).get(id);
  if (!existing) return "insert";
  if (existing.checksum === digest) return "skip";
  throw new MigrationLedgerError(
    "checksum_mismatch",
    `Refusing to record ${id}: ledger already has checksum ${existing.checksum}, not ${digest}.`,
  );
}

export function assertAppliedBy(appliedBy: string): string {
  const value = appliedBy.trim();
  if (!value) {
    throw new MigrationLedgerError("invalid_applied_by", "applied_by must be a non-empty operator or batch identifier.");
  }
  const lowered = value.toLowerCase();
  if (CREDENTIAL_MARKERS.some((marker) => lowered.includes(marker)) || /:\/\/[^/\s]+:[^/\s]+@/.test(value)) {
    throw new MigrationLedgerError(
      "invalid_applied_by",
      "applied_by must be an execution batch or operator identifier, never credentials.",
    );
  }
  return value;
}

/** Build one idempotent INSERT payload. Does not invent a row for an unexecuted migration. */
export function buildSchemaMigrationRegistration(input: {
  migrationId: string;
  checksum: string;
  appliedBy: string;
  notes?: string | null;
  recorded?: MigrationLedgerEntry[];
  executed?: boolean;
}): SchemaMigrationRegistration | null {
  if (input.executed === false) {
    throw new MigrationLedgerError(
      "unexecuted_registration",
      `Refusing to register ${input.migrationId}: the migration was not executed.`,
    );
  }
  const migrationId = requireMigrationId(input.migrationId);
  const checksum = requireChecksum(input.checksum, migrationId);
  const appliedBy = assertAppliedBy(input.appliedBy);
  const notes = normalizeNotes(input.notes);
  const action = assertCanRecordMigration(migrationId, checksum, input.recorded ?? []);
  if (action === "skip") return null;
  return {
    migrationId,
    checksum,
    appliedBy,
    notes,
    sql: SCHEMA_MIGRATIONS_INSERT_SQL,
    params: [migrationId, checksum, appliedBy, notes],
  };
}

/**
 * Plan ledger inserts only for migrations that were actually executed.
 * Pending files that were not executed are left unrecorded.
 */
export function planExecutedLedgerRegistrations(input: {
  files: MigrationFileInput[];
  recorded: MigrationLedgerEntry[];
  executedMigrationIds: string[];
  appliedBy: string;
  notes?: string | null;
}): LedgerRegistrationPlan {
  const verification = verifyMigrationLedger(input.files, input.recorded);
  assertMigrationLedgerVerified(verification);

  const filesById = new Map(
    resolveMigrationFiles(input.files).map((file) => [file.migrationId, file] as const),
  );
  const executed = new Set<string>();
  for (const rawId of input.executedMigrationIds) {
    const migrationId = requireMigrationId(rawId);
    if (executed.has(migrationId)) {
      throw new MigrationLedgerError(
        "duplicate_migration_id",
        `Duplicate executed migration_id ${migrationId}.`,
      );
    }
    executed.add(migrationId);
    if (!filesById.has(migrationId)) {
      throw new MigrationLedgerError(
        "invalid_migration_id",
        `Executed migration_id ${migrationId} is not in the provided migration files.`,
      );
    }
  }

  const inserts: SchemaMigrationRegistration[] = [];
  const skippedAlreadyApplied: ResolvedMigrationFile[] = [];

  for (const pending of verification.pending) {
    if (!executed.has(pending.migrationId)) continue;
    const registration = buildSchemaMigrationRegistration({
      migrationId: pending.migrationId,
      checksum: pending.checksum,
      appliedBy: input.appliedBy,
      notes: input.notes,
      recorded: input.recorded,
      executed: true,
    });
    if (registration) inserts.push(registration);
  }

  for (const applied of verification.alreadyApplied) {
    if (executed.has(applied.migrationId)) skippedAlreadyApplied.push(applied);
  }

  return { inserts, skippedAlreadyApplied };
}

function resolveMigrationFiles(files: MigrationFileInput[]): ResolvedMigrationFile[] {
  if (!Array.isArray(files)) {
    throw new MigrationLedgerError("invalid_migration_id", "Migration files must be an array.");
  }
  const seen = new Set<string>();
  const resolved: ResolvedMigrationFile[] = [];
  for (const file of files) {
    if (!file || typeof file !== "object") {
      throw new MigrationLedgerError("invalid_migration_id", "Each migration file input must be an object.");
    }
    const migrationId = requireMigrationId(file.migrationId);
    if (seen.has(migrationId)) {
      throw new MigrationLedgerError("duplicate_migration_id", `Duplicate migration_id ${migrationId} in input files.`);
    }
    seen.add(migrationId);
    resolved.push({
      migrationId,
      checksum: resolveFileChecksum(file, migrationId),
    });
  }
  return resolved;
}

function indexRecordedEntries(recorded: MigrationLedgerEntry[]): Map<string, ResolvedMigrationFile> {
  if (!Array.isArray(recorded)) {
    throw new MigrationLedgerError("invalid_migration_id", "Recorded ledger entries must be an array.");
  }
  const indexed = new Map<string, ResolvedMigrationFile>();
  for (const entry of recorded) {
    if (!entry || typeof entry !== "object") {
      throw new MigrationLedgerError("invalid_migration_id", "Each recorded ledger entry must be an object.");
    }
    const migrationId = requireMigrationId(entry.migrationId);
    const checksum = requireChecksum(entry.checksum, migrationId);
    if (indexed.has(migrationId)) {
      throw new MigrationLedgerError(
        "duplicate_migration_id",
        `Duplicate migration_id ${migrationId} in recorded ledger entries.`,
      );
    }
    indexed.set(migrationId, { migrationId, checksum });
  }
  return indexed;
}

function resolveFileChecksum(file: MigrationFileInput, migrationId: string): string {
  const hasContent = file.content !== undefined;
  const hasChecksum = file.checksum !== undefined;
  if (!hasContent && !hasChecksum) {
    throw new MigrationLedgerError(
      "malformed_checksum",
      `Migration ${migrationId} needs content or a checksum.`,
    );
  }
  const computed = hasContent ? computeMigrationChecksum(file.content as string | Buffer) : undefined;
  if (hasChecksum) {
    const given = requireChecksum(file.checksum ?? "", migrationId);
    if (computed !== undefined && computed !== given) {
      throw new MigrationLedgerError(
        "malformed_checksum",
        `Migration ${migrationId} checksum does not match file content.`,
      );
    }
    return given;
  }
  return computed as string;
}

function requireMigrationId(value: string): string {
  if (typeof value !== "string" || !isMigrationId(value)) {
    throw new MigrationLedgerError(
      "invalid_migration_id",
      `Invalid migration_id ${JSON.stringify(value)}. Expected an exact migration filename.`,
    );
  }
  return value;
}

function requireChecksum(value: string, migrationId: string): string {
  if (typeof value !== "string" || !isMigrationChecksum(value)) {
    throw new MigrationLedgerError(
      "malformed_checksum",
      `Malformed checksum for ${migrationId}. Expected 64-char lowercase hex SHA-256.`,
    );
  }
  return value;
}

function normalizeNotes(notes: string | null | undefined): string | null {
  if (notes === undefined || notes === null) return null;
  return notes;
}
