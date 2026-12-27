import {
  config as shopConfig,
  assertReady
} from "../lib/config.js";

import {
  verifyHmac,
  parsePayment,
  cleanJson
} from "../lib/core.js";

import { database } from "../lib/db.js";

export const config = {
  api: { bodyParser: false }
};

export default async function handler(req, res) {

  if (req.method !== "POST") {
    return cleanJson(res, 405, { ok: false });
  }

  let c;

  try {

    c = shopConfig(req.query?.brand);

  } catch {

    return cleanJson(res, 403, { ok: false });

  }

  if (
    !c.shop ||
    !c.webhookSecret ||
    req.headers["x-shopify-shop-domain"] !== c.shop ||
    req.headers["x-shopify-topic"] !== "orders/paid"
  ) {

    return cleanJson(res, 403, { ok: false });

  }

  try {

    const chunks = [];

    let size = 0;

    for await (const part of req) {

      const b = Buffer.from(part);

      size += b.length;

      if (size > 3000000) {

        return cleanJson(res, 413, { ok: false });

      }

      chunks.push(b);

    }

    const raw = Buffer.concat(chunks);

    if (
      !verifyHmac(
        raw,
        req.headers["x-shopify-hmac-sha256"],
        c.webhookSecret
      )
    ) {

      return cleanJson(res, 401, { ok: false });

    }

    // Accept genuine Shopify notifications
    // during setup without processing orders.

    if (!c.live) {

      return cleanJson(res, 200, {
        ok: true,
        mode: "setup"
      });

    }

    assertReady(c);

    const payload = JSON.parse(
      raw.toString("utf8")
    );

    const payment = parsePayment(
      payload,
      c.passId,
      c.currency,
      c.priceCents
    );

    if (!payment) {

      const fitting = (
        payload.line_items || []
      ).some(
        x => String(x.variant_id) === String(c.passId)
      );

      if (
        fitting &&
        /^\d+$/.test(String(payload.id || ""))
      ) {

        const sql = await database();

        await sql`
          INSERT INTO mylook_payment_events
          (
            brand,
            order_id,
            disposition
          )
          VALUES
          (
            ${c.brand},
            ${String(payload.id)},
            'manual_review'
          )
          ON CONFLICT DO NOTHING
        `;

      }

      return cleanJson(res, 200, {
        ok: true
      });

    }

    const sql = await database();

    // Prevent duplicate payments from
    // unlocking additional AI generations.

    await sql`
      WITH claimed AS (

        UPDATE mylook_sessions

        SET
          state = 'paid',
          paid_order_id = ${payment.orderId}

        WHERE brand = ${c.brand}

        AND payment_ref = ${payment.ref}::uuid

        AND state IN (
          'checkout',
          'checkout_creating'
        )

        AND expires_at > now()

        AND photo_key IS NOT NULL

        AND NOT EXISTS (

          SELECT 1
          FROM mylook_sessions

          WHERE brand = ${c.brand}

          AND paid_order_id = ${payment.orderId}

        )

        RETURNING id

      )

      INSERT INTO mylook_payment_events
      (
        brand,
        order_id,
        payment_ref,
        disposition
      )

      VALUES
      (
        ${c.brand},
        ${payment.orderId},
        ${payment.ref}::uuid,

        CASE

          WHEN EXISTS (
            SELECT 1 FROM claimed
          )

          OR EXISTS (

            SELECT 1
            FROM mylook_sessions

            WHERE brand = ${c.brand}

            AND paid_order_id = ${payment.orderId}

          )

          THEN 'accepted'

          ELSE 'manual_review'

        END

      )

      ON CONFLICT (brand, order_id)
      DO NOTHING
    `;

    return cleanJson(res, 200, {
      ok: true
    });

  } catch (e) {

    console.error(
      "My Look payment verification:",
      e?.name || "Error"
    );

    return cleanJson(res, 503, {
      ok: false
    });

  }

}
