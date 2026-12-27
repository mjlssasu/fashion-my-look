
import { translate } from "../lib/i18n.js";
import { randomUUID } from "node:crypto";
import { config, assertReady, publicConfig } from "../lib/config.js";
import { testAccess } from "../lib/test-access.js";

import {
  AppError, insist, cleanJson, safeError, token,
  digest, cookie, UUID, validateChoice, ipBucket,
  numberLimit, getToken, sessionRoom, MAX_LOOKS
} from "../lib/core.js";

import {
  catalog, paymentCart, clothesCart
} from "../lib/shopify.js";

import {
  decodePhoto, privatePut, privateRead,
  privateDelete, downloadImage
} from "../lib/media.js";

import {
  inspectPhoto, inspectResult, submit, poll
} from "../lib/ai.js";

import {
  database, session, reserveDaily, viewSession,
  eraseSession, expireJobs, reusableJob, jobMessage
} from "../lib/db.js";

const goodState = "paid";

// ACTIVE SESSION

async function active(sql, sid) {
  const [s] = await sql`
    SELECT id FROM mylook_sessions
    WHERE id=${sid}::uuid
    AND state='paid'
    AND expires_at>now()
  `;

  return !!s;
}

// PREPARE SESSION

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
      numberLimit(process.env.MAX_PHOTO_CHECKS_PER_IP_DAY, 5)
    ),
    429,
    "Trop de vérifications. Réessayez demain."
  );

  insist(
    await reserveDaily(
      sql,
      "checks-global",
      1,
      numberLimit(process.env.MAX_PHOTO_CHECKS_PER_DAY, 80)
    ),
    429,
    "Le nombre de vérifications du jour est atteint."
  );

  const checked = await inspectPhoto(bytes, c.language);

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
          id, brand, token_hash, payment_ref,
          state, photo_key, photo_check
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
          id, session_id, sort_order, product, engine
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

  cookie(res, c.brand, secret, 86400, req);

  const [s] = await sql`
    SELECT * FROM mylook_sessions
    WHERE id=${id}::uuid
  `;

  return cleanJson(res, 200, {
    ...await viewSession(sql, s, req),
    accepted: true
  });

}

// SHOPIFY CHECKOUT

async function startCheckout(sql, s, c) {

  if (s.state === "checkout" && s.checkout_url) {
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
      SELECT id FROM mylook_jobs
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
        2 * (c.brand === "essex" ? MAX_LOOKS : jobs.length),
        numberLimit(process.env.MAX_RESERVED_LOOKS_PER_DAY, 120)
      ),
      429,
      "Capacité du jour atteinte. Aucun paiement n’a été lancé."
    );

    const url = await paymentCart(c, s.payment_ref);

    const set = await sql`
      UPDATE mylook_sessions

      SET state='checkout',

          checkout_url=${url},

          photo_check=CASE
            WHEN brand='essex'
            THEN photo_check || '{"passCapacityReserved":true}'::jsonb
            ELSE photo_check
          END

      WHERE id=${s.id}::uuid
      AND state='checkout_creating'
      AND expires_at>now()

      RETURNING id
    `;

    insist(set.length, 409, "La session a expiré.");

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

// EXISTING PAID PASSES

async function availablePasses(sql, req, c) {

  insist(c.brand === "essex", 404, "Action inconnue.");

  const candidates = new Map();

  const names = String(req.headers.cookie || "")
    .split(";")
    .map(x => x.trim().split("=")[0]);

  for (const name of names) {

    const prefix = "mylook_session_essex";

    if (name !== prefix && !name.startsWith(prefix + "_")) {
      continue;
    }

    const scope = name === prefix
      ? null
      : name.slice(prefix.length + 1);

    if (scope !== null && !UUID.test(scope)) {
      continue;
    }

    const query = { ...req.query };

    delete query.room;

    if (scope !== null) query.room = scope;

    const scoped = {
      headers: req.headers,
      query
    };

    const secret = getToken(scoped, c.brand);

    if (secret) {
      candidates.set(digest(secret), {
        room: scope,
        req: scoped
      });
    }

    if (candidates.size >= 40) break;
  }

  if (!candidates.size) return [];

  const rows = await sql`
    SELECT * FROM mylook_sessions

    WHERE brand='essex'
    AND expires_at>now()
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

// PROTECT EXISTING PAYMENT

async function guardNewPayment(sql, req, c, current = null) {

  if (c.brand !== "essex") return;

  const passes = await availablePasses(sql, req, c);

  const active = passes.find(p =>
    p.session.state === "paid" &&
    p.session.hasPhoto === true &&
    Number(p.session.creditsRemaining) > 0
  );

  insist(
    !active,
    409,
    "You already have remaining try-ons. Return to your fitting room and use your paid pass."
  );

  const scope = sessionRoom(req, c.brand);

  const awaiting = passes.find(p =>
    ["checkout", "checkout_creating"].includes(p.session.state) &&
    (!current || p.room !== scope)
  );

  insist(
    !awaiting,
    409,
    "A previous payment is awaiting confirmation. Check your payment before purchasing another pass."
  );

}

// ADD LOOKS AND REUSE FAILED CREDITS

async function addLooks(sql, s, c, body, req) {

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

  await expireJobs(sql, s);

  const existing = await sql`
    SELECT id,sort_order,product,state,result_key
    FROM mylook_jobs
    WHERE session_id=${s.id}::uuid
    ORDER BY sort_order
  `;

  if (actionId && existing.some(j => j.id === actionId)) {
    return { accepted: true };
  }

  const chosen = validateChoice(
    body.variantIds,
    await catalog(c)
  );

  const used = new Set(
    existing
      .filter(j => !reusableJob(j))
      .map(j => j.product.lookKey)
  );

  const fresh = actionId
    ? chosen
    : chosen.filter(p => !used.has(p.lookKey));

  if (!fresh.length) return { accepted: true };

  const bySlot = new Map(
    existing.map(j => [Number(j.sort_order), j])
  );

  const free = Array.from(
    { length: MAX_LOOKS },
    (_, i) => ({
      sort_order: i,
      old: bySlot.get(i)
    })
  ).filter(slot => !slot.old || reusableJob(slot.old));

  insist(
    fresh.length <= free.length,
    409,
    "You have no remaining try-ons for this selection."
  );

  const selectedSlots = free.slice(0, fresh.length);

  const recycled = selectedSlots.filter(
    slot => slot.old
  ).length;

  const replacement = body.photo !== undefined;

  let bytes = null;
  let checked = null;
  let newKey = null;

  if (replacement) {

    insist(
      body.adult === true && body.consent === true,
      400,
      "Confirm that you are 18 or over, using your own photo and consent to AI processing."
    );

    const ip = ipBucket(
      req,
      process.env.APP_SESSION_SECRET
    );

    bytes = await decodePhoto(body.photo);

    insist(
      await reserveDaily(
        sql,
        ip,
        1,
        numberLimit(process.env.MAX_PHOTO_CHECKS_PER_IP_DAY, 5)
      ),
      429,
      "Too many photo checks. You can still use your saved photo."
    );

    insist(
      await reserveDaily(
        sql,
        "checks-global",
        1,
        numberLimit(process.env.MAX_PHOTO_CHECKS_PER_DAY, 80)
      ),
      429,
      "Photo checking capacity reached. You can still use your saved photo."
    );

    checked = await inspectPhoto(bytes, c.language);

    if (!checked.accepted) {
      return {
        accepted: false,
        message: checked.message
      };
    }

    checked = {
      ...checked,
      passCapacityReserved:
        s.photo_check?.passCapacityReserved === true
    };
  }

  const extra = s.photo_check?.passCapacityReserved === true
    ? 2 * recycled
    : 2 * fresh.length;

  if (extra > 0) {

    insist(
      await reserveDaily(
        sql,
        "reserved-generations",
        extra,
        numberLimit(process.env.MAX_RESERVED_LOOKS_PER_DAY, 120)
      ),
      429,
      "Today's try-on capacity is reached. Your unused credits have not been spent; please contact the shop."
    );

  }

  const jobs = fresh.map((p, i) => ({

    id: i === 0 && actionId
      ? actionId
      : randomUUID(),

    sort_order: selectedSlots[i].sort_order,

    expected_id: selectedSlots[i].old?.id || null,

    product: p

  }));

  if (replacement) {

    newKey = await privatePut(
      "mylook/" + c.brand + "/" + s.id +
      "/source-" + randomUUID() + ".jpg",
      bytes
    );

  }

  try {

    const added = await sql`

      WITH current_session AS (

        UPDATE mylook_sessions

        SET photo_key=COALESCE(
          ${newKey}::text,
          photo_key
        ),

        photo_check=COALESCE(
          ${checked ? JSON.stringify(checked) : null}::jsonb,
          photo_check
        )

        WHERE id=${s.id}::uuid
        AND brand='essex'
        AND state='paid'
        AND paid_order_id IS NOT NULL
        AND expires_at>now()
        AND photo_key=${s.photo_key}

        RETURNING id,photo_key,photo_check

      ), pin_old AS (

        UPDATE mylook_jobs j

        SET product=jsonb_set(
          j.product,
          '{_sourcePhotoKey}',
          to_jsonb(${s.photo_key}::text),
          true
        )

        WHERE j.session_id=${s.id}::uuid
        AND ${newKey}::text IS NOT NULL
        AND NOT (j.product ? '_sourcePhotoKey')

        AND j.sort_order NOT IN (

          SELECT slot.sort_order

          FROM jsonb_to_recordset(
            ${JSON.stringify(jobs)}::jsonb
          ) AS slot(sort_order int)

        )

        AND EXISTS(
          SELECT 1 FROM current_session
        )

        RETURNING j.id

      ), allocated AS (

        INSERT INTO mylook_jobs(
          id,
          session_id,
          sort_order,
          product,
          engine,
          state,
          attempts
        )

        SELECT

          j.id::uuid,

          s.id,

          j.sort_order,

          j.product || jsonb_build_object(
            '_sourcePhotoKey',
            s.photo_key
          ),

          CASE
            WHEN s.photo_check->>'complex'='true'
            THEN 'nano'
            ELSE 'fashn'
          END,

          'waiting',

          0

        FROM current_session s

        CROSS JOIN jsonb_to_recordset(
          ${JSON.stringify(jobs)}::jsonb
        ) AS j(
          id text,
          sort_order int,
          product jsonb
        )

        WHERE true

        ON CONFLICT (session_id,sort_order)

        DO UPDATE SET

          id=EXCLUDED.id,

          product=EXCLUDED.product,

          engine=EXCLUDED.engine,

          state='waiting',

          attempts=0,

          provider_id=NULL,

          result_key=NULL,

          message=NULL,

          generation_started_at=NULL,

          claim_token=NULL,

          updated_at=now()

        WHERE mylook_jobs.state='failed'
        AND mylook_jobs.result_key IS NULL

        AND mylook_jobs.id::text=(

          SELECT slot.expected_id

          FROM jsonb_to_recordset(
            ${JSON.stringify(jobs)}::jsonb
          ) AS slot(
            sort_order int,
            expected_id text
          )

          WHERE slot.sort_order=EXCLUDED.sort_order

        )

        RETURNING id

      )

      SELECT

        count(*)::int AS count,

        1 / CASE

          WHEN count(*)=${jobs.length}

          THEN 1

          ELSE 0

        END AS all_written

      FROM allocated

    `;

    insist(
      Number(added[0]?.count) === jobs.length,
      409,
      "Your session changed in another tab. Refresh and try again."
    );

  } catch (e) {

    if (newKey) {

      try {

        const [linked] = await sql`

          SELECT id
          FROM mylook_sessions
          WHERE id=${s.id}::uuid
          AND photo_key=${newKey}

          UNION ALL

          SELECT session_id AS id
          FROM mylook_jobs
          WHERE session_id=${s.id}::uuid
          AND product->>'_sourcePhotoKey'=${newKey}

          LIMIT 1

        `;

        if (!linked) await privateDelete([newKey]);

      } catch {}

    }

    if (
      ["23505", "22012"].includes(e?.code) ||
      e instanceof AppError
    ) {

      if (actionId) {

        const [replay] = await sql`
          SELECT id FROM mylook_jobs
          WHERE id=${actionId}::uuid
          AND session_id=${s.id}::uuid
        `;

        if (replay) return { accepted: true };

      }

      throw new AppError(
        409,
        "Your try-ons changed in another tab. Refresh and try again."
      );

    }

    throw e;

  }

  const retiredKeys = new Set(
    selectedSlots
      .map(x => x.old?.product?._sourcePhotoKey)
      .filter(Boolean)
  );

  if (newKey) retiredKeys.add(s.photo_key);

  for (const key of retiredKeys) {

    try {

      const [linked] = await sql`

        SELECT id
        FROM mylook_sessions
        WHERE id=${s.id}::uuid
        AND photo_key=${key}

        UNION ALL

        SELECT session_id AS id
        FROM mylook_jobs
        WHERE session_id=${s.id}::uuid
        AND product->>'_sourcePhotoKey'=${key}

        LIMIT 1

      `;

      if (!linked) await privateDelete([key]);

    } catch (e) {

      console.warn("[MYLOOK OLD SOURCE CLEANUP]", {
        errorType: e?.name
      });

    }

  }

  return { accepted: true };

}

// FINISH FAILED GENERATION

async function finishJobFailure(
  sql,
  s,
  claim,
  expectedState,
  message,
  uncertain = false
) {

  await sql`

    UPDATE mylook_jobs

    SET state=CASE

      WHEN result_key IS NOT NULL

      THEN 'completed'

      WHEN ${uncertain}::boolean

      THEN 'unknown'

      ELSE 'failed'

    END,

    message=CASE

      WHEN result_key IS NOT NULL

      THEN ${jobMessage(
        s.brand,
        "La reprise a échoué. Votre aperçu précédent est conservé.",
        "The new render failed. Your previous preview is kept."
      )}

      ELSE ${message}

    END,

    provider_id=NULL,

    claim_token=NULL,

    updated_at=now()

    WHERE id=${claim.id}::uuid

    AND session_id=${s.id}::uuid

    AND state=${expectedState}

    AND claim_token=${claim.claim_token}::uuid

  `;

}

// RELEASE POLLING LOCK

async function releaseCheck(sql, s, claim) {

  await sql`

    UPDATE mylook_jobs

    SET state='queued',

        claim_token=NULL,

        updated_at=now()

    WHERE id=${claim.id}::uuid

    AND session_id=${s.id}::uuid

    AND state='checking'

    AND claim_token=${claim.claim_token}::uuid

  `;

  await expireJobs(sql, s);

}

// GENERATION WORKFLOW

async function advance(sql, s, id) {

  insist(
    s.state === goodState,
    403,
    "Le paiement Shopify doit être confirmé."
  );

  insist(UUID.test(id), 400, "Look invalide.");

  await expireJobs(sql, s);

  const [job] = await sql`

    SELECT *
    FROM mylook_jobs

    WHERE id=${id}::uuid

    AND session_id=${s.id}::uuid

  `;

  if (!job) return;

  const failure = jobMessage(
    s.brand,
    "Le rendu n’a pas abouti. Choisissez un autre essayage.",
    "This try-on could not be generated. Choose another try-on."
  );

  const photoError = jobMessage(
    s.brand,
    "Photo ou vêtement indisponible. Choisissez un autre essayage.",
    "Photo or garment unavailable. Choose another try-on."
  );

  const uncertain = jobMessage(
    s.brand,
    "Envoi non confirmé. Contactez la boutique avant de réessayer.",
    "Submission could not be confirmed. Contact the shop before trying again."
  );

  if (job.state === "submitting") return;

  if (job.state === "checking") {

    await sql`

      UPDATE mylook_jobs

      SET state='queued',

          claim_token=NULL,

          updated_at=now()

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='checking'

      AND updated_at<now()-interval '90 seconds'

      AND generation_started_at>now()-interval '5 minutes'

    `;

    return;

  }

  // SUBMIT NEW GENERATION

  if (job.state === "waiting") {

    if (Number(job.attempts) >= 2) {

      await sql`

        UPDATE mylook_jobs

        SET state=CASE

          WHEN result_key IS NOT NULL

          THEN 'completed'

          ELSE 'failed'

        END,

        message=${failure},

        claim_token=NULL,

        updated_at=now()

        WHERE id=${id}::uuid

        AND session_id=${s.id}::uuid

        AND state='waiting'

      `;

      return;

    }

    const claimToken = randomUUID();

    const [claim] = await sql`

      UPDATE mylook_jobs

      SET state='submitting',

          attempts=attempts+1,

          generation_started_at=COALESCE(
            generation_started_at,
            now()
          ),

          claim_token=${claimToken}::uuid,

          updated_at=now(),

          provider_id=NULL,

          message=NULL

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='waiting'

      AND attempts<2

      AND (

        generation_started_at IS NULL

        OR generation_started_at>now()-interval '5 minutes'

      )

      AND EXISTS(

        SELECT 1 FROM mylook_sessions

        WHERE id=${s.id}::uuid

        AND state='paid'

        AND expires_at>now()

      )

      RETURNING *

    `;

    if (!claim) return;

    let photo;
    let garment;

    try {

      photo = await privateRead(
        claim.product._sourcePhotoKey || s.photo_key
      );

      garment = await downloadImage(
        claim.product.image,
        "shopify"
      );

    } catch (e) {

      console.warn("[MYLOOK INPUT ERROR]", {
        jobId: id,
        errorType: e?.name,
        status: e?.status
      });

      await finishJobFailure(
        sql,
        s,
        claim,
        "submitting",
        photoError
      );

      return;

    }

    if (!await active(sql, s.id)) return;

    const [liveClaim] = await sql`

      SELECT id FROM mylook_jobs

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='submitting'

      AND claim_token=${claimToken}::uuid

      AND generation_started_at>now()-interval '5 minutes'

    `;

    if (!liveClaim) return;

    let requestId;

    try {

      requestId = await submit(
        claim.engine,
        photo,
        garment
      );

    } catch (e) {

      console.error("[MYLOOK SUBMIT ERROR]", {
        jobId: id,
        engine: claim.engine,
        code: Number(e?.status || 0),
        confirmed: !!e?.confirmed,
        errorType: e?.name
      });

      await finishJobFailure(
        sql,
        s,
        claim,
        "submitting",
        e?.confirmed ? failure : uncertain,
        !e?.confirmed
      );

      return;

    }

    await sql`

      UPDATE mylook_jobs

      SET state='queued',

          provider_id=${requestId},

          claim_token=NULL,

          updated_at=now()

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='submitting'

      AND claim_token=${claimToken}::uuid

    `;

    return;

  }

  // CHECK EXISTING GENERATION

  if (job.state !== "queued") return;

  if (!job.provider_id) {

    await sql`

      UPDATE mylook_jobs

      SET state=CASE

        WHEN result_key IS NOT NULL
        THEN 'completed'

        ELSE 'unknown'

      END,

      message=${uncertain},

      claim_token=NULL,

      updated_at=now()

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='queued'

      AND provider_id IS NULL

    `;

    return;

  }

  const claimToken = randomUUID();

  const [claim] = await sql`

    UPDATE mylook_jobs

    SET state='checking',

        claim_token=${claimToken}::uuid,

        updated_at=now(),

        generation_started_at=COALESCE(
          generation_started_at,
          now()
        )

    WHERE id=${id}::uuid

    AND session_id=${s.id}::uuid

    AND state='queued'

    AND (

      generation_started_at IS NULL

      OR generation_started_at>now()-interval '5 minutes'

    )

    AND EXISTS(

      SELECT 1 FROM mylook_sessions

      WHERE id=${s.id}::uuid

      AND state='paid'

      AND expires_at>now()

    )

    RETURNING *

  `;

  if (!claim) return;

  let saved = null;
  let stage = "poll";

  try {

    const p = await poll(
      claim.engine,
      claim.provider_id
    );

    if (p.waiting) {

      await releaseCheck(sql, s, claim);

      return;

    }

    if (p.failed || !p.url) {

      console.warn("[MYLOOK PROVIDER FAILED]", {
        jobId: id,
        engine: claim.engine,
        code: p.code || 0
      });

      await finishJobFailure(
        sql,
        s,
        claim,
        "checking",
        failure
      );

      return;

    }

    stage = "download";

    const result = await downloadImage(
      p.url,
      "fal"
    );

    if (!await active(sql, s.id)) return;

    stage = "quality";

    let qc;

    try {

      const photo = await privateRead(
        claim.product._sourcePhotoKey || s.photo_key
      );

      const garment = await downloadImage(
        claim.product.image,
        "shopify"
      );

      qc = await inspectResult(
        photo,
        garment,
        result,
        s.brand === "essex" ? "en" : "fr"
      );

    } catch (e) {

      console.warn("[MYLOOK QUALITY CHECK]", {
        jobId: id,
        errorType: e?.name
      });

      qc = {
        accepted: true,
        unverified: true
      };

    }

    if (!qc.accepted && Number(claim.attempts) < 2) {

      const alternate = claim.engine === "nano"
        ? "fashn"
        : "nano";

      await sql`

        UPDATE mylook_jobs

        SET state='waiting',

            engine=${alternate},

            provider_id=NULL,

            claim_token=NULL,

            updated_at=now(),

            message=${jobMessage(
              s.brand,
              "Nous améliorons automatiquement le rendu.",
              "We are improving your preview."
            )}

        WHERE id=${id}::uuid

        AND session_id=${s.id}::uuid

        AND state='checking'

        AND claim_token=${claimToken}::uuid

        AND generation_started_at>now()-interval '5 minutes'

      `;

      await expireJobs(sql, s);

      return;

    }

    if (!await active(sql, s.id)) return;

    // SAVE PRIVATE RESULT

    stage = "save";

    saved = await privatePut(

      "mylook/" +

      s.brand + "/" +

      s.id + "/result-" +

      id + "-" +

      claim.attempts + "-" +

      claimToken + ".jpg",

      result

    );

    stage = "verify-blob";

    await privateRead(saved);

    stage = "complete";

    const message = qc.unverified

      ? jobMessage(
          s.brand,
          "Aperçu prêt ; contrôle automatique indisponible.",
          "Virtual preview ready; automatic quality check unavailable."
        )

      : qc.accepted

      ? jobMessage(
          s.brand,
          "Aperçu virtuel prêt.",
          "Virtual preview ready."
        )

      : jobMessage(
          s.brand,
          "Le rendu peut présenter des différences.",
          "The preview may contain differences."
        );

    const final = await sql`

      UPDATE mylook_jobs

      SET state='completed',

          result_key=${saved},

          message=${message},

          claim_token=NULL,

          updated_at=now()

      WHERE id=${id}::uuid

      AND session_id=${s.id}::uuid

      AND state='checking'

      AND claim_token=${claimToken}::uuid

      AND generation_started_at>now()-interval '5 minutes'

      AND EXISTS(

        SELECT 1 FROM mylook_sessions

        WHERE id=${s.id}::uuid

        AND state='paid'

        AND expires_at>now()

      )

      RETURNING id

    `;

    if (!final.length) {

      await privateDelete([saved]).catch(() => {});

      await expireJobs(sql, s);

      return;

    }

    console.log("[MYLOOK RESULT SAVED]", {
      jobId: id,
      engine: claim.engine
    });

    if (claim.result_key && claim.result_key !== saved) {

      await privateDelete(
        [claim.result_key]
      ).catch(() => {});

    }

  } catch (e) {

    console.error("[MYLOOK ADVANCE ERROR]", {

      jobId: id,

      engine: claim.engine,

      stage,

      code: Number(
        e?.status ||
        e?.statusCode ||
        0
      ),

      errorType: e?.name

    });

    if (saved) {

      try {

        const [linked] = await sql`

          SELECT id FROM mylook_jobs

          WHERE id=${id}::uuid

          AND result_key=${saved}

        `;

        if (!linked) await privateDelete([saved]);

      } catch {}

    }

    await releaseCheck(sql, s, claim);

  }

}

// API HANDLER

export default async function handler(req, res) {

  res.setHeader("Cache-Control", "no-store");

  let c;

  const op = String(
    req.query?.op || "config"
  );

  try {

    c = config(req.query?.brand);

    if (!testAccess(req, res, c, op)) return;

    if (req.method === "GET" && op === "config") {

      if (c.live) assertReady(c);

      return cleanJson(
        res,
        200,
        publicConfig(c)
      );

    }

    assertReady(c);

    if (req.method === "GET" && op === "catalog") {

      return cleanJson(res, 200, {

        ok: true,

        products: await catalog(c, {
          includeSoldOut: c.brand === "essex"
        })

      });

    }

    const sql = await database();

    // GET REQUESTS

    if (req.method === "GET") {

      if (op === "passes") {

        return cleanJson(res, 200, {

          ok: true,

          passes: await availablePasses(sql, req, c)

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

      // SOURCE PHOTO

      if (op === "source") {

        insist(
          c.brand === "essex" &&
          s.state === "paid" &&
          s.paid_order_id &&
          s.photo_key,
          403,
          "Image indisponible."
        );

        const bytes = await privateRead(s.photo_key);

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

      // GENERATED RESULT

      if (op === "result") {

        insist(
          s.state === "paid" &&
          UUID.test(String(req.query.id || "")),
          403,
          "Image indisponible."
        );

        const [j] = await sql`

          SELECT result_key FROM mylook_jobs

          WHERE id=${req.query.id}::uuid

          AND session_id=${s.id}::uuid

          AND result_key IS NOT NULL

        `;

        insist(j, 404, "Image indisponible.");

        let bytes;

        try {

          bytes = await privateRead(j.result_key);

        } catch (e) {

          if (e instanceof AppError && e.status === 410) {

            await sql`

              UPDATE mylook_jobs

              SET state='failed',

                  result_key=NULL,

                  provider_id=NULL,

                  claim_token=NULL,

                  updated_at=now(),

                  message=${jobMessage(
                    s.brand,
                    "Aperçu indisponible. Choisissez un autre essayage.",
                    "Preview unavailable. Choose another try-on."
                  )}

              WHERE id=${req.query.id}::uuid

              AND session_id=${s.id}::uuid

              AND state='completed'

              AND result_key=${j.result_key}

            `;

          }

          throw e;

        }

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

    // POST REQUESTS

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

    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body || {};

    if (op === "prepare") {

      await guardNewPayment(sql, req, c);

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

    // CHECKOUT

    if (op === "checkout") {

      await guardNewPayment(
        sql,
        req,
        c,
        s
      );

      return cleanJson(res, 200, {

        ok: true,

        checkoutUrl: await startCheckout(
          sql,
          s,
          c
        )

      });

    }

    // ADD LOOKS

    if (op === "add-looks") {

      const status = await addLooks(
        sql,
        s,
        c,
        body,
        req
      );

      if (!status.accepted) {

        return cleanJson(res, 200, {
          ok: true,
          ...status
        });

      }

      const fresh = await session(
        sql,
        req,
        c.brand
      );

      return cleanJson(res, 200, {

        ...await viewSession(
          sql,
          fresh,
          req
        ),

        accepted: true

      });

    }

    // ADVANCE GENERATION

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

    // IMPROVE RESULT

    if (op === "redo") {

      insist(
        s.state === "paid" &&
        UUID.test(String(body.jobId || "")),
        403,
        "Look indisponible."
      );

      const r = await sql`

        UPDATE mylook_jobs

        SET state='waiting',

            provider_id=NULL,

            engine=CASE

              WHEN engine='fashn'

              THEN 'nano'

              ELSE 'fashn'

            END,

            message='Reprise du rendu.',

            generation_started_at=NULL,

            claim_token=NULL,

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

    // BUY PRODUCTS

    if (op === "buy") {

      insist(
        s.state === "paid",
        403,
        "Terminez le paiement du pass d’abord."
      );

      const jobs = await sql`

        SELECT product FROM mylook_jobs

        WHERE session_id=${s.id}::uuid

        AND result_key IS NOT NULL

      `;

      const selection = Array.isArray(body.variantIds)
        ? body.variantIds
        : [];

      insist(

        selection.every(id =>
          jobs.some(j => j.product.id === id)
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

    // PROTECT PAID PASSES FROM DELETION

    if (op === "delete") {

      insist(

        c.brand !== "essex" ||

        ![
          "paid",
          "checkout",
          "checkout_creating"
        ].includes(s.state),

        409,

        "Your pass remains active. Contact support if you need your photos deleted."

      );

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
