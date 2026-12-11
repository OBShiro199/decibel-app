import { NextResponse, type NextRequest } from 'next/server';
import { SHOW_DIALLER, isDiallerHiddenPath } from '@/lib/feature-flags';
import { updateSession } from '@/lib/supabase/middleware';

const SESSION_ROUTES = ['/app', '/onboarding', '/login', '/signup'];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // dialler switched off (lib/feature-flags.ts): the product pages redirect to the homepage
  if (!SHOW_DIALLER && isDiallerHiddenPath(pathname)) return NextResponse.redirect(new URL('/', request.url));
  if (SESSION_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`))) return updateSession(request);
  return NextResponse.next();
}

// Next reads this at build time, so it has to be literal strings. Keep the hidden-page entries in step with DIALLER_HIDDEN_PATHS.
export const config = {
  // the session routes, plus the product pages the dialler switch can hide; other marketing pages stay static and fast
  matcher: [
    '/app/:path*',
    '/onboarding/:path*',
    '/login',
    '/signup',
    '/features/:path*',
    '/pricing',
    '/industries/:path*',
    '/vs/:path*',
    '/fair-use',
    '/integrations',
    '/local-businesses',
    '/data-quality',
    '/demo',
  ],
};
