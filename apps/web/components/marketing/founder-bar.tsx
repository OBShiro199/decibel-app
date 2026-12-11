import { CtaLink } from '@/components/marketing/analytics';
import { TRUST_LINE } from '@/lib/constants';
import { FOUNDER, founderWhatsAppUrl } from '@/lib/site';

const WhatsAppGlyph = () => (
  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden fill="currentColor">
    <path d="M12.04 2a9.9 9.9 0 0 0-8.4 15.1L2 22l5.05-1.6A9.93 9.93 0 1 0 12.04 2Zm0 18.1a8.2 8.2 0 0 1-4.2-1.15l-.3-.18-3 .95.98-2.92-.2-.3a8.2 8.2 0 1 1 6.72 3.6Zm4.5-6.13c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.78.97-.14.16-.29.18-.54.06a6.7 6.7 0 0 1-1.97-1.22 7.4 7.4 0 0 1-1.36-1.69c-.14-.25-.02-.38.1-.5.11-.11.25-.29.37-.43.12-.15.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.35-.77-1.85-.2-.48-.4-.42-.56-.42h-.47c-.16 0-.43.06-.66.31-.23.25-.86.84-.86 2.05 0 1.2.88 2.37 1 2.54.12.16 1.72 2.63 4.17 3.69.58.25 1.04.4 1.4.52.58.18 1.1.16 1.52.1.46-.07 1.46-.6 1.66-1.17.2-.58.2-1.07.14-1.17-.06-.1-.23-.16-.48-.29Z" />
  </svg>
);

/** The very top of every marketing page: the trust line, and a WhatsApp button with the founder's face. */
export function FounderBar() {
  return (
    <div className="border-b border-white-800 bg-white-100">
      <div className="mx-auto flex max-w-[1180px] flex-wrap items-center justify-center gap-x-6 gap-y-2 px-5 py-2 md:justify-between md:px-8">
        <p className="tabular-nums text-xs tracking-[0.06em] text-black-700">★ {TRUST_LINE}</p>
        <CtaLink
          location="founder_whatsapp"
          href={founderWhatsAppUrl('Hi Oliver, I have a question about the Decibel database.')}
          target="_blank"
          rel="noopener noreferrer"
          size="compact"
          className="gap-2.5 py-1 pl-1"
          aria-label={`WhatsApp the founder, ${FOUNDER.name}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/founder-whatsapp.png" alt="" width={24} height={24} className="h-6 w-6 shrink-0 rounded-full border border-white-800 bg-white-100 object-cover" draggable={false} />
          <span>WhatsApp the founder</span>
          <span className="text-success-500">
            <WhatsAppGlyph />
          </span>
        </CtaLink>
      </div>
    </div>
  );
}
