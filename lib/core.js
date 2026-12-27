import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const PRICE_CENTS = 199;
export const MAX_LOOKS = 3;
export const MAX_ATTEMPTS = 2;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GID = /^gid:\/\/shopify\/ProductVariant\/([0-9]+)$/;

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function insist(condition, status, message) {
  if (!condition) {
    throw new AppError(status, message);
  }
}

/* INDEPENDENT ESSEX COUTURE SESSIONS */

export function sessionRoom(req, brand) {

  if (brand !== "essex") return null;

  const value = req?.query?.room;

  if (value === undefined) return null;

  insist(
    typeof value === "string" && UUID.test(value),
    400,
    "Session invalide."
  );

  return value.toLowerCase();
}

export function cookieName(brand, room = null) {

  insist(
    brand === "ljp" || brand === "essex",
    400,
    "Boutique inconnue."
  );

  if (room !== null) {

    insist(
      brand === "essex" &&
      typeof room === "string" &&
      UUID.test(room),
      400,
      "Session invalide."
    );

    return "mylook_session_" + brand + "_" + room.toLowerCase();
  }

  return "mylook_session_" + brand;
}

export function cents(value) {

  const s = String(value ?? "");

  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) return null;

  const [whole, fraction = ""] = s.split(".");

  return Number(whole) * 100 +
    Number((fraction + "00").slice(0, 2));
}

export function token() {
  return randomBytes(32).toString("base64url");
}

export function digest(t) {
  return createHash("sha256").update(t).digest("hex");
}

/* SESSION SECURITY */

export function getToken(req, brand) {

  const COOKIE_NAME = cookieName(
    brand,
    sessionRoom(req, brand)
  );

  const t = String(req.headers.cookie || "")
    .split(";")
    .map(x => x.trim())
    .find(x => x.startsWith(COOKIE_NAME + "="))
    ?.slice(COOKIE_NAME.length + 1);

  return /^[A-Za-z0-9_-]{43}$/.test(t || "")
    ? t
    : null;
}

export function cookie(
  res,
  brand,
  value,
  age = 86400,
  req = null
) {

  const COOKIE_NAME = cookieName(
    brand,
    sessionRoom(req, brand)
  );

  const item =
    COOKIE_NAME + "=" + value +
    "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" +
    age;

  const previous = res.getHeader?.("Set-Cookie");

  res.setHeader("Set-Cookie", [
    ...(previous
      ? Array.isArray(previous)
        ? previous
        : [previous]
      : []),
    item
  ]);
}

/* RATE LIMITS */

export function ipBucket(req, secret) {

  let ip = String(
    req.headers["x-vercel-forwarded-for"] ||
    req.headers["x-forwarded-for"] ||
    "unknown"
  ).split(",")[0].trim();

  return "check-ip:" +
    createHmac("sha256", secret)
      .update(ip)
      .digest("hex");
}

/* SHOPIFY WEBHOOK SECURITY */

export function verifyHmac(raw, supplied, secret) {

  if (!secret || typeof supplied !== "string") {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(raw)
    .digest();

  let actual;

  try {

    actual = Buffer.from(supplied, "base64");

  } catch {

    return false;
  }

  return actual.length === expected.length &&
    timingSafeEqual(actual, expected);
}

/* SHOPIFY PAYMENT VALIDATION */

export function parsePayment(
  order,
  passVariantId,
  currency,
  priceCents
) {

  if (
    !["EUR", "GBP"].includes(currency) ||
    !Number.isInteger(priceCents) ||
    priceCents <= 0 ||
    !/^\d+$/.test(String(passVariantId || ""))
  ) {
    return null;
  }

  if (
    !order ||
    order.financial_status !== "paid" ||
    order.cancelled_at ||
    order.currency !== currency ||
    (
      order.presentment_currency &&
      order.presentment_currency !== currency
    )
  ) {
    return null;
  }

  if (!/^\d+$/.test(String(order.id || ""))) {
    return null;
  }

  const items = (order.line_items || [])
    .filter(
      x => String(x.variant_id) === String(passVariantId)
    );

  if (items.length !== 1) return null;

  const item = items[0];

  if (
    item.quantity !== 1 ||
    item.requires_shipping === true ||
    cents(item.price) !== priceCents ||
    cents(item.total_discount || "0") !== 0 ||
    (item.discount_allocations || [])
      .some(d => cents(d.amount) !== 0)
  ) {
    return null;
  }

  const ref = (item.properties || [])
    .filter(p => p.name === "_mylook_ref");

  if (
    ref.length !== 1 ||
    !UUID.test(String(ref[0].value || ""))
  ) {
    return null;
  }

  return {
    orderId: String(order.id),
    ref: ref[0].value
  };
}

/* PRODUCT SELECTION VALIDATION */

export function validateChoice(ids, items) {

  insist(
    Array.isArray(ids) &&
    ids.length >= 1 &&
    ids.length <= MAX_LOOKS &&
    new Set(ids).size === ids.length,
    400,
    "Choisissez entre 1 et 3 modèles différents."
  );

  const found = ids.map(
    id => items.find(x => x.id === id)
  );

  insist(
    found.every(Boolean),
    409,
    "Un article n’est plus disponible. Veuillez actualiser le catalogue."
  );

  const distinct = new Set(
    found.map(p => p.lookKey)
  );

  insist(
    distinct.size === found.length,
    400,
    "Choisissez des looks ou couleurs différents, pas plusieurs tailles du même vêtement."
  );

  return found;
}

/* APPROVED IMAGE SOURCES */

export function allowedImage(
  urlValue,
  source = "shopify"
) {

  let u;

  try {

    u = new URL(urlValue);

  } catch {

    return false;
  }

  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port
  ) {
    return false;
  }

  const h = u.hostname.toLowerCase();

  if (source === "shopify") {

    return (
      h === "cdn.shopify.com" ||
      h.endsWith(".myshopify.com") ||
      h === "laurajaneparis.fr" ||
      h === "www.laurajaneparis.fr" ||
      h === "essexcouture.com" ||
      h === "www.essexcouture.com"
    );
  }

  return (
    h === "fal.media" ||
    h.endsWith(".fal.media") ||
    h === "cdn.fashn.ai" ||
    h === "storage.googleapis.com"
  );
}

/* API RESPONSES */

export function cleanJson(res, status, body) {

  res.setHeader("Cache-Control", "no-store");

  res.setHeader(
    "X-Content-Type-Options",
    "nosniff"
  );

  return res.status(status).json(body);
}

export function safeError(
  res,
  e,
  translate = x => x
) {

  if (e instanceof AppError) {

    return cleanJson(
      res,
      e.status,
      {
        ok: false,
        error: translate(e.message)
      }
    );
  }

  console.error(
    "My Look workflow error:",
    e?.name || "Error"
  );

  return cleanJson(
    res,
    503,
    {
      ok: false,

      error: translate(
        "Le service est temporairement indisponible. Réessayez plus tard ou contactez-nous."
      )
    }
  );
}

export function numberLimit(
  value,
  fallback,
  min = 1,
  max = 10000
) {

  const n = Number(value);

  return Number.isInteger(n) &&
    n >= min &&
    n <= max

      ? n
      : fallback;
}
