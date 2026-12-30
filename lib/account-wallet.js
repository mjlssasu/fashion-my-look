import { randomUUID } from "node:crypto";
import { AppError, insist, UUID, token, digest, sessionRoom, validateChoice, ipBucket, numberLimit } from "./core.js";
import { walletMode } from "./customer-auth.js";
import { requireAccount, walletBalance, viewSession, reserveDaily } from "./db.js";
import { catalog, paymentCart } from "./shopify.js";
import { decodePhoto, privatePut, privateRead, privateDelete } from "./media.js";
import { inspectPhoto } from "./ai.js";

const HOLD_HOURS=48;

export async function accountPasses(sql,req,c){
  const owner=await requireAccount(sql,req,c.brand);
  const rows=await sql`
    SELECT * FROM mylook_sessions
    WHERE brand=${c.brand} AND customer_gid=${owner.customerId}
      AND expires_at>now() AND photo_key IS NOT NULL
      AND state IN ('paid','approved','checkout','checkout_creating')
    ORDER BY created_at DESC LIMIT 100
  `;
  return {
    ok:true,
    creditsRemaining:await walletBalance(sql,c.brand,owner.customerId),
    passes:await Promise.all(rows.map(async s=>({
      room:s.id,session:(await viewSession(sql,s,req)).session
    })))
  };
}

async function lookup(sql,c,owner,id){
  const [s]=await sql`
    SELECT * FROM mylook_sessions
    WHERE id=${id}::uuid AND brand=${c.brand}
      AND customer_gid=${owner.customerId}
      AND expires_at>now() AND state NOT IN ('deleted','expired')
  `;
  return s||null;
}

async function checkPhoto(sql,req,c,body){
  insist(body.adult===true&&body.consent===true,400,
    "Confirm that you are 18 or over, using your own photo and consent to AI processing.");
  const bytes=await decodePhoto(body.photo);
  const ip=ipBucket(req,process.env.APP_SESSION_SECRET);
  insist(await reserveDaily(sql,ip,1,numberLimit(process.env.MAX_PHOTO_CHECKS_PER_IP_DAY,5)),
    429,"Too many photo checks. You can still use your saved photo.");
  insist(await reserveDaily(sql,"checks-global",1,numberLimit(process.env.MAX_PHOTO_CHECKS_PER_DAY,80)),
    429,"Photo checking capacity reached. You can still use your saved photo.");
  return {bytes,checked:await inspectPhoto(bytes,c.language)};
}

async function reserveGeneration(sql,n){
  insist(await reserveDaily(sql,"reserved-generations",2*n,
    numberLimit(process.env.MAX_RESERVED_LOOKS_PER_DAY,120)),
    429,"Today's try-on capacity is reached. No credits have been spent.");
}

// An account-funded batch gets its own session, with no connection to a
// legacy purchase's fixed job slots. The credit debit and jobs commit together.
export async function prepareWallet(sql,req,c,body,source=null){
  insist(walletMode(c.brand),403,"Account wallet is not enabled.");
  const owner=await requireAccount(sql,req,c.brand);
  if(source){
    insist(source.customer_gid===owner.customerId&&source.state==="paid"&&source.photo_key,403,
      "Your saved photo is unavailable. Upload a new photo.");
    insist(typeof body.requestId==="string"&&UUID.test(body.requestId),400,"Invalid try-on request.");
  }
  const id=(source?body.requestId:sessionRoom(req,c.brand)||randomUUID()).toLowerCase();
  const replay=await lookup(sql,c,owner,id);
  if(replay)return {...await viewSession(sql,replay,req),accepted:true};

  const chosen=validateChoice(body.variantIds,await catalog(c));
  const balance=await walletBalance(sql,c.brand,owner.customerId);
  const useCredits=balance>0;
  if(!useCredits)insist(body.buyMore===true,409,"You have no remaining try-ons. Select Buy 3 more before opening a payment.");
  if(useCredits)insist(chosen.length<=balance,409,"Select no more than your remaining try-ons.");
  if(!useCredits){
    const [waiting]=await sql`SELECT id FROM mylook_sessions
      WHERE brand=${c.brand} AND customer_gid=${owner.customerId}
        AND state IN ('checkout','checkout_creating') AND expires_at>now()
      LIMIT 1`;
    insist(!waiting,409,"A previous payment is awaiting confirmation. Check it before buying again.");
  }

  const replacement=body.photo!==undefined;
  let bytes,checked,expiresAt;
  if(source&&!replacement){
    insist(Date.parse(source.expires_at)>Date.now()+(useCredits?5:30)*60*1000,410,"Your saved photo has expired.");
    bytes=await privateRead(source.photo_key);
    checked={...source.photo_check};
    expiresAt=new Date(Math.min(Date.parse(source.expires_at),Date.now()+HOLD_HOURS*3600000)).toISOString();
  }else{
    const prepared=await checkPhoto(sql,req,c,body);
    bytes=prepared.bytes;checked=prepared.checked;
    if(!checked.accepted)return {ok:true,accepted:false,message:checked.message};
    expiresAt=new Date(Date.now()+HOLD_HOURS*3600000).toISOString();
  }
  if(useCredits)await reserveGeneration(sql,chosen.length);
  checked={...checked,passCapacityReserved:useCredits};
  const key=await privatePut("mylook/"+c.brand+"/"+id+"/source-"+randomUUID()+".jpg",bytes);
  const paymentRef=randomUUID();
  const secret=token();
  try{
    const queries=[];
    if(useCredits)queries.push(sql`
      SELECT mylook_apply_credit_event(
        ${c.brand},${owner.customerId},${"session:"+id},'spend',${-chosen.length}::integer
      )
    `);
    queries.push(sql`
      INSERT INTO mylook_sessions(
        id,brand,token_hash,payment_ref,state,photo_key,photo_check,
        customer_gid,uses_account_credits,expires_at
      )
      VALUES(
        ${id}::uuid,${c.brand},${digest(secret)},${paymentRef}::uuid,
        ${useCredits?"paid":"approved"},${key},${JSON.stringify(checked)}::jsonb,
        ${owner.customerId},true,${expiresAt}::timestamptz
      )
    `);
    for(const [i,p] of chosen.entries())queries.push(sql`
      INSERT INTO mylook_jobs(id,session_id,sort_order,product,engine)
      VALUES(${randomUUID()}::uuid,${id}::uuid,${i},${JSON.stringify(p)}::jsonb,
        ${checked.complex?"nano":"fashn"})
    `);
    await sql.transaction(queries);
  }catch(e){
    // A lost response can follow a committed transaction. Never remove its source.
    try{
      const existing=await lookup(sql,c,owner,id);
      if(existing){
        if(existing.photo_key!==key)await privateDelete([key]).catch(()=>{});
        return {...await viewSession(sql,existing,req),accepted:true};
      }
      await privateDelete([key]).catch(()=>{});
    }catch{}
    if(e?.message?.includes("Insufficient My Look credits"))
      throw new AppError(409,"Your credits were used in another tab. Refresh before trying again.");
    throw e;
  }
  const s=await lookup(sql,c,owner,id);
  insist(s,503,"Your try-on is being saved. Refresh before trying again.");
  return {...await viewSession(sql,s,req),accepted:true};
}

// An approved checkout might have been created before credits arrived.
// Re-check the wallet under a lock; never open payment with a positive balance.
export async function walletCheckout(sql,req,c,s){
  const owner=await requireAccount(sql,req,c.brand);
  insist(s.customer_gid===owner.customerId&&s.uses_account_credits&&!s.credit_migrated_at,
    403,"This checkout is not available.");
  if(s.state==="paid")return await viewSession(sql,s,req);
  if(s.state==="checkout"&&s.checkout_url){
    insist(await walletBalance(sql,c.brand,owner.customerId)===0,409,"You now have credits available. Do not pay again. Return to your fitting room.");
    return {ok:true,checkoutUrl:s.checkout_url};
  }
  insist(s.state==="approved",409,"Your payment is already being prepared. Check its status.");
  const jobs=await sql`SELECT id FROM mylook_jobs WHERE session_id=${s.id}::uuid`;
  insist(jobs.length>=1&&jobs.length<=3,400,"Choose up to three garments.");
  const n=jobs.length;
  const balance=await walletBalance(sql,c.brand,owner.customerId);
  if(balance>0){
    insist(n<=balance,409,"You have credits available. Choose fewer looks instead of paying again.");
    await reserveGeneration(sql,n);
    await sql.transaction([
      sql`SELECT id FROM mylook_sessions WHERE id=${s.id}::uuid FOR UPDATE`,
      sql`SELECT mylook_apply_credit_event(
        ${c.brand},${owner.customerId},${"session:"+s.id},'spend',${-n}::integer)
        FROM mylook_sessions WHERE id=${s.id}::uuid AND state='approved'
          AND expires_at>now() AND photo_key IS NOT NULL`,
      sql`UPDATE mylook_sessions s SET state='paid',
        photo_check=photo_check||'{"passCapacityReserved":true}'::jsonb
        WHERE id=${s.id}::uuid AND state='approved' AND EXISTS (
          SELECT 1 FROM mylook_customer_credit_events e
          WHERE e.brand=s.brand AND e.customer_gid=s.customer_gid
            AND e.event_key='session:'||s.id::text AND e.kind='spend'
            AND e.credit_change=${-n}::integer)`
    ]);
    const fresh=await lookup(sql,c,owner,s.id);
    insist(fresh?.state==="paid",409,"Your payment or credit balance changed. Refresh.");
    return await viewSession(sql,fresh,req);
  }

  const results=await sql.transaction([
    sql`SELECT id FROM mylook_sessions WHERE id=${s.id}::uuid FOR UPDATE`,
    sql`INSERT INTO mylook_customer_wallets(brand,customer_gid)
      VALUES(${c.brand},${owner.customerId}) ON CONFLICT DO NOTHING`,
    sql`SELECT credits_remaining FROM mylook_customer_wallets WHERE brand=${c.brand}
      AND customer_gid=${owner.customerId} FOR UPDATE`,
    sql`UPDATE mylook_sessions s SET state='checkout_creating'
      WHERE id=${s.id}::uuid AND state='approved'
        AND expires_at>now()+interval '30 minutes'
        AND photo_key IS NOT NULL
        AND EXISTS(SELECT 1 FROM mylook_customer_wallets w
          WHERE w.brand=s.brand AND w.customer_gid=s.customer_gid AND w.credits_remaining=0)
        AND NOT EXISTS(SELECT 1 FROM mylook_sessions other
          WHERE other.brand=s.brand AND other.customer_gid=s.customer_gid AND other.id<>s.id
            AND other.state IN ('checkout','checkout_creating') AND other.expires_at>now())
      RETURNING id`
  ]);
  insist(results[3].length,409,"Your balance or payment status changed. Refresh before paying.");
  try{
    await reserveGeneration(sql,n);
    const url=await paymentCart(c,s.payment_ref);
    const updated=await sql`UPDATE mylook_sessions
      SET state='checkout',checkout_url=${url},
          photo_check=photo_check||'{"passCapacityReserved":true}'::jsonb
      WHERE id=${s.id}::uuid AND state='checkout_creating' AND expires_at>now()
      RETURNING id`;
    insist(updated.length,409,"Your fitting session expired. Start again.");
    return {ok:true,checkoutUrl:url};
  }catch(e){
    await sql`UPDATE mylook_sessions SET state='approved'
      WHERE id=${s.id}::uuid AND state='checkout_creating'`;
    throw e;
  }
}
































































Response complete
