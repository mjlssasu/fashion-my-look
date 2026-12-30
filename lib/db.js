import { translate } from "./i18n.js";
import { digest, getToken, insist, numberLimit, sessionRoom } from "./core.js";
import { getCustomerAccount, walletMode } from "./customer-auth.js";
export async function database() {
  const {neon}=await import("@neondatabase/serverless");
  return neon(process.env.DATABASE_URL);
}
export async function walletBalance(sql,brand,customerId){
  const [w]=await sql`
    SELECT credits_remaining FROM mylook_customer_wallets
    WHERE brand=${brand} AND customer_gid=${customerId}
  `;
  const n=Number(w?.credits_remaining??0);
  insist(Number.isSafeInteger(n)&&n>=0,503,"Your credit balance is temporarily unavailable.");
  return n;
}
export async function requireAccount(sql,req,brand){
  const account=await getCustomerAccount(sql,req,brand);
  insist(account,401,"Sign in to your Shopify account to use your try-ons.");
  return account;
}
export async function session(sql,req,brand,required=true) {
  if(walletMode(brand)){
    const customer=await requireAccount(sql,req,brand);
    const scope=sessionRoom(req,brand);
    let s=null;
    if(scope){
      [s]=await sql`SELECT * FROM mylook_sessions
        WHERE brand=${brand} AND customer_gid=${customer.customerId}
        AND id=${scope}::uuid AND expires_at>now()
        AND state NOT IN ('deleted','expired')`;
    }
    if(!scope&&!s){
      const t=getToken(req,brand);
      if(t)[s]=await sql`SELECT * FROM mylook_sessions
        WHERE brand=${brand} AND customer_gid=${customer.customerId}
        AND token_hash=${digest(t)} AND expires_at>now()
        AND state NOT IN ('deleted','expired')`;
    }
    insist(s||!required,401,"This fitting session has expired. Your account credits are kept.");
    return s||null;
  }
  const token=getToken(req,brand);
  if(!token){insist(!required,401,"Votre session a expiré. Recommencez.");return null;}
  const [s]=await sql`SELECT * FROM mylook_sessions WHERE brand=${brand} AND token_hash=${digest(token)} AND expires_at>now() AND state NOT IN ('deleted','expired')`;
  insist(s||!required,401,"Votre session a expiré. Recommencez.");
  return s||null;
}
export async function reserveDaily(sql,bucket,amount,limit) {
  if(amount>limit)return false;
  const rows=await sql`INSERT INTO mylook_daily_limits(day,bucket,used) VALUES(current_date,${bucket},${amount})
  ON CONFLICT(day,bucket) DO UPDATE SET used=mylook_daily_limits.used+EXCLUDED.used
  WHERE mylook_daily_limits.used+EXCLUDED.used<=${limit} RETURNING used`;
  return rows.length===1;
}
function publicProduct(product){
  const {_sourcePhotoKey,...visible}=product;
  return visible;
}
export async function viewSession(sql,s,req=null){
  const jobs=await sql`SELECT id,sort_order,product,state,attempts,result_key,message FROM mylook_jobs WHERE session_id=${s.id}::uuid ORDER BY sort_order`;
  const accountMode=walletMode(s.brand)&&!!s.customer_gid;
  const room=accountMode?s.id:sessionRoom(req,s.brand);
  const remaining=accountMode?await walletBalance(sql,s.brand,s.customer_gid):null;
  const roomQuery=room?"&room="+encodeURIComponent(room):"";
  return {ok:true,session:{brand:s.brand,state:s.state,expiresAt:s.expires_at,check:s.photo_check,checkoutUrl:s.state==="checkout"?s.checkout_url:null,
    ...(accountMode?{room:s.id,accountCredits:true,createdAt:s.created_at,creditsRemaining:remaining,hasPhoto:!!s.photo_key}:s.brand==="essex"?{creditsRemaining:s.state==="paid"&&s.paid_order_id&&s.photo_key?Math.max(0,3-jobs.length):0,
      hasPhoto:!!s.photo_key}:{}),
    jobs:jobs.map(j=>({id:j.id,product:publicProduct(j.product),state:j.state,attempts:j.attempts,message:translate(j.message,s.brand==="essex"?"en":"fr"),
      resultUrl:j.result_key?"/api/my-look?brand="+s.brand+"&op=result&id="+j.id+roomQuery:null}))}};
}
export async function eraseSession(sql,id,privateDelete) {
  const [s]=await sql`SELECT photo_key FROM mylook_sessions WHERE id=${id}::uuid`;
  const jobs=await sql`SELECT result_key,product->>'_sourcePhotoKey' AS source_key FROM mylook_jobs WHERE session_id=${id}::uuid`;
  await privateDelete([s?.photo_key,...jobs.flatMap(j=>[j.source_key,j.result_key])]);
  await sql`UPDATE mylook_sessions SET photo_key=NULL,checkout_url=NULL WHERE id=${id}::uuid`;
  await sql`UPDATE mylook_jobs SET result_key=NULL,provider_id=NULL,product=product-'_sourcePhotoKey' WHERE session_id=${id}::uuid`;
}

















































Response complete
