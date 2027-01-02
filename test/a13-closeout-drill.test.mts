import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { openIsolatedPg, isolatedPgUrl } from "./isolated-pg";
import { createDrivePilot, type DrivePilotPolicy, type DrivePilotTransport } from "@/lib/platform/sweep/drive-pilot";
import { archiveOnce, archiveManifestHash, inspectHeldArchive, shaArchiveBytes, type ArchiveLedger, type ArchiveManifest } from "@/lib/platform/sweep/archive-contract";
import { archiveLedger } from "@/lib/platform/sweep/archive-ledger";
import { containsRawIdentifier, isSensitiveDocument } from "@/lib/platform/sweep/redact";
import { routeSweepDocument } from "@/lib/platform/sweep/router";

type Meta = Record<string, unknown>;
const folderMime = "application/vnd.google-apps.folder";

async function syntheticPdf(label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 200]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(`ORO A13 synthetic ${label}`, { x: 24, y: 120, size: 12, font });
  return new Uint8Array(await doc.save());
}

function ownerMeta(accountId: string, id: string, mimeType: string, parent?: string): Meta {
  return {
    id, mimeType, parents: parent ? [parent] : [], trashed: false, shared: false, ownedByMe: true,
    owners: [{ permissionId: accountId }], capabilities: { canDownload: true, canAddChildren: true },
  };
}

function mockDrive(policy: DrivePilotPolicy, bytes: Uint8Array, mimeType: string, filename: string, copyId: string) {
  const calls: Parameters<DrivePilotTransport>[0][] = [];
  const metadata = new Map<string, Meta>();
  const permissions = new Map<string, unknown[]>();
  const revisions = new Map<string, Uint8Array>();
  let postCount = 0;
  let account = policy.accountId;
  let auth: "ok" | "revoked" = "ok";
  let crashAfterUpload = false;
  const own = [{ id: policy.accountId, type: "user", role: "owner" }];
  for (const [id, parent] of [
    [policy.accountRootId, undefined],
    [policy.testRootId, policy.accountRootId],
    [policy.sourceFolderId, policy.testRootId],
    [policy.targetFolderId, policy.testRootId],
  ] as const) metadata.set(id, ownerMeta(policy.accountId, id, folderMime, parent));
  Object.assign(metadata.get(policy.testRootId)!,{name:"ORO synthetic A13 fixture",isAppAuthorized:true,appProperties:{a13PilotRoot:policy.rootMarker}});
  metadata.set(policy.sourceObjectId, {
    ...ownerMeta(policy.accountId, policy.sourceObjectId, mimeType, policy.sourceFolderId),
    name: filename, headRevisionId: "source-rev-1", size: String(bytes.length),
  });
  revisions.set(`${policy.sourceObjectId}:source-rev-1`, new Uint8Array(bytes));

  const transport: DrivePilotTransport = async (req) => {
    calls.push(req);
    if (auth === "revoked") return { status: 401, json: { error: "invalid_grant" } };
    const u = new URL(req.path, "https://mock.invalid");
    if (req.method === "POST") {
      postCount += 1;
      assert.equal(u.pathname, "/upload/drive/v3/files");
      assert.equal(u.searchParams.get("ignoreDefaultVisibility"), "true");
      const body = Buffer.from(req.body ?? []);
      const meta = JSON.parse(body.toString("utf8").split("\r\n\r\n")[1].split("\r\n")[0]) as {
        id: string; name: string; mimeType: string; parents: string[]; appProperties: Record<string, string>;
      };
      assert.equal(meta.id, copyId);
      assert.deepEqual(meta.parents, [policy.targetFolderId]);
      if (metadata.has(meta.id)) return { status: 409, json: {} };
      const marker = Buffer.from(`Content-Type: ${meta.mimeType}\r\n\r\n`);
      const start = body.indexOf(marker) + marker.length;
      const end = body.lastIndexOf(Buffer.from("\r\n--"));
      const uploaded = new Uint8Array(body.subarray(start, end));
      metadata.set(meta.id, {
        ...ownerMeta(policy.accountId, meta.id, meta.mimeType, policy.targetFolderId),
        name: meta.name, appProperties: meta.appProperties, headRevisionId: "copy-rev-1", size: String(uploaded.length),
      });
      revisions.set(`${meta.id}:copy-rev-1`, uploaded);
      if (crashAfterUpload) throw new Error("simulated crash after Drive upload before ledger copied event");
      return { status: 200, json: { id: meta.id } };
    }
    if (u.pathname === "/drive/v3/about") return { status: 200, json: { user: { permissionId: account } } };
    if (u.pathname === "/drive/v3/files/generateIds") return { status: 200, json: { ids: [copyId] } };
    if (u.pathname === "/drive/v3/files/root" || u.pathname.includes("/files/"+policy.accountRootId)) throw Error("unapproved My Drive root inspection");
    const parts = u.pathname.split("/");
    const objectId = parts[4];
    if (!objectId || !metadata.has(objectId)) return { status: 404 };
    if (parts[5] === "permissions") return { status: 200, json: { permissions: permissions.get(objectId) ?? own } };
    if (parts.length === 5 && u.searchParams.get("alt") === "media") {
      const actual = metadata.get(objectId);
      const stored = revisions.get(`${objectId}:${actual?.headRevisionId}`);
      return stored ? { status: 200, bytes: new Uint8Array(stored) } : { status: 404 };
    }
    if (parts.length === 5) return { status: 200, json: structuredClone(metadata.get(objectId)) };
    throw new Error("unexpected mock Drive endpoint");
  };

  return {
    transport, metadata, permissions, revisions, calls,
    postCount: () => postCount,
    revoke: () => { auth = "revoked"; },
    crashAfterUpload: () => { crashAfterUpload = true; },
    shareAnyone: (objectId: string) => {
      metadata.get(objectId)!.shared = true;
      permissions.set(objectId, [{ id: policy.accountId, type: "user", role: "owner" }, { type: "anyone", role: "reader" }]);
    },
    mutateSource: (next: Uint8Array) => {
      metadata.get(policy.sourceObjectId)!.headRevisionId = "source-rev-2";
      metadata.get(policy.sourceObjectId)!.size = String(next.length);
      revisions.set(`${policy.sourceObjectId}:source-rev-2`, new Uint8Array(next));
    },
  };
}

async function apply075(db: Awaited<ReturnType<typeof openIsolatedPg>>) {
  const sql = readFileSync(new URL("../db/migrations/075_a13_archive_contract.sql", import.meta.url), "utf8");
  const gate = readFileSync(new URL("../db/drafts/081_a13_archive_filename_gate.sql", import.meta.url), "utf8");
  await assert.rejects(db.pool.query(sql), /isolated-only/);
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL oro.a13_isolated_approved='1'");
    await client.query(sql);
    await client.query(gate);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function policyFor(tag: string, entity: "emoro" | "emporo"): DrivePilotPolicy {
  return {
    orgId: "oro", legalEntityId: entity, scopeId: `${tag}-scope`,
    accountId: `${entity}-owner`, accountRootId: `${entity}-root`, rootMarker: "a".repeat(64), testRootId: `${tag}-pilot-root`,
    sourceFolderId: `${tag}-source-folder`, targetFolderId: `${tag}-target-folder`, sourceObjectId: `${tag}-source-pdf`,
  };
}

async function prepareScenario(tag: string, entity: "emoro" | "emporo", bytes: Uint8Array, filename: string) {
  const policy = policyFor(tag, entity);
  const copyId = `${tag}-copy`;
  const drive = mockDrive(policy, bytes, "application/pdf", filename, copyId);
  const provider = createDrivePilot(drive.transport, policy);
  const target = await provider.prepareTarget();
  const generated = await provider.generateTargetId();
  assert.equal(generated, copyId);
  const manifest: ArchiveManifest = {
    ...target, sourceObjectId: policy.sourceObjectId, sourceRevision: "source-rev-1", targetObjectId: generated,
    mimeType: "application/pdf", sizeBytes: bytes.length, sha256: shaArchiveBytes(bytes), sourceFilename: filename, filename, sensitive: false,
  };
  const approval = { ref: `${tag}-approval`, approvedBy: "demo-operator", manifestHash: archiveManifestHash(manifest), sensitiveConfirmed: false };
  return { policy, drive, provider, target, manifest, approval };
}

test("A13 closeout drill: isolated PG18, mock Drive, synthetic PDFs, required archive scenarios", async () => {
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(isolatedPgUrl()).hostname));
  const probe = await openIsolatedPg({ lifecycle: false, migrations: [] });
  let version = "";
  try { version = String((await probe.query<{ server_version_num: string }>("SHOW server_version_num"))[0]?.server_version_num ?? ""); }
  finally { await probe.close(); }
  assert.match(version, /^18\d{4}$/);

  const db = await openIsolatedPg({ lifecycle: false, migrations: [] });
  try {
    await apply075(db);
    const ledger = archiveLedger(db.query);
    const emoroPdf = await syntheticPdf("emoro-quote");
    const emporoPdf = await syntheticPdf("emporo-invoice");
    await db.query(
      `INSERT INTO platform.documents (id,business,parent_kind,parent_id,label,external_id,url) VALUES
       ('hist-emoro-pdf','emoro','quote','job-emoro-1','Historical quote PDF','drive-hist-emoro','https://example.invalid/emoro/historical-quote.pdf'),
       ('hist-emporo-pdf','emporo','invoice','job-emporo-1','Historical invoice PDF','drive-hist-emporo','https://example.invalid/emporo/historical-invoice.pdf')`,
    );
    const historicalBefore = await db.query("SELECT id,business,external_id,url,label FROM platform.documents ORDER BY id");
    const historicalHashes = { emoro: shaArchiveBytes(emoroPdf), emporo: shaArchiveBytes(emporoPdf) };

    const happy = await prepareScenario("emoro-happy", "emoro", emoroPdf, "site-photo-note.pdf");
    assert.equal(await archiveOnce({ manifest: happy.manifest, approval: happy.approval, verifiedTarget: happy.target, ledger, provider: happy.provider }), "registered");
    assert.equal(happy.drive.postCount(), 1);
    assert.equal(happy.drive.metadata.get(happy.policy.sourceObjectId)?.headRevisionId, "source-rev-1");
    assert.deepEqual(happy.drive.revisions.get(`${happy.manifest.targetObjectId}:copy-rev-1`), emoroPdf);
    assert.equal(await archiveOnce({ manifest: happy.manifest, approval: happy.approval, verifiedTarget: happy.target, ledger, provider: happy.provider }), "already_reserved");
    assert.equal(happy.drive.postCount(), 1);

    const changed = new Uint8Array(emoroPdf);
    changed[changed.length - 8] ^= 0xff;
    happy.drive.mutateSource(changed);
    // Source revision no longer matches the reserved manifest, so replay fails closed
    // before a second upload. The durable reservation still prevents a new copy.
    assert.equal(await archiveOnce({ manifest: happy.manifest, approval: happy.approval, verifiedTarget: happy.target, ledger, provider: happy.provider }), "blocked");
    assert.equal(happy.drive.postCount(), 1);
    assert.equal(shaArchiveBytes(happy.drive.revisions.get(`${happy.manifest.targetObjectId}:copy-rev-1`)!), happy.manifest.sha256);
    // Source revision changed after archive, so read-only recovery stays held.
    // The stored copy itself is unchanged and was not uploaded again.
    assert.equal(await inspectHeldArchive({ manifest: happy.manifest, reservationHash: archiveManifestHash(happy.manifest), verifiedTarget: happy.target, provider: happy.provider }), "held");

    const unknownPath = routeSweepDocument({ filename: "scan.pdf" });
    assert.equal(unknownPath.suggestedDestination, "manual_review");
    assert.equal(unknownPath.suggestedFolderPath, "");
    const ambiguous = routeSweepDocument({ filename: "Emoro-Emporo-shared-note.pdf", snippet: "Emoro Building and Emporo Plumbing" });
    assert.equal(ambiguous.suggestedDestination, "manual_review");
    const missing = await prepareScenario("emoro-missing-path", "emoro", emoroPdf, "site-photo-note.pdf");
    missing.drive.metadata.delete(missing.policy.targetFolderId);
    assert.equal(await archiveOnce({ manifest: missing.manifest, approval: missing.approval, verifiedTarget: missing.target, ledger, provider: missing.provider }), "blocked");
    assert.equal(missing.drive.postCount(), 0);

    const revoked = await prepareScenario("emporo-revoked", "emporo", emporoPdf, "site-note.pdf");
    revoked.drive.revoke();
    assert.equal(await archiveOnce({ manifest: revoked.manifest, approval: revoked.approval, verifiedTarget: revoked.target, ledger, provider: revoked.provider }), "blocked");
    assert.equal(revoked.drive.postCount(), 0);

    const granted = await prepareScenario("emporo-shared", "emporo", emporoPdf, "site-note.pdf");
    granted.drive.shareAnyone(granted.policy.testRootId);
    assert.equal(await archiveOnce({ manifest: granted.manifest, approval: granted.approval, verifiedTarget: granted.target, ledger, provider: granted.provider }), "blocked");
    assert.equal(granted.drive.postCount(), 0);

    const crashUpload = await prepareScenario("emporo-upload-crash", "emporo", emporoPdf, "upload-crash.pdf");
    crashUpload.drive.crashAfterUpload();
    assert.equal(await archiveOnce({ manifest: crashUpload.manifest, approval: crashUpload.approval, verifiedTarget: crashUpload.target, ledger, provider: crashUpload.provider }), "unknown");
    assert.equal(crashUpload.drive.postCount(), 1);
    assert.equal(await archiveOnce({ manifest: crashUpload.manifest, approval: crashUpload.approval, verifiedTarget: crashUpload.target, ledger, provider: crashUpload.provider }), "already_reserved");
    assert.equal(crashUpload.drive.postCount(), 1);
    assert.equal(await inspectHeldArchive({ manifest: crashUpload.manifest, reservationHash: archiveManifestHash(crashUpload.manifest), verifiedTarget: crashUpload.target, provider: crashUpload.provider }), "verified_copy");

    const crashReserve = await prepareScenario("emoro-reserve-crash", "emoro", emoroPdf, "reserve-crash.pdf");
    const crashingLedger: ArchiveLedger = {
      async reserve(m, a) { await ledger.reserve(m, a); throw new Error("simulated crash after DB reservation before upload"); },
      async append(hash, event) { await ledger.append(hash, event); },
    };
    assert.equal(await archiveOnce({ manifest: crashReserve.manifest, approval: crashReserve.approval, verifiedTarget: crashReserve.target, ledger: crashingLedger, provider: crashReserve.provider }), "unknown");
    assert.equal(crashReserve.drive.postCount(), 0);
    assert.equal(await archiveOnce({ manifest: crashReserve.manifest, approval: crashReserve.approval, verifiedTarget: crashReserve.target, ledger, provider: crashReserve.provider }), "already_reserved");
    assert.equal(crashReserve.drive.postCount(), 0);
    assert.equal(await inspectHeldArchive({ manifest: crashReserve.manifest, reservationHash: archiveManifestHash(crashReserve.manifest), verifiedTarget: crashReserve.target, provider: crashReserve.provider }), "held");

    const historicalAfter = await db.query("SELECT id,business,external_id,url,label FROM platform.documents ORDER BY id");
    assert.deepEqual(historicalAfter, historicalBefore);
    assert.equal(shaArchiveBytes(emoroPdf), historicalHashes.emoro);
    assert.equal(shaArchiveBytes(emporoPdf), historicalHashes.emporo);

    const invisible = ["\u200B", "\u200C", "\u200D", "\u2060", "\uFEFF", "\u00AD", "\u202E", "\u034F", "\uFE00", "\uFE0F", "\u3164"];
    for (const mark of invisible) {
      const name = `pass${mark}port.pdf`;
      assert.equal(isSensitiveDocument(name), true, `sensitive detection missed U+${mark.codePointAt(0)!.toString(16)} passport`);
      assert.equal(routeSweepDocument({ filename: name }).sensitiveRequiresManual, true);
      const sneaky = await prepareScenario(`sense-${mark.codePointAt(0)}`, "emoro", emoroPdf, "site-photo-note.pdf");
      const sneakyManifest = { ...sneaky.manifest, filename: name, sensitive: false };
      const sneakyApproval = { ...sneaky.approval, manifestHash: archiveManifestHash(sneakyManifest) };
      assert.equal(await archiveOnce({ manifest: sneakyManifest, approval: sneakyApproval, verifiedTarget: sneaky.target, ledger, provider: sneaky.provider }), "blocked");
      assert.equal(sneaky.drive.postCount(), 0);
    }
    assert.equal(containsRawIdentifier("xy98\u200B76543.pdf"), true);
    assert.equal(containsRawIdentifier("xy98\u00AD76543.pdf"), true);
    assert.equal(containsRawIdentifier("xy98\u034F76543.pdf"), true);

    const emporo = await prepareScenario("emporo-happy", "emporo", emporoPdf, "site-note.pdf");
    assert.equal(await archiveOnce({ manifest: emporo.manifest, approval: emporo.approval, verifiedTarget: emporo.target, ledger, provider: emporo.provider }), "registered");
    const crossManifest = { ...emporo.manifest, legalEntityId: "emoro", scopeId: "cross-scope", targetObjectId: "cross-copy" };
    const crossApproval = { ...emporo.approval, ref: "cross-company", manifestHash: archiveManifestHash(crossManifest) };
    assert.equal(await archiveOnce({ manifest: crossManifest, approval: crossApproval, verifiedTarget: emporo.target, ledger, provider: emporo.provider }), "blocked");
    assert.equal(await archiveOnce({ manifest: emporo.manifest, approval: emporo.approval, verifiedTarget: happy.target, ledger, provider: emporo.provider }), "blocked");
    const rows = await db.query<{ legal_entity_id: string; filename: string }>("SELECT legal_entity_id, filename FROM platform.archive_intents ORDER BY legal_entity_id, filename");
    assert.equal(rows.some((row) => row.legal_entity_id === "emoro" && row.filename === "site-photo-note.pdf"), true);
    assert.equal(rows.some((row) => row.legal_entity_id === "emporo" && row.filename === "site-note.pdf"), true);
    assert.equal(rows.filter((row) => row.filename.includes("passport")).length, 0);

    assert.equal(happy.drive.calls.every((call) => call.method === "GET" || call.method === "POST"), true);
    assert.equal(happy.drive.calls.some((call) => call.method === "POST" && call.path.includes("/permissions")), false);
    assert.equal(emporo.drive.calls.some((call) => call.path.includes("ignoreDefaultVisibility=true")), true);

    const disguised = await prepareScenario("emoro-passport-source", "emoro", emoroPdf, "passport.txt");
    const disguisedManifest = { ...disguised.manifest, filename: "synthetic-archive.txt", sensitive: false };
    const disguisedApproval = { ...disguised.approval, manifestHash: archiveManifestHash(disguisedManifest) };
    assert.equal(await archiveOnce({ manifest: disguisedManifest, approval: disguisedApproval, verifiedTarget: disguised.target, ledger, provider: disguised.provider }), "blocked");
    assert.equal(disguised.drive.postCount(), 0);
    assert.equal((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM platform.archive_intents WHERE source_filename='passport.txt'"))[0]?.n, 0);
  } finally {
    await db.close();
  }
});
