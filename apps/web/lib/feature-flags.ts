/**
 * The dialler switch. While it is off (the default), the public site shows no trace of the dialler or the SaaS product:
 * the header and footer are the short database-offer versions, the product pages redirect to the homepage, the sitemap omits
 * them and the site title no longer mentions it. The signed-in app and the database are untouched.
 *
 * To bring everything back: set NEXT_PUBLIC_SHOW_DIALLER=true (Vercel project settings, then redeploy; locally in
 * apps/web/.env.local). See docs/hide-dialler.md.
 */
export const SHOW_DIALLER = process.env.NEXT_PUBLIC_SHOW_DIALLER === 'true';

/** Public pages that describe the dialler or the subscription product; they redirect to / while the switch is off. */
export const DIALLER_HIDDEN_PATHS = ['/features', '/pricing', '/industries', '/vs', '/fair-use', '/integrations', '/local-businesses', '/data-quality', '/demo'];

export const isDiallerHiddenPath = (path: string) => DIALLER_HIDDEN_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
