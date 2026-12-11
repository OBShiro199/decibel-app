# Hiding and restoring the dialler on the public site

The homepage now sells one thing: the whole UK & EU database for one $199 payment (see `DB_OFFER` in
`apps/web/lib/constants.ts`). While the dialler switch is off, the public site shows no trace of the dialler or the
£149 subscription. Nothing was deleted, so everything can come back.

## What "off" does (the default)

| Where | What changes |
|---|---|
| Header | Just the logo and a "Buy the database" button (`components/marketing/site-header.tsx`) |
| Footer | Contact and legal links only, new tagline (`components/marketing/site-footer.tsx`) |
| Product pages | `/features/*`, `/pricing`, `/industries/*`, `/vs/*`, `/fair-use`, `/integrations`, `/local-businesses`, `/data-quality`, `/demo` redirect to `/` (`middleware.ts`) |
| Sitemap | The pages above are left out (`app/sitemap.ts`) |
| Site title, description, keywords | Describe the database offer instead (`lib/site.ts`, `app/layout.tsx`) |

The signed-in app (`/app/...`, including the power dialler), the database and the Typesense search are **not** touched.

## Turn the dialler back on (everything except the homepage)

1. In Vercel, open the project's Environment Variables and add `NEXT_PUBLIC_SHOW_DIALLER` = `true`.
2. Redeploy. The header, footer, product pages, sitemap and site title all return.

Locally, put `NEXT_PUBLIC_SHOW_DIALLER=true` in `apps/web/.env.local` and restart `next dev`.

To hide it again, delete the variable (or set it to anything else) and redeploy.

## Bring back the old homepage

The previous SaaS homepage is saved in `docs/archive/saas-homepage.tsx`. To restore it:

```bash
cp docs/archive/saas-homepage.tsx "apps/web/app/(marketing)/page.tsx"
```

It still imports `HeroConsole` and the other components, which were not removed. (The copy was taken from the last commit, so it has the animated console hero, not the test video.)

## Still mentions the dialler while it is "off"

These pages were left alone on purpose. Review them before relying on the dialler being fully invisible:

- Legal pages: `/privacy`, `/terms`, `/dpa`, `/art-14`, `/compliance`. They describe how call data is handled, and changing legal text needs a decision, not a find and replace.
- Blog posts: `spin-selling-cold-calling`, `gdpr-cold-calling-b2b`, `tps-ctps-cold-calling-uk`; and `/careers`.
- Anywhere you can reach the signed-in app (`/login`, `/signup`).

## Other homepage settings

- The $199 Stripe Payment Link is built into `DB_OFFER` in `lib/constants.ts` (product `prod_VnAkErtjiAaH7W`, link `plink_1UlaPOF8NnDGvVt0fbjpca1b`, Decibel live account). Set `NEXT_PUBLIC_STRIPE_PAYMENT_LINK` to override it.
- The counts on the page (3.6M+, 700,000+, 2.4M+) are rounded down from the live search index and set in `DB_OFFER`.
