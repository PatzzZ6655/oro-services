import { createHash } from "node:crypto";

export type SweepCopySource = {
  filename: string;
  sha256: string;
  bytes?: Uint8Array;
};

/**
 * Non-destructive destination adapter.
 * Intentionally exposes only exists / copyFile / readSha256.
 * delete, move, and overwrite are omitted so originals can never be removed or replaced.
 */
export type SweepDestinationAdapter = {
  exists(path: string): boolean | Promise<boolean>;
  copyFile(source: SweepCopySource, targetPath: string): void | Promise<void>;
  readSha256(targetPath: string): string | Promise<string>;
};

const forbiddenWriteMethods = ["delete", "move", "overwrite", "trash", "replace", "rename", "update", "patch"] as const;

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function joinDestinationPath(folderPath: string, filename: string): string {
  const folder = folderPath.trim().replace(/\/+$/g, "");
  const name = filename.trim().replace(/^\/+/g, "");
  if (!folder) return name;
  if (!name) return folder;
  return `${folder}/${name}`;
}

export function splitFilename(filename: string): { stem: string; ext: string } {
  const trimmed = filename.trim() || "untitled";
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return { stem: base, ext: "" };
  return { stem: base.slice(0, dot), ext: base.slice(dot) };
}

export function versionedFilename(filename: string, version: number, sha256: string): string {
  const { stem, ext } = splitFilename(filename);
  const shortSha = sha256.trim().toLowerCase().replace(/[^a-f0-9]/g, "").slice(0, 8) || "00000000";
  return `${stem}_v${version}_${shortSha}${ext}`;
}

export function assertNonDestructiveDestinationAdapter(adapter: SweepDestinationAdapter): void {
  const record = adapter as unknown as Record<string, unknown>;
  for (const name of forbiddenWriteMethods) {
    if (typeof record[name] === "function") {
      throw new Error(`Sweep destination adapter cannot expose ${name}(). Originals must never be deleted, moved, or overwritten.`);
    }
  }
  if (typeof adapter.exists !== "function" || typeof adapter.copyFile !== "function" || typeof adapter.readSha256 !== "function") {
    throw new Error("Sweep destination adapter must expose exists(), copyFile(), and readSha256().");
  }
}

type DryRunFile = {
  bytes: Uint8Array;
  sha256: string;
};

export type DryRunDestinationAdapter = SweepDestinationAdapter & {
  readonly kind: "dry_run";
  readonly writesExternal: false;
  seedExisting(path: string, sha256: string, bytes?: Uint8Array): void;
  listPaths(): string[];
};

export function createDryRunDestinationAdapter(seed: ReadonlyArray<{ path: string; sha256: string; bytes?: Uint8Array }> = []): DryRunDestinationAdapter {
  const files = new Map<string, DryRunFile>();

  function normalize(path: string): string {
    return path.trim().replace(/\/+/g, "/");
  }

  const adapter: DryRunDestinationAdapter = {
    kind: "dry_run",
    writesExternal: false,
    seedExisting(path, sha256, bytes) {
      const key = normalize(path);
      const payload = bytes ?? new TextEncoder().encode(`dry-run-existing:${sha256}`);
      files.set(key, { bytes: payload, sha256: sha256.trim().toLowerCase() });
    },
    listPaths() {
      return [...files.keys()].sort();
    },
    exists(path) {
      return files.has(normalize(path));
    },
    copyFile(source, targetPath) {
      const key = normalize(targetPath);
      if (files.has(key)) {
        throw new Error(`Dry-run destination already has ${key}. Copy refuses to overwrite.`);
      }
      const bytes = source.bytes ?? new TextEncoder().encode(`dry-run:${source.sha256}:${source.filename}`);
      const hashed = source.bytes ? sha256Bytes(bytes) : source.sha256.trim().toLowerCase();
      files.set(key, { bytes, sha256: hashed });
    },
    readSha256(targetPath) {
      const file = files.get(normalize(targetPath));
      if (!file) throw new Error(`Dry-run destination has no file at ${targetPath}.`);
      return file.sha256;
    },
  };

  for (const row of seed) adapter.seedExisting(row.path, row.sha256, row.bytes);
  assertNonDestructiveDestinationAdapter(adapter);
  return adapter;
}

export async function resolveNonOverwriteFilename(
  adapter: SweepDestinationAdapter,
  folderPath: string,
  filename: string,
  sha256: string,
): Promise<{ resolvedFilename: string; targetPath: string; versioned: boolean }> {
  assertNonDestructiveDestinationAdapter(adapter);
  const originalPath = joinDestinationPath(folderPath, filename);
  if (!(await adapter.exists(originalPath))) {
    return { resolvedFilename: filename, targetPath: originalPath, versioned: false };
  }

  for (let version = 2; version < 100; version += 1) {
    const resolvedFilename = versionedFilename(filename, version, sha256);
    const targetPath = joinDestinationPath(folderPath, resolvedFilename);
    if (!(await adapter.exists(targetPath))) {
      return { resolvedFilename, targetPath, versioned: true };
    }
  }

  throw new Error("Could not resolve a non-colliding destination filename.");
}
