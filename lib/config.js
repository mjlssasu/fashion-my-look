import { insist } from "./core.js";

const BRANDS = Object.freeze({
  ljp: Object.freeze({
    prefix:"LJP_",
    name:"Laura Jane Paris",
    base:"https://laurajaneparis.fr",
    language:"fr",
    locale:"fr-FR",
    country:"FR",
    currency:"EUR",
    priceCents:199,
    supportUrl:"mailto:info@laurajaneparis.fr"
  }),
  essex: Object.freeze({
    prefix:"ESSEX_",
    name:"Essex Couture",
    base:"https://essexcouture.com",
    language:"en",
    locale:"en-GB",
    country:"GB",
    currency:"GBP",
    priceCents:199,
    supportUrl:"https://essexcouture.com/pages/contact"
  })
});

export const brandIds=Object.keys(BRANDS);

export function config(brand,env=process.env) {

  insist(
    typeof brand==="string" &&
    Object.hasOwn(BRANDS,brand),
    400,
    "Boutique inconnue."
  );

  const b=BRANDS[brand];
  const get=k=>env[b.prefix+k];

  const base=String(
    get("STOREFRONT_URL")||b.base
  ).replace(/\/$/,"");

  return {
    brand,
    name:b.name,
    language:b.language,
    locale:b.locale,
    country:b.country,
    currency:b.currency,
    priceCents:b.priceCents,

    live:env.MYLOOK_LIVE==="true" &&
      get("LIVE")==="true",

    shop:String(
      get("SHOP_DOMAIN")||""
    ).toLowerCase(),

    base,

    origin:get("APP_ORIGIN")||env.APP_ORIGIN,

    checkUrl:get("PRIVACY_POLICY_URL")||
      base+"/policies/privacy-policy",

    supportUrl:get("SUPPORT_URL")||
      (brand==="ljp"?b.supportUrl:base+"/pages/contact"),

    passId:get("PASS_VARIANT_ID"),

    version:env.SHOPIFY_API_VERSION||"2026-10",

    collection:get("COLLECTION_HANDLE")||"my-look",

    storefrontToken:get("STOREFRONT_ACCESS_TOKEN"),

    webhookSecret:get("WEBHOOK_SECRET")
  };
}

export function publicConfig(c) {
  return {
    ok:true,
    brand:c.brand,
    brandName:c.name,
    mode:c.live?"live":"demo",
    language:c.language,
    locale:c.locale,
    currency:c.currency,
    price:c.priceCents/100,
    maxLooks:3,
    shopUrl:c.base,
    privacyUrl:c.checkUrl,
    supportUrl:c.supportUrl
  };
}

export function assertReady(c,env=process.env) {

  insist(
    c.live,
    403,
    "Mode démonstration : aucun paiement ni génération réelle."
  );

  insist(
    /^[-a-z0-9]+\.myshopify\.com$/.test(c.shop)&&
    /^\d+$/.test(c.passId||"")&&
    /^20\d{2}-(01|04|07|10)$/.test(c.version)&&
    /^https:\/\/[^/]+$/.test(c.origin||"")&&
    /^https:\/\/[^/]+$/.test(c.base)&&
    /^[a-z0-9-]{1,100}$/.test(c.collection)&&
    c.storefrontToken&&
    c.webhookSecret&&
    env.DATABASE_URL&&
    env.BLOB_READ_WRITE_TOKEN&&
    env.FAL_KEY&&
    env.OPENAI_API_KEY&&
    env.CRON_SECRET&&
    String(env.APP_SESSION_SECRET||"").length>=32,
    503,
    "Configuration de la boutique incomplète."
  );

  const other=config(
    c.brand==="ljp"?"essex":"ljp",
    env
  );

  if(other.live)insist(
    other.shop!==c.shop&&
    other.webhookSecret!==c.webhookSecret&&
    other.storefrontToken!==c.storefrontToken,
    503,
    "Les deux boutiques doivent avoir des identifiants et secrets Shopify distincts."
  );
}
