
import { allowedImage, GID, cents, insist } from "./core.js";

async function gql(c, query, variables) {
  const r = await fetch(
    "https://" + c.shop + "/api/" + c.version + "/graphql.json",
    {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Storefront-Access-Token": c.storefrontToken
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15000)
    }
  );

  insist(r.ok, 502, "Catalogue Shopify indisponible.");

  const result = await r.json();

  insist(
    !result.errors?.length && result.data,
    502,
    "Catalogue Shopify indisponible."
  );

  return result.data;
}

const collectionQuery = `
query Catalog(
  $handle:String!,
  $cursor:String,
  $country:CountryCode!,
  $language:LanguageCode!
) @inContext(country:$country,language:$language){
  collection(handle:$handle){
    products(first:30,after:$cursor){
      pageInfo{hasNextPage endCursor}
      nodes{
        id
        title
        handle
        featuredImage{url}
        variants(first:100){
          nodes{
            id
            title
            availableForSale
            image{url}
            price{amount currencyCode}
            selectedOptions{name value}
          }
        }
      }
    }
  }
}`;

const variantFields = `
  id
  title
  availableForSale
  requiresShipping
  image{url}
  price{amount currencyCode}
  selectedOptions{name value}
`;

const selectedProductsQuery = `
query SelectedProducts(
  $ids:[ID!]!,
  $country:CountryCode!,
  $language:LanguageCode!
) @inContext(country:$country,language:$language){
  nodes(ids:$ids){
    ... on ProductVariant{
      product{
        id
        title
        handle
        isGiftCard
        featuredImage{url}
        variants(first:100){
          pageInfo{hasNextPage endCursor}
          nodes{${variantFields}}
        }
      }
    }
  }
}`;

function normalizeVariantIds(ids) {
  if (ids === undefined || ids === null) return [];

  insist(
    Array.isArray(ids) && ids.length <= 20,
    400,
    "Invalid product selection."
  );

  return [...new Set(ids.map(value => {
    const match =
      typeof value === "string" &&
      /^(?:gid:\/\/shopify\/ProductVariant\/)?(\d{1,20})$/.exec(value);

    insist(match, 400, "Invalid product selection.");

    return "gid://shopify/ProductVariant/" + match[1];
  }))];
}

const moreVariantsQuery = `
query MoreVariants(
  $id:ID!,
  $cursor:String,
  $country:CountryCode!,
  $language:LanguageCode!
) @inContext(country:$country,language:$language){
  node(id:$id){
    ... on Product{
      variants(first:100,after:$cursor){
        pageInfo{hasNextPage endCursor}
        nodes{${variantFields}}
      }
    }
  }
}`;

function nextCursor(connection, seen) {
  if (!connection.pageInfo?.hasNextPage) return null;

  const cursor = connection.pageInfo.endCursor;

  insist(
    typeof cursor === "string" &&
    cursor.length > 0 &&
    !seen.has(cursor),
    502,
    "Pagination Shopify invalide."
  );

  seen.add(cursor);

  return cursor;
}

async function productVariants(c, p, context) {
  const variants = [...p.variants.nodes];

  if (c.brand !== "essex") return variants;

  const seen = new Set();

  let cursor = nextCursor(p.variants, seen);

  while (cursor) {
    const data = await gql(
      c,
      moreVariantsQuery,
      {
        ...context,
        id: p.id,
        cursor
      }
    );

    const page = data.node?.variants;

    insist(
      page && Array.isArray(page.nodes),
      502,
      "Variantes Shopify indisponibles."
    );

    variants.push(...page.nodes);

    cursor = nextCursor(page, seen);
  }

  return variants;
}

export async function catalog(
  c,
  { includeSoldOut = false, variantIds = null } = {}
) {
  const rows = [];

  const all = c.brand === "essex";

  const context = {
    country: c.country,
    language: c.language.toUpperCase()
  };

  let products = [];

  if (all) {
    const ids = normalizeVariantIds(variantIds);

    if (!ids.length) return rows;

    const data = await gql(
      c,
      selectedProductsQuery,
      { ...context, ids }
    );

    insist(
      Array.isArray(data.nodes),
      502,
      "Shopify catalogue unavailable."
    );

    products = [
      ...new Map(
        data.nodes
          .filter(n => n?.product?.id)
          .map(n => [n.product.id, n.product])
      ).values()
    ];

  } else {
    let cursor = null;

    const seen = new Set();

    for (let page = 0; page < 10; page++) {
      const data = await gql(
        c,
        collectionQuery,
        {
          ...context,
          handle: c.collection,
          cursor
        }
      );

      const connection = data.collection?.products;

      insist(
        connection && Array.isArray(connection.nodes),
        503,
        "Collection My Look introuvable. Contactez la boutique."
      );

      products.push(...connection.nodes);

      cursor = nextCursor(connection, seen);

      if (!cursor) break;
    }
  }

  for (const p of products) {

    if (all && p.isGiftCard) continue;

    const variants = await productVariants(c, p, context);

    if (
      all &&
      variants.some(v =>
        v.id === "gid://shopify/ProductVariant/" + c.passId
      )
    ) continue;

    const colors = new Set(
      variants.map(v =>
        v.selectedOptions.find(o =>
          /^(color|colour|couleur)$/i.test(o.name)
        )?.value || ""
      )
    );

    for (const v of variants) {

      if (
        (!includeSoldOut && !v.availableForSale) ||
        !GID.test(v.id) ||
        v.id.endsWith("/" + c.passId) ||
        v.price.currencyCode !== c.currency
      ) continue;

      if (all && v.requiresShipping !== true) continue;

      const variation =
        v.selectedOptions.find(o =>
          /^(color|colour|couleur)$/i.test(o.name)
        )?.value || "";

      const size =
        v.selectedOptions.find(o =>
          /^(size|taille)$/i.test(o.name)
        )?.value || "";

      const sameColour = variants.find(x =>
        (
          x.selectedOptions.find(o =>
            /^(color|colour|couleur)$/i.test(o.name)
          )?.value || ""
        ) === variation &&
        allowedImage(x.image?.url, "shopify")
      );

      const img = [
        v.image?.url,
        sameColour?.image?.url,
        colors.size <= 1 ? p.featuredImage?.url : null
      ].find(x =>
        allowedImage(x, "shopify")
      ) || null;

      if (!img && (!includeSoldOut || v.availableForSale)) continue;

      rows.push({
        id: v.id,
        productId: p.id,
        title: p.title,
        variantTitle: v.title,
        color: variation,
        size,
        price: v.price.amount,
        currency: c.currency,
        image: img,
        availableForSale: v.availableForSale === true,
        lookKey: p.id + "|" + (variation || img || v.id),
        productUrl:
          c.base +
          "/products/" +
          encodeURIComponent(p.handle) +
          "?variant=" +
          v.id.split("/").pop()
      });

    }
  }

  return rows;
}

async function createCart(c, lines) {

  const data = await gql(
    c,
    `
    mutation Cart(
      $input:CartInput!,
      $country:CountryCode!,
      $language:LanguageCode!
    ) @inContext(country:$country,language:$language){
      cartCreate(input:$input){
        userErrors{message}
        cart{
          checkoutUrl
          cost{
            totalAmount{amount currencyCode}
          }
          lines(first:8){
            nodes{
              quantity
              merchandise{
                ... on ProductVariant{
                  id
                  requiresShipping
                  price{amount currencyCode}
                }
              }
            }
          }
        }
      }
    }
    `,
    {
      input: {
        lines,
        buyerIdentity: {
          countryCode: c.country
        }
      },
      country: c.country,
      language: c.language.toUpperCase()
    }
  );

  const cart = data.cartCreate?.cart;

  insist(
    cart && !data.cartCreate.userErrors?.length,
    502,
    "Impossible de créer le panier Shopify."
  );

  const u = new URL(cart.checkoutUrl);

  const base = new URL(c.base);

  insist(
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    (
      u.hostname === c.shop ||
      u.hostname === base.hostname ||
      u.hostname === "checkout.shopify.com" ||
      u.hostname === "shop.app"
    ),
    502,
    "Lien de paiement inattendu."
  );

  return cart;
}

export async function paymentCart(c, ref) {

  const id = "gid://shopify/ProductVariant/" + c.passId;

  const cart = await createCart(c, [
    {
      merchandiseId: id,
      quantity: 1,
      attributes: [
        {
          key: "_mylook_ref",
          value: ref
        }
      ]
    }
  ]);

  const line = cart.lines.nodes[0];

  insist(
    cart.lines.nodes.length === 1 &&
    line?.quantity === 1 &&
    line.merchandise?.id === id &&
    line.merchandise.requiresShipping === false &&
    cents(line.merchandise.price.amount) === c.priceCents &&
    line.merchandise.price.currencyCode === c.currency &&
    cents(cart.cost.totalAmount.amount) === c.priceCents &&
    cart.cost.totalAmount.currencyCode === c.currency,
    409,
    "Le pass My Look doit coûter le prix affiché, taxes comprises, sans livraison."
  );

  return cart.checkoutUrl;
}

export async function clothesCart(c, selected) {
  return (
    await createCart(
      c,
      selected.map(p => ({
        merchandiseId: p.id,
        quantity: 1
      }))
    )
  ).checkoutUrl;
}
