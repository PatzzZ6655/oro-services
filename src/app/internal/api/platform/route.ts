import pg from "pg";
import { drawingsJson, requireDrawingUser } from "@/lib/draw/http";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { copyPlatform } from "@/lib/platform/copy";
import { attachPgPoolTransaction } from "@/lib/platform/invoices/query-transaction";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { assertCopyTarget } from "@/lib/platform/guard";

export const maxDuration = 300;

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "The copy failed.";
  if (/postgres:\/\/|password|secret|PLATFORM_DATABASE_URL/i.test(message)) return "The test database could not be reached.";
  return message;
}

export async function POST(request: Request): Promise<Response> {
  const user = await requireDrawingUser(request);
  if (user instanceof Response) return user;
  if (neonOnlyOn()) return drawingsJson({ ok: false, message: "Legacy Notion import is disabled in Neon-only mode. Nothing was changed." }, 410);
  const target = process.env.PLATFORM_DATABASE_URL ?? "";
  try {
    assertCopyTarget(target, process.env.DATABASE_URL ?? "");
  } catch (error) {
    const message = safeMessage(error);
    return drawingsJson({ ok: false, message }, message.includes("production") ? 409 : 503);
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return drawingsJson({ ok: false, message: "Notion isn't connected." }, 503);
  const pool = new pg.Pool({ connectionString: databaseConnectionString(target), max: 1 });
  const query: Query = attachPgPoolTransaction(async (text, params = []) => (await pool.query(text, params)).rows as never[], pool);
  try {
    const { report } = await copyPlatform({ query, token });
    return drawingsJson({ ok: report.mismatchCount === 0, report });
  } catch (error) {
    return drawingsJson({ ok: false, message: safeMessage(error) }, 502);
  } finally {
    await pool.end();
  }
}
