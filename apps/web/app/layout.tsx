import type { Metadata, Viewport } from 'next';
import { Geist } from 'next/font/google';
import Script from 'next/script';
import './globals.css';
import { Providers } from '@/components/providers';
import { SHOW_DIALLER } from '@/lib/feature-flags';
import { SITE_DESCRIPTION, SITE_TITLE, SITE_URL } from '@/lib/site';

const SUPABASE_ORIGIN = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') ?? '';

// Self-hosted at build time by next/font.
const sans = Geist({ subsets: ['latin'], variable: '--font-sans', display: 'swap' });

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: '%s | Decibel' },
  description: SITE_DESCRIPTION,
  applicationName: 'Decibel',
  keywords: SHOW_DIALLER
    ? ['B2B data', 'UK mobile numbers', 'EU mobile numbers', 'verified mobiles', 'cold calling software', 'power dialler', 'browser dialler', 'sales dialler UK', 'TPS screening', 'CTPS', 'outbound sales', 'lead database', 'call recording', 'sales pipeline']
    : ['B2B data', 'UK business contacts', 'EU business contacts', 'mobile numbers', 'lead database', 'B2B leads', 'outbound sales'],
  category: 'business',
  // no site-wide og:title/og:url: each page's own <title> and canonical are used, so a shared
  // link to any page shows that page rather than the homepage
  openGraph: { siteName: 'Decibel', type: 'website', locale: 'en_GB' },
  twitter: { card: 'summary_large_image' },
  robots: { index: true, follow: true },
  // favicon.io export, copied into public/brand
  // ?v= busts browsers' separate favicon cache; bump it whenever the icons change
  icons: {
    icon: [
      { url: '/brand/favicon.ico?v=2', sizes: 'any' },
      { url: '/brand/favicon-32x32.png?v=2', sizes: '32x32', type: 'image/png' },
      { url: '/brand/favicon-16x16.png?v=2', sizes: '16x16', type: 'image/png' },
    ],
    apple: '/brand/apple-touch-icon.png?v=2',
  },
  manifest: '/brand/site.webmanifest?v=2',
};

// light only: stops the OS dark setting (and Chrome's auto dark mode) restyling native controls or the page
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#f6f6f4', colorScheme: 'only light' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB" className={sans.variable}>
      <head>
        {/* dogfooding website visitor identification on every page (Website visitors in the app, site usedecibel.com):
            cookieless, company-level only, skipped for Do Not Track and Global Privacy Control */}
        <script defer src="/v.js" data-site="6d90a23db9c453d82808882b" />
        {/* the browser opens its connection to the database API while the page is still loading */}
        {SUPABASE_ORIGIN ? <link rel="preconnect" href={SUPABASE_ORIGIN} crossOrigin="anonymous" /> : null}
      </head>
      {/* browser extensions add attributes to <body> before React starts; that is not an app error */}
      <body suppressHydrationWarning>
        <Providers>{children}</Providers>
        {/* DataFast web analytics, live site only so local testing never counts as traffic */}
        {process.env.NODE_ENV === 'production' ? (
          <Script defer data-website-id="dfid_6dsg6iWrvblzqSOAHln2c" data-domain="usedecibel.com" src="https://datafa.st/js/script.js" strategy="afterInteractive" />
        ) : null}
      </body>
    </html>
  );
}
