
import { translate } from "./i18n.js";

import {
  digest,
  getToken,
  insist,
  sessionRoom,
  MAX_LOOKS
} from "./core.js";

export async function database() {

  const { neon } = await import("@neondatabase/serverless");

  return neon(process.env.DATABASE_URL);

}

export async function session(
  sql,
  req,
  brand,
  required = true
) {

  const token = getToken(req, brand);

  if (!token) {

    insist(
      !required,
      401,
      "Votre session a expiré. Recommencez."
    );

    return null;

  }

  const [s] = await sql`
    SELECT *
    FROM mylook_sessions
    WHERE brand=${brand}
    AND token_hash=${digest(token)}
    AND expires_at>now()
    AND state NOT IN ('deleted','expired')
  `;

  insist(
    s || !required,
    401,
    "Votre session a expiré. Recommencez."
  );

  return s || null;

}

// DAILY GENERATION LIMIT

export async function reserveDaily(
  sql,
  bucket,
  amount,
  limit
) {

  if (amount > limit) return false;

  const rows = await sql`
    INSERT INTO mylook_daily_limits(
      day,
      bucket,
      used
    )

    VALUES(
      current_date,
      ${bucket},
      ${amount}
    )

    ON CONFLICT(day,bucket)

    DO UPDATE SET
      used=mylook_daily_limits.used+EXCLUDED.used

    WHERE
      mylook_daily_limits.used+EXCLUDED.used<=${limit}

    RETURNING used
  `;

  return rows.length === 1;

}

// RESTORE FAILED CREDITS

export function reusableJob(job) {

  return (
    job.state === "failed" &&
    !job.result_key
  );

}

export function jobMessage(brand, fr, en) {

  return brand === "essex" ? en : fr;

}

// GENERATION TIMEOUT

export async function expireJobs(sql, s) {

  if (s.state !== "paid") return;

  const msg = jobMessage(

    s.brand,

    "Délai dépassé. Choisissez un autre essayage ou contactez la boutique.",

    "Generation timed out. Choose another try-on or contact the shop."

  );

  const previous = jobMessage(

    s.brand,

    "La reprise a échoué. Votre aperçu précédent est conservé.",

    "The new render did not finish. Your previous preview is kept."

  );

  const uncertain = jobMessage(

    s.brand,

    "Envoi non confirmé. Contactez la boutique avant de réessayer.",

    "Submission could not be confirmed. Contact the shop before trying again."

  );

  const missing = jobMessage(

    s.brand,

    "Aperçu indisponible. Choisissez un autre essayage.",

    "Preview unavailable. Choose another try-on."

  );

  await sql`

    UPDATE mylook_jobs

    SET state=CASE

      WHEN result_key IS NOT NULL
      THEN 'completed'

      WHEN state='submitting'
      THEN 'unknown'

      ELSE 'failed'

    END,

    message=CASE

      WHEN result_key IS NOT NULL
      THEN ${previous}

      WHEN state='submitting'
      THEN ${uncertain}

      WHEN state='completed'
      THEN ${missing}

      ELSE ${msg}

    END,

    provider_id=CASE

      WHEN state='submitting'
      THEN provider_id

      ELSE NULL

    END,

    claim_token=NULL,

    updated_at=now()

    WHERE session_id=${s.id}::uuid

    AND EXISTS (

      SELECT 1

      FROM mylook_sessions

      WHERE id=${s.id}::uuid

      AND state='paid'

      AND expires_at>now()

    )

    AND (

      (

        state IN (
          'waiting',
          'submitting',
          'queued',
          'checking'
        )

        AND generation_started_at
          <=now()-interval '5 minutes'

      )

      OR (

        state='completed'

        AND result_key IS NULL

      )

    )

  `;

}

// PRIVATE PRODUCT DATA

function publicProduct(product) {

  const {
    _sourcePhotoKey,
    ...visible
  } = product;

  return visible;

}

// SESSION AND CREDIT BALANCE

export async function viewSession(
  sql,
  s,
  req = null
) {

  await expireJobs(sql, s);

  const jobs = await sql`

    SELECT

      id,

      sort_order,

      product,

      state,

      attempts,

      result_key,

      message

    FROM mylook_jobs

    WHERE session_id=${s.id}::uuid

    ORDER BY sort_order

  `;

  const room = sessionRoom(req, s.brand);

  const roomQuery = room

    ? "&room=" + encodeURIComponent(room)

    : "";

  const occupied = jobs.filter(

    j => !reusableJob(j)

  ).length;

  return {

    ok: true,

    session: {

      brand: s.brand,

      state: s.state,

      expiresAt: s.expires_at,

      check: s.photo_check,

      checkoutUrl:

        s.state === "checkout"

          ? s.checkout_url

          : null,

      ...(s.brand === "essex" ? {

        creditsRemaining:

          s.state === "paid" &&

          s.paid_order_id &&

          s.photo_key

            ? Math.max(
                0,
                MAX_LOOKS - occupied
              )

            : 0,

        hasPhoto: !!s.photo_key

      } : {}),

      jobs: jobs.map(j => ({

        id: j.id,

        product: publicProduct(j.product),

        state: j.state,

        attempts: j.attempts,

        message: translate(

          j.message,

          s.brand === "essex"

            ? "en"

            : "fr"

        ),

        resultUrl: j.result_key

          ? "/api/my-look?brand=" +

            s.brand +

            "&op=result&id=" +

            j.id +

            roomQuery

          : null

      }))

    }

  };

}

// DELETE SESSION IMAGES

export async function eraseSession(
  sql,
  id,
  privateDelete
) {

  const [s] = await sql`

    SELECT photo_key

    FROM mylook_sessions

    WHERE id=${id}::uuid

  `;

  const jobs = await sql`

    SELECT

      result_key,

      product->>'_sourcePhotoKey'
      AS source_key

    FROM mylook_jobs

    WHERE session_id=${id}::uuid

  `;

  await privateDelete([

    s?.photo_key,

    ...jobs.flatMap(j => [

      j.source_key,

      j.result_key

    ])

  ]);

  await sql`

    UPDATE mylook_sessions

    SET

      photo_key=NULL,

      checkout_url=NULL

    WHERE id=${id}::uuid

  `;

  await sql`

    UPDATE mylook_jobs

    SET

      result_key=NULL,

      provider_id=NULL,

      claim_token=NULL,

      product=product-'_sourcePhotoKey'

    WHERE session_id=${id}::uuid

  `;

}
