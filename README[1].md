# Fashion My Look — two-brand fitting room (v2)
One GitHub repository, one Vercel project, one Neon database, a private Blob store, and shared AI provider accounts. Two separate Shopify stores and signing secrets. **Both brands default to demo mode.**

| Brand | Customer page | Currency | Pass |
|---|---|---|---|
| Laura Jane Paris | / | EUR | €1.99, up to 3 looks |
| Essex Couture | /essex-couture | GBP | £1.99, up to 3 looks |

The actual storefront links are added separately so the customer automatically lands on the correct brand page. Each website has a separately configured catalogue, payment pass, Shopify checkout, privacy/support links, and shop credentials. French and English user interfaces share the same core code. No attempt is made to guess the brand from the customer's IP, referrer, or location.

## 1 — Deploy the free demo first
1. Create a NEW private GitHub repo: `fashion-my-look`.
2. Extract this ZIP, upload its contents to the root, keeping all folders. Do not upload the ZIP itself.
3. Import the repo as a NEW Vercel project using Framework Preset Other, directory root, Node.js 22 and the included vercel.json. Output directory is public. The existing Vercel team/plan can be used; hourly cron needs an eligible plan.
4. Add MYLOOK_LIVE=false, LJP_LIVE=false, ESSEX_LIVE=false. Deploy. Open the root URL for France, and append /essex-couture for the UK.
5. Both demos show fictional illustrative outfits. Uploading a photo stays local to the browser. Demo pass does not charge or call AI. No external credentials are needed.
6. Local demo: `npm run dev` and visit http://127.0.0.1:3000 and http://127.0.0.1:3000/essex-couture. `npm test` runs the automated checks without merchant credentials or paid calls.

## 2 — Shared infrastructure, configure after reviewing demo
- Create a **new** Neon database and run schema.sql once. This schema includes brand-scoped sessions and payment audit records. It is not a migration from the old single-store draft. Do not run on top of that old schema; contact the developer if that schema was already deployed.
- In Vercel link a PRIVATE Blob store. Never create public photo storage. Set DATABASE_URL, APP_ORIGIN (exact HTTPS origin, no final slash), APP_SESSION_SECRET (random, at least 32 characters), CRON_SECRET, BLOB_READ_WRITE_TOKEN, FAL_KEY, OPENAI_API_KEY. Keep all keys in Vercel environment variables, never GitHub. See .env.example.
- Both stores share the daily budget and IP limits. Unused reservations from abandoned checkouts are not automatically returned. Tune limits for trial volume. Confirm actual provider costs and tax/fees before launch.
- Each brand session cookie is separate; every session lookup requires the correct brand, and payment audit IDs are namespaced by brand. Photos are stored under brand-specific private paths. URLs and cookies are not a cross-device sign-in system.

## 3 — Separate Shopify setup, per store
Do these steps once for France and once for UK, with each store's own app/storefront credentials and signing secret. If both brands are live, the app rejects matching shop domains, storefront tokens or webhook secrets.

| Setting | France | UK |
|---|---|---|
| Prefix | LJP_ | ESSEX_ |
| Market | France / FR | United Kingdom / GB |
| Language | FR | EN |
| Currency | EUR | GBP |
| Collection handle | my-look | my-look |
| Pass price, tax inclusive | 1.99 EUR | 1.99 GBP |
| Webhook | /api/shopify-paid?brand=ljp | /api/shopify-paid?brand=essex |

- Create the dedicated collection for eligible products. Use correct, preferably clean front-facing garment reference photos for every colour. Publish products/collection to the Storefront API channel. Demo doesn't contain your real products.
- Create one active non-shipping service product "My Look — Pass essayage" / "My Look — Try-on Pass", one unit per checkout, exempt from promotional discounts. The correct price, including tax, must be precisely €1.99 or £1.99 without shipping. Publish for Storefront API access; keep it out of standard navigation.
- Record the numeric variant ID, actual myshopify.com domain and each store's Storefront API token. The collection query selects only available variants in the correct currency. It has conservative pagination limits.
- Configure each store's Shopify orders/paid webhook to the matching endpoint listed above, using your Vercel origin. Set the corresponding per-store secret. Shopify must confirm payment before generation. A regular clothes order, wrong currency, discounted pass, wrong variant or invalid signature cannot unlock a session. Orders needing manual review are logged without copying customer contact data.
- Configure support URLs and privacy disclosures (the UK contact page is a suggested placeholder; confirm it exists). Validate provider data retention and international transfers, customer consent, failed-generation/refund terms and all applicable privacy obligations before accepting customer photos.

## 4 — Acceptance testing
None of the live integrations or live image quality have been verified against your accounts. The included tests use the local demo and mocked Shopify responses. No paid AI call or real checkout occurred while building the ZIP.

- Use a private deployment and test payment setup with limited AI budget. Set MYLOOK_LIVE=true and only the brand under test LIVE=true; leave the other brand disabled. Verify correct product, colour, currency, pass price, no shipping, payment signature, and correct customer session. Test both brands independently and both enabled.
- Test interchanging cookies, result URLs, payment webhooks, product variant IDs, secrets and order IDs between stores. No cross-store access or credit unlock should occur. Verify actual Neon schema, private Blob GET/delete, expiry, cleanup cron, and duplicate webhooks.
- Test low-light, mirror selfies, groups recropped to one person, seated pose, different backgrounds, clothing colours and sizes. Reject unusable inputs before checkout. AI suitability checks are approximate and not proof of age/identity.
- Test actual Fal FASHN and Nano Banana endpoints and image quality. Realistic face/clothing preservation is a goal, not guaranteed. Visual previews cannot guarantee the actual fit and do not infer measurements.
- Up to three different looks per pass. One bounded extra generation for each look, either automatic quality retry or user-requested redo. Shared budget caps protect both stores. No automatic clothing discount or credit.
- Private photos expire internally after 24 hours; cleanup runs hourly. Provider-specific retention is separate; verify the provider account settings. Paid sessions requiring support, lost cookies, failed generation, refunds, cancellation or expired sessions need a documented manual workflow. No automated refund or cross-device recovery in this draft.
- Verify the real storefront links, mobile user experience, and actual checkout behavior. Do not publish until the relevant brand passes these tests.
- Both brand HTML pages are intentionally marked noindex.

## 5 — Add to both websites
When approved, paste the appropriate optional Custom Liquid block into a test product template on each respective store:
- shopify/laura-jane-paris-button.liquid
- shopify/essex-couture-button.liquid

Replace YOUR-FASHION-MY-LOOK-PROJECT.vercel.app with the actual new deployment domain. The button passes the currently selected public variant ID. If the product is in the eligible collection it can be automatically selected in the fitting room. Add the corresponding page URL to each store's menu. This opens the correct brand fitting room in a new tab; it is not an embedded Shopify app.

## Architecture
- public/index.html and public/essex-couture.html: French and English pages; shared app.js, style.css, illustrative sample photos.
- api/my-look.js: brand-keyed customer sessions, photo check, payment preparation, jobs, results, clothing checkout.
- api/shopify-paid.js: webhook scoped by brand, exact shop and secret.
- api/cleanup.js: private expiry across both brands.
- lib/config.js: brand registry; public configuration never includes secrets.
- schema.sql: new database schema.
