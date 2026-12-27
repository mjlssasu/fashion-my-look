import { translate } from "../lib/i18n.js";
import { randomUUID } from "node:crypto";

import {
  config,
  assertReady,
  publicConfig
} from "../lib/config.js";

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
  numberLimit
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

/* CHECK ACTIVE PAID SESSION */

async function active(sql, sid) {

  const [s] = await sql`
    SELECT id FROM mylook_sessions
    WHERE id=${sid}::uuid
    AND state='paid'
    AND expires_at>now()
  `;

  return !!s;
}

/* PREPARE A NEW TRY-ON SESSION */

async function prepare(sql, req, res, c, body) {

  insist(
    body.consent === true && body.adult === true,
    400,
    "Confirmez être majeure, utiliser votre propre photo et accepter le traitement des images."
  );

  const old = await session(sql, req, c.brand, false);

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

  /* CREATE INDEPENDENT SESSION COOKIE */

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
    WHERE id=${id}::uuid
  `;

  return cleanJson(res, 200, {

    ...await viewSession(sql, s, req),

    accepted: true

  });
}

/* SHOPIFY CHECKOUT */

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
    SET state='checkout_creating'
    WHERE id=${s.id}::uuid
    AND state='approved'
    AND expires_at>now()+interval '30 minutes'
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
      WHERE session_id=${s.id}::uuid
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
        2 * jobs.length,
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
        state='checkout',
        checkout_url=${url}
      WHERE id=${s.id}::uuid
      AND state='checkout_creating'
      AND expires_at>now()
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
      SET state='approved'
      WHERE id=${s.id}::uuid
      AND state='checkout_creating'
    `;

    throw e;
  }
}

/* AI VIRTUAL TRY-ON GENERATION */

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

  let [job] = await sql`
    SELECT *
    FROM mylook_jobs
    WHERE id=${id}::uuid
    AND session_id=${s.id}::uuid
  `;

  insist(
    job,
    404,
    "Look introuvable."
  );

  /* RECOVER INTERRUPTED SUBMISSION */

  if (job.state === "submitting") {

    await sql`
      UPDATE mylook_jobs
      SET
        state='unknown',
        message='Génération à vérifier. Contactez la boutique.',
        updated_at=now()
      WHERE id=${id}::uuid
      AND state='submitting'
      AND updated_at<now()-interval '3 minutes'
    `;

    return;
  }

  /* RECOVER INTERRUPTED CHECK */

  if (job.state === "checking") {

    await sql`
      UPDATE mylook_jobs
      SET
        state='queued',
        updated_at=now()
      WHERE id=${id}::uuid
      AND state='checking'
      AND updated_at<now()-interval '3 minutes'
    `;

    return;
  }

  /* SUBMIT AI GENERATION */

  if (job.state === "waiting") {

    const [claimed] = await sql`
      UPDATE mylook_jobs
      SET
        state='submitting',
        attempts=attempts+1,
        updated_at=now(),
        provider_id=NULL,
        message=NULL
      WHERE id=${id}::uuid
      AND session_id=${s.id}::uuid
      AND state='waiting'
      AND attempts<2
      AND EXISTS(
        SELECT 1
        FROM mylook_sessions
        WHERE id=${s.id}::uuid
        AND state='paid'
        AND expires_at>now()
      )
      RETURNING *
    `;

    if (!claimed) return;

    let photo, garment;

    try {

      photo = await privateRead(s.photo_key);

      garment = await downloadImage(
        claimed.product.image,
        "shopify"
      );

    } catch {

      await sql`
        UPDATE mylook_jobs
        SET
          state='failed',
          message='Photo ou vêtement indisponible. Contactez-nous.',
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='submitting'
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
          state='queued',
          provider_id=${requestId},
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='submitting'
      `;

    } catch (e) {

      const state = e.confirmed
        ? "failed"
        : "unknown";

      await sql`
        UPDATE mylook_jobs
        SET
          state=${state},
          message='Génération à vérifier. Contactez la boutique.',
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='submitting'
      `;
    }

    return;
  }

  /* CHECK AI GENERATION STATUS */

  if (
    job.state !== "queued" ||
    !job.provider_id
  ) {
    return;
  }

  const [claim] = await sql`
    UPDATE mylook_jobs
    SET
      state='checking',
      updated_at=now()
    WHERE id=${id}::uuid
    AND state='queued'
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
          state='queued',
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='checking'
      `;

      return;
    }

    if (p.failed) {

      await sql`
        UPDATE mylook_jobs
        SET
          state='failed',
          message='Le rendu n’a pas abouti. Contactez la boutique.',
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='checking'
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

    /* AUTOMATIC QUALITY CHECK */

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

    /* AUTOMATIC RETRY */

    if (
      !qc.accepted &&
      claim.attempts < 2
    ) {

      const alternate =
        claim.engine === "nano"
          ? "fashn"
          : "nano";

      await sql`
        UPDATE mylook_jobs
        SET
          state='waiting',
          engine=${alternate},
          provider_id=NULL,
          message='Nous améliorons automatiquement le rendu.',
          updated_at=now()
        WHERE id=${id}::uuid
        AND state='checking'
      `;

      return;
    }

    if (!await active(sql, s.id)) return;

    /* SAVE PRIVATE RESULT */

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
        state='completed',
        result_key=${saved},
        message=${
          qc.unverified
            ? "Aperçu prêt ; contrôle automatique indisponible."
            : qc.accepted
              ? "Aperçu virtuel prêt."
              : "Le rendu peut présenter des différences. Contactez-nous si nécessaire."
        },
        updated_at=now()
      WHERE id=${id}::uuid
      AND state='checking'
      AND EXISTS(
        SELECT 1
        FROM mylook_sessions
        WHERE id=${s.id}::uuid
        AND state='paid'
        AND expires_at>now()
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
        state='queued',
        updated_at=now()
      WHERE id=${id}::uuid
      AND state='checking'
    `;
  }
}

/* MAIN API HANDLER */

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

    /* PRIVATE ESSEX COUTURE TEST PROTECTION */

    if (!testAccess(req, res, c, op)) return;

    /* PUBLIC CONFIGURATION */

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

    /* SHOPIFY PRODUCT CATALOGUE */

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

    /* GET REQUESTS */

    if (req.method === "GET") {

      const s = await session(
        sql,
        req,
        c.brand,
        op !== "session"
      );

      /* RETRIEVE CURRENT SESSION */

      if (op === "session") {

        return cleanJson(
          res,
          200,
          s
            ? await viewSession(sql, s, req)
            : { ok: true, session: null }
        );
      }

      /* PRIVATE RESULT IMAGE */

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
          WHERE id=${req.query.id}::uuid
          AND session_id=${s.id}::uuid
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

    /* POST REQUEST SECURITY */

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

    /* CREATE NEW INDEPENDENT SESSION */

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

    /* OPEN SHOPIFY CHECKOUT */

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

    /* ADVANCE AI GENERATION */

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

        await viewSession(
          sql,
          fresh,
          req
        )

      );
    }

    /* REDO VIRTUAL TRY-ON */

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
          state='waiting',
          provider_id=NULL,
          engine=CASE
            WHEN engine='fashn'
            THEN 'nano'
            ELSE 'fashn'
          END,
          message='Reprise du rendu.',
          updated_at=now()
        WHERE id=${body.jobId}::uuid
        AND session_id=${s.id}::uuid
        AND state='completed'
        AND attempts=1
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

    /* BUY SELECTED CLOTHES */

    if (op === "buy") {

      insist(
        s.state === "paid",
        403,
        "Terminez le paiement du pass d’abord."
      );

      const jobs = await sql`
        SELECT product
        FROM mylook_jobs
        WHERE session_id=${s.id}::uuid
        AND result_key IS NOT NULL
      `;

      const selection =
        Array.isArray(body.variantIds)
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

    /* DELETE ONLY THE CURRENT SESSION */

    if (op === "delete") {

      await sql`
        UPDATE mylook_sessions
        SET state='deleted'
        WHERE id=${s.id}::uuid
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
