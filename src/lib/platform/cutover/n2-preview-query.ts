import type {Query} from "@/lib/jobs/queries";
/** Defense in depth for internal, fixed preview SELECTs. Never accept caller
 * supplied SQL or use this as a database permission boundary. */
export function n2PreviewQuery(query:Query):Query{
 return async(sql,params=[])=>{
  const text=sql.trim();
  if(!/^select\b/i.test(text)||text.includes(";")||
    /\b(insert|update|delete|alter|drop|truncate|create|copy|grant|revoke|call|into|lock|nextval|setval|set_config|pg_notify|register_schema_migration|pg_advisory\w*)\b/i.test(text)||
    /\bfor\s+(?:no\s+key\s+)?(?:update|share)\b/i.test(text))throw Error("Preview is read-only");
  return query(sql,params);
 };
}
