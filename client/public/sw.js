// The app's service worker: Angular's own, with one rule added.
//
// When Angular's worker looks for a new version and gets an error page (the home server
// is off, but Cloudflare still answers for it), it stops giving the saved app to newly
// opened pages, so the player sees that error page. It treats a 503 as "server offline,
// try later" instead. So every answer that isn't the version file becomes a 503.
// 404 stays as it is: it is Angular's way to remove the worker for good.
const network = self.fetch.bind(self);

self.fetch = async (input, init) => {
  const response = await network(input, init);
  const { pathname } = new URL(typeof input === 'string' ? input : input.url, self.location.href);
  if (!pathname.endsWith('/ngsw.json') || response.status === 404) return response;
  const isVersionFile = response.ok && (response.headers.get('content-type') ?? '').includes('json');
  return isVersionFile ? response : new Response(null, { status: 503 });
};

importScripts('./ngsw-worker.js');
