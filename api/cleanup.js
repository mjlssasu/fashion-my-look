import { database,eraseSession } from "../lib/db.js";
import { privateDelete } from "../lib/media.js";
import { cleanJson } from "../lib/core.js";
export default async function handler(req,res){
  if(req.method!=="GET"||!process.env.CRON_SECRET||req.headers.authorization!=="Bearer "+process.env.CRON_SECRET)return cleanJson(res,401,{ok:false});
  try{
    const sql=await database();
    await sql`UPDATE mylook_sessions SET state='expired' WHERE expires_at<=now() AND state NOT IN ('expired','deleted')`;
    const rows=await sql`SELECT s.id FROM mylook_sessions s WHERE state IN ('expired','deleted') AND (photo_key IS NOT NULL OR EXISTS(SELECT 1 FROM mylook_jobs j WHERE j.session_id=s.id AND j.result_key IS NOT NULL)) LIMIT 80`;
    let cleared=0;
    for(const r of rows){try{await eraseSession(sql,r.id,privateDelete);cleared++;}catch(e){console.error("My Look cleanup retry needed");}}
    await sql`DELETE FROM mylook_daily_limits WHERE day<current_date-7`;
    // Retain only minimal payment audit rows for follow-up. No photos or customer contact data.
    return cleanJson(res,200,{ok:true,cleared,remaining:rows.length-cleared});
  } catch(e){return cleanJson(res,503,{ok:false});}
}
