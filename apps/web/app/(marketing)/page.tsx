import type { Metadata } from 'next';
import Link from 'next/link';
import { CtaLink, TrackView } from '@/components/marketing/analytics';
import { CompliancePills } from '@/components/marketing/compliance-pills';
import { LivePill, Reveal } from '@/components/marketing/daygent';
import { EuFlag, UkFlag } from '@/components/marketing/flags';
import { Faq, type FaqItem } from '@/components/marketing/faq';
import { DB_OFFER, DB_OFFER_LINE } from '@/lib/constants';
import { FOUNDER, SITE_URL, founderWhatsAppUrl } from '@/lib/site';

// The homepage sells one thing: the whole UK & EU database, one payment, lifetime updates (see DB_OFFER in lib/constants).
const PAGE_TITLE = `Decibel: ${DB_OFFER.contacts} UK & EU leads for $${DB_OFFER.price}, once`;
const PAGE_DESCRIPTION = `The entire Decibel database: ${DB_OFFER.contacts} UK and EU business contacts, ${DB_OFFER.mobiles} mobile numbers and ${DB_OFFER.emails} work emails. One payment of $${DB_OFFER.price}, lifetime updates, emailed to you.`;

export const metadata: Metadata = {
  title: { absolute: PAGE_TITLE },
  description: PAGE_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: { title: PAGE_TITLE, description: PAGE_DESCRIPTION, url: '/' },
  twitter: { title: PAGE_TITLE, description: PAGE_DESCRIPTION },
};

const INCLUDED = [
  `${DB_OFFER.contacts} UK and EU business contacts, the entire database`,
  `${DB_OFFER.mobiles} mobile numbers`,
  `${DB_OFFER.emails} work emails`,
  'Lifetime updates to the data, no subscription',
  'Emailed to you as soon as possible after payment',
  'An email and password to access the list',
];

const FIELDS = [
  ['Person', 'Name, job title, seniority and department'],
  ['Company', 'Company name, website and domain'],
  ['Firmographics', 'Industry, company size and revenue band'],
  ['Location', 'Country and city'],
  ['Reach', 'Work email, mobile number (where we have one) and LinkedIn profile'],
  ['Signals', 'Open to work, hiring and funding tags where known'],
];

const STEPS = [
  ['01', 'Pay once on Stripe', `A single secure payment of $${DB_OFFER.price}. No subscription and nothing to cancel.`],
  ['02', 'We email you the database', 'As soon as possible after your payment, the entire database is emailed to the address you paid with.'],
  ['03', 'Log in for updates', 'You also get an email and password to access the list. Updates are added for life, at no extra cost.'],
];

const CARE = [
  ['Business contacts only', 'The database is made of business contacts, not consumer lists.'],
  ['Removal requests honoured', 'Anyone can ask to be removed, and removals are applied to the database.'],
  ['Your use, your lawful basis', 'You decide how to use the data. For UK calls, screen numbers against the TPS and CTPS first.'],
];

const FAQS: FaqItem[] = [
  {
    question: 'What exactly do I get?',
    answer: `The entire database: ${DB_OFFER.contacts} UK and EU business contacts, including ${DB_OFFER.mobiles} mobile numbers and ${DB_OFFER.emails} work emails. It is emailed to you, and you also get an email and password to access the list.`,
  },
  {
    question: 'How fast do I get it?',
    answer: 'As soon as possible after your payment. The database and your login details are emailed to the address you used at checkout.',
  },
  {
    question: 'Is it a subscription?',
    answer: `No. It is one payment of $${DB_OFFER.price}. Updates to the data are included for life at no extra charge.`,
  },
  {
    question: 'Is it GDPR compliant?',
    answer:
      'It contains business contacts only, and we honour removal requests. As with any contact data, compliance also depends on how you use it: you need your own lawful basis (usually legitimate interest) and you must give people the information they are entitled to. This is not legal advice.',
  },
  {
    question: 'Can I call the mobile numbers?',
    answer:
      'That is for you to decide. B2B cold calling in the UK is lawful under PECR provided you screen numbers against the TPS and CTPS registers and honour opt-outs, and other countries have stricter rules. We do not screen the numbers for you.',
  },
  {
    question: 'Who do I contact with questions?',
    answer: `Email ${FOUNDER.email}, or message the founder on WhatsApp at ${FOUNDER.phoneDisplay} (${founderWhatsAppUrl()}).`,
  },
];

const STRUCTURED_DATA = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'Organization', '@id': `${SITE_URL}/#org`, name: 'Decibel', url: SITE_URL, logo: `${SITE_URL}/brand/android-chrome-512x512.png` },
    { '@type': 'WebSite', '@id': `${SITE_URL}/#site`, name: 'Decibel', url: SITE_URL, publisher: { '@id': `${SITE_URL}/#org` }, inLanguage: 'en-GB' },
    {
      '@type': 'Product',
      name: 'Decibel UK and EU business contact database',
      description: PAGE_DESCRIPTION,
      brand: { '@id': `${SITE_URL}/#org` },
      offers: { '@type': 'Offer', price: DB_OFFER.price, priceCurrency: DB_OFFER.currency, availability: 'https://schema.org/InStock', url: SITE_URL },
    },
    {
      '@type': 'FAQPage',
      mainEntity: FAQS.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    },
  ],
};

function Head({ eyebrow, title, children, center }: { eyebrow: string; title: string; children?: React.ReactNode; center?: boolean }) {
  return (
    <Reveal className={center ? 'mx-auto max-w-[640px] text-center' : 'max-w-[640px]'}>
      <p className="eyebrow">[ {eyebrow} ]</p>
      <h2 className="t-h1 mt-4 text-black-400">{title}</h2>
      {children ? <p className="mt-4 text-md leading-[26px] text-black-700">{children}</p> : null}
    </Reveal>
  );
}

const Corner = ({ className, children }: { className: string; children: React.ReactNode }) => (
  <span className={`pointer-events-none absolute tabular-nums text-xs tracking-[0.06em] text-faint max-md:hidden ${className}`}>{children}</span>
);

const BuyButton = ({ location, label = `Buy the database · $${DB_OFFER.price}` }: { location: string; label?: string }) => (
  <CtaLink location={location} href={DB_OFFER.stripeLink} variant="primary" size="lg">
    {label}
  </CtaLink>
);

export default function LandingPage() {
  return (
    <>
      <TrackView event="landing_view" />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(STRUCTURED_DATA) }} />

      {/* hero */}
      <section className="rail hero-grid relative overflow-hidden">
        <div aria-hidden className="hero-grid-v" />
        <div aria-hidden className="hero-grid-h" />
        <div aria-hidden className="hero-grid-nodes" />
        <div aria-hidden className="hero-tunnel" />
        <Corner className="left-5 top-5">[ UK + EU ]</Corner>
        <Corner className="right-5 top-5">[ {DB_OFFER.mobiles} mobiles ]</Corner>
        <div className="relative mx-auto max-w-[780px] px-5 pb-12 pt-16 text-center md:pb-14 md:pt-[136px]">
          <Reveal eager>
            <LivePill>One-time payment · lifetime updates</LivePill>
          </Reveal>
          <Reveal eager delay={90}>
            <h1 className="t-display mx-auto mt-7 max-w-[760px] text-black-400">
              {DB_OFFER.contacts}{' '}
              <span className="inline-flex translate-y-[-0.08em] items-center gap-[0.12em] align-middle">
                <UkFlag className="flag-float h-[0.6em] w-[0.9em] rounded-[0.08em]" />
                <EuFlag className="flag-float flag-float-late h-[0.6em] w-[0.9em] rounded-[0.08em]" />
              </span>{' '}
              business leads. One payment of ${DB_OFFER.price}.
            </h1>
          </Reveal>
          <Reveal eager delay={180}>
            <p className="mx-auto mt-5 max-w-[600px] text-md leading-[27px] text-black-700">
              Buy the entire database once, with {DB_OFFER.mobiles} mobile numbers and {DB_OFFER.emails} work emails. Pay one time, get lifetime updates, and we email
              it to you as soon as you have paid.
            </p>
          </Reveal>
          <Reveal eager delay={270}>
            <div className="mx-auto mt-8 flex max-w-[300px] flex-col items-stretch justify-center gap-3 sm:max-w-none sm:flex-row sm:items-center">
              <BuyButton location="hero" />
              <CtaLink location="hero_inside" href="#inside" size="lg">
                See what is inside
              </CtaLink>
            </div>
            <p className="mt-5 tabular-nums text-xs tracking-[0.06em] text-white-900">{DB_OFFER_LINE}</p>
            <CompliancePills items={['GDPR compliant']} className="mt-5 justify-center" />
          </Reveal>
        </div>
        {/* the database as it looks in the app (example records), shown at 2x for sharp screens */}
        <Reveal eager delay={360} className="relative mx-auto max-w-[1080px] px-5 pb-16 md:pb-24">
          <div className="overflow-hidden rounded-card border border-white-800 bg-white-100 shadow-[0_30px_80px_-30px_rgba(18,30,60,0.28)]">
            <div className="flex h-9 items-center gap-1.5 border-b border-white-800 bg-white-200 px-4" aria-hidden>
              <i className="h-2.5 w-2.5 rounded-full bg-white-800" />
              <i className="h-2.5 w-2.5 rounded-full bg-white-800" />
              <i className="h-2.5 w-2.5 rounded-full bg-white-800" />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/landing/database-hero.png"
              alt={`The Decibel database in the app: search and filter ${DB_OFFER.contacts} UK and EU business contacts by title, seniority, company size and whether they have a mobile number`}
              width={2400}
              height={1490}
              decoding="async"
              className="block h-auto w-full"
            />
          </div>
          <p className="mt-3 text-center tabular-nums text-xs tracking-[0.06em] text-white-900">Example records shown. Search and filtering as in the app.</p>
        </Reveal>
        <Corner className="bottom-5 left-5">[ Pay once ]</Corner>
        <Corner className="bottom-5 right-5">[ Emailed to you ]</Corner>
      </section>

      {/* the numbers */}
      <section className="rail">
        <div className="grid grid-cols-2 lg:grid-cols-4">
          {[
            [DB_OFFER.contacts, 'Business contacts'],
            [DB_OFFER.mobiles, 'Mobile numbers'],
            [DB_OFFER.emails, 'Work emails'],
            [`$${DB_OFFER.price}`, 'Once, with lifetime updates'],
          ].map(([value, label], i) => (
            <Reveal key={label} delay={i * 80} className="border-b border-white-800 px-5 py-9 odd:border-r md:px-8 md:py-11 lg:border-b-0 lg:border-r lg:last:border-r-0">
              <p className="tabular text-3xl font-medium leading-[0.95] tracking-[-0.05em] text-black-300">{value}</p>
              <p className="mt-3 text-base text-black-700">{label}</p>
            </Reveal>
          ))}
        </div>
      </section>

      <div aria-hidden className="rail h-14 md:h-20" />

      {/* what is inside */}
      <section id="inside" className="rail">
        <div className="px-5 py-14 md:px-10 md:py-20">
          <Head eyebrow="What is inside" title="Everything you need to reach the person.">
            Every record has the details you filter and reach people by, in one list you own.
          </Head>
        </div>
        <div className="grid border-t border-white-800 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map(([label, body], i) => (
            <Reveal key={label} delay={i * 70} className="border-b border-white-800 px-5 py-9 sm:border-r md:px-8 md:py-11">
              <p className="eyebrow">[ {label} ]</p>
              <p className="mt-3 text-base leading-[23px] text-black-700">{body}</p>
            </Reveal>
          ))}
        </div>
      </section>

      <div aria-hidden className="rail h-14 md:h-20" />

      {/* how it works */}
      <section className="rail">
        <div className="px-5 py-14 md:px-10 md:py-20">
          <Head eyebrow="How it works" title="Pay, get the email, start selling." />
        </div>
        {STEPS.map(([n, title, body], i) => (
          <Reveal key={n} delay={i * 100}>
            <div className="flex flex-col gap-2 border-t border-white-800 px-5 py-7 md:flex-row md:items-baseline md:gap-10 md:px-10">
              <span className="w-12 tabular-nums text-sm tracking-[0.06em] text-white-900">{n}</span>
              <h3 className="text-lg font-medium tracking-[-0.03em] text-black-400 md:w-[340px]">{title}</h3>
              <p className="flex-1 text-base leading-[24px] text-black-700">{body}</p>
            </div>
          </Reveal>
        ))}
      </section>

      <div aria-hidden className="rail h-14 md:h-20" />

      {/* handled with care */}
      <section className="rail">
        <div className="px-5 py-14 md:px-10 md:py-20">
          <Head eyebrow="Data protection" title="Business contacts, handled with care.">
            Clear rules about what the data is and what you do with it.
          </Head>
        </div>
        <div className="grid border-t border-white-800 md:grid-cols-3">
          {CARE.map(([title, body], i) => (
            <Reveal key={title} delay={i * 90} className="border-b border-white-800 px-5 py-9 last:border-b-0 md:border-b-0 md:border-r md:px-8 md:py-11 md:last:border-r-0">
              <p className="tabular-nums text-xs tracking-[0.06em] text-success-500">✓</p>
              <h3 className="mt-3 text-md font-medium tracking-[-0.02em] text-black-400">{title}</h3>
              <p className="mt-1.5 text-base leading-[22px] text-black-700">{body}</p>
            </Reveal>
          ))}
        </div>
        <p className="border-t border-white-800 px-5 py-6 text-sm text-black-700 md:px-10">
          <Link href="/compliance" className="link">
            Read about compliance
          </Link>{' '}
          ·{' '}
          <Link href="/privacy/opt-out" className="link">
            Ask to be removed
          </Link>
        </p>
      </section>

      <div aria-hidden className="rail h-14 md:h-20" />

      {/* buy */}
      <section id="buy" className="rail px-5 py-14 md:px-10 md:py-20">
        <Head eyebrow="Price" title={`One payment of $${DB_OFFER.price}. That is it.`}>
          No subscription, no credits and no per-lead fees. Lifetime updates are included.
        </Head>
        <Reveal delay={120} className="mt-10">
          <div className="overflow-hidden rounded-card border border-white-800 bg-white-100">
            <div className="grid md:grid-cols-2">
              <div className="border-b border-rule p-7 md:border-b-0 md:border-r md:p-9">
                <span className="text-base font-medium text-black-400">The entire database</span>
                <p className="mt-8 flex items-end gap-2">
                  <span className="tabular text-3xl font-medium leading-[0.95] tracking-[-0.05em] text-black-300">${DB_OFFER.price}</span>
                  <span className="pb-1.5 tabular-nums text-xs tracking-[0.06em] text-white-900">One time</span>
                </p>
                <p className="mt-3 text-base leading-[23px] text-black-700">
                  Pay securely with Stripe. The database is emailed to you as soon as possible, with an email and password to access the list.
                </p>
                <div className="mt-8">
                  <BuyButton location="pricing" />
                </div>
                <p className="mt-5 tabular-nums text-xs tracking-[0.06em] text-white-900">{DB_OFFER_LINE}</p>
                <CompliancePills items={['GDPR compliant']} className="mt-6" />
              </div>
              <ul className="p-7 md:p-9">
                {INCLUDED.map((item) => (
                  <li key={item} className="flex gap-3 border-b border-rule py-3.5 text-base text-black-500 last:border-b-0">
                    <span className="tabular-nums text-success-500">✓</span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Reveal>
      </section>

      {/* faq */}
      <section className="rail px-5 py-14 md:px-10 md:py-20">
        <div className="grid gap-10 md:grid-cols-[320px_1fr]">
          <Head eyebrow="FAQ" title="Questions before you buy." />
          <Faq items={FAQS} />
        </div>
      </section>

      {/* final cta */}
      <section className="rail dotgrid relative px-5 py-20 text-center md:py-28">
        <Corner className="left-5 top-5">[ ${DB_OFFER.price} once ]</Corner>
        <Corner className="right-5 top-5">[ Lifetime updates ]</Corner>
        <Reveal>
          <p className="eyebrow">[ Get the database ]</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <BuyButton location="final" />
          </div>
          <p className="mt-5 tabular-nums text-xs tracking-[0.06em] text-white-900">{DB_OFFER_LINE}</p>
        </Reveal>
      </section>
    </>
  );
}
