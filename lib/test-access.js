import {
  createHmac,
  timingSafeEqual
} from "node:crypto";

import { cleanJson } from "./core.js";

const NAME = "__Host-mylook_essex_test";
const MAX_AGE = 86400;

const sign = (key, expiry) =>
  createHmac("sha256", key)
    .update("essex-private-test:" + expiry)
    .digest("hex");

const equal = (a, b) => {

  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    a.length > 512 ||
    b.length > 512
  ) return false;

  const x = Buffer.from(a);
  const y = Buffer.from(b);

  return (
    x.length === y.length &&
    timingSafeEqual(x, y)
  );

};

const page = `
<!doctype html>
<html lang="en">

<head>

<meta charset="utf-8">

<meta name="viewport"
content="width=device-width,initial-scale=1">

<meta name="robots"
content="noindex,nofollow">

<title>Essex Couture — Private Test</title>

<style>

body {
  background:#f8f5ef;
  color:#25211d;
  font:16px Arial,sans-serif;
  margin:0;
  min-height:100vh;
  display:grid;
  place-items:center;
}

main {
  background:#fff;
  width:min(360px,85vw);
  padding:28px;
  box-sizing:border-box;
  border:1px solid #e1d9cb;
  border-radius:12px;
}

h1 {
  font:28px Georgia,serif;
  margin:0 0 14px;
}

p {
  line-height:1.5;
  color:#665b52;
}

label {
  display:block;
  margin:16px 0 8px;
}

input,button {
  box-sizing:border-box;
  width:100%;
  padding:12px;
  border-radius:6px;
  font:inherit;
}

input {
  border:1px solid #bcb2a5;
}

button {
  margin-top:12px;
  border:0;
  background:#302722;
  color:#fff;
  cursor:pointer;
}

#status {
  color:#921e2b;
}

</style>

</head>

<body>

<main>

<h1>Essex Couture</h1>

<p>Private changing room test</p>

<form id="unlock" method="post">

<label for="key">Test access key</label>

<input
  id="key"
  type="password"
  autocomplete="off"
  required
  maxlength="128"
>

<button id="submit">Unlock</button>

<p id="status" role="status"></p>

</form>

</main>

<script>

document.getElementById("unlock")
.addEventListener("submit", async e => {

  e.preventDefault();

  const b = document.getElementById("submit");
  const s = document.getElementById("status");
  const k = document.getElementById("key");

  b.disabled = true;
  s.textContent = "";

  try {

    const r = await fetch(
      location.pathname +
      "?brand=essex&op=unlock",
      {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          key: k.value
        })
      }
    );

    if (!r.ok) {

      s.textContent =
        "Access denied. Check the key.";

      return;

    }

    k.value = "";

    location.replace("/essex-couture");

  } catch {

    s.textContent =
      "Unable to unlock. Try again.";

  } finally {

    b.disabled = false;

  }

});

</script>

</body>

</html>
`;

export function testAccess(
  req,
  res,
  c,
  op,
  env = process.env
) {

  if (
    c.brand !== "essex" ||
    env.ESSEX_TEST_MODE !== "true"
  ) {

    return true;

  }

  const key = env.ESSEX_TEST_ACCESS_KEY;

  if (
    typeof key !== "string" ||
    key.length < 32 ||
    key.length > 128
  ) {

    cleanJson(res, 503, {
      ok: false,
      error: "Private test access is not configured."
    });

    return false;

  }

  if (op === "unlock") {

    if (req.method === "GET") {

      res.setHeader(
        "Content-Type",
        "text/html; charset=utf-8"
      );

      res.setHeader(
        "Cache-Control",
        "no-store"
      );

      res.setHeader(
        "X-Content-Type-Options",
        "nosniff"
      );

      res.setHeader(
        "Referrer-Policy",
        "no-referrer"
      );

      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
      );

      res.status(200).send(page);

      return false;

    }

    if (
      req.method !== "POST" ||
      req.headers.origin !== c.origin
    ) {

      cleanJson(res, 403, {
        ok: false,
        error: "Access denied."
      });

      return false;

    }

    let body;

    try {

      body = typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body;

    } catch {

      body = null;

    }

    if (!equal(body?.key, key)) {

      cleanJson(res, 401, {
        ok: false,
        error: "Access denied."
      });

      return false;

    }

    const expiry =
      Math.floor(Date.now() / 1000) + MAX_AGE;

    res.setHeader(
      "Set-Cookie",
      NAME +
      "=" +
      expiry +
      "." +
      sign(key, expiry) +
      "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" +
      MAX_AGE
    );

    cleanJson(res, 200, {
      ok: true
    });

    return false;

  }

  const v = String(req.headers.cookie || "")
    .split(";")
    .map(x => x.trim())
    .find(x => x.startsWith(NAME + "="))
    ?.slice(NAME.length + 1);

  const m =
    /^(\d{10,12})\.([a-f0-9]{64})$/
    .exec(v || "");

  const now = Math.floor(Date.now() / 1000);

  if (
    m &&
    Number(m[1]) > now &&
    Number(m[1]) <= now + MAX_AGE &&
    equal(m[2], sign(key, m[1]))
  ) {

    return true;

  }

  cleanJson(res, 403, {
    ok: false,
    error: "Private test. Unlock access before using the changing room."
  });

  return false;

}
