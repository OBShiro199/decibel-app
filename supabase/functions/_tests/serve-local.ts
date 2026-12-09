// Serves the real lead-search and import-csv handlers on a local port for the end-to-end test
// (apps/web/tests/e2e-main-flow.mjs). Reads the local stack's settings from the environment the test passes in;
// refuses anything that isn't local.
//   deno run -A _tests/serve-local.ts   (PORT, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, TYPESENSE_URL)
const url = Deno.env.get('SUPABASE_URL') ?? '';
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(url) || !/^http:\/\/(127\.0\.0\.1|localhost):/.test(Deno.env.get('TYPESENSE_URL') ?? '')) {
  console.error('Refusing to serve: Supabase and Typesense must be local.');
  Deno.exit(2);
}
const { handler: leadSearch } = await import('../lead-search/handler.ts');
const { handler: importCsv } = await import('../import-csv/handler.ts');

Deno.serve({ port: Number(Deno.env.get('PORT') ?? 0), hostname: '127.0.0.1', onListen: ({ port }) => console.log(`listening ${port}`) }, (req) => {
  const path = new URL(req.url).pathname;
  if (path.endsWith('/lead-search')) return leadSearch(req);
  if (path.endsWith('/import-csv')) return importCsv(req);
  return new Response('not found', { status: 404 });
});
