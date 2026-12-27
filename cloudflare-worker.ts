import vinextHandler from 'vinext/server/fetch-handler';

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"],
  ['X-Frame-Options', 'DENY'],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['Permissions-Policy', 'camera=(), geolocation=(), payment=()'],
];

type WorkerHandler = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

const upstream = vinextHandler as unknown as WorkerHandler;

const worker = {
  async fetch(request: Request, env: unknown, ctx: unknown): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === 'www.guulingiinhan.bid') {
      url.hostname = 'guulingiinhan.bid';
      return Response.redirect(url.toString(), 308);
    }
    const response = await upstream.fetch(request, env, ctx);
    const headers = new Headers(response.headers);
    for (const [key, value] of SECURITY_HEADERS) {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};

export default worker;
