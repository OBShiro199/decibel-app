import { SHOW_DIALLER } from './feature-flags';

// The public site address, without a trailing slash. Set NEXT_PUBLIC_APP_URL in Vercel.
export const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL ?? 'https://www.usedecibel.com').replace(/\/$/, '');

/** The founder's direct line, shown in the website footer, the sign-in footer and the account menu. */
export const FOUNDER = {
  name: 'Oliver',
  email: 'oliver@usedecibel.com',
  phone: '+447585509647',
  phoneDisplay: '+44 7585 509647',
  /** WhatsApp number for wa.me links: digits only, with the country code. */
  whatsapp: '447585509647',
  /** Square photo for the support chat (public path), or null to show initials. */
  photo: '/brand/founder.webp' as string | null,
} as const;

/** A wa.me link that opens a WhatsApp chat with the founder, with an optional first message filled in. */
export const founderWhatsAppUrl = (message?: string) => `https://wa.me/${FOUNDER.whatsapp}${message ? `?text=${encodeURIComponent(message)}` : ''}`;

// Under 60 characters so Google shows it in full. With the dialler switched off (lib/feature-flags.ts) the title and description describe the database offer instead.
export const SITE_TITLE = SHOW_DIALLER ? 'Decibel: verified UK & EU mobiles and a power dialler' : 'Decibel: 3.6M+ UK & EU leads for $199, once';
export const SITE_DESCRIPTION = SHOW_DIALLER
  ? 'Find UK and EU decision makers, reveal their verified mobile numbers and call them from your browser with a built-in power dialler. £149 a month.'
  : 'The entire Decibel database: 3.6M+ UK and EU business contacts, 700,000+ mobile numbers and 2.4M+ work emails. One payment of $199, lifetime updates, emailed to you.';

// The public page list (for the sitemap) lives in lib/marketing-pages.ts.
