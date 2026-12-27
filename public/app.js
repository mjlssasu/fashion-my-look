const $ = id => document.getElementById(id);

const el = (tag, cls, txt) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (txt != null) n.textContent = txt;
  return n;
};

const brand = document.documentElement.dataset.brand;
const isUK = brand === "essex";
const compact = isUK && !!$("product-title");

let focusedProduct = null;
let initialVariant = null;
let compactReady = false;

const variantPreferences = new Map();

const ROOM_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HISTORY_KEY = "mylook_essex_history_v1";

let room = null;
let freshNavigation = false;
let reuseSelection = false;
let pendingTryRequest = null;
let historyEntries = [];
let historyPanel = null;

function newRoomId() {
  if (typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = crypto.getRandomValues(
    new Uint8Array(16)
  );

  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;

  const h = Array.from(
    bytes,
    b => b.toString(16).padStart(2, "0")
  ).join("");

  return h.slice(0, 8) + "-" +
    h.slice(8, 12) + "-" +
    h.slice(12, 16) + "-" +
    h.slice(16, 20) + "-" +
    h.slice(20);
}

function initialiseRoom() {
  if (!compact) return;

  const url = new URL(location.href);
  const supplied = url.searchParams.get("room");

  freshNavigation =
    supplied === null &&
    url.searchParams.has("variant") &&
    url.searchParams.get("legacy") !== "1";

  if (supplied && ROOM_ID.test(supplied)) {
    room = supplied.toLowerCase();
    return;
  }

  if (
    supplied === null &&
    url.searchParams.get("legacy") === "1"
  ) return;

  if (
    supplied === null &&
    !url.searchParams.has("variant")
  ) return;

  room = newRoomId();

  url.searchParams.set("room", room);
  url.searchParams.delete("legacy");

  history.replaceState(
    history.state,
    "",
    url.href
  );
}

function libraryView() {
  return new URLSearchParams(
    location.search
  ).get("view") === "library";
}

function adoptRoom(
  scope,
  reuse = false,
  showLibrary = false
) {
  room = scope || null;

  const url = new URL(location.href);

  if (room) {
    url.searchParams.set("room", room);
    url.searchParams.delete("legacy");
  } else {
    url.searchParams.delete("room");
    url.searchParams.set("legacy", "1");
  }

  if (reuse) {
    url.searchParams.set("reuse", "1");
  } else {
    url.searchParams.delete("reuse");
  }

  if (showLibrary) {
    url.searchParams.set("view", "library");
  } else {
    url.searchParams.delete("view");
  }

  history.replaceState(
    history.state,
    "",
    url.href
  );
}

function requestedProduct() {
  const id = new URLSearchParams(
    location.search
  ).get("variant")?.trim();

  return products.find(
    p => id &&
      (
        p.id === id ||
        p.id.endsWith("/" + id)
      )
  ) || null;
}

function paidCredits(s = session) {
  return compact &&
    s?.state === "paid" &&
    s.hasPhoto === true
    ? Math.max(
        0,
        Math.min(
          3,
          Number(s.creditsRemaining) || 0
        )
      )
    : 0;
}

function usedKeys(s = session) {
  return new Set(
    (s?.jobs || []).map(
      j => j.product.lookKey
    )
  );
}

function usingCredit() {
  return compact &&
    reuseSelection &&
    session?.state === "paid";
}

function selectionLimit() {
  return usingCredit()
    ? paidCredits()
    : 3;
}

function existingLook() {
  if (
    !usingCredit() ||
    selected.size ||
    paidCredits() > 0
  ) return null;

  const current = requestedProduct();

  return current
    ? [...(session?.jobs || [])]
        .reverse()
        .find(
          j => j.product.lookKey === current.lookKey
        ) || null
    : null;
}

async function findPass() {
  const { passes } = await api(
    "passes",
    undefined,
    null
  );

  const requested = requestedProduct();

  const paid = passes.filter(
    x => x.session.state === "paid"
  );

  const active = paid.find(
    x => paidCredits(x.session) > 0
  );

  if (active) return active;

  const existing = requested &&
    paid.find(
      x => usedKeys(x.session).has(
        requested.lookKey
      )
    );

  if (existing) return existing;

  return passes.find(
    x => ["checkout", "checkout_creating"]
      .includes(x.session.state)
  ) || passes.find(
    x =>
      x.session.state === "approved" &&
      requested &&
      usedKeys(x.session).has(requested.lookKey)
  ) || null;
}

function validHistoryEntry(x) {
  return x &&
    (
      x.key === "legacy" ||
      (
        typeof x.key === "string" &&
        ROOM_ID.test(x.key)
      )
    ) &&
    typeof x.title === "string" &&
    x.title.length <= 150 &&
    typeof x.variant === "string" &&
    (
      /^\d+$/.test(x.variant) ||
      x.variant === ""
    ) &&
    Number.isFinite(x.expiresAt) &&
    x.expiresAt > Date.now() &&
    Number.isFinite(x.updatedAt);
}

function readHistory() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(HISTORY_KEY) || "[]"
    );

    if (Array.isArray(saved)) {
      historyEntries = saved;
    }
  } catch {}

  historyEntries = historyEntries
    .filter(validHistoryEntry)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30);

  return historyEntries;
}

function writeHistory() {
  historyEntries = historyEntries
    .filter(validHistoryEntry)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 30);

  try {
    localStorage.setItem(
      HISTORY_KEY,
      JSON.stringify(historyEntries)
    );
  } catch {}
}

function renderHistory() {
  if (!compact) return;

  const currentKey = room || "legacy";

  const entries = readHistory().filter(
    x =>
      x.key !== currentKey ||
      session?.state === "paid"
  );

  entries.sort(
    (a, b) =>
      Number(b.key === currentKey) -
      Number(a.key === currentKey)
  );

  if (!entries.length) {
    if (historyPanel) {
      historyPanel.hidden = true;
    }
    return;
  }

  if (!historyPanel) {
    historyPanel = el(
      "details",
      "photo-details"
    );

    const slot = $("history-slot");

    if (slot) {
      slot.append(historyPanel);
    } else {
      $("app").insertBefore(
        historyPanel,
        $("studio")
      );
    }
  }

  historyPanel.hidden = false;
  historyPanel.replaceChildren();

  historyPanel.append(
    el("summary", "", "My try-on library")
  );

  const list = el("ul");

  for (const item of entries) {
    const li = el("li");

    const isCurrent =
      item.key === currentKey &&
      session?.state === "paid";

    const link = el(
      "a",
      "text-button",
      isCurrent
        ? "My current try-ons"
        : item.title + " — " +
          new Date(
            item.updatedAt
          ).toLocaleString(
            "en-GB",
            {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit"
            }
          )
    );

    const url = new URL(
      location.pathname,
      location.origin
    );

    const variant = isCurrent
      ? (
          new URLSearchParams(
            location.search
          ).get("variant") || item.variant
        )
      : item.variant;

    if (variant) {
      url.searchParams.set(
        "variant",
        variant
      );
    }

    url.searchParams.set(
      "view",
      "library"
    );

    if (item.key === "legacy") {
      url.searchParams.set("legacy", "1");
    } else {
      url.searchParams.set("room", item.key);
    }

    link.href = url.href;

    if (!isCurrent) {
      link.target = "_blank";
      link.rel = "noopener";
    }

    li.append(link);
    list.append(li);
  }

  const menu = el("div", "history-menu");

  menu.append(
    list,
    el(
      "p",
      "fine",
      "Sessions are available in this browser until they expire (normally 24 hours)."
    )
  );

  historyPanel.append(menu);
}

function rememberSession(s, scope = room) {
  if (
    !compact ||
    mode !== "live" ||
    !s ||
    s.brand !== brand
  ) return;

  const expiresAt = Date.parse(s.expiresAt);

  if (
    !Number.isFinite(expiresAt) ||
    expiresAt <= Date.now()
  ) return;

  const key = scope || "legacy";

  const first = s.jobs?.[0]?.product;

  const raw = String(
    first?.id || ""
  ).split("/").pop();

  const variant = /^\d+$/.test(raw)
    ? raw
    : "";

  const title = String(
    first?.title || "My Look session"
  ).slice(0, 150);

  const previous = readHistory().find(
    x => x.key === key
  );

  historyEntries = historyEntries.filter(
    x => x.key !== key
  );

  historyEntries.push({
    key,
    variant,
    title,
    expiresAt,
    updatedAt: previous?.updatedAt || Date.now()
  });

  writeHistory();
  renderHistory();
}

function forgetSession() {
  if (!compact) return;

  const key = room || "legacy";

  historyEntries = readHistory().filter(
    x => x.key !== key
  );

  writeHistory();
  renderHistory();
}

const t = (fr, en) => isUK ? en : fr;

const money = p =>
  new Intl.NumberFormat(
    isUK ? "en-GB" : "fr-FR",
    {
      style: "currency",
      currency: isUK ? "GBP" : "EUR"
    }
  ).format(Number(p));

const samples = [
  {
    id: "demo-rose",
    lookKey: "rose",
    title: t("Robe Riviera", "Riviera Dress"),
    color: t("Rose poudré", "Dusty pink"),
    size: t("Taille unique", "One size"),
    price: "39.90",
    demoIndex: 0
  },
  {
    id: "demo-sable",
    lookKey: "sable",
    title: t("Robe Saint-Tropez", "Saint-Tropez Dress"),
    color: t("Sable", "Sand"),
    size: t("Taille unique", "One size"),
    price: "44.90",
    demoIndex: 1
  },
  {
    id: "demo-nuit",
    lookKey: "nuit",
    title: t("Robe Palm Beach", "Palm Beach Dress"),
    color: t("Bleu nuit", "Midnight blue"),
    size: t("Taille unique", "One size"),
    price: "49.90",
    demoIndex: 2
  }
];

let mode = null;
let products = [];
let selected = new Map();
let basket = new Set();
let photo = null;
let session = null;
let busy = false;
let loopRunning = false;
let demoPaid = false;

const pending = new Set([
  "waiting",
  "queued",
  "submitting",
  "checking"
]);

const message = (id, msg) => {
  const x = $(id);
  x.textContent = msg || "";
  x.hidden = !msg;
};

const run = async (
  button,
  callback,
  err = "global-notice"
) => {
  if (busy) return;

  busy = true;
  button.disabled = true;

  message(err, "");

  try {
    await callback();
  } catch (e) {
    message(
      err,
      e.message || t(
        "Une erreur est survenue.",
        "Something went wrong."
      )
    );
  } finally {
    busy = false;
    button.disabled = false;
    updateVerify();
    updateBuy();
  }
};

async function api(
  op,
  body,
  scope = room
) {
  const query = new URLSearchParams({
    brand,
    op
  });

  if (scope) {
    query.set("room", scope);
  }

  const r = await fetch(
    "/api/my-look?" + query.toString(),
    {
      credentials: "same-origin",
      cache: "no-store",

      ...(body === undefined
        ? {}
        : {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
          })
    }
  );

  const data = await r.json().catch(
    () => null
  );

  if (!r.ok || !data?.ok) {
    throw new Error(
      data?.error ||
      t(
        "Le service est momentanément indisponible.",
        "The service is temporarily unavailable."
      )
    );
  }

  return data;
}

function stage(name) {
  if (compact) {
    const formStage =
      name === "select" ||
      name === "photo";

    if ($("tryon-intro")) {
      $("tryon-intro").hidden = !formStage;
    }

    if ($("tryon-layout")) {
      $("tryon-layout").hidden = !formStage;
    }
  }

  for (
    const id of [
      "select",
      "photo",
      "checkout",
      "results"
    ]
  ) {
    $(id + "-stage").hidden =
      compact && name === "select"
        ? id !== "select" &&
          (id !== "photo" || !compactReady)
        : id !== name;
  }

  const step = name === "select"
    ? 1
    : name === "photo" || name === "checkout"
      ? 2
      : 3;

  document.querySelectorAll(
    "[data-step]"
  ).forEach(
    x => x.classList.toggle(
      "active",
      Number(x.dataset.step) === step
    )
  );
}

function image(p, kind = "garment") {
  if (p.demoIndex !== undefined) {
    const n = el("div", "sheet");

    n.style.setProperty(
      "--col",
      (p.demoIndex * 50) + "%"
    );

    n.style.setProperty(
      "--row",
      kind === "garment"
        ? "0%"
        : "100%"
    );

    n.setAttribute("role", "img");

    n.setAttribute(
      "aria-label",
      p.title + t(" — exemple", " — example")
    );

    return n;
  }

  const n = el("img");

  n.src = p.image;
  n.alt = p.title + " " + (p.color || "");
  n.loading = "lazy";

  return n;
}

function openProductPhoto(
  p,
  kind = "product"
) {
  const dialog = el(
    "dialog",
    "product-photo-dialog"
  );

  if (typeof dialog.showModal !== "function") {
    if (p.image) {
      window.open(
        p.image,
        "_blank",
        "noopener,noreferrer"
      );
    }

    return;
  }

  const returnTo = document.activeElement;

  const close = el(
    "button",
    "product-photo-close",
    "×"
  );

  close.type = "button";

  close.setAttribute(
    "aria-label",
    "Close enlarged photo"
  );

  const caption = el(
    "p",
    "product-photo-caption",
    p.title + (
      p.color ? " — " + p.color : ""
    )
  );

  const visual = el(
    "div",
    "product-photo-large"
  );

  const picture = image(p);

  if (picture.tagName === "IMG") {
    picture.loading = "eager";
  }

  visual.append(picture);

  dialog.setAttribute(
    "aria-label",
    kind === "result"
      ? "Enlarged virtual try-on"
      : "Enlarged product photo"
  );

  dialog.append(
    close,
    visual,
    caption
  );

  close.onclick = () => dialog.close();

  dialog.addEventListener(
    "click",
    e => {
      if (e.target === dialog) {
        dialog.close();
      }
    }
  );

  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
      returnTo?.focus();
    }
  );

  document.body.append(dialog);
  dialog.showModal();
  close.focus();
}

function getSelected() {
  return [...selected.values()]
    .map(id => products.find(p => p.id === id))
    .filter(Boolean);
}

function initialiseCompactSelection() {
  compactReady = false;
  focusedProduct = null;
  initialVariant = null;

  variantPreferences.clear();
  selected.clear();

  if (mode === "demo") {
    initialVariant = products[0] || null;

  } else {
    const requested = new URLSearchParams(
      location.search
    ).get("variant")?.trim();

    if (requested) {
      initialVariant = products.find(
        p =>
          p.id === requested ||
          p.id.endsWith("/" + requested)
      ) || null;
    }

    if (initialVariant) {
      focusedProduct = initialVariant.productId;
    }
  }

  if (initialVariant) {
    compactReady = true;

    if (!usingCredit() || selectionLimit() > 0) {
      selected.set(
        initialVariant.lookKey,
        initialVariant.id
      );
    }

    variantPreferences.set(
      initialVariant.lookKey,
      initialVariant.id
    );
  }
}

function drawCompactProducts() {
  const grid = $("products");

  grid.replaceChildren();

  $("selection-count").hidden = !compactReady;
  $("colour-help").hidden = !compactReady;
  $("product-title").hidden = !compactReady;
  $("shop-return").hidden = compactReady;

  if (!compactReady) {
    grid.append(
      el(
        "p",
        "loading-box",
        'Please open an available product on Essex Couture and select “Try it virtually”.'
      )
    );

    $("photo-stage").hidden = true;

    updateVerify();
    return;
  }

  const relevant = mode === "demo"
    ? products
    : products.filter(
        p => p.productId === focusedProduct
      );

  const groups = new Map();

  relevant.forEach(
    p => {
      if (!groups.has(p.lookKey)) {
        groups.set(p.lookKey, []);
      }

      groups.get(p.lookKey).push(p);
    }
  );

  const ordered = [...groups.entries()].sort(
    ([a], [b]) =>
      Number(b === initialVariant.lookKey) -
      Number(a === initialVariant.lookKey)
  );

  $("product-title").textContent =
    mode === "demo"
      ? "Demo collection"
      : initialVariant.title;

  const limit = selectionLimit();

  const used = usingCredit()
    ? usedKeys()
    : new Set();

  if (usingCredit()) {
    for (
      const key of [...selected.keys()].slice(limit)
    ) {
      selected.delete(key);
    }
  }

  const count = Math.min(
    limit,
    ordered.length
  );

  const previous = existingLook();

  $("colour-help").textContent =
    mode === "demo"
      ? "Choose up to 3 example looks."
      : previous
        ? "You have already tried this outfit."
        : count === 0
          ? "View your existing try-ons."
          : usingCredit() &&
            used.has(initialVariant.lookKey)
            ? "Try this outfit again or choose another colour."
            : count === 1
              ? "Your selected outfit"
              : "Choose up to " + count + " colours.";

  $("count").textContent =
    selected.size + " / " + count;

  grid.classList.toggle(
    "single-colour",
    groups.size === 1
  );

  for (const [key, variants] of ordered) {
    const p =
      variants.find(
        v => v.id === selected.get(key)
      ) ||
      variants.find(
        v => v.id === variantPreferences.get(key)
      ) ||
      variants.find(
        v => v.size && v.size === initialVariant.size
      ) ||
      variants[0];

    const active = selected.has(key);

    const colour = p.color || (
      mode === "demo"
        ? p.title
        : active
          ? "Selected outfit"
          : "Select outfit"
    );

    const card = el(
      "article",
      "colour-card" + (
        active || previous?.product.lookKey === key
          ? " selected"
          : ""
      )
    );

    const previewButton = el(
      "button",
      "colour-preview"
    );

    previewButton.type = "button";

    previewButton.setAttribute(
      "aria-label",
      "Enlarge photo of " + p.title +
      (p.color ? " — " + p.color : "")
    );

    const media = el("div", "colour-photo");

    media.append(image(p));

    const zoomIcon = el(
      "span",
      "colour-zoom-icon",
      "↗"
    );

    zoomIcon.setAttribute(
      "aria-hidden",
      "true"
    );

    media.append(zoomIcon);
    previewButton.append(media);

    previewButton.onclick = () =>
      openProductPhoto(p);

    card.append(previewButton);

    const button = el(
      "button",
      "colour-option"
    );

    button.type = "button";

    button.setAttribute(
      "aria-pressed",
      String(active)
    );

    button.setAttribute(
      "aria-label",
      colour +
      (active ? ", selected" : "") +
      (p.size ? ", " + p.size : "")
    );

    const alreadyTried = used.has(key);

    button.disabled =
      limit === 0 ||
      (!active && selected.size >= limit);

    const tick = el(
      "span",
      "colour-tick",
      active || alreadyTried ? "✓" : "+"
    );

    tick.setAttribute(
      "aria-hidden",
      "true"
    );

    button.append(
      tick,
      el(
        "span",
        "colour-name",
        alreadyTried
          ? colour + " · Tried before"
          : colour
      )
    );

    button.onclick = () => {
      if (busy) return;

      if (selected.has(key)) {
        selected.delete(key);
      } else if (selected.size < limit) {
        selected.set(key, p.id);
      }

      variantPreferences.set(
        key,
        p.id
      );

      drawCompactProducts();

      const next = [
        ...grid.querySelectorAll(".colour-option")
      ][
        ordered.findIndex(([k]) => k === key)
      ];

      next?.focus({ preventScroll: true });
    };

    card.append(button);

    if (variants.length > 1) {
      const sizes = el(
        "select",
        "variant colour-size"
      );

      sizes.setAttribute(
        "aria-label",
        "Size for " + colour
      );

      sizes.disabled = limit === 0;

      for (const v of variants) {
        const opt = el(
          "option",
          "",
          v.size || v.variantTitle || "One size"
        );

        opt.value = v.id;
        sizes.append(opt);
      }

      sizes.value = p.id;

      sizes.onchange = () => {
        if (busy) return;

        variantPreferences.set(
          key,
          sizes.value
        );

        if (selected.has(key)) {
          selected.set(
            key,
            sizes.value
          );
        }

        drawCompactProducts();

        const next = [
          ...grid.children
        ][
          ordered.findIndex(([k]) => k === key)
        ]?.querySelector("select");

        next?.focus({ preventScroll: true });
      };

      card.append(sizes);

    } else if (
      p.size &&
      p.size.toLowerCase() !== "one size"
    ) {
      card.append(
        el(
          "span",
          "colour-size-label",
          p.size
        )
      );
    }

    grid.append(card);
  }

  if (!$("select-stage").hidden) {
    $("photo-stage").hidden = false;
  }

  $("selected-details").textContent =
    selected.size
      ? selected.size + " try-on" +
        (selected.size === 1 ? "" : "s") +
        " selected"
      : previous
        ? "Already tried — no extra credit used"
        : "Select at least one colour";

  renderPassForm();
  updateVerify();
}

function drawProducts() {
  if (compact) {
    drawCompactProducts();
    return;
  }

  const term = $("search")
    .value
    .toLowerCase()
    .trim();

  const groups = new Map();

  products.forEach(p => {
    if (!groups.has(p.lookKey)) {
      groups.set(p.lookKey, []);
    }

    groups.get(p.lookKey).push(p);
  });

  const grid = $("products");

  grid.replaceChildren();

  let count = 0;

  for (const [key, variants] of groups) {
    const p = variants.find(
      v => v.id === selected.get(key)
    ) || variants[0];

    if (
      !variants.some(
        v => [
          v.title,
          v.color,
          v.variantTitle,
          v.size
        ].join(" ").toLowerCase().includes(term)
      )
    ) continue;

    count++;

    const card = el(
      "article",
      "product-card" +
      (selected.has(key) ? " selected" : "")
    );

    const media = el("div", "product-media");
    media.append(image(p));

    const body = el("div", "card-body");
    const title = el("div", "card-title", p.title);

    const row = el("div", "card-row");

    row.append(
      el(
        "span",
        "muted",
        p.color || p.variantTitle || ""
      ),
      el("strong", "", money(p.price))
    );

    const variant = el("select", "variant");

    variant.setAttribute(
      "aria-label",
      t("Taille de ", "Size of ") + p.title
    );

    variants.forEach(v => {
      const opt = el(
        "option",
        "",
        v.size ||
        v.variantTitle ||
        t("Taille unique", "One size")
      );

      opt.value = v.id;
      variant.append(opt);
    });

    variant.value = p.id;

    const button = el(
      "button",
      "select-look",
      selected.has(key)
        ? t("✓ Sélectionné", "✓ Selected")
        : t("+ Choisir ce look", "+ Choose this look")
    );

    button.disabled =
      !selected.has(key) &&
      selected.size >= 3;

    variant.addEventListener(
      "change",
      () => {
        if (selected.has(key)) {
          selected.set(key, variant.value);
          drawProducts();

        } else {
          const v = variants.find(
            v => v.id === variant.value
          );

          media.replaceChildren(image(v));
          row.lastChild.textContent = money(v.price);
        }
      }
    );

    button.addEventListener(
      "click",
      () => {
        if (selected.has(key)) {
          selected.delete(key);
        } else if (selected.size < 3) {
          selected.set(key, variant.value);
        }

        drawProducts();
      }
    );

    body.append(
      title,
      row,
      variant,
      button
    );

    card.append(media, body);
    grid.append(card);
  }

  if (!count) {
    grid.append(
      el(
        "p",
        "loading-box",
        t(
          "Aucun vêtement disponible pour cette recherche.",
          "No garments match your search."
        )
      )
    );
  }

  $("product-count").textContent =
    count + " look" + (count === 1 ? "" : "s");

  $("count").textContent =
    selected.size + " / 3";

  $("selection-text").firstElementChild.textContent =
    selected.size
      ? selected.size +
        t(" look(s) sélectionné(s)", " look(s) selected")
      : t("Choisissez jusqu’à 3 looks", "Choose up to 3 looks");

  $("to-photo").disabled =
    selected.size === 0;
}

function scrollStudio() {
  $("studio").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

function drawSummary(root, items) {
  root.replaceChildren();

  for (const p of items) {
    const r = el("div", "mini-look");
    const thumb = el("div", "mini-thumb");

    thumb.append(image(p));

    const text = el("div");

    text.append(
      el("strong", "", p.title),
      el(
        "small",
        "muted",
        [p.color, p.size].filter(Boolean).join(" · ")
      )
    );

    r.append(thumb, text);
    root.append(r);
  }
}

function renderPhoto() {
  if (!photo) return;

  const canvas = $("preview");

  const w = photo.width || photo.naturalWidth;
  const h = photo.height || photo.naturalHeight;

  let sw = w;
  let sh = h;
  let sx = 0;
  let sy = 0;

  if ($("crop").checked) {
    const zoom = Number($("zoom").value);
    const ratio = 4 / 5;

    sw = Math.min(w, h * ratio) / zoom;
    sh = sw / ratio;

    sx = (w - sw) *
      (Number($("pan-x").value) + 1) / 2;

    sy = (h - sh) *
      (Number($("pan-y").value) + 1) / 2;
  }

  const scale = Math.min(
    1,
    1600 / Math.max(sw, sh)
  );

  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);

  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "white";

  ctx.fillRect(
    0, 0,
    canvas.width,
    canvas.height
  );

  ctx.drawImage(
    photo,
    sx, sy, sw, sh,
    0, 0,
    canvas.width,
    canvas.height
  );

  $("crop-options").hidden =
    !$("crop").checked;

  updateVerify();
}

function renderPassForm() {
  if (!compact || !$("paid-photo")) return;

  const reuse = usingCredit();
  const previous = existingLook();
  const hasResult = !!previous?.resultUrl;

  $("paid-photo").hidden = !reuse;

  $("photo-guidance").textContent =
    previous
      ? hasResult
        ? "You have already tried this outfit. Here is your saved result."
        : pending.has(previous.state)
          ? "Your try-on is being created. View its progress in your library."
          : "A try-on for this outfit already exists in your library."
      : reuse
        ? "Your original photo is ready for another try-on. No need to upload it again."
        : "For best results, upload a clear, full-length photo of yourself, facing the camera in good lighting.";

  $("photo-title").textContent =
    previous
      ? "Your try-on"
      : reuse
        ? "Your photo"
        : "Upload your photo";

  $("consent-area").hidden = reuse;
  $("upload-placeholder").hidden = reuse || !!photo;
  $("photo-preview").hidden = reuse || !photo;

  $("pass-price").textContent =
    reuse
      ? paidCredits() + " left"
      : "£1.99";

  $("pass-description").textContent =
    reuse
      ? "Pass paid · " +
        (3 - paidCredits()) +
        " of 3 used"
      : "3 virtual try-ons";

  const remaining = paidCredits();

  const repeat =
    reuse &&
    [...selected.keys()].some(
      key => usedKeys().has(key)
    );

  $("verify-photo").textContent =
    previous
      ? "View my try-ons"
      : reuse
        ? remaining === 0
          ? "All 3 try-ons used"
          : (repeat ? "Try again" : "Try it on") +
            " — " + remaining +
            " try-on" +
            (remaining === 1 ? "" : "s") +
            " left"
        : "Try it on — £1.99";

  $("payment-note").textContent =
    reuse
      ? repeat
        ? "Trying this garment again uses one of your remaining credits."
        : "Use your remaining try-ons within your 24-hour session."
      : "One payment for 3 try-ons. Your photo is checked before payment.";

  $("view-paid-results").hidden =
    !reuse || !!previous;

  $("view-paid-results").textContent =
    "My try-on library";

  if (reuse) {
    const q = new URLSearchParams({
      brand,
      op: "source"
    });

    if (room) q.set("room", room);

    const url = hasResult
      ? resultLink(previous.resultUrl) +
        "&v=" + previous.attempts
      : "/api/my-look?" + q.toString();

    const img = $("paid-photo-img");

    if (img.getAttribute("src") !== url) {
      img.src = url;
    }

    img.alt = hasResult
      ? "Your saved virtual try-on"
      : "Your previously uploaded photo";

    const caption = $("paid-photo")
      .querySelector("small");

    if (caption) {
      caption.textContent = hasResult
        ? "Your saved try-on"
        : "Your saved photo";
    }

  } else {
    $("paid-photo-img").removeAttribute("src");
  }
}

function updateVerify() {
  const allowed = usingCredit()
    ? selected.size <= paidCredits() &&
      paidCredits() > 0
    : !!photo &&
      $("adult").checked &&
      $("consent").checked &&
      $("preview").width >= 400 &&
      $("preview").height >= 400;

  $("verify-photo").disabled =
    busy ||
    !mode ||
    (
      !existingLook() &&
      (!selected.size || !allowed)
    );
}

async function localPhoto(file) {
  if (!file) return;

  if (file.size > 15 * 1024 * 1024) {
    throw new Error(
      t(
        "Choisissez une photo de moins de 15 Mo.",
        "Choose a photo smaller than 15 MB."
      )
    );
  }

  let decoded;

  try {
    decoded = await createImageBitmap(
      file,
      { imageOrientation: "from-image" }
    );

  } catch {
    const url = URL.createObjectURL(file);

    try {
      decoded = new Image();
      decoded.src = url;
      await decoded.decode();

    } finally {
      URL.revokeObjectURL(url);
    }
  }

  if (
    (decoded.width || decoded.naturalWidth) < 400 ||
    (decoded.height || decoded.naturalHeight) < 400
  ) {
    decoded.close?.();

    throw new Error(
      t(
        "La photo doit mesurer au moins 400 × 400 pixels.",
        "The photo must be at least 400 × 400 pixels."
      )
    );
  }

  photo?.close?.();
  photo = decoded;

  $("crop").checked = false;
  $("zoom").value = 1;
  $("pan-x").value = 0;
  $("pan-y").value = 0;

  $("upload-placeholder").hidden = true;
  $("photo-preview").hidden = false;

  renderPhoto();
}

function encodedPhoto() {
  const c = $("preview");

  for (const q of [.90, .8, .65, .5]) {
    const a = c.toDataURL("image/jpeg", q);

    if (a.length < 2900000) {
      return a;
    }
  }

  throw new Error(
    t(
      "Image trop volumineuse. Choisissez une autre photo.",
      "Image is too large. Choose another photo."
    )
  );
}

function clearPhoto() {
  photo?.close?.();
  photo = null;

  $("photo-file").value = "";
  $("photo-preview").hidden = true;
  $("upload-placeholder").hidden = false;
  $("preview").width = 1;
  $("preview").height = 1;
  $("adult").checked = false;
  $("consent").checked = false;

  updateVerify();
}

function showCheckout() {
  rememberSession(session);

  reuseSelection = false;

  stage("checkout");

  const items = session
    ? session.jobs.map(j => j.product)
    : getSelected();

  drawSummary(
    $("checkout-looks"),
    items
  );

  $("checkout-quantity").textContent =
    items.length;

  message(
    "checkout-message",
    mode === "demo"
      ? t(
          "Photo prête pour la démonstration. Aucun paiement réel ni contrôle IA ne sera effectué.",
          "Photo ready for the demo. No real payment or AI check will take place."
        )
      : session.check?.message ||
        t(
          "Votre photo a passé la vérification initiale.",
          "Your photo passed the initial check."
        )
  );

  if (compact && mode === "live") {
    message(
      "checkout-message",
      session?.state === "checkout_creating"
        ? "Preparing secure checkout…"
        : session?.checkoutUrl
          ? "Complete payment in Shopify, then return to this tab. Your try-ons will start automatically."
          : "Your photo is checked. Continue to secure Shopify checkout."
    );
  }

  $("pay").textContent =
    mode === "demo"
      ? t("Simuler le pass (0 €)", "Simulate pass (£0)")
      : compact
        ? "Continue to payment ↗"
        : t(
            "Préparer mon paiement Shopify ↗",
            "Prepare my Shopify checkout ↗"
          );

  $("payment-url").hidden =
    !session?.checkoutUrl;

  $("check-payment").hidden =
    compact || !session?.checkoutUrl;

  $("pay").hidden =
    !!session?.checkoutUrl ||
    session?.state === "checkout_creating";

  if (session?.checkoutUrl) {
    $("payment-url").href = session.checkoutUrl;
    startLoop();

  } else if (
    session?.state === "checkout_creating"
  ) {
    startLoop();
  }

  scrollStudio();
}

function checkoutWindow() {
  try {
    const w = window.open(
      "about:blank",
      "_blank"
    );

    if (w) {
      try {
        w.opener = null;

        w.document.title =
          "My Look — Preparing checkout";

        w.document.body.textContent =
          "Checking your photo and preparing secure Shopify checkout…";
      } catch {}
    }

    return w;

  } catch {
    return null;
  }
}

async function goCheckout(tab) {
  const r = await api("checkout", {});

  session.checkoutUrl = r.checkoutUrl;
  session.state = "checkout";

  showCheckout();

  if (tab && !tab.closed) {
    tab.location.replace(r.checkoutUrl);
    return true;
  }

  return false;
}

function beginCreditSelection() {
  if (
    !requestedProduct() ||
    session?.state !== "paid" ||
    !session.hasPhoto ||
    (
      !paidCredits() &&
      !usedKeys().has(requestedProduct().lookKey)
    )
  ) return;

  reuseSelection = true;

  adoptRoom(room, true);
  initialiseCompactSelection();

  stage("select");
  drawProducts();
  scrollStudio();
}

function resultLink(value) {
  const url = new URL(
    value,
    location.origin
  );

  if (
    room &&
    url.origin === location.origin &&
    url.pathname === "/api/my-look"
  ) {
    url.searchParams.set("room", room);
  }

  return url.href;
}

// Share the actual photo, not a private session URL.

function resultShare(job) {
  const details = el(
    "details",
    "result-share"
  );

  details.append(
    el("summary", "", "Share photo")
  );

  const panel = el(
    "div",
    "result-share-panel"
  );

  const filename =
    "my-look-" +
    String(job.id)
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 40) +
    ".jpg";

  const url = resultLink(job.resultUrl);

  const nativeAvailable =
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File === "function";

  if (nativeAvailable) {
    const share = el(
      "button",
      "secondary full result-native-share",
      "Share image…"
    );

    share.type = "button";
    share.disabled = true;

    const status = el(
      "p",
      "fine result-share-status",
      "Preparing photo…"
    );

    status.setAttribute("role", "status");

    let file = null;
    let loading = false;

    details.addEventListener(
      "toggle",
      async () => {
        if (
          !details.open ||
          file ||
          loading
        ) return;

        loading = true;
        share.disabled = true;

        status.textContent = "Preparing photo…";

        try {
          const response = await fetch(
            url,
            {
              credentials: "same-origin",
              cache: "no-store"
            }
          );

          if (!response.ok) {
            throw new Error("Photo is unavailable.");
          }

          const blob = await response.blob();

          if (!blob.type.startsWith("image/")) {
            throw new Error("Photo is unavailable.");
          }

          const next = new File(
            [blob],
            filename,
            { type: blob.type }
          );

          if (
            typeof navigator.canShare === "function" &&
            !navigator.canShare({ files: [next] })
          ) {
            share.hidden = true;

            status.textContent =
              "Use the download and app links below.";

            return;
          }

          file = next;
          share.disabled = false;

          status.textContent =
            "Choose WhatsApp, email, Instagram or another available app.";

        } catch {
          status.textContent =
            "Could not prepare sharing. Download the photo instead.";

        } finally {
          loading = false;
        }
      }
    );

    share.onclick = async () => {
      if (!file || share.disabled) return;

      try {
        await navigator.share({
          files: [file],
          title: "My Look — Essex Couture"
        });

      } catch (e) {
        if (e?.name !== "AbortError") {
          status.textContent =
            "Sharing is unavailable. Download the photo and attach it manually.";
        }
      }
    };

    panel.append(share, status);
  }

  const instruction = el(
    "p",
    "fine",
    "To share manually, download the photo, then attach it in your preferred app."
  );

  const download = el(
    "a",
    "secondary full result-share-download",
    "Download photo to share"
  );

  download.href = url;
  download.download = filename;

  const links = el(
    "div",
    "result-share-links"
  );

  const text =
    "My virtual try-on from Essex Couture";

  const email = el(
    "a",
    "text-button",
    "Email"
  );

  email.href =
    "mailto:?subject=" +
    encodeURIComponent(text) +
    "&body=" +
    encodeURIComponent(
      "See my virtual try-on from Essex Couture! (Attach the downloaded photo.)"
    );

  const whatsapp = el(
    "a",
    "text-button",
    "WhatsApp"
  );

  whatsapp.href =
    "https://wa.me/?text=" +
    encodeURIComponent(text);

  whatsapp.target = "_blank";
  whatsapp.rel = "noopener noreferrer";

  const instagram = el(
    "a",
    "text-button",
    "Instagram"
  );

  instagram.href = "https://www.instagram.com/";
  instagram.target = "_blank";
  instagram.rel = "noopener noreferrer";

  links.append(
    email,
    whatsapp,
    instagram
  );

  panel.append(
    instruction,
    download,
    links
  );

  details.append(panel);

  return details;
}

// Basket selection.

function toggleBasketProduct(p) {
  if (busy) return;

  if (basket.has(p.id)) {
    basket.delete(p.id);

  } else {
    for (const j of session?.jobs || []) {
      if (j.product.lookKey === p.lookKey) {
        basket.delete(j.product.id);
      }
    }

    basket.add(p.id);
  }

  updateBuy();
}

// My Try-on Library.

function drawResults() {
  rememberSession(session);

  reuseSelection = false;

  if (compact) {
    adoptRoom(room, false, true);
  }

  stage("results");

  if (compact && $("result-pass")) {
    const credits = paidCredits();

    $("result-pass").hidden =
      mode !== "live";

    $("result-credit-text").textContent =
      session.jobs.length + " of 3 try-ons used";

    $("result-credit-count").textContent =
      credits
        ? credits + " remaining · £1.99 already paid"
        : "All 3 try-ons used";

    $("browse-more").href =
      $("shop-link").href;

    $("browse-more").textContent =
      "Back to shop ↗";

    const current = requestedProduct();
    const used = usedKeys();

    $("try-more-colours").textContent =
      "Back to selected product";

    $("try-more-colours").hidden =
      !(
        current &&
        session.hasPhoto &&
        (
          credits ||
          used.has(current.lookKey)
        )
      );
  }

  const root = $("results");
  root.replaceChildren();

  for (const job of session.jobs) {
    const p = job.product;

    const card = el(
      "article",
      "result-card"
    );

    const visual = el(
      "div",
      "result-placeholder"
    );

    if (mode === "demo") {

      visual.append(image(p, "result"));

      visual.append(
        el(
          "span",
          "demo-mark",
          t(
            "Exemple · mannequin fictive",
            "Example · fictional model"
          )
        )
      );

    } else if (job.resultUrl) {

      const img = el("img");

      img.src =
        resultLink(job.resultUrl) +
        "&v=" + job.attempts;

      img.alt =
        t(
          "Essayage virtuel de ",
          "Virtual try-on of "
        ) + p.title;

      if (compact) {
        const preview = el(
          "button",
          "result-preview-button"
        );

        preview.type = "button";

        preview.setAttribute(
          "aria-label",
          "Enlarge your try-on of " + p.title
        );

        const zoom = el(
          "span",
          "colour-zoom-icon",
          "↗"
        );

        zoom.setAttribute(
          "aria-hidden",
          "true"
        );

        preview.append(img, zoom);

        preview.onclick = () =>
          openProductPhoto(
            {
              ...p,
              image: img.src,
              demoIndex: undefined
            },
            "result"
          );

        visual.append(preview);

      } else {
        visual.append(img);
      }

    } else {
      visual.append(
        el(
          "span",
          "",
          pending.has(job.state)
            ? t(
                "Création en cours…",
                "Creating your look…"
              )
            : t(
                "Rendu indisponible",
                "Preview unavailable"
              )
        )
      );
    }

    const body = el(
      "div",
      "card-body"
    );

    body.append(
      el("h3", "", p.title),

      el(
        "p",
        "muted",
        [
          p.color,
          p.size,
          money(p.price)
        ].filter(Boolean).join(" · ")
      )
    );

    const detail = el(
      "p",
      "fine",
      job.message || ""
    );

    body.append(detail);

    if (job.state === "completed") {

      if (compact) {
        const add = el(
          "button",
          "primary full result-basket-button"
        );

        add.type = "button";

        add.setAttribute(
          "data-basket-id",
          p.id
        );

        add.onclick = () =>
          toggleBasketProduct(p);

        body.append(add);
      }

      if (
        mode === "live" &&
        job.resultUrl
      ) {

        const actions = el(
          "div",
          "result-actions"
        );

        const download = el(
          "a",
          "text-button",
          t("Télécharger", "Download")
        );

        download.href =
          resultLink(job.resultUrl);

        download.download = "my-look.jpg";

        const product = el(
          "a",
          "text-button",
          t(
            "Voir le vêtement ↗",
            "View garment ↗"
          )
        );

        product.href = p.productUrl;
        product.target = "_blank";
        product.rel = "noopener";

        actions.append(
          download,
          product
        );

        body.append(actions);

        if (compact) {

          body.append(resultShare(job));

        } else if (job.attempts === 1) {

          const redo = el(
            "button",
            "secondary full",
            t(
              "Améliorer une fois ce rendu",
              "Improve this result once"
            )
          );

          redo.onclick = () =>
            run(
              redo,
              async () => {
                session = (
                  await api(
                    "redo",
                    { jobId: job.id }
                  )
                ).session;

                drawResults();
                startLoop();
              },
              "results-notice"
            );

          body.append(redo);
        }
      }

      if (!compact) {
        const label = el(
          "label",
          "basket-check"
        );

        const checkbox = el("input");

        checkbox.type = "checkbox";
        checkbox.checked = basket.has(p.id);

        checkbox.onchange = () => {
          if (checkbox.checked) {
            basket.add(p.id);
          } else {
            basket.delete(p.id);
          }

          updateBuy();
        };

        label.append(
          checkbox,
          el(
            "span",
            "",
            t(
              "Ajouter à mon panier",
              "Add to my basket"
            )
          )
        );

        body.append(label);
      }
    }

    card.append(visual, body);
    root.append(card);
  }

  message(
    "results-notice",

    mode === "demo"
      ? t(
          "Ces exemples sont des photos fictives, et non des transformations de votre photo.",
          "These are fictional sample photos, not transformations of your photo."
        )

      : session.jobs.some(
          j => ["failed", "unknown"].includes(j.state)
        )

        ? t(
            "Un rendu nécessite notre aide. Contactez la boutique avec votre confirmation de paiement.",
            "A result needs our help. Contact the shop with your payment confirmation."
          )

        : t(
            "Les essayages sont des aperçus visuels. La taille et la coupe réelles peuvent différer.",
            "Try-ons are visual previews. Actual size and fit may differ."
          )
  );

  updateBuy();
}

function updateBuy() {
  $("buy").disabled =
    busy || !basket.size;

  $("basket-summary").textContent =
    basket.size
      ? basket.size +
        t(
          " vêtement(s) choisi(s)",
          " garment(s) selected"
        )
      : t(
          "Votre sélection boutique",
          "Your shopping selection"
        );

  if (compact) {
    for (
      const button of $("results")
        .querySelectorAll(".result-basket-button")
    ) {
      const selected = basket.has(
        button.getAttribute("data-basket-id")
      );

      button.setAttribute(
        "aria-pressed",
        String(selected)
      );

      button.disabled = busy;

      button.textContent =
        selected
          ? "✓ Selected for basket · Remove"
          : "Add to my basket";
    }
  }
}

function acceptSession(s) {
  if (s && s.brand !== brand) {
    throw new Error(
      t(
        "Boutique incorrecte.",
        "Incorrect store."
      )
    );
  }

  session = s;

  if (!s) return;

  if (s.state === "paid") {
    drawResults();
    startLoop();

  } else if (
    ["approved", "checkout", "checkout_creating"]
      .includes(s.state)
  ) {
    showCheckout();
  }
}

async function startLoop() {
  if (loopRunning || mode !== "live") return;

  loopRunning = true;

  try {
    while (
      session &&
      ["checkout_creating", "checkout", "paid"]
        .includes(session.state)
    ) {

      await new Promise(
        r => setTimeout(r, 7000)
      );

      if (!session || busy) continue;

      try {
        let next = (
          await api("session")
        ).session;

        if (!next) {
          session = null;

          message(
            "global-notice",
            t(
              "La session a expiré. Contactez la boutique si vous avez payé.",
              "Your session has expired. Contact the shop if you paid."
            )
          );

          break;
        }

        if (next.brand !== brand) {
          throw new Error(
            t(
              "Boutique incorrecte.",
              "Incorrect store."
            )
          );
        }

        if (next.state === "paid") {

          const jobs = next.jobs.filter(
            j => pending.has(j.state)
          );

          if (jobs.length && !busy) {
            const target = jobs.find(
              j => j.state === "waiting"
            ) || jobs[0];

            next = (
              await api(
                "advance",
                {
                  jobId: target.id
                }
              )
            ).session;
          }

          session = next;

          if (!reuseSelection) {
            drawResults();
          } else {
            drawProducts();
            updateVerify();
          }

          if (
            !next.jobs.some(
              j => pending.has(j.state)
            )
          ) break;

        } else {
          session = next;

          if (next.state === "approved") {
            showCheckout();
            break;
          }

          if (
            !["checkout_creating", "checkout"]
              .includes(next.state)
          ) break;

          if (
            next.state === "checkout" &&
            $("payment-url").hidden
          ) {
            showCheckout();
          }
        }

      } catch (e) {

        message(
          "global-notice",
          e.message +
          t(
            " Les résultats déjà obtenus restent disponibles. Réessayez avec Actualiser.",
            " Your existing results remain available. Try Refresh."
          )
        );

        break;
      }
    }

  } finally {
    loopRunning = false;
  }
}

async function reset(button) {
  if (
    mode === "live" &&
    session &&
    !confirm(
      t(
        "Supprimer les photos et la séance ? Cette action ne déclenche pas de remboursement automatique.",
        "Delete photos and session? This does not automatically issue a refund."
      )
    )
  ) return;

  await run(
    button,
    async () => {
      if (mode === "live" && session) {
        await api("delete", {});
        forgetSession();
      }

      session = null;
      reuseSelection = false;
      pendingTryRequest = null;
      demoPaid = false;

      basket.clear();
      selected.clear();

      clearPhoto();

      if (compact) {
        adoptRoom(room, false);
        initialiseCompactSelection();
      }

      stage("select");
      drawProducts();
      scrollStudio();
    }
  );
}

if ($("begin")) {
  $("begin").onclick = scrollStudio;
}

if ($("search")) {
  $("search").oninput = drawProducts;
}

if ($("to-photo")) {
  $("to-photo").onclick = () => {
    drawSummary(
      $("look-summary"),
      getSelected()
    );

    stage("photo");
    scrollStudio();
  };
}

if ($("back-to-looks")) {
  $("back-to-looks").onclick = () => {
    stage("select");
    scrollStudio();
  };
}

$("choose-file").onclick =
$("replace-file").onclick = () => {
  if (!busy) {
    $("photo-file").click();
  }
};

$("photo-file").onchange = async () => {
  message("photo-msg", "");

  try {
    await localPhoto(
      $("photo-file").files[0]
    );

  } catch (e) {
    message(
      "photo-msg",
      e.message ||
      t(
        "Format non reconnu. Essayez JPG, PNG ou WebP.",
        "Unrecognised format. Try JPG, PNG or WebP."
      )
    );
  }
};

for (
  const id of [
    "crop",
    "zoom",
    "pan-x",
    "pan-y"
  ]
) {
  $(id).oninput = renderPhoto;
}

$("consent").onchange =
$("adult").onchange =
  updateVerify;

$("verify-photo").onclick = () => {
  if (busy || $("verify-photo").disabled) return;

  if (existingLook()) {
    drawResults();
    startLoop();
    scrollStudio();
    return;
  }

  const credit = usingCredit();

  const tab =
    compact &&
    mode === "live" &&
    !credit
      ? checkoutWindow()
      : null;

  let navigated = false;

  return run(
    $("verify-photo"),

    async () => {
      try {

        if (credit) {

          if (
            !selected.size ||
            selected.size > paidCredits()
          ) {
            throw new Error(
              "Select within your remaining try-ons."
            );
          }

          const variantIds = [
            ...selected.values()
          ];

          const signature = JSON.stringify([
            room,
            variantIds
          ]);

          if (
            pendingTryRequest?.signature !== signature
          ) {
            pendingTryRequest = {
              signature,
              id: newRoomId()
            };
          }

          session = (
            await api(
              "add-looks",
              {
                variantIds,
                repeat: true,
                requestId: pendingTryRequest.id
              }
            )
          ).session;

          pendingTryRequest = null;
          reuseSelection = false;

          drawResults();
          startLoop();
          scrollStudio();

          return;
        }

        if (
          !selected.size ||
          !photo ||
          !$("adult").checked ||
          !$("consent").checked
        ) {
          throw new Error(
            t(
              "Veuillez compléter votre sélection et votre photo.",
              "Choose a colour, upload your photo and confirm the two statements."
            )
          );
        }

        if (mode === "demo") {
          showCheckout();
          return;
        }

        message(
          "photo-msg",
          t(
            "Vérification en cours…",
            "Checking your photo…"
          )
        );

        const r = await api(
          "prepare",
          {
            adult: true,
            consent: true,
            variantIds: [...selected.values()],
            photo: encodedPhoto()
          }
        );

        if (!r.accepted) {
          message("photo-msg", r.message);
          return;
        }

        clearPhoto();
        acceptSession(r.session);

        if (compact) {
          try {
            navigated = await goCheckout(tab);

          } catch (e) {
            message(
              "checkout-message",
              e.message
            );

            $("pay").hidden = false;
          }
        }

      } finally {

        if (
          tab &&
          !navigated &&
          !tab.closed
        ) {
          tab.close();
        }
      }
    },

    "photo-msg"
  );
};

$("pay").onclick = () => {
  if (busy) return;

  const tab =
    compact && mode === "live"
      ? checkoutWindow()
      : null;

  let navigated = false;

  return run(
    $("pay"),

    async () => {
      try {
        if (mode === "demo") {

          clearPhoto();

          demoPaid = true;

          session = {
            state: "paid",

            jobs: getSelected().map(
              (product, i) => ({
                id: "demo-" + i,
                product,
                state: "completed",
                attempts: 2,
                message: t(
                  "Rendu fictif de démonstration",
                  "Fictional demo preview"
                )
              })
            )
          };

          drawResults();
          scrollStudio();

          return;
        }

        navigated = await goCheckout(tab);

      } finally {
        if (
          tab &&
          !navigated &&
          !tab.closed
        ) {
          tab.close();
        }
      }
    },

    "checkout-message"
  );
};

if ($("try-more-colours")) {
  $("try-more-colours").onclick =
    beginCreditSelection;
}

if ($("view-paid-results")) {
  $("view-paid-results").onclick = () => {
    drawResults();
    startLoop();
    scrollStudio();
  };
}

$("check-payment").onclick = () =>
  run(
    $("check-payment"),

    async () => {
      const r = await api("session");

      if (!r.session) {
        throw new Error(
          t(
            "Session expirée. Contactez la boutique.",
            "Session expired. Contact the shop."
          )
        );
      }

      acceptSession(r.session);

      if (session.state !== "paid") {
        message(
          "checkout-message",
          t(
            "Paiement pas encore confirmé. Réessayez dans quelques instants.",
            "Payment is not yet confirmed. Try again shortly."
          )
        );
      }
    },

    "checkout-message"
  );

$("refresh-results").onclick = () =>
  run(
    $("refresh-results"),

    async () => {
      if (mode === "live") {
        const r = await api("session");

        if (!r.session) {
          throw new Error(
            t(
              "Session expirée.",
              "Session expired."
            )
          );
        }

        acceptSession(r.session);

      } else if (demoPaid) {
        drawResults();
      }
    },

    "results-notice"
  );

$("reset-checkout").onclick = () =>
  reset($("reset-checkout"));

$("reset-results").onclick = () =>
  reset($("reset-results"));

$("buy").onclick = () =>
  run(
    $("buy"),

    async () => {
      if (mode === "demo") {
        message(
          "results-notice",
          t(
            "Démonstration : aucun article réel n’a été ajouté au panier.",
            "Demo: no real item was added to your basket."
          )
        );

        return;
      }

      const r = await api(
        "buy",
        {
          variantIds: [...basket]
        }
      );

      location.assign(r.checkoutUrl);
    },

    "results-notice"
  );

// Application startup.

(async () => {
  try {
    initialiseRoom();

    const c = await api("config");

    if (c.brand !== brand) {
      throw new Error(
        t(
          "Boutique incorrecte.",
          "Incorrect store."
        )
      );
    }

    mode = c.mode;

    $("shop-link").href = c.shopUrl;
    $("privacy-link").href = c.privacyUrl;
    $("support-link").href = c.supportUrl;

    $("demo-notice").hidden =
      mode !== "demo";

    let prior = null;

    if (mode === "demo") {
      products = samples;

    } else {
      prior = (
        await api("session")
      ).session;

      products = (
        await api("catalog")
      ).products;

      if (
        compact &&
        !libraryView() &&
        requestedProduct() &&
        (!prior || prior.state !== "paid")
      ) {

        const pass = await findPass();

        if (
          pass &&
          (!prior || pass.session.state === "paid")
        ) {
          freshNavigation = true;

          adoptRoom(
            pass.room,
            false
          );

          prior = pass.session;
        }
      }

      if (prior && !compact) {
        acceptSession(prior);
      }
    }

    if (compact) {

      $("shop-return").href = c.shopUrl;

      session = prior;

      const current = requestedProduct();

      // Shopify opens the selected garment directly.
      // The library is a separate destination.

      reuseSelection = !!(
        !libraryView() &&
        prior?.state === "paid" &&
        prior.hasPhoto &&
        current &&
        (
          paidCredits(prior) > 0 ||
          usedKeys(prior).has(current.lookKey)
        )
      );

      if (reuseSelection) {
        adoptRoom(room, true);
      }

      initialiseCompactSelection();

      if (prior) {
        if (reuseSelection) {

          rememberSession(prior);
          stage("select");

          if (
            prior.jobs.some(
              j => pending.has(j.state)
            )
          ) {
            startLoop();
          }

        } else {
          acceptSession(prior);
        }
      }

      if (mode === "live") {

        if (libraryView() && !prior) {
          compactReady = false;

          message(
            "global-notice",
            "This try-on library is no longer available. Return to the shop to start a new session."
          );
        }

        renderHistory();

        if (room) {
          api(
            "session",
            undefined,
            null
          ).then(r => {
            if (r.session) {
              rememberSession(
                r.session,
                null
              );
            }
          }).catch(() => {});
        }

        window.addEventListener(
          "storage",
          e => {
            if (e.key === HISTORY_KEY) {
              renderHistory();
            }
          }
        );
      }

    } else {

      const variant = new URLSearchParams(
        location.search
      ).get("variant");

      if (variant) {
        const p = products.find(
          p =>
            p.id === variant ||
            p.id.endsWith("/" + variant)
        );

        if (p) {
          selected.set(
            p.lookKey,
            p.id
          );
        }
      }
    }

    drawProducts();

  } catch (e) {

    message(
      "global-notice",
      e.message
    );

    $("products").replaceChildren(
      el(
        "p",
        "loading-box",
        t(
          "La boutique est momentanément indisponible.",
          "The shop is temporarily unavailable."
        )
      )
    );

    if ($("to-photo")) {
      $("to-photo").disabled = true;
    }

    if (compact) {
      compactReady = false;

      $("photo-stage").hidden = true;
      $("shop-return").hidden = false;

      updateVerify();
    }
  }
})();
