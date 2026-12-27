import vinextHandler from 'vinext/server/fetch-handler';

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'"],
  ['X-Frame-Options', 'DENY'],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['Permissions-Policy', 'camera=(), geolocation=(), payment=()'],
];

const DEFAULT_BACKEND_READY_URL = 'https://guulingiinhan-backend-staging.onrender.com/health/ready';

type WorkerHandler = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

type ExecutionCtxLike = {
  waitUntil?: (promise: Promise<unknown>) => void;
};

const upstream = vinextHandler as unknown as WorkerHandler;

function resolveBackendReadyUrl(): string {
  const raw = (
    process.env.BACKEND_API_BASE_URL ||
    process.env.NEXT_PUBLIC_API_BASE_URL ||
    ''
  ).trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol === 'https:') {
        return `${parsed.origin}/health/ready`;
      }
    } catch {
      // Fall back to default Render readiness endpoint.
    }
  }
  return DEFAULT_BACKEND_READY_URL;
}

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

  async scheduled(_controller: unknown, _env: unknown, ctx: ExecutionCtxLike): Promise<void> {
    const readyUrl = resolveBackendReadyUrl();
    const keepAlive = fetch(readyUrl, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'guulingiinhan-edge-keepalive/1.0',
      },
    }).catch(() => undefined);

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(keepAlive);
    } else {
      await keepAlive;
    }
  },
};

export default worker;
