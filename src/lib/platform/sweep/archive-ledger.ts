import type { Query } from "@/lib/jobs/queries";
import { archiveManifestHash, archiveReservationAllowed, type ArchiveLedger } from "@/lib/platform/sweep/archive-contract";

// No default database connection: an explicitly admitted caller supplies it.
// Production routes do not import this adapter until a separate release gate.
export function archiveLedger(query: Query): ArchiveLedger {
  return {
    async reserve(m, a) {
      const manifestHash = archiveManifestHash(m);
      if (!archiveReservationAllowed(m, a)) return false;
      const rows = await query<{ manifest_hash: string }>(
        `INSERT INTO platform.archive_intents
          (manifest_hash,org_id,legal_entity_id,scope_id,source_account_id,source_object_id,source_revision,sha256,size_bytes,
           target_account_id,target_root_id,target_folder_id,target_object_id,mime_type,sharing_sha256,source_filename,filename,sensitive,approval_ref,approved_by,sensitive_confirmed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
         ON CONFLICT DO NOTHING RETURNING manifest_hash`,
        [manifestHash,m.orgId,m.legalEntityId,m.scopeId,m.sourceAccountId,m.sourceObjectId,m.sourceRevision,m.sha256,m.sizeBytes,
          m.targetAccountId,m.targetRootId,m.targetFolderId,m.targetObjectId,m.mimeType,m.sharingSha256,m.sourceFilename,m.filename,m.sensitive,a.ref,a.approvedBy,a.sensitiveConfirmed]);
      return rows.length === 1 && rows[0].manifest_hash === manifestHash;
    },
    async append(manifestHash, event) {
      const seq = event.state === "unknown" || event.state === "copied" ? 1 : event.state === "verified" ? 2 : 3;
      const rows = await query<{ seq: number }>(`INSERT INTO platform.archive_events (manifest_hash,seq,state,object_id,verified_sha) VALUES ($1,$2,$3,$4,$5) RETURNING seq`,
        [manifestHash,seq,event.state,event.objectId,event.verifiedSha]);
      if (rows.length !== 1 || rows[0].seq !== seq) throw new Error("Archive evidence not acknowledged");
    },
  };
}
