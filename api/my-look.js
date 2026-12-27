import { translate } from "../lib/i18n.js";
import { randomUUID } from "node:crypto";
import { config, assertReady, publicConfig } from "../lib/config.js";
import { testAccess } from "../lib/test-access.js";

import {
  AppError,
  insist,
  cleanJson,
  safeError,
  token,
  digest,
  cookie,
  UUID,
  validateChoice,
  ipBucket,
  numberLimit,
  getToken,
  MAX_LOOKS
} from "../lib/core.js";

import {
  catalog,
  paymentCart,
  clothesCart
} from "../lib/shopify.js";

import {
  decodePhoto,
  privatePut,
  privateRead,
  privateDelete,
  downloadImage
} from "../lib/media.js";

import {
  inspectPhoto,
  inspectResult,
  submit,
  poll
} from "../lib/ai.js";

import {
  database,
  session,
  reserveDaily,
  viewSession,
  eraseSession
} from "../lib/db.js";

const goodState = "paid";

async function active(sql, sid) {
  const [s] = await sql`
    SELECT id
    FROM mylook_sessions
    WHERE id = ${sid}::uuid
    AND state = 'paid'
    AND expires_at > now()
  `;

  return !!s;
}

async function prepare(sql, req, res, c, body) {
  insist(
    body.consent === true && body.adult === true,
    400,
    "Confirmez être majeure, utiliser votre propre photo et accepter le traitement des images."
  );

  const old = await session(
    sql,
    req,
    c.brand,
    false
  );

  insist(
    !old,
    409,
    "Une session existe déjà. Revenez à vos résultats ou effacez cette session."
  );

  const selected = validateChoice(
    body.variantIds,
    await catalog(c)
  );

  const bytes = await decodePhoto(body.photo);

  const ip = ipBucket(
    req,
    process.env.APP_SESSION_SECRET
  );

  insist(
    await reserveDaily(
      sql,
      ip,
      1,
      numberLimit(
        process.env.MAX_PHOTO_CHECKS_PER_IP_DAY,
        5
      )
    ),
    429,
    "Trop de vérifications. Réessayez demain."
  );

  insist(
    await reserveDaily(
      sql,
      "checks-global",
      1,
      numberLimit(
        process.env.MAX_PHOTO_CHECKS_PER_DAY,
        80
      )
    ),
    429,
    "Le nombre de vérifications du jour est atteint."
  );

  const checked = await inspectPhoto(
    bytes,
    c.language
  );

  if (!checked.accepted) {
    return cleanJson(res, 200, {
      ok: true,
      accepted: false,
      message: checked.message
    });
  }

  const id = randomUUID();
  const ref = randomUUID();
  const secret = token();

  const key = await privatePut(
    "mylook/" + c.brand + "/" + id + "/source.jpg",
    bytes
  );

  try {
    await sql.transaction([

      sql`
        INSERT INTO mylook_sessions
        (
          id,
          brand,
          token_hash,
          payment_ref,
          state,
          photo_key,
          photo_check
        )
        VALUES
        (
          ${id}::uuid,
          ${c.brand},
          ${digest(secret)},
          ${ref}::uuid,
          'approved',
          ${key},
          ${JSON.stringify(checked)}::jsonb
        )
      `,

      ...selected.map((p, i) => sql`
        INSERT INTO mylook_jobs
        (
          id,
          session_id,
          sort_order,
          product,
          engine
        )
        VALUES
        (
          ${randomUUID()}::uuid,
          ${id}::uuid,
          ${i},
          ${JSON.stringify(p)}::jsonb,
          ${checked.complex ? "nano" : "fashn"}
        )
      `)

    ]);

  } catch (e) {
    await privateDelete([key]).catch(() => {});
    throw e;
  }

  cookie(
    res,
    c.brand,
    secret,
    86400,
    req
  );

  const [s] = await sql`
    SELECT *
    FROM mylook_sessions
    WHERE id = ${id}::uuid
  `;

  return cleanJson(res, 200, {
    ...await viewSession(sql, s, req),
    accepted: true
  });
}

async function startCheckout(sql, s, c) {
  if (
    s.state === "checkout" &&
    s.checkout_url
  ) {
    return s.checkout_url;
  }

  insist(
    s.state === "approved",
    409,
    "Votre commande est déjà en cours ou payée."
  );

  const lock = await sql`
    UPDATE mylook_sessions
    SET state = 'checkout_creating'
    WHERE id = ${s.id}::uuid
    AND state = 'approved'
    AND expires_at > now() + interval '30 minutes'
    RETURNING id
  `;

  insist(
    lock.length,
    409,
    "Une préparation de paiement est déjà en cours, ou votre session expire bientôt."
  );

  try {
    const jobs = await sql`
      SELECT id
      FROM mylook_jobs
      WHERE session_id = ${s.id}::uuid
    `;

    insist(
      jobs.length >= 1 && jobs.length <= 3,
      400,
      "Choisissez jusqu’à trois vêtements."
    );

    insist(
      await reserveDaily(
        sql,
        "reserved-generations",
        2 * (
          c.brand === "essex"
            ? MAX_LOOKS
            : jobs.length
        ),
        numberLimit(
          process.env.MAX_RESERVED_LOOKS_PER_DAY,
          120
        )
      ),
      429,
      "Capacité du jour atteinte. Aucun paiement n’a été lancé."
    );

    const url = await paymentCart(
      c,
      s.payment_ref
    );

    const set = await sql`
      UPDATE mylook_sessions
      SET
        state = 'checkout',
        checkout_url = ${url},
        photo_check = CASE
          WHEN brand = 'essex'
          THEN photo_check || '{"passCapacityReserved":true}'::jsonb
          ELSE photo_check
        END
      WHERE id = ${s.id}::uuid
      AND state = 'checkout_creating'
      AND expires_at > now()
      RETURNING id
    `;

    insist(
      set.length,
      409,
      "La session a expiré."
    );

    return url;

  } catch (e) {
    await sql`
      UPDATE mylook_sessions
      SET state = 'approved'
      WHERE id = ${s.id}::uuid
      AND state = 'checkout_creating'
    `;

    throw e;
  }
}

// Find existing authorised browser sessions.

async function availablePasses(sql, req, c) {
  insist(
    c.brand === "essex",
    404,
    "Action inconnue."
  );

  const candidates = new Map();

  const names = String(req.headers.cookie || "")
    .split(";")
    .map(x => x.trim().split("=")[0]);

  for (const name of names) {
    const prefix = "mylook_session_essex";

    if (
      name !== prefix &&
      !name.startsWith(prefix + "_")
    ) continue;

    const scope = name === prefix
      ? null
      : name.slice(prefix.length + 1);

    if (
      scope !== null &&
      !UUID.test(scope)
    ) continue;

    const query = { ...req.query };

    delete query.room;

    if (scope !== null) {
      query.room = scope;
    }

    const scoped = {
      headers: req.headers,
      query
    };

    const secret = getToken(
      scoped,
      c.brand
    );

    if (secret) {
      candidates.set(
        digest(secret),
        {
          room: scope,
          req: scoped
        }
      );
    }

    if (candidates.size >= 40) break;
  }

  if (!candidates.size) return [];

  const rows = await sql`
    SELECT *
    FROM mylook_sessions
    WHERE brand = 'essex'
    AND expires_at > now()
    AND photo_key IS NOT NULL
    AND state IN (
      'paid',
      'checkout',
      'checkout_creating',
      'approved'
    )
    AND token_hash IN (
      SELECT value
      FROM jsonb_array_elements_text(
        ${JSON.stringify([...candidates.keys()])}::jsonb
      )
    )
    ORDER BY created_at DESC
    LIMIT 40
  `;

  return await Promise.all(
    rows.map(async s => {
      const candidate = candidates.get(s.token_hash);

      const view = await viewSession(
        sql,
        s,
        candidate.req
      );

      return {
        room: candidate.room,
        session: view.session
      };
    })
  );
}

// Use remaining credits.
// Customers can intentionally retry the same outfit.

async function addLooks(sql, s, c, body) {
  insist(
    c.brand === "essex" &&
    s.state === "paid" &&
    s.paid_order_id &&
    s.photo_key,
    403,
    "An active paid My Look pass is required."
  );

  const actionId = body.repeat === true
    ? String(body.requestId || "")
    : null;

  insist(
    actionId === null || UUID.test(actionId),
    400,
    "Invalid try-on request."
  );

  const chosen = validateChoice(
    body.variantIds,
    await catalog(c)
  );

  const existing = await sql`
    SELECT id, sort_order, product
    FROM mylook_jobs
    WHERE session_id = ${s.id}::uuid
    ORDER BY sort_order
  `;

  // A repeated network request must not consume another credit.

  if (
    actionId &&
    existing.some(j => j.id === actionId)
  ) {
    return;
  }

  const used = new Set(
    existing.map(j => j.product.lookKey)
  );

  const fresh = actionId
    ? chosen
    : chosen.filter(p => !used.has(p.lookKey));

  if (!fresh.length) return;

  const next = existing.length
    ? Math.max(...existing.map(j => j.sort_order)) + 1
    : 0;

  insist(
    next + fresh.length <= MAX_LOOKS,
    409,
    "You have no remaining try-ons for this selection."
  );

  if (s.photo_check?.passCapacityReserved !== true) {
    insist(
      await reserveDaily(
        sql,
        "reserved-generations",
        2 * fresh.length,
        numberLimit(
          process.env.MAX_RESERVED_LOOKS_PER_DAY,
          120
        )
      ),
      429,
      "Today's try-on capacity is reached. Your unused credits have not been spent; please contact the shop."
    );
  }

  const jobs = fresh.map((p, i) => ({
    id: i === 0 && actionId
      ? actionId
      : randomUUID(),

    sort_order: next + i,

    product: p
  }));

  try {
    const added = await sql`
      INSERT INTO mylook_jobs
      (
        id,
        session_id,
        sort_order,
        product,
        engine
      )
      SELECT
        j.id::uuid,
        s.id,
        j.sort_order,
        j.product,
        CASE
          WHEN s.photo_check->>'complex' = 'true'
          THEN 'nano'
          ELSE 'fashn'
        END
      FROM mylook_sessions s

      CROSS JOIN jsonb_to_recordset(
        ${JSON.stringify(jobs)}::jsonb
      )

      AS j(
        id text,
        sort_order int,
        product jsonb
      )

      WHERE s.id = ${s.id}::uuid
      AND s.brand = 'essex'
      AND s.state = 'paid'
      AND s.paid_order_id IS NOT NULL
      AND s.expires_at > now()
      AND s.photo_key IS NOT NULL

      RETURNING id
    `;

    insist(
      added.length === jobs.length,
      409,
      "Your My Look pass has expired."
    );

  } catch (e) {

    if (e?.code === "23505") {

      if (actionId) {
        const [replay] = await sql`
          SELECT id
          FROM mylook_jobs
          WHERE id = ${actionId}::uuid
          AND session_id = ${s.id}::uuid
        `;

        if (replay) return;
      }

      throw new AppError(
        409,
        "Your try-ons changed in another tab. Refresh and try again."
      );
    }

    throw e;
  }
}

async function advance(sql, s, id) {
  insist(
    s.state === goodState,
    403,
    "Le paiement Shopify doit être confirmé."
  );

  insist(
    UUID.test(id),
    400,
    "Look invalide."
  );

  const [job] = await sql`
    SELECT *
    FROM mylook_jobs
    WHERE id = ${id}::uuid
    AND session_id = ${s.id}::uuid
  `;

  insist(
    job,
    404,
    "Look introuvable."
  );

  if (job.state === "submitting") {
    await sql`
      UPDATE mylook_jobs
      SET
        state = 'unknown',
        message = 'Génération à vérifier. Contactez la boutique.',
        updated_at = now()
      WHERE id = ${id}::uuid
      AND state = 'submitting'
      AND updated_at < now() - interval '3 minutes'
    `;

    return;
  }

  if (job.state === "checking") {
    await sql`
      UPDATE mylook_jobs
      SET
        state = 'queued',
        updated_at = now()
      WHERE id = ${id}::uuid
      AND state = 'checking'
      AND updated_at < now() - interval '3 minutes'
    `;

    return;
  }

  if (job.state === "waiting") {
    const [claimed] = await sql`
      UPDATE mylook_jobs
      SET
        state = 'submitting',
        attempts = attempts + 1,
        updated_at = now(),
        provider_id = NULL,
        message = NULL
      WHERE id = ${id}::uuid
      AND session_id = ${s.id}::uuid
      AND state = 'waiting'
      AND attempts < 2
      AND EXISTS(
        SELECT 1
        FROM mylook_sessions
        WHERE id = ${s.id}::uuid
        AND state = 'paid'
        AND expires_at > now()
      )
      RETURNING *
    `;

    if (!claimed) return;

    let photo;
    let garment;

    try {
      photo = await privateRead(
        s.photo_key
      );

      garment = await downloadImage(
        claimed.product.image,
        "shopify"
      );

    } catch {
      await sql`
        UPDATE mylook_jobs
        SET
          state = 'failed',
          message = 'Photo ou vêtement indisponible. Contactez-nous.',
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'submitting'
      `;

      return;
    }

    if (!await active(sql, s.id)) return;

    try {
      const requestId = await submit(
        claimed.engine,
        photo,
        garment
      );

      await sql`
        UPDATE mylook_jobs
        SET
          state = 'queued',
          provider_id = ${requestId},
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'submitting'
      `;

    } catch (e) {
      const state = e.confirmed
        ? "failed"
        : "unknown";

      await sql`
        UPDATE mylook_jobs
        SET
          state = ${state},
          message = 'Génération à vérifier. Contactez la boutique.',
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'submitting'
      `;
    }

    return;
  }

  if (
    job.state !== "queued" ||
    !job.provider_id
  ) return;

  const [claim] = await sql`
    UPDATE mylook_jobs
    SET
      state = 'checking',
      updated_at = now()
    WHERE id = ${id}::uuid
    AND state = 'queued'
    RETURNING *
  `;

  if (!claim) return;

  let saved = null;

  try {
    const p = await poll(
      claim.engine,
      claim.provider_id
    );

    if (p.waiting) {
      await sql`
        UPDATE mylook_jobs
        SET
          state = 'queued',
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'checking'
      `;

      return;
    }

    if (p.failed) {
      await sql`
        UPDATE mylook_jobs
        SET
          state = 'failed',
          message = 'Le rendu n’a pas abouti. Contactez la boutique.',
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'checking'
      `;

      return;
    }

    const result = await downloadImage(
      p.url,
      "fal"
    );

    if (!await active(sql, s.id)) return;

    const photo = await privateRead(
      s.photo_key
    );

    const garment = await downloadImage(
      claim.product.image,
      "shopify"
    );

    let qc;

    try {
      qc = await inspectResult(
        photo,
        garment,
        result,
        s.brand === "essex" ? "en" : "fr"
      );

    } catch {
      qc = {
        accepted: true,
        unverified: true
      };
    }

    if (
      !qc.accepted &&
      claim.attempts < 2
    ) {
      const alternate = claim.engine === "nano"
        ? "fashn"
        : "nano";

      await sql`
        UPDATE mylook_jobs
        SET
          state = 'waiting',
          engine = ${alternate},
          provider_id = NULL,
          message = 'Nous améliorons automatiquement le rendu.',
          updated_at = now()
        WHERE id = ${id}::uuid
        AND state = 'checking'
      `;

      return;
    }

    if (!await active(sql, s.id)) return;

    saved = await privatePut(
      "mylook/" +
      s.brand +
      "/" +
      s.id +
      "/result-" +
      id +
      "-" +
      claim.attempts +
      ".jpg",
      result
    );

    const final = await sql`
      UPDATE mylook_jobs
      SET
        state = 'completed',
        result_key = ${saved},
        message = ${
          qc.unverified
            ? "Aperçu prêt ; contrôle automatique indisponible."
            : qc.accepted
              ? "Aperçu virtuel prêt."
              : "Le rendu peut présenter des différences. Contactez-nous si nécessaire."
        },
        updated_at = now()
      WHERE id = ${id}::uuid
      AND state = 'checking'
      AND EXISTS(
        SELECT 1
        FROM mylook_sessions
        WHERE id = ${s.id}::uuid
        AND state = 'paid'
        AND expires_at > now()
      )
      RETURNING id
    `;

    if (!final.length) {
      await privateDelete([saved]);
      return;
    }

    if (
      claim.result_key &&
      claim.result_key !== saved
    ) {
      await privateDelete(
        [claim.result_key]
      ).catch(() => {});
    }

  } catch (e) {

    if (saved) {
      await privateDelete(
        [saved]
      ).catch(() => {});
    }

    await sql`
      UPDATE mylook_jobs
      SET
        state = 'queued',
        updated_at = now()
      WHERE id = ${id}::uuid
      AND state = 'checking'
    `;
  }
}

export default async function handler(req, res) {
  res.setHeader(
    "Cache-Control",
    "no-store"
  );

  let c;

  const op = String(
    req.query?.op || "config"
  );

  try {
    c = config(req.query?.brand);

    if (!testAccess(req, res, c, op)) return;

    if (
      req.method === "GET" &&
      op === "config"
    ) {
      if (c.live) assertReady(c);

      return cleanJson(
        res,
        200,
        publicConfig(c)
      );
    }

    assertReady(c);

    if (
      req.method === "GET" &&
      op === "catalog"
    ) {
      return cleanJson(res, 200, {
        ok: true,
        products: await catalog(c)
      });
    }

    const sql = await database();

    if (req.method === "GET") {

      if (op === "passes") {
        return cleanJson(res, 200, {
          ok: true,
          passes: await availablePasses(
            sql,
            req,
            c
          )
        });
      }

      const s = await session(
        sql,
        req,
        c.brand,
        op !== "session"
      );

      if (op === "session") {
        return cleanJson(
          res,
          200,
          s
            ? await viewSession(sql, s, req)
            : { ok: true, session: null }
        );
      }

      // Original customer photo.

      if (op === "source") {
        insist(
          c.brand === "essex" &&
          s.state === "paid" &&
          s.paid_order_id &&
          s.photo_key,
          403,
          "Image indisponible."
        );

        const bytes = await privateRead(
          s.photo_key
        );

        res.setHeader(
          "Content-Type",
          "image/jpeg"
        );

        res.setHeader(
          "Content-Disposition",
          'inline; filename="my-look-photo.jpg"'
        );

        res.setHeader(
          "X-Content-Type-Options",
          "nosniff"
        );

        return res.status(200).send(bytes);
      }

      // Full-size private generated image.

      if (op === "result") {
        insist(
          s.state === "paid" &&
          UUID.test(String(req.query.id || "")),
          403,
          "Image indisponible."
        );

        const [j] = await sql`
          SELECT result_key
          FROM mylook_jobs
          WHERE id = ${req.query.id}::uuid
          AND session_id = ${s.id}::uuid
          AND result_key IS NOT NULL
        `;

        insist(
          j,
          404,
          "Image indisponible."
        );

        const bytes = await privateRead(
          j.result_key
        );

        res.setHeader(
          "Content-Type",
          "image/jpeg"
        );

        res.setHeader(
          "Content-Disposition",
          'inline; filename="my-look.jpg"'
        );

        res.setHeader(
          "X-Content-Type-Options",
          "nosniff"
        );

        return res.status(200).send(bytes);
      }

      throw new AppError(
        404,
        "Action inconnue."
      );
    }

    insist(
      req.method === "POST",
      405,
      "Méthode non autorisée."
    );

    insist(
      req.headers.origin === c.origin,
      403,
      "Origine non autorisée."
    );

    const body =
      typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body || {};

    if (op === "prepare") {
      return await prepare(
        sql,
        req,
        res,
        c,
        body
      );
    }

    const s = await session(
      sql,
      req,
      c.brand
    );

    if (op === "checkout") {
      return cleanJson(res, 200, {
        ok: true,
        checkoutUrl: await startCheckout(
          sql,
          s,
          c
        )
      });
    }

    // Create another try-on without another payment.

    if (op === "add-looks") {
      await addLooks(
        sql,
        s,
        c,
        body
      );

      const fresh = await session(
        sql,
        req,
        c.brand
      );

      return cleanJson(
        res,
        200,
        await viewSession(sql, fresh, req)
      );
    }

    if (op === "advance") {
      await advance(
        sql,
        s,
        String(body.jobId || "")
      );

      const fresh = await session(
        sql,
        req,
        c.brand
      );

      return cleanJson(
        res,
        200,
        await viewSession(sql, fresh, req)
      );
    }

    // Retained for the existing Laura Jane Paris interface.

    if (op === "redo") {
      insist(
        s.state === "paid" &&
        UUID.test(String(body.jobId || "")),
        403,
        "Look indisponible."
      );

      const r = await sql`
        UPDATE mylook_jobs
        SET
          state = 'waiting',
          provider_id = NULL,
          engine = CASE
            WHEN engine = 'fashn'
            THEN 'nano'
            ELSE 'fashn'
          END,
          message = 'Reprise du rendu.',
          updated_at = now()
        WHERE id = ${body.jobId}::uuid
        AND session_id = ${s.id}::uuid
        AND state = 'completed'
        AND attempts = 1
        RETURNING id
      `;

      insist(
        r.length,
        409,
        "Une nouvelle génération a déjà été utilisée."
      );

      return cleanJson(
        res,
        200,
        await viewSession(sql, s, req)
      );
    }

    // Create the Shopify clothing basket.

    if (op === "buy") {
      insist(
        s.state === "paid",
        403,
        "Terminez le paiement du pass d’abord."
      );

      const jobs = await sql`
        SELECT product
        FROM mylook_jobs
        WHERE session_id = ${s.id}::uuid
        AND result_key IS NOT NULL
      `;

      const selection = Array.isArray(
        body.variantIds
      )
        ? body.variantIds
        : [];

      insist(
        selection.every(
          id => jobs.some(
            j => j.product.id === id
          )
        ),
        400,
        "Choisissez parmi vos résultats."
      );

      const products = validateChoice(
        selection,
        await catalog(c)
      );

      return cleanJson(res, 200, {
        ok: true,
        checkoutUrl: await clothesCart(
          c,
          products
        )
      });
    }

    if (op === "delete") {
      await sql`
        UPDATE mylook_sessions
        SET state = 'deleted'
        WHERE id = ${s.id}::uuid
      `;

      await eraseSession(
        sql,
        s.id,
        privateDelete
      );

      cookie(
        res,
        c.brand,
        "",
        0,
        req
      );

      return cleanJson(res, 200, {
        ok: true
      });
    }

    throw new AppError(
      404,
      "Action inconnue."
    );

  } catch (e) {
    return safeError(
      res,
      e,
      x => translate(
        x,
        c?.language || "en"
      )
    );
  }
}
