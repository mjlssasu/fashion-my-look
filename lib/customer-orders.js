import { insist } from "./core.js";

import {
  CUSTOMER_GID,
  validateGraphqlEndpoint
} from "./customer-auth.js";

const ORDER_GID = new RegExp(
  "^gid://shopify/Order/[0-9]+$"
);

const QUERY =
  "query MyLookOrders($after:String) {" +
  " customer { id orders(first:100,after:$after) {" +
  " nodes { id financialStatus cancelledAt }" +
  " pageInfo { hasNextPage endCursor }" +
  " } } }";

export async function verifiedPaidOrderIds(
  c,
  endpoints,
  access,
  customerId,
  request = fetch
) {

  insist(
    CUSTOMER_GID.test(customerId),
    502,
    "Invalid customer account."
  );

  const endpoint = validateGraphqlEndpoint(
    endpoints.graphql,
    c
  );

  const ids = new Set();
  const cursors = new Set();

  let after = null;

  for (let page = 0; page < 20; page++) {

    let response, data;

    try {

      response = await request(endpoint, {

        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),

        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Authorization": access
        },

        body: JSON.stringify({
          query: QUERY,
          variables: { after }
        })

      });

      data = await response.json();

    } catch {

      insist(
        false,
        502,
        "Shopify order verification is unavailable."
      );
    }

    const customer = data?.data?.customer;
    const orders = customer?.orders;

    insist(
      response.ok &&
      !data.errors?.length &&
      customer?.id === customerId &&
      Array.isArray(orders?.nodes) &&
      typeof orders?.pageInfo?.hasNextPage === "boolean",
      502,
      "Shopify order verification is unavailable."
    );

    for (const order of orders.nodes) {

      if (
        ORDER_GID.test(order?.id || "") &&
        order.financialStatus === "PAID" &&
        order.cancelledAt === null
      ) {
        ids.add(order.id.split("/").pop());
      }
    }

    if (!orders.pageInfo.hasNextPage) {

      return {
        orderIds: [...ids],
        complete: true
      };
    }

    after = orders.pageInfo.endCursor;

    insist(
      typeof after === "string" &&
      after.length > 0 &&
      !cursors.has(after),
      502,
      "Shopify order verification is incomplete."
    );

    cursors.add(after);
  }

  return {
    orderIds: [...ids],
    complete: false
  };
}

export async function linkLegacyOrders(
  sql,
  brand,
  customerId,
  verifiedOrderIds
) {

  insist(
    (brand === "essex" || brand === "ljp") &&
    CUSTOMER_GID.test(customerId),
    400,
    "Invalid customer account."
  );

  insist(
    Array.isArray(verifiedOrderIds) &&
    verifiedOrderIds.length <= 2000 &&
    verifiedOrderIds.every(id =>
      typeof id === "string" &&
      /^[0-9]+$/.test(id)
    ),
    400,
    "Invalid verified orders."
  );

  if (!verifiedOrderIds.length) {
    return 0;
  }

  const rows = await sql`
    UPDATE mylook_sessions s
    SET customer_gid = ${customerId}

    WHERE s.brand = ${brand}
      AND s.uses_account_credits = false
      AND s.customer_gid IS NULL

      AND s.paid_order_id IN (
        SELECT value
        FROM jsonb_array_elements_text(
          ${JSON.stringify(verifiedOrderIds)}::jsonb
        )
      )

      AND EXISTS (
        SELECT 1
        FROM mylook_payment_events p
        WHERE p.brand = s.brand
          AND p.order_id = s.paid_order_id
          AND p.payment_ref = s.payment_ref
          AND p.disposition = 'accepted'
      )

    RETURNING s.id
  `;

  return rows.length;
}

export async function legacyCreditPreview(
  sql,
  brand,
  customerId
) {

  const [row] = await sql`

    SELECT

      count(*)::int AS purchase_count,

      COALESCE(
        sum(
          greatest(0, 3 - (
            SELECT count(*)::int
            FROM mylook_jobs j
            WHERE j.session_id = s.id
          ))
        ),
        0
      )::int AS unused_credits

    FROM mylook_sessions s

    WHERE s.brand = ${brand}
      AND s.customer_gid = ${customerId}
      AND s.uses_account_credits = false
      AND s.paid_order_id IS NOT NULL

      AND EXISTS (
        SELECT 1
        FROM mylook_payment_events p
        WHERE p.brand = s.brand
          AND p.order_id = s.paid_order_id
          AND p.payment_ref = s.payment_ref
          AND p.disposition = 'accepted'
      )

      AND NOT EXISTS (
        SELECT 1
        FROM mylook_customer_credit_events e
        WHERE e.brand = s.brand
          AND e.event_key = 'order:' || s.paid_order_id
      )
  `;

  return {
    purchasesFound: Number(row?.purchase_count || 0),
    previousCreditsFound: Number(row?.unused_credits || 0)
  };
}
