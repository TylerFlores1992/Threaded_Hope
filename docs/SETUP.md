# Setup & Deploy

How to run Threaded Hope locally, configure Stripe, and deploy to production.
For architecture, see [CONTEXT.md](./CONTEXT.md).

## Prerequisites

- **Node.js 18.18+** (developed on Node 22) and npm.
- Git.

## Run locally

```bash
npm install
npm run dev        # http://localhost:3000
```

Other scripts:

```bash
npm run build      # production build (prerenders pages)
npm run start      # serve the production build
npm run lint       # ESLint (expect only <img> warnings, no errors)
```

Browsing and cart work with **no configuration** (the app falls back to the
static catalog). Payments need Stripe keys; the admin, product management, and
order/inventory/traffic tracking need a database (and Blob for photos) — all below.

### In a throwaway cloud container (Claude Code on the web, Codespaces…)

The container is ephemeral, so Postgres and the generated Prisma client don't
survive a restart, and a dead database looks like an application bug until you
check. Bringing it back:

```bash
# Postgres 16 listens on 5433 here; without the explicit config_file it fails to
# find postgresql.conf and exits, having already printed "server started".
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/postgresql/16/main \
  -o '-p 5433 -c config_file=/etc/postgresql/16/main/postgresql.conf' start"
pg_isready -p 5433                       # verify — pg_ctl's own success is not proof

npx prisma generate                      # the client is wiped with node_modules
DATABASE_POSTGRES_PRISMA_URL=... npx prisma db push   # tables are gone with the volume
```

If Prisma reports *"Authentication failed"*, `pg_hba.conf` is asking for
`scram-sha-256` on host connections and the throwaway `postgres` role has no
password — switch those lines to `trust` and reload. If it reports *"too many
clients already"*, a previous `next start` is still holding connections; kill it.

Two other habits that save time here: a **live** Stripe key is present, so never
exercise a Stripe *write* path (see "Open items" in CONTEXT), and `pkill -f
"next start"` before rebuilding, since a stale server keeps serving the previous
build's chunks and makes a fix look like it didn't work.

## Environment variables

Copy the template and fill it in. **Never commit `.env.local` or real keys.**

```bash
cp .env.example .env.local
```

| Variable | Required for | Purpose |
| --- | --- | --- |
| `STRIPE_SECRET_KEY` | Checkout | Stripe secret key. `sk_test_…` in dev, `sk_live_…` in production. From [dashboard.stripe.com/apikeys](https://dashboard.stripe.com/apikeys). |
| `STRIPE_WEBHOOK_SECRET` | Orders/inventory | Signing secret (`whsec_…`) from `stripe listen` locally or a Dashboard webhook endpoint. Must match the mode (test/live) of the secret key. |
| `NEXT_PUBLIC_BASE_URL` | Production | Canonical site URL, e.g. `https://threaded-hope.com`. Optional locally. |
| `DATABASE_POSTGRES_PRISMA_URL` | Admin/catalog | Pooled Postgres URL used by the app (Neon). Added by the Vercel Neon integration. |
| `DATABASE_POSTGRES_URL_NON_POOLING` | Migrations | Direct Postgres URL used for schema sync + seed. Added by the integration. |
| `BLOB_READ_WRITE_TOKEN` | Photo upload | Vercel Blob read-write token for the product image uploader. |
| `ADMIN_PASSWORD` | Admin login | Password that gates `/admin`. Choose any strong value. |
| `SHIPPO_API_KEY` | Shipping labels (optional) | Shippo API token for buying/printing labels in the admin. `shippo_test_…` for free test labels, `shippo_live_…` for real postage. From [apps.goshippo.com/settings/api](https://apps.goshippo.com/settings/api). Absent → the label page shows a setup guide. |
| `RESEND_API_KEY` | Emails (optional) | Resend API key for order confirmation + shipping emails. Without it, emails are skipped and orders still record. From [resend.com](https://resend.com). |
| `EMAIL_FROM` | Emails (optional) | From address, e.g. `Threaded Hope <orders@threaded-hope.com>`. The sending domain must be verified in Resend; the mailbox itself need not exist (replies route to your contact email). |
| `ORDER_NOTIFY_EMAIL` | Emails (optional) | Who gets the new-order alert. Comma-separated for more than one person. Defaults to the shop's public contact address in `src/data/store.ts`, which isn't always the address whoever packs the orders reads. |
| `STRIPE_TAX_ENABLED` | Sales tax (optional) | `1` turns on automatic Stripe Tax (exact per-destination, ~0.5%/order fee). Requires Stripe Tax configured (origin + registrations) first, or checkout errors. Mutually exclusive with the flat rate. |
| `STRIPE_TAX_RATE_ID` | Sales tax (optional) | A Stripe **Tax Rate** id (`txr_…`) for a free flat rate applied to items. Must be an **Exclusive** (added-on-top) rate in the same mode as your key. Ignored if `STRIPE_TAX_ENABLED=1`. |
| `NEXT_PUBLIC_SALES_TAX_RATE` | Sales tax (optional) | Percent (e.g. `7.25`) shown as a matching tax line in the on-site order summary. Build-time inlined — set it, then redeploy with a fresh build. Leave unset with automatic tax. |
| `INSTAGRAM_ACCESS_TOKEN` | Home IG strip | Long-lived Instagram Graph API user token. When set, the home page shows your latest 6 posts (auto-refreshing hourly); without it the strip falls back to recent product photos. |
| `CRON_SECRET` | IG token refresh | Random secret that authenticates the weekly token-refresh cron (`/api/cron/refresh-instagram`). Vercel Cron sends it as a Bearer token. Any strong random string. |
| `SHOPIFY_STORE_DOMAIN` | Shopify import (optional) | Your myshopify domain, e.g. `threaded-hope.myshopify.com`. Needed only for the product-detail sync and customer import. |
| `SHOPIFY_CLIENT_ID` | Shopify import (optional) | Client ID of a custom app created in the Shopify **Dev Dashboard** (Apps → Create app → API credentials). |
| `SHOPIFY_CLIENT_SECRET` | Shopify import (optional) | Client secret for that app. Paste it straight into Vercel — never into a chat, an issue, or the repo. |
| `SHOPIFY_API_VERSION` | Shopify import (optional) | Admin API version, e.g. `2025-01`. Defaults to a recent version when unset. |

> The Neon integration adds several other `DATABASE_*` vars; only the two above
> are read by the app. Without any database vars the site still runs on the
> static catalog and `/admin` shows a "connect a database" notice.

> **Importing Shopify *orders* needs none of the `SHOPIFY_*` vars** — that path
> is a CSV upload (see below). The Admin API only reaches back **60 days** for
> orders unless Shopify grants your app the `read_all_orders` scope, which is why
> the CSV route exists at all.

Restart `npm run dev` after editing `.env.local`.

## Testing Stripe payments locally

1. Put your **test** secret key in `.env.local` (`STRIPE_SECRET_KEY=sk_test_…`).
2. Restart the dev server. Checkout now redirects to Stripe's hosted page.
3. Pay with test card **`4242 4242 4242 4242`**, any future expiry, any CVC, any
   ZIP. The order appears in your Stripe **test** Dashboard.

Optional — exercise the order webhook locally with the
[Stripe CLI](https://stripe.com/docs/stripe-cli):

```bash
stripe listen --forward-to localhost:3000/api/webhooks/stripe
```

Paste the printed `whsec_…` into `.env.local` as `STRIPE_WEBHOOK_SECRET`.
On `checkout.session.completed`, the webhook records the order and decrements
tracked inventory (when a database is configured). It's idempotent per Stripe
session, so retries are safe.

It also handles **`invoice.paid`**, which marks an invoice raised from *Record a
sale* as paid. `stripe listen` forwards every event by default, so nothing extra
is needed locally — but the live endpoint subscribes to a named list, and this
event has to be on it (see "Go live with real payments").

## Database, Blob & admin

Product management, orders, inventory, discounts, and traffic run on a Postgres
database, Vercel Blob (photos), and an admin password. Set these up in Vercel:

1. **Postgres (Neon)** — Vercel → project → **Storage → Create Database → Neon
   Postgres**. Use the env-var prefix **`DATABASE`**. This adds
   `DATABASE_POSTGRES_PRISMA_URL`, `DATABASE_POSTGRES_URL_NON_POOLING`, and
   related vars to all environments.
2. **Blob** — Vercel → **Storage → Create → Blob**. Set **Access = Public**
   (product photos are shown publicly) and enable the **read-write token**, which
   adds `BLOB_READ_WRITE_TOKEN`.
3. **Admin password** — Settings → Environment Variables → add `ADMIN_PASSWORD`
   (Production + Preview).

On the next deploy, `prisma/deploy.mjs` runs `prisma db push` to create the
tables and seeds the 116 starter products **once** (it skips seeding if the
catalog already has rows, so it never overwrites admin edits).

**Using the admin:** go to `/admin` and sign in with `ADMIN_PASSWORD`. The nav is
grouped:

- **Overview** — Dashboard: stats, a revenue chart over a period you pick
  (Today, which is charted hour by hour, through Last year), best sellers, a
  read-only **Setup status** panel (which integrations are live/test), and
  quick-action shortcuts.
- **Catalog** — Products (create/edit/delete, photo gallery, per-size/-unit stock,
  shipping weight; plus **Sync from Shopify** for full descriptions/stock/weights),
  Collections, Inventory.
- **Sales** — Orders (packing slips, Shippo labels, CSV export, and **Record a
  sale** for orders made outside the website), Discounts, Traffic.
- **Online Store** — **Home page** (theme editor: sections, colors, fonts,
  layout, version history), **Gifts** (the rows of products on the gift guide),
  **Site text** (editable wording), **Photos** (logo, home imagery, the Our Story
  photo, and a banner per collection).

Storefront pages revalidate automatically when you save, so changes appear within
moments. A discreet **Admin** link in the site footer gives quick access; keep
`ADMIN_PASSWORD` strong since it also derives the admin session key.

To run the data scripts locally, first get the env vars into `.env.local`. The
easiest way is the Vercel CLI:

```bash
npm i -g vercel
vercel link                                    # select this project
vercel env pull .env.local --environment=production
```

> **Sensitive values pull back as `[SENSITIVE]`.** `vercel env pull` returns
> secrets (e.g. `BLOB_READ_WRITE_TOKEN`, `STRIPE_SECRET_KEY`, `ADMIN_PASSWORD`)
> as the literal placeholder `[SENSITIVE]`, not their real value. Copy the real
> ones from the Vercel dashboard and paste them into `.env.local` — the Blob
> token is shown on the **Storage → your Blob store** page (not under Settings →
> Environment Variables, which only shows `[Sensitive]`).

Unlike `npm run dev`, the standalone `seed.ts` and migration scripts (run via
`tsx`/`node`) do **not** auto-load `.env.local`, so pass it explicitly with
Node's `--env-file`. You usually don't need `db:push` locally — Vercel already
provisions the schema on deploy (`prisma/deploy.mjs`) — it's only for setting up
a brand-new empty database yourself.

```bash
# seed the 116 starter products (skips if the table already has rows)
node --env-file=.env.local --import tsx prisma/seed.ts
```

> **Already have old rows?** Seeding is one-time-guarded (it skips a non-empty
> catalog), so it won't refresh products already in the DB. To swap in the
> current catalog, clear the products table first, then re-seed. This is safe —
> orders keep their own item snapshots — but it **deletes all product rows**, so
> do it deliberately:
>
> ```bash
> node --env-file=.env.local -e 'const {PrismaClient}=require("@prisma/client"); const p=new PrismaClient(); p.product.deleteMany().then(r=>{console.log("deleted",r.count);return p.$disconnect();});'
> node --env-file=.env.local --import tsx prisma/seed.ts
> ```

### Migrate product photos into Vercel Blob

The imported starter catalog references product photos on the Threaded Hope
Shopify CDN. To move them onto your own Vercel Blob store (so the storefront no
longer depends on Shopify), make sure `.env.local` has a **real**
`BLOB_READ_WRITE_TOKEN` (see the `[SENSITIVE]` note above) plus the `DATABASE_*`
URLs, then:

```bash
node --env-file=.env.local scripts/migrate-images.mjs --dry-run   # preview, no writes
node --env-file=.env.local scripts/migrate-images.mjs             # download → Blob → update DB
```

It only touches products still pointing at `cdn.shopify.com`, rewrites each to
its Blob URL, and is safe to re-run (already-migrated products are skipped). Run
it while the Shopify store is still up, since it pulls from Shopify's CDN. The
`migrate:images` npm script runs the same file, but you must load the env as
shown above.

### Re-import full product photos from Shopify (multiple per product)

Products support a photo **gallery** (`Product.images`; the first is the main
image). To (re)pull the **full-resolution originals — including multiple photos
per product — from each product's own Shopify page**, run the script (needs
`.env.local` with the DB + `BLOB_READ_WRITE_TOKEN`, and the Shopify store still
up). It matches products by title and pulls every image from the store's public
`/products.json`:

```bash
node --env-file=.env.local scripts/scrape-shopify-images.mjs --dry-run   # preview matches + counts
node --env-file=.env.local scripts/scrape-shopify-images.mjs             # download → Blob → save
```

Flags: `--only-missing` (only products with <2 photos), `--store <domain>`.

In the admin, edit a product to add/remove/reorder photos manually (first = main).
(An in-admin batch importer existed while the first import was pending; it was
removed after running.)

### Sync product details (descriptions, stock, weights) from Shopify

Pulls each product's **full description** (the original import kept only the
first sentences), **in/out-of-stock**, and **unit weight** from the live store,
matching by product name. Safe to re-run.

- **From a phone / no setup:** **Admin → Products → Sync from Shopify → Start
  sync.** Runs server-side in batches with a progress bar and lists anything that
  didn't match by name.
- **Locally:**

  ```bash
  node --env-file=.env.local scripts/sync-shopify-details.mjs --dry-run
  node --env-file=.env.local scripts/sync-shopify-details.mjs
  ```

  Flags: `--skip-stock`, `--skip-weight`, `--store <domain>`.

> ⚠️ Shopify's public data exposes only **whether** a variant is in stock, never
> the quantity — set real counts on the Inventory page. Weights improve the
> shipping-label parcel prefill.

### Import Shopify order history (CSV)

Brings your past Shopify orders in so revenue, best-sellers, and the customer
list reflect real history. **Admin → Orders → Import from Shopify**, then upload
the CSV from Shopify **Admin → Orders → Export** (all orders, plain CSV).

- The export is **one row per line item** — continuation rows carry only the
  order name and `Lineitem *` columns — so the importer groups rows by order name
  before saving.
- Imports are **matched on the Shopify order id**, so re-uploading the same
  export updates rather than duplicates, and it can't collide with anything the
  Admin API pulled in.
- Imported orders are flagged `source = "shopify"`. They carry no Stripe payment,
  so the admin can *record* a refund against them but can't move money — do that
  wherever the sale was originally paid.
- The export has no ship dates, so imported orders show as shipped without one.
  To retire the whole back catalogue at once: **Orders → Imported** tab → tick the
  header checkbox to select the page → **Mark delivered**. Bulk marking never
  emails anyone, so this is safe on years-old orders. Repeat per page if the
  history runs past one.

### Backfill collection memberships

The static catalog (`src/data/products.ts`) carries each product's real
multi-collection membership. To apply it to an existing database (so products
show up in every collection they belong to), run — it updates the `collections`
field by slug and touches nothing else, so it's safe to re-run:

```bash
node --env-file=.env.local --import tsx scripts/backfill-collections.ts
```

### Clean emoji from product descriptions

Descriptions imported from Shopify can contain emoji. To strip them from the
descriptions already in the database (safe to re-run; only updates rows that
change):

```bash
node --env-file=.env.local --import tsx scripts/clean-descriptions.ts
```

### Enrich product descriptions for SEO

Give every product a keyword-relevant baseline description. The script appends a
short, product-type-aware sentence (bag / pouch / tote / keychain …, plus a
faith angle for faith-based items) — it never rewrites your copy, skips
already-enriched rows, and varies the wording by product so it isn't duplicate
text. Preview first, then apply:

```bash
node --env-file=.env.local --import tsx scripts/seo-descriptions.ts --dry-run
node --env-file=.env.local --import tsx scripts/seo-descriptions.ts
```

Fine-tune individual descriptions in the admin afterward.

### Blog / Journal

The blog lives in `src/data/blog.ts` (no CMS, no database). Add a post by
appending an entry to the `posts` array — `{ slug, title, excerpt, date,
keywords, body }`, where `body` is an array of `{ type: "p" | "h2" | "ul" }`
blocks. It appears on `/blog`, gets its own page with Article structured data,
and is added to the sitemap automatically.

### Customizing the storefront (no code)

Two admin tabs cover appearance and wording; both are safe to experiment with
since defaults reproduce the original design and nothing is public until saved.

- **Home page** (`/admin/customize`) — a theme editor with a live preview:
  - **Sections:** drag to reorder, show/hide, **add / duplicate / remove**
    (a type like "Shop by collection" can appear more than once), and open a
    section for its own settings *and* its wording.
  - **Theme:** color schemes or individual colors, heading/body font, heading
    size, corner style, page width.
  - **History:** restore any of the last 10 saved versions.
  - On a phone the editor toggles between **Edit** and **Preview**.
> **Shipping rate.** The flat rate and the free-shipping threshold live in
> `src/data/store.ts` → `shipping` (`flatRate`, `freeThreshold`). One edit covers
> the cart, the checkout summary, what Stripe charges, the product page's perks
> list, the Shipping & Returns page and manually recorded orders — there's no
> second place to change. A cart landing exactly on the threshold ships free,
> and the threshold is measured **after** any automatic discount, on what the
> customer actually pays for the goods: a $65 cart with 10% off comes to $58.50
> and is charged shipping.

- **Gifts** (`/admin/gifts`) — the rows of products down the gift guide. Add as
  many as you like, remove any, reorder with the arrows. Each row has its own
  heading, blurb and "show up to" count, and draws its products one of three
  ways: **everything in a collection** (stays current as you add to it),
  **everything under a price** (follows your pricing), or **products you choose**
  (search by name, then reorder or remove). Each row tells you how many products
  it matches, and a row matching nothing simply doesn't appear on the page. The
  gift guide's own title and closing block stay under Site text.
  - Colors/fonts/visibility preview instantly; section settings apply on **Save**
    (the preview reloads automatically).
- **Site text** (`/admin/text`) — every editable string across the home page, Our
  Story, and shop. **Clear a field to restore its original wording.**
- **Photos** (`/admin/home`) — logo, home hero images, story images, the Our Story
  photo, and a **banner per collection**.

### SEO checklist

Structured metadata, a dynamic `sitemap.xml`, `robots.txt`, and JSON-LD are
built in. The highest-impact manual step is to **submit the sitemap** in
[Google Search Console](https://search.google.com/search-console) (and Bing
Webmaster Tools): add `https://threaded-hope.com`, verify ownership, then submit
`https://threaded-hope.com/sitemap.xml`. Keep product titles/descriptions
specific and unique for the best results.

### Google Shopping (Merchant Center feed)

A product feed is served at **`/feed.xml`** (RSS 2.0 + Google's `g:` namespace)
for free Google Shopping listings. Products need a real hosted image to be
included, so re-import photos first (above). To use it: create a free
[Google Merchant Center](https://merchants.google.com) account, claim/verify the
site (it can reuse your Search Console verification), then **Products → Feeds →
Add** a scheduled fetch of `https://threaded-hope.com/feed.xml`. Google reviews
items over a few days before they can appear.

### Order emails (Resend, optional)

The store sends **order confirmation** (to the customer), a **new-order alert**
(to you), a **shipping notification with tracking** (when an order ships), a
**refund confirmation** (when you refund an order), and an **invoice** (when you
bill a hand-entered sale — see "Recording a sale by hand").
All are optional — without `RESEND_API_KEY` they're simply skipped and orders
still record normally. **The new-order alert needs nothing beyond
`RESEND_API_KEY`** — it is sent automatically by the Stripe webhook on every
paid checkout. By default it goes to the shop's public contact address; set
`ORDER_NOTIFY_EMAIL` to send it somewhere else, or to several people at once.
Admin → Home → Setup status shows whether it's on and which addresses it uses —
**read that panel on the deployed site, not a dev server**, since it reports the
environment of whichever process renders it and the dev container is provisioned
separately. Email is currently configured in production.

1. **Create a Resend account** at [resend.com](https://resend.com).
2. **Verify your sending domain.** Resend → **Domains → Add Domain** → enter your
   root domain (e.g. `threaded-hope.com`) so mail sends from `orders@` on it. It
   shows DNS records (a DKIM `TXT` on `resend._domainkey`, plus an MX and SPF
   `TXT` on a `send` subdomain, and an optional `_dmarc` TXT). Add each at your
   DNS host. These live on the `send` subdomain, so they **don't conflict with an
   existing mailbox provider** (e.g. Zoho) on the root domain — leave those
   records alone. Click **Verify**.
3. **Create an API key** (Resend → API Keys) and add it in Vercel as
   `RESEND_API_KEY`, plus `EMAIL_FROM` (e.g.
   `Threaded Hope <orders@threaded-hope.com>`). Redeploy.

**Add a DMARC record.** Resend's setup wizard lists `_dmarc` as optional; it
isn't, in practice. Without one, mailbox providers have no published policy to
check the domain's mail against, and Gmail in particular has been treating
missing DMARC as a negative signal since its 2024 sender rules. Add a TXT record
at your DNS host:

| Name | Type | Value |
| --- | --- | --- |
| `_dmarc` | TXT | `v=DMARC1; p=none; rua=mailto:Melinda@threaded-hope.com` |

`p=none` only asks for reports — it never causes mail to be rejected — so it's
safe to add to a domain that already sends through Zoho. Check it with
[dmarcian](https://dmarcian.com/dmarc-inspector/) or `dig TXT _dmarc.your-domain`.

**If mail still lands in spam**, in rough order of impact: the sending domain is
new and has no reputation yet (it builds with volume — ask the first few
recipients to mark *Not spam* and add the address to their contacts, which is
worth far more than any header); confirm SPF, DKIM and DMARC all show **pass** in
the raw message headers of a delivered mail (Gmail → ⋮ → Show original); and keep
`EMAIL_FROM` on the verified domain rather than a free mailbox. Every email the
store sends already goes out as **multipart** (HTML plus a plain-text
alternative) — HTML-only mail is a long-standing filter trigger, so if you add a
new email type, send it through the shared `send()` helper rather than posting to
Resend directly.

The `from` mailbox doesn't need to exist — replies are routed to
`store.contact.email` via a reply-to header. Emails and fulfillment status:
buying a shipping label (or clicking **Mark shipped** on the Orders page)
flips the order to *Shipped* and emails the customer their tracking. Two
deliberate exceptions send nothing: **bulk** marking from the selection bar (it's
for closing out imported history), and **local-pickup** orders, which show
*Awaiting pickup* → *Picked up* instead of shipped/delivered and have no tracking
to send. Resend's **Logs** tab shows every send with delivery status.

**"I'm not getting the new-order emails."** The panel saying *Order emails: On*
only means the key is set; it says nothing about whether the mail lands. Press
**Send a test order alert** on the admin dashboard (under Setup status) — it
sends the real alert and tells you which of three things is happening:

1. **It won't send at all.** The error comes straight from Resend. Usually an
   unverified sending domain, or a free account that will only deliver to the
   address the Resend account was opened with until a domain is verified.
2. **It sends, and the address is wrong.** The alert prints the address it went
   to. With `ORDER_NOTIFY_EMAIL` unset that is the shop's public contact
   address from `src/data/store.ts` — which is on the *sending* domain, and a
   domain set up to send mail has no inbox unless someone also set up mail
   hosting to receive it. Mail to an address like that goes nowhere quietly.
   Set `ORDER_NOTIFY_EMAIL` in Vercel to an inbox that's actually read (a Gmail
   is fine; comma-separate several people), then redeploy.
3. **It sends and arrives — in the spam or Promotions folder.** Mark it "not
   spam" and add the from-address to contacts.

Nothing above affects whether orders are recorded: the email is sent after the
order is committed and a failure is logged and swallowed on purpose.

### Recording a sale by hand

**Admin → Orders → Create order** records a sale made off the website — in
person, at a fair, or for a friend.

- **Items.** Type to search the catalog; the price is prefilled from the product
  but stays editable (friend price, a one-off deal).
- **Discount code.** The same codes customers type at checkout, from the
  Discounts page. Type it, press **Apply**, and it shows what comes off before
  you save. Changing the items afterwards clears it — the amount was worked out
  for a different subtotal — so apply it last.
- **Automatic discounts apply here too.** Any **automatic** rule on the
  Discounts page — buy 3 or more, spend over $50 — is worked out for a sale you
  record by hand exactly as it would be on the website, with no code to
  remember. It appears under Discount code and in the total as soon as the items
  qualify, so you can see it before you save. A code you type replaces it: an
  order gets one discount, not both, the same as a website checkout.
  (A quantity rule counts **items**, so three of one thing qualifies for "3 or
  more" just as one each of three things does.)
- **"No discount on this sale"** turns all of that off for one order. Tick the
  box under Discount code and the sale is recorded at full price — no automatic
  rule, no code (ticking it clears any code you'd applied). The form still says
  what the rule *would* have taken off, so you can see what you're turning down.
  What it's for: **a sale with free items on it.** The rules only see how many
  items are on the order and what it adds up to — they can't tell a freebie from
  a sale. Add one item and throw in two free, and a "buy 3 or more" rule sees a
  three-item order, fires, and takes its percentage off the one item you were
  actually charging for. Tick the box and it doesn't. Same for a price you've
  already agreed with someone and don't want a rule moving.
- **Save draft — for an order that might not happen.** Getting one ready before
  it's certain (a friend deciding, a fair you haven't packed for) — fill in as
  much as you know, give it a name if you like, and press **Save draft**. It
  appears under **Saved drafts** at the top of Record a sale, where **Open**
  loads it back and **Delete** throws it away. Unlike the automatic one above,
  a saved draft is kept on the site rather than in one browser, so you can
  start it on your phone and finish on the laptop. Nothing counts as a sale and
  no stock is held back until you actually record it, and the prices are
  re-checked against the catalog at that point — so a draft that sat for a
  fortnight won't record last month's price. Saving again updates the same
  draft; recording the sale clears it.
- **An unfinished sale is kept for you.** If you close the tab, wander off, or
  the form comes back with a message instead of saving, what you typed isn't
  lost. Next time you open **Record a sale** you'll see *"You have an unfinished
  sale"* with a summary — **Restore it** puts everything back, **Discard**
  starts fresh. It saves as you type; there's no button to press.
  Two things to know: it's kept in **that browser on that device**, so a sale
  started on your phone won't appear on the laptop, and it holds the customer's
  details until you record the sale or discard it — worth discarding rather than
  leaving if you're on a shared computer. Recording the sale clears it for you.
- **Customer.** Search anyone who's ordered before to fill in their name, email,
  phone and last known address in one go, or just type.
- **Delivery.** *In person* or *Ship it*. Shipping asks for an address and puts
  the order in **To ship** so you can buy a label. An in-person order shows
  **Awaiting pickup** in the order list; mark it **Picked up** when they have it.
- **Payment.** Either *Already paid* (cash, Venmo, card in person — just record
  it) or *Email an invoice to pay*.

**Invoicing.** Choosing to invoice raises a Stripe invoice and emails the
customer a friendly note with the order and four ways to pay: **card** (a secure
Stripe link), **Venmo**, **Zelle**, and **cash** in person. Venmo and Zelle
include QR codes to scan. The handles come from `store.payments` in
`src/data/store.ts` — edit them there; blank one to drop it from the email.

An invoiced order is saved **unpaid**. It shows in the order list badged
*pending* and is deliberately **left out of your revenue, sales chart and
best-sellers** until it's actually paid — an unpaid invoice is money you hope
for, not money you have.

- Paid by **card** → Stripe tells the site and the order flips to paid by itself.
  This needs the **`invoice.paid`** webhook event (see "Go live with real
  payments"); without it the order stays pending for ever.
- Paid by **Venmo, Zelle or cash** → Stripe never hears about it, so open the
  order and press **They paid another way**. That marks it paid and cancels the
  card link so nobody pays twice.

**"They say they paid, but the order still shows pending."** An invoiced order
only flips to paid when Stripe's `invoice.paid` event reaches the site, so this
is usually one of three things. Open the order and use the **Awaiting payment**
banner:

1. **They paid by Venmo, Zelle or cash.** Stripe never hears about those, so the
   order is right to still say pending — press **They paid another way**. That
   also voids the card link so they can't be charged a second time.
2. **They paid by card and the site wasn't told.** Press **Check with Stripe**:
   it reads the invoice back and marks the order paid if Stripe has the money.
   If that's what happened, fix the cause too, or it will happen on the next
   one — Stripe **Dashboard → Developers → Webhooks**, open the endpoint for
   `threaded-hope.com/api/webhooks/stripe`, and make sure **`invoice.paid`** is
   in its events alongside `checkout.session.completed`. Subscribing to only the
   second is the usual reason invoiced orders never flip.
3. **They think they paid but it didn't go through.** Check with Stripe says
   unpaid and nothing was received another way — **Open the card payment page**
   and check it with them; a declined card leaves the invoice open.

Requires `STRIPE_SECRET_KEY` (to raise the invoice) and `RESEND_API_KEY` (to send
it). Without email configured the invoice is still created and payable — the link
is on the order page to send by hand.

> Send one invoice to yourself before you send one to a customer, and scan both
> QR codes with your phone. Zelle in particular has no universal link format, so
> the phone number is always printed above the code as a fallback.

### Sales tax (optional)

Two ways to collect sales tax — pick one (or neither). Either way, tax is saved
on the order and appears on the receipt/slip, emails, CSV, and order-detail page.
You are responsible for being **registered** to collect (e.g. a CA seller's
permit from CDTFA) and for remitting — Stripe only calculates/charges.

- **Flat manual rate (free):** In Stripe → **Product catalog → Tax rates → +
  Create tax rate**, make a rate (e.g. `7.25`%) with **"Inclusive of tax"
  unchecked** (so it's **Exclusive** — added on top), in the **same mode as your
  API key** (Live for production). Copy its id (`txr_…`) into `STRIPE_TAX_RATE_ID`
  in Vercel and redeploy. Optionally set `NEXT_PUBLIC_SALES_TAX_RATE` to the same
  percent to show a matching line in the on-site summary (rebuild required, since
  `NEXT_PUBLIC_*` is inlined at build time). This charges the flat rate to every
  buyer regardless of address.
- **Automatic (Stripe Tax):** In Stripe → **Tax**, set your origin address,
  default category (General - Tangible Goods), and **registrations** (states you
  collect in). Then set `STRIPE_TAX_ENABLED=1` and redeploy. Exact
  per-destination rates; ~0.5%/order fee. Don't set the flat rate too.

> Gotchas learned in practice: a flat tax rate must be an **Exclusive** rate in
> the **live** mode (a test-mode or Inclusive rate breaks or mis-charges). The
> code validates the rate and skips it if invalid rather than failing checkout,
> but a wrong rate still means no/incorrect tax — verify with a test checkout and
> the dashboard **Setup status** panel (shows Auto / Flat rate / Off).

### Instagram feed (optional)

The home page shows your latest 6 Instagram posts when `INSTAGRAM_ACCESS_TOKEN`
is set; new posts appear and the oldest drops off automatically (it re-fetches
hourly). Without a token, the strip falls back to recent product photos — the
site never breaks on a missing or expired token.

To get a token you need an **Instagram Business or Creator account** and a Meta
app with **Instagram Graph API** access; generate a **long-lived user access
token** (~60 days) and add it as `INSTAGRAM_ACCESS_TOKEN` in Vercel.

**The token refreshes itself.** A Vercel Cron job (`vercel.json` →
`/api/cron/refresh-instagram`, weekly) exchanges the current token for a fresh
60-day one and stores it in the database (the `Setting` table), which the feed
prefers over the env var. So you paste the token **once**; after that it renews
automatically and never lapses (as long as the cron runs). To enable it, set a
**`CRON_SECRET`** env var in Vercel (any strong random string) — Vercel Cron
sends it as a Bearer token to authenticate the job. You can trigger a refresh
manually any time:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  https://threaded-hope.com/api/cron/refresh-instagram
```

If a refresh ever fails (e.g. the token fully expired first), just generate a new
one and update `INSTAGRAM_ACCESS_TOKEN` — the cron re-bootstraps from it.

### Shipping labels (Shippo, optional)

The admin can buy and print carrier labels per order (**Orders → Buy**). It's
optional — without a token the label page shows a setup guide, and packing slips
(**Orders → Print**) work regardless. The slip adapts to the order: a full
receipt for normal orders, and a **price-free slip** for gift orders (a "Gift
Receipt", with the gift message on its own page) and **local-pickup orders** (a
"Pickup Slip") so the customer's copy shows no pricing.

1. **Create a Shippo account** at [goshippo.com](https://goshippo.com)
   (pay-per-label, no monthly fee). Add a payment method under **Settings →
   Payment**.
2. **Copy an API token** from **Settings → Advanced → API**
   ([apps.goshippo.com/settings/api](https://apps.goshippo.com/settings/api)).
   Start with the **test** token (`shippo_test_…`, free fake labels); switch to
   the **live** token (`shippo_live_…`) when ready to buy real postage.
3. **Add it in Vercel** as `SHIPPO_API_KEY` (Production; Preview/Dev if wanted),
   then **redeploy** so it takes effect.
4. **Set your return address** in `src/data/store.ts` → `shipFrom` (name, street,
   city, state, zip, **phone**, email). This is the label sender.

Notes / gotchas learned in practice:

- **USPS requires both a sender phone and email** on `shipFrom` — a missing phone
  makes USPS purchases fail.
- **Non-USPS carriers (UPS, etc.) must be activated first** in the Shippo
  dashboard (**Settings → Carriers → Activate Account**). USPS works out of the
  box; buying an un-activated carrier's rate returns a "not yet registered" error.
- **Parcel weight** is prefilled from each product's **Weight (oz)** (set in the
  product editor) × quantity plus the selected **packaging preset** (manage
  presets at Orders → *Manage packaging*); if no product weights are set you enter
  it manually. Always verify before buying.
- **Test the flow before real orders exist:** while a `shippo_test_*` token is
  set, the Orders page shows a **"Create sample order"** button that inserts a
  realistic order to exercise labels + slips. It disappears on the live token.
- **Labels come out 4x6**, the standard thermal label size, so they fill the
  stock with no scaling. In the print dialog set the paper/media size to **4x6**
  and the scale to **100% / "Actual size"**. A 4x6 label sent to letter-sized
  paper still prints, just with a wide margin — set the media size, not the
  scaling, to fix that. (Any label bought before **December 2026** is an 8.5x11
  sheet with the 4x6 label rotated into one corner. Shippo generated those files
  and they can't be re-sized, so print those on letter paper and trim; buying a
  replacement would cost the postage again.)
- **A label you don't end up using can be cancelled for a refund.** Open the
  order → **View label** → **Cancel label & request refund**. Use it when the
  parcel never goes out: the customer comes to collect it instead, the address
  was wrong, or the wrong service got picked. Things to know before you lean on
  it:
  - **It's a request, not a refund.** Shippo asks the carrier, and the carrier
    only agrees if the parcel was never scanned. The status sits *queued* or
    *pending* — up to about two weeks for USPS — then settles to refunded or
    rejected. **Check refund status** on the label page re-reads it.
  - **The money comes back as a credit on your next Shippo invoice**, not as
    cash to your card.
  - **A label the carrier has already scanned can't be refunded.** Do it before
    the parcel goes in the mail; afterwards the label stays charged.
  - **Within 90 days** of buying the label, and **one label per request**.
  - **The cancelled label stays printable.** A refund can be rejected days
    later, and then the label is live again — so it isn't deleted. What does
    change is the order: it goes back to **unfulfilled** (nothing shipped), and
    the label page offers to buy a replacement. If the customer is collecting
    it, mark it picked up from the Orders page as usual.
  - Labels bought before **December 2026** didn't record their Shippo
    transaction id, so cancelling one looks it up by tracking number. If it
    can't be found, the page says so and you can refund it from the Shippo
    dashboard instead (**Shipping labels → Refund**).

## Deploy to production

Target host: **Vercel** (free Hobby tier; made by the Next.js team). Real
payments require a deployed server — the site cannot take live payments running
only on `localhost`.

### 1. Deploy the app

1. Ensure the code is on the **`main`** branch (Vercel deploys `main` as
   production by default). Merge the feature branch first if needed. *(The
   initial storefront is already merged to `main`.)*
2. [vercel.com](https://vercel.com) → sign in with GitHub → **Add New → Project**
   → import **`TylerFlores1992/Threaded_Hope`**. Next.js is auto-detected; click
   **Deploy**. You get a `…vercel.app` URL in ~2 minutes.
   - **Framework Preset must be "Next.js", not "Other".** The committed
     `vercel.json` (`framework: nextjs`) sets this, but if a build ever fails
     with *"No Output Directory named public"*, check **Settings → Build &
     Deployment**: the preset is wrong (or a `public` Output Directory override
     is set) and needs clearing.
3. In **Project → Settings → Environment Variables**, add `STRIPE_SECRET_KEY`,
   `STRIPE_WEBHOOK_SECRET`, and `NEXT_PUBLIC_BASE_URL=https://threaded-hope.com`.
   For the admin, also set up the database, Blob, and `ADMIN_PASSWORD` — see
   [Database, Blob & admin](#database-blob--admin). Redeploy so they take effect.

### 2. Connect the domain (threaded-hope.com — DNS at Cloudflare)

1. Vercel **Project → Settings → Domains** → add `threaded-hope.com` (and
   `www.threaded-hope.com`). Vercel shows the DNS records to create.
2. In the **Cloudflare** dashboard for the domain → **DNS → Records**, add what
   Vercel specifies — the working setup is:
   - `A` record, name `@`, value `76.76.21.21`
   - `CNAME` record, name `www`, value the per-project target Vercel shows (e.g.
     `<hash>.vercel-dns-017.com`; the legacy `cname.vercel-dns.com` also works)
   - **Cloudflare gotcha:** set these records to **DNS only (grey cloud)**, not
     proxied (orange cloud), so Vercel can issue/serve TLS. (If you keep the
     proxy on, set Cloudflare SSL/TLS mode to **Full**.)
   - **Leave the existing email records alone** — the zone already has Zoho
     `TXT`/DKIM records for mail; you're only *adding* the two web records above.
3. Wait for DNS to propagate; Vercel auto-provisions HTTPS. After the records go
   live, click **Refresh** on each domain in Vercel → Domains until it reads
   **Valid Configuration**. The `www` TLS certificate is issued a few minutes
   after `www` validates, so `www` may briefly serve a cert warning before the
   apex domain does.

> **Status:** `threaded-hope.com` is live over HTTPS; `www` redirects to it.

### 3. Go live with real payments

1. In Stripe, toggle to **live mode** and copy the **live** secret key
   (`sk_live_…`).
2. Update `STRIPE_SECRET_KEY` in Vercel to the live key.
3. Add a live webhook: Stripe **Dashboard → Developers → Webhooks → Add endpoint**
   → `https://threaded-hope.com/api/webhooks/stripe`, subscribe to
   **`checkout.session.completed`** *and* **`invoice.paid`**. Copy its `whsec_…`
   into Vercel as `STRIPE_WEBHOOK_SECRET`. Redeploy.

   `invoice.paid` is what marks an invoice from *Record a sale* as paid when the
   customer pays by card. Leave it off and the money arrives in Stripe while the
   order sits "pending" in the admin for ever.

> **Before flipping to live keys:** live mode means real cards, real money, and
> real orders to fulfill. Sales tax is the store owner's responsibility. It's
> safe to stay in test mode as long as you like.

### Going-live checklist

The admin **Dashboard → Setup status** panel shows each integration's mode
(green = live, amber = test, grey = not set) without exposing any secret — use it
to verify each step below. Redeploy after any env change.

- [ ] **Domain live** — `https://threaded-hope.com` serves over HTTPS; `www`
      redirects to it (see "Connect the domain").
- [ ] **Stripe key = Live** — `STRIPE_SECRET_KEY` is `sk_live_…`.
- [ ] **Stripe webhook (LIVE) set** — endpoint added in Stripe **live mode** →
      `…/api/webhooks/stripe`, events `checkout.session.completed` **and**
      `invoice.paid`; its `whsec_…`
      is in `STRIPE_WEBHOOK_SECRET`. (A test-mode webhook secret with a live key
      means paid orders never record — the panel can't detect the mismatch, so
      double-check the endpoint was created in live mode.)
- [ ] **Place one real order** (you can refund it) and confirm: order appears in
      admin, confirmation + owner emails arrive, best-sellers/revenue update.
      Then **refund it from the order page** — that exercises the Stripe refund
      path end to end, and the money comes back to your own card.
- [ ] **Invoice yourself one small order** from **Orders → Create order** →
      *Email an invoice to pay*, and check the email arrives with all four
      payment options, the QR codes scan, and paying the card link flips the
      order from *pending* to *paid* in the admin. That last step is what proves
      the `invoice.paid` webhook event is subscribed.
- [ ] **DMARC published** — `_dmarc.threaded-hope.com` returns a
      `v=DMARC1; p=none; …` TXT record, and a delivered test mail shows
      `dkim=pass`, `spf=pass` and `dmarc=pass` in its raw headers. Missing DMARC
      is the usual reason a correctly-configured domain still lands in spam.
- [ ] **Send yourself a message through `/contact`** and confirm it arrives with
      the sender's address as reply-to. It needs `RESEND_API_KEY`; without it the
      form tells the visitor it couldn't send rather than pretending it did.
- [ ] **Shippo = Live** — swap `SHIPPO_API_KEY` to `shippo_live_…`. **Shippo
      gates live label purchases behind account verification:** add a payment
      method (Billing → Add Payment Method) and complete their Trust & Safety
      review *before* switching, or live label buys will fail. Keep the
      `shippo_test_…` token until they approve — packing slips work regardless.
- [ ] **Set the return address** — `src/data/store.ts` → `shipFrom` is your real
      address with a phone + email (USPS requires both).
- [ ] **Emails on** — `RESEND_API_KEY` + `EMAIL_FROM` set, sending domain verified
      in Resend (panel shows "On" + the from-address).
- [ ] **Sales tax (if collecting)** — a live Exclusive flat rate
      (`STRIPE_TAX_RATE_ID`) or automatic Stripe Tax (`STRIPE_TAX_ENABLED=1`) set,
      and you're registered to collect (e.g. CA seller's permit). Verify with a
      test checkout + Setup status.
- [ ] **Strong `ADMIN_PASSWORD`** — it also derives the admin session key.
- [ ] **Photos imported** — run the Shopify image import so products (and the
      Google feed) have real photos.
- [ ] **SEO** — sitemap submitted in Google Search Console; optionally submit the
      `/feed.xml` product feed in Google Merchant Center (after photos look good).
- [ ] **Check a shared link previews** — paste the home page and a collection URL
      into a DM or a text to yourself and confirm a picture appears. Product links
      preview with the product photo; everything else uses the generated card.
- [ ] **Watch Analytics → Where visitors came from** after launching a channel.
      Expect a chunk under "Direct / app link": in-app browsers often send no
      referrer, so some of that bucket is really social traffic.

## Product images

The easiest way is the **admin**: edit a product at `/admin/products` and upload
a photo — it's stored in Vercel Blob and shown on the storefront. Products with
no photo use a generated SVG placeholder (`src/lib/placeholder.ts`, no network).

Editing the static seed in code still works too (for products without a DB, or to
change the starter catalog): each entry in `src/data/products.ts` accepts an
optional `image` URL, rendered by `src/components/ProductImage.tsx` with the
placeholder as fallback.
