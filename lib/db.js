import { translate } from "./i18n.js";

import {
  digest,
  getToken,
  insist,
  numberLimit,
  sessionRoom
} from "./core.js";

/* DATABASE CONNECTION */

export async function database() {

  const { neon } = await import("@neondatabase/serverless");

  return neon(process.env.DATABASE_URL);
}

/* INDEPENDENT SESSION RETRIEVAL */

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

/* DAILY GENERATION LIMITS */

export async function reserveDaily(
  sql,
  bucket,
  amount,
  limit
) {

  if (amount > limit) return false;

  const rows = await sql`
    INSERT INTO mylook_daily_limits
    (
      day,
      bucket,
      used
    )
    VALUES
    (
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

/* SESSION DETAILS AND PRIVATE RESULTS */

export async function viewSession(
  sql,
  s,
  req = null
) {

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

      jobs: jobs.map(j => ({

        id: j.id,

        product: j.product,

        state: j.state,

        attempts: j.attempts,

        message: translate(
          j.message,
          s.brand === "essex" ? "en" : "fr"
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

/* DELETE ONLY THE CURRENT SESSION */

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
    SELECT result_key
    FROM mylook_jobs
    WHERE session_id=${id}::uuid
  `;

  await privateDelete([
    s?.photo_key,
    ...jobs.map(j => j.result_key)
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
      provider_id=NULL
    WHERE session_id=${id}::uuid
  `;
}
