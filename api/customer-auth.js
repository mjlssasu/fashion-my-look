import { database, reserveDaily } from "../lib/db.js";
import { cleanJson, safeError, insist, ipBucket } from "../lib/core.js";
import { testAccess } from "../lib/test-access.js";
import {
  verifiedPaidOrderIds,
  linkLegacyOrders,
  legacyCreditPreview
} from "../lib/customer-orders.js";
import {
  accountConfig, getCustomerAccount, revokeCustomerAccount, issueCustomerAccount, walletMode,
  safeReturn, returnUrl, randomToken, hashToken, isSecret,
  oauthCookieName, readCookie, writeCookie, OAUTH_AGE,
  discoverCustomerEndpoints, authorizationUrl, exchangeCode, verifiedShopifyCustomer,
} from "../lib/customer-auth.js";

function redirect(res, href) {
  res.setHeader("Location",href);
  return res.status(303).end();
}

// Read the balance only for the customer established by the server-side cookie.
// Do not enable purchases or spending until the fitting-room flow is connected.
export async function accountStatus(sql, req, brand) {
  const customer = await getCustomerAccount(sql, req, brand);
  if (!customer) {
    return {ok:true,brand,signedIn:false,creditsRemaining:null,walletConnected:true};
  }

  const [wallet] = await sql`
    SELECT credits_remaining
    FROM mylook_customer_wallets
    WHERE brand=${brand}
    AND customer_gid=${customer.customerId}
  `;

  const creditsRemaining = wallet ? Number(wallet.credits_remaining) : 0;
  insist(
    Number.isSafeInteger(creditsRemaining) && creditsRemaining >= 0,
    503,
    "Your credit balance is temporarily unavailable."
  );

  const previous = await legacyCreditPreview(
    sql, brand, customer.customerId
  );

  return {
    ok:true,
    brand,
    signedIn:true,
    creditsRemaining,
    walletConnected:true,
    creditSystemReady:walletMode(brand),
    ...previous
  };
}

export default async function handler(req,res) {
  res.setHeader("Cache-Control","no-store, private");
  res.setHeader("Referrer-Policy","no-referrer");
  res.setHeader("X-Content-Type-Options","nosniff");
  res.setHeader("X-Frame-Options","DENY");
  res.setHeader("X-Robots-Tag","noindex, nofollow");

  const q=req.query||{};
  let brand=null;

  try {
    // The registered callback URI carries only Shopify's authorization response.
    // Brand and return-to-product path come exclusively from our one-time state.
    if (req.method==="GET"&&(q.code!==undefined||q.error!==undefined||q.state!==undefined)) {
      insist(isSecret(q.state),400,"This sign-in has expired. Return to the fitting room and try again.");
      const cookieName=oauthCookieName(q.state);
      const browser=readCookie(req,cookieName);
      insist(browser,400,"This sign-in has expired. Return to the fitting room and try again.");

      const sql=await database();
      const stateHash=hashToken(q.state),browserHash=hashToken(browser);
      const [candidate]=await sql`
        SELECT brand FROM mylook_customer_oauth_states
        WHERE state_hash=${stateHash} AND browser_hash=${browserHash}
        AND expires_at>now()
      `;
      insist(candidate,400,"This sign-in has expired. Return to the fitting room and try again.");
      brand=candidate.brand;
      const c=accountConfig(brand);
      if(!testAccess(req,res,c,"customer-auth"))return;

      // Claim and remove the state atomically: replayed callbacks cannot sign in.
      const [state]=await sql`
        DELETE FROM mylook_customer_oauth_states
        WHERE state_hash=${stateHash} AND browser_hash=${browserHash}
        AND expires_at>now()
        RETURNING brand,verifier,return_path,test_mode
      `;
      insist(state,400,"This sign-in has expired. Return to the fitting room and try again.");
      writeCookie(res,cookieName,"",0);

      if(q.error!==undefined){
        if(state.test_mode)return cleanJson(res,400,{ok:false,error:"Shopify sign-in was cancelled."});
        return redirect(res,returnUrl(c,state.return_path,true));
      }

      try{
        const endpoints=await discoverCustomerEndpoints(c);
        const access=await exchangeCode(c,endpoints,q.code,state.verifier);
        const customerId=await verifiedShopifyCustomer(c,endpoints,access);
        // Test sign-ins preview verified orders; live wallet sign-ins migrate
        // previously purchased unused credits exactly once.
        if (brand === "essex" && (state.test_mode || walletMode(brand))) {
          const verified = await verifiedPaidOrderIds(
            c, endpoints, access, customerId
          );
          insist(verified.complete,502,"Shopify order verification is incomplete.");
          await linkLegacyOrders(sql,brand,customerId,verified.orderIds);
          if(walletMode(brand)){
            await sql`
              SELECT mylook_migrate_verified_credits(
                ${brand},${customerId},ARRAY(SELECT value FROM jsonb_array_elements_text(${JSON.stringify(verified.orderIds)}::jsonb))
              )
            `;
          }
        }
        // Shopify access/refresh/ID tokens are not saved.
        await issueCustomerAccount(sql,req,res,brand,customerId);
      }catch(e){
        if(state.test_mode)throw e;
        return redirect(res,returnUrl(c,state.return_path,true));
      }

      if(state.test_mode){
        return redirect(res,c.origin+"/api/customer-auth?brand="+brand+"&op=status");
      }
      return redirect(res,returnUrl(c,state.return_path));
    }

    brand=typeof q.brand==="string"?q.brand:null;
    insist(brand==="essex"||brand==="ljp",400,"Unknown store.");
    const c=accountConfig(brand);
    if(!testAccess(req,res,c,"customer-auth"))return;
    const op=typeof q.op==="string"?q.op:"status";

    if(req.method==="GET"&&op==="status"){
      const sql=await database();
      return cleanJson(res,200,await accountStatus(sql,req,brand));
    }

    if(req.method==="GET"&&op==="login"){
      const sql=await database();
      insist(String(process.env.APP_SESSION_SECRET||"").length>=32,503,"Account protection is not configured.");
      const bucket=ipBucket(req,process.env.APP_SESSION_SECRET)+":account-login";
      insist(await reserveDaily(sql,bucket,1,100),429,"Too many sign-in requests. Please try later.");
      const endpoints=await discoverCustomerEndpoints(c);
      const state=randomToken(),browser=randomToken(),verifier=randomToken();
      const path=safeReturn(c,q);
      // Keep temporary credentials and expired login sessions short-lived.
      await sql.transaction([
        sql`DELETE FROM mylook_customer_oauth_states WHERE expires_at<=now()`,
        sql`DELETE FROM mylook_customer_sessions WHERE expires_at<=now()`,
        sql`INSERT INTO mylook_customer_oauth_states(state_hash,browser_hash,brand,verifier,return_path,test_mode)
          VALUES(${hashToken(state)},${hashToken(browser)},${brand},${verifier},${path},${q.test==="1"})`
      ]);
      writeCookie(res,oauthCookieName(state),browser,OAUTH_AGE);
      return redirect(res,authorizationUrl(c,endpoints,state,verifier));
    }

    if(req.method==="POST"&&op==="logout"){
      insist(req.headers.origin===c.origin,403,"Invalid request origin.");
      const sql=await database();
      await revokeCustomerAccount(sql,req,res,brand);
      return cleanJson(res,200,{ok:true,signedIn:false});
    }

    return cleanJson(res,405,{ok:false,error:"Unsupported account action."});
  }catch(e){
    // Never log OAuth codes, tokens, customer identifiers or Shopify response bodies.
    return safeError(res,e,x=>String(x));
  }
}

















































Response complete
