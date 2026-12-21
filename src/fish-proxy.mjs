// fish.example.com —— Fish Audio API 反代，key 只存在 Worker secret

const ALLOWED = [
  { method: 'POST', path: '/v1/tts' },
  { method: 'GET', path: '/v1/models' },
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ ok: true, service: 'fish-proxy' });

    const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!env.PROXY_TOKEN || auth !== env.PROXY_TOKEN) {
      return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    }

    const hit = ALLOWED.find((r) => r.method === request.method && r.path === url.pathname);
    if (!hit) return Response.json({ ok: false, error: 'not found' }, { status: 404 });
    if (!env.FISH_KEY) return Response.json({ ok: false, error: 'FISH_KEY not set' }, { status: 503 });

    const headers = new Headers();
    headers.set('Authorization', `Bearer ${env.FISH_KEY}`);
    const ct = request.headers.get('content-type');
    if (ct) headers.set('Content-Type', ct);
    const model = request.headers.get('model');
    if (model) headers.set('model', model);

    const upstream = `https://api.fish.audio${url.pathname}${url.search}`;
    let r;
    try {
      r = await fetch(upstream, {
        method: request.method,
        headers,
        body: request.method === 'POST' ? request.body : undefined,
      });
    } catch (e) {
      return Response.json({ ok: false, error: `upstream: ${e.message}` }, { status: 502 });
    }
    const outHeaders = new Headers();
    const upstreamType = r.headers.get('content-type');
    if (upstreamType) outHeaders.set('Content-Type', upstreamType);
    return new Response(r.body, { status: r.status, headers: outHeaders });
  },
};
