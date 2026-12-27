
import { insist, allowedImage, AppError } from "./core.js";

const MAX_INPUT = 2_200_000;
const MAX_RESULT = 14_000_000;

export const dataUrl = bytes =>
  "data:image/jpeg;base64," +
  Buffer.from(bytes).toString("base64");

export async function normalize(bytes, min = 400) {

  const sharp = (await import("sharp")).default;

  insist(
    bytes.length > 0 &&
    bytes.length <= MAX_RESULT,
    400,
    "Image trop volumineuse."
  );

  let m;

  try {

    m = await sharp(bytes, {
      limitInputPixels: 25_000_000
    }).metadata();

  } catch {

    insist(false, 400, "Format de photo non reconnu.");

  }

  insist(
    ["jpeg", "png", "webp"].includes(m.format) &&
    m.width >= min &&
    m.height >= min &&
    (m.pages || 1) === 1,
    400,
    "Choisissez une photo JPG, PNG ou WebP suffisamment nette."
  );

  return sharp(bytes, {
    limitInputPixels: 25_000_000
  })

    .rotate()

    .resize({
      width: 1600,
      height: 1600,
      fit: "inside",
      withoutEnlargement: true
    })

    .jpeg({
      quality: 86
    })

    .toBuffer();

}

export async function decodePhoto(url) {

  insist(
    typeof url === "string" &&
    url.length < Math.ceil(MAX_INPUT * 4 / 3) + 100 &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url),
    400,
    "Photo invalide ou trop volumineuse."
  );

  const bytes = Buffer.from(
    url.slice(url.indexOf(",") + 1),
    "base64"
  );

  insist(
    bytes.length <= MAX_INPUT,
    400,
    "Photo trop volumineuse."
  );

  return normalize(bytes);

}

// SAVE PRIVATE IMAGE

export async function privatePut(key, bytes) {

  const { put } = await import("@vercel/blob");

  insist(
    bytes.length > 0 &&
    bytes.length <= MAX_RESULT,
    400,
    "Image invalide."
  );

  const blob = await put(key, bytes, {

    access: "private",

    contentType: "image/jpeg",

    addRandomSuffix: false,

    allowOverwrite: true,

    abortSignal: AbortSignal.timeout(20000)

  });

  insist(
    typeof blob?.pathname === "string" &&
    blob.pathname.length > 0,
    502,
    "Impossible d’enregistrer l’image."
  );

  return blob.pathname;

}

// READ PRIVATE IMAGE

export async function privateRead(key) {

  insist(
    typeof key === "string" &&
    key.length > 0,
    410,
    "Cette photo a expiré."
  );

  const { get } = await import("@vercel/blob");

  let blob;

  try {

    blob = await get(key, {

      access: "private",

      useCache: false,

      abortSignal: AbortSignal.timeout(20000)

    });

  } catch (e) {

    console.error("[MYLOOK BLOB READ]", {

      errorType: e?.name || "Error",

      status: Number(
        e?.statusCode ||
        e?.status ||
        0
      )

    });

    throw new AppError(
      503,
      "Le stockage des images est temporairement indisponible."
    );

  }

  if (blob === null) {

    console.warn("[MYLOOK BLOB MISSING]");

    throw new AppError(
      410,
      "Cette photo a expiré."
    );

  }

  insist(
    blob?.stream &&
    (
      blob.statusCode === undefined ||
      blob.statusCode === 200
    ),
    503,
    "Le stockage des images est temporairement indisponible."
  );

  const bytes = Buffer.from(
    await new Response(blob.stream).arrayBuffer()
  );

  insist(
    bytes.length > 0 &&
    bytes.length <= MAX_RESULT,
    502,
    "Image invalide."
  );

  return bytes;

}

// DELETE PRIVATE IMAGES

export async function privateDelete(keys) {

  const clean = [
    ...new Set(keys.filter(Boolean))
  ];

  if (clean.length) {

    const { del } = await import("@vercel/blob");

    await del(clean);

  }

}

// DOWNLOAD GENERATED IMAGE

export async function downloadImage(url, source) {

  insist(
    allowedImage(url, source),
    502,
    "Source d’image non autorisée."
  );

  const r = await fetch(url, {

    redirect: "error",

    signal: AbortSignal.timeout(20000)

  });

  if (!r.ok) {

    console.warn("[MYLOOK IMAGE DOWNLOAD]", {

      source,

      status: r.status

    });

  }

  insist(
    r.ok &&
    r.body &&
    Number(r.headers.get("content-length") || 0) <= MAX_RESULT,
    502,
    "Impossible de récupérer l’image."
  );

  const reader = r.body.getReader();

  const chunks = [];

  let size = 0;

  try {

    while (true) {

      const { done, value } = await reader.read();

      if (done) break;

      size += value.length;

      insist(
        size <= MAX_RESULT,
        502,
        "Image trop volumineuse."
      );

      chunks.push(value);

    }

  } finally {

    await reader.cancel().catch(() => {});

  }

  return normalize(
    Buffer.concat(
      chunks.map(x => Buffer.from(x))
    ),
    300
  );

}
