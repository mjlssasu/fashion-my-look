import { createHash, randomBytes } from "node:crypto";
import { config as shopConfig } from "./config.js";
import { insist } from "./core.js";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export const CUSTOMER_GID = /^gid:\/\/shopify\/Customer\/[0-9]+$/;
export const ACCOUNT_AGE = 86400;
export const OAUTH_AGE = 600;

export const randomToken = () =>
  randomBytes(32).toString("base64url");

export const hashToken = value =>
  createHash("sha256").update(value).digest("hex");

export const challenge = verifier =>
  createHash("sha256").update(verifier).digest("base64url");

export const isSecret = value =>
  typeof value === "string" && TOKEN.test(value);

export function brandPrefix(brand) {
  insist(
    brand === "essex" || brand === "ljp",
    400,
    "Unknown store."
  );

  return brand === "essex" ? "ESSEX_" : "LJP_";
}

export function accountConfigured(brand, env = process.env) {
  const prefix = brandPrefix(brand);

  return !!env[prefix + "CUSTOMER_ACCOUNT_CLIENT_ID"] &&
    !!env[prefix + "CUSTOMER_ACCOUNT_SHOP_ID"];
}

export function accountConfig(brand, env = process.env) {
  const prefix = brandPrefix(brand);
  const c = shopConfig(brand, env);

  const clientId = String(
    env[prefix + "CUSTOMER_ACCOUNT_CLIENT_ID"] || ""
  ).trim();

  const shopId = String(
    env[prefix + "CUSTOMER_ACCOUNT_SHOP_ID"] || ""
  ).trim();

  insist(
    /^[A-Za-z0-9_-]{20,128}$/.test(clientId) &&
    /^[0-9]{5,24}$/.test(shopId),
    503,
    "Shopify customer login is not configured."
  );

  insist(
    /^[-a-z0-9]+\.myshopify\.com$/.test(c.shop),
    503,
    "Shopify store is not configured."
  );

  let origin;

  try {
    origin = new URL(c.origin);
  } catch {
    insist(false, 503, "My Look origin is not configured.");
  }

  insist(
    origin.protocol === "https:" &&
    origin.origin === c.origin &&
    !origin.username &&
    !origin.password,
    503,
    "My Look origin is not configured."
  );

  return {
    ...c,
    clientId,
    shopId,
    callback: c.origin + "/api/customer-auth",
    accountPath: brand === "essex" ? "/essex-couture" : "/"
  };
}

export function safeReturn(c, query = {}) {
  const url = new URL(c.accountPath, c.origin);

  if (
    typeof query.variant === "string" &&
    /^[0-9]{1,24}$/.test(query.variant)
  ) {
    url.searchParams.set("variant", query.variant);
  }

  if (query.view === "all-library") {
    url.searchParams.set("view", "all-library");
  }

  return url.pathname + url.search;
}

export function returnUrl(c, path, error = false) {
  const u = new URL(
    String(path || c.accountPath),
    c.origin
  );

  insist(
    u.origin === c.origin &&
    u.pathname === c.accountPath,
    400,
    "Invalid return page."
  );

  const sanitized = new URL(
    safeReturn(c, Object.fromEntries(u.searchParams)),
    c.origin
  );

  if (error) {
    sanitized.searchParams.set("auth_error", "1");
  }

  return sanitized.href;
}

export function walletMode(brand, env = process.env) {
  return brand === "essex" &&
    env.ESSEX_ACCOUNT_CREDITS === "true";
}

export function accountCookieName(brand) {
  brandPrefix(brand);

  return (
    walletMode(brand)
      ? "__Host-mylook-wallet-account-"
      : "__Host-mylook-account-"
  ) + brand;
}

export function oauthCookieName(state) {
  insist(
    isSecret(state),
    400,
    "Invalid sign-in session."
  );

  return "__Host-mylook-oauth-" + state.slice(0, 16);
}

export function readCookie(req, name) {
  const value = String(req.headers?.cookie || "")
    .split(";")
    .map(x => x.trim())
    .find(x => x.startsWith(name + "="))
    ?.slice(name.length + 1);

  return isSecret(value) ? value : null;
}

export function writeCookie(res, name, value, age) {
  const old = res.getHeader("Set-Cookie");

  const rows = Array.isArray(old)
    ? old.slice()
    : old
      ? [String(old)]
      : [];

  rows.push(
    name + "=" + value +
    "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
    age
  );

  res.setHeader("Set-Cookie", rows);
}

export async function getCustomerAccount(sql, req, brand) {
  const raw = readCookie(req, accountCookieName(brand));

  if (!raw) return null;

  const [row] = await sql`
    SELECT customer_gid, expires_at
    FROM mylook_customer_sessions
    WHERE brand=${brand}
    AND token_hash=${hashToken(raw)}
    AND expires_at>now()
  `;

  if (!row || !CUSTOMER_GID.test(row.customer_gid)) {
    return null;
  }

  return {
    brand,
    customerId: row.customer_gid,
    expiresAt: row.expires_at
  };
}

export async function revokeCustomerAccount(
  sql, req, res, brand
) {
  const name = accountCookieName(brand);
  const raw = readCookie(req, name);

  if (raw) {
    await sql`
      DELETE FROM mylook_customer_sessions
      WHERE brand=${brand}
      AND token_hash=${hashToken(raw)}
    `;
  }

  writeCookie(res, name, "", 0);
}

export async function issueCustomerAccount(
  sql, req, res, brand, customerId
) {
  insist(
    CUSTOMER_GID.test(customerId),
    502,
    "Could not verify your Shopify account."
  );

  const name = accountCookieName(brand);
  const previous = readCookie(req, name);
  const raw = randomToken();

  await sql.transaction([
    ...(previous ? [
      sql`
        DELETE FROM mylook_customer_sessions
        WHERE brand=${brand}
        AND token_hash=${hashToken(previous)}
      `
    ] : []),

    sql`
      INSERT INTO mylook_customer_sessions
      (brand, token_hash, customer_gid)
      VALUES
      (${brand}, ${hashToken(raw)}, ${customerId})
    `
  ]);

  writeCookie(res, name, raw, ACCOUNT_AGE);
}

function secureUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    insist(
      false,
      502,
      "Shopify returned an invalid account endpoint."
    );
  }

  insist(
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash,
    502,
    "Shopify returned an invalid account endpoint."
  );

  return url;
}

export function validateOAuthEndpoint(value, c, action) {
  const url = secureUrl(value);

  const expected =
    "/authentication/" + c.shopId + "/oauth/" + action;

  insist(
    url.hostname === "shopify.com" &&
    url.pathname === expected,
    502,
    "The Shopify account endpoint does not match this store."
  );

  return url.href;
}

export function validateGraphqlEndpoint(value, c) {
  const url = secureUrl(value);

  const expected = new RegExp(
    "^/" +
    c.shopId +
    "/account/customer/api/20[0-9]{2}-(01|04|07|10)/graphql$"
  );

  insist(
    url.hostname === "shopify.com" &&
    expected.test(url.pathname),
    502,
    "The Shopify customer API endpoint does not match this store."
  );

  return url.href;
}

async function jsonRequest(
  url, options, error, request = fetch
) {
  let r;
  let data;

  try {
    r = await request(url, {
      ...options,
      redirect: options.redirect || "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Accept: "application/json",
        "User-Agent": "MyLookCustomerAccounts/1.0",
        ...(options.headers || {})
      }
    });

    data = await r.json();
  } catch {
    insist(false, 502, error);
  }

  insist(
    r.ok && data && typeof data === "object",
    502,
    error
  );

  return data;
}

export async function discoverCustomerEndpoints(
  c, request = fetch
) {
  const base = "https://" + c.shop;

  const [oauth, api] = await Promise.all([

    jsonRequest(
      base + "/.well-known/openid-configuration",
      { redirect: "follow" },
      "Shopify account discovery is unavailable.",
      request
    ),

    jsonRequest(
      base + "/.well-known/customer-account-api",
      { redirect: "follow" },
      "Shopify customer API discovery is unavailable.",
      request
    )

  ]);

  return {
    authorize: validateOAuthEndpoint(
      oauth.authorization_endpoint,
      c,
      "authorize"
    ),

    token: validateOAuthEndpoint(
      oauth.token_endpoint,
      c,
      "token"
    ),

    graphql: validateGraphqlEndpoint(
      api.graphql_api,
      c
    )
  };
}

export function authorizationUrl(
  c, endpoints, state, verifier
) {
  const u = new URL(
    validateOAuthEndpoint(
      endpoints.authorize,
      c,
      "authorize"
    )
  );

  u.search = new URLSearchParams({
    scope: "openid email customer-account-api:full",
    client_id: c.clientId,
    response_type: "code",
    redirect_uri: c.callback,
    state,
    code_challenge: challenge(verifier),
    code_challenge_method: "S256"
  }).toString();

  return u.href;
}

export async function exchangeCode(
  c, endpoints, code, verifier, request = fetch
) {
  insist(
    typeof code === "string" &&
    code.length >= 1 &&
    code.length <= 4096 &&
    isSecret(verifier),
    400,
    "Invalid Shopify sign-in response."
  );

  const data = await jsonRequest(

    validateOAuthEndpoint(
      endpoints.token,
      c,
      "token"
    ),

    {
      method: "POST",

      headers: {
        "Content-Type":
          "application/x-www-form-urlencoded"
      },

      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: c.clientId,
        redirect_uri: c.callback,
        code,
        code_verifier: verifier
      }).toString()
    },

    "Shopify could not complete the sign-in. Please try again.",
    request
  );

  insist(
    typeof data.access_token === "string" &&
    data.access_token.length > 10 &&
    data.access_token.length < 32000,
    502,
    "Shopify did not return a usable account token."
  );

  return data.access_token;
}

export async function verifiedShopifyCustomer(
  c, endpoints, accessToken, request = fetch
) {
  const data = await jsonRequest(

    validateGraphqlEndpoint(
      endpoints.graphql,
      c
    ),

    {
      method: "POST",

      headers: {
        "Content-Type": "application/json",
        Authorization: accessToken
      },

      body: JSON.stringify({
        query: "query MyLookCustomer { customer { id } }"
      })
    },

    "Shopify could not verify your customer account.",
    request
  );

  const id = data.data?.customer?.id;

  insist(
    !data.errors?.length &&
    typeof id === "string" &&
    CUSTOMER_GID.test(id),
    502,
    "Shopify did not return a verified customer."
  );

  return id;
}
