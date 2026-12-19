// Mellemstation for underskrift på afstand. Ser kun krypterede bytes; nøglen står i linkets #-del og når aldrig hertil.
// d<id> = handlen (fra køber), r<id> = underskriften (fra sælger). Begge slettes af sig selv efter 7 dage.
const TTL = 7 * 24 * 3600, MAX = 4 << 20;
const ALLOWED = /^(https:\/\/mikkelsindbakke-dot\.github\.io|http:\/\/localhost(:\d+)?)$/;

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const headers = {
      'Access-Control-Allow-Origin': ALLOWED.test(origin) ? origin : 'https://mikkelsindbakke-dot.github.io',
      'Access-Control-Allow-Methods': 'GET, PUT, DELETE', 'Vary': 'Origin', 'Cache-Control': 'no-store',
    };
    const res = (body, status = 200) => new Response(body, { status, headers });
    if (req.method === 'OPTIONS') return res(null, 204);
    const m = new URL(req.url).pathname.match(/^\/([dr])\/([\w-]{22})$/);
    if (!m) return res('Ikke fundet', 404);
    const [, kind, id] = m;

    if (req.method === 'GET') {
      const v = await env.KV.get(kind + id, 'arrayBuffer');
      return v ? res(v) : res('Ikke fundet', 404);
    }
    if (req.method === 'PUT') {
      const body = await req.arrayBuffer();
      if (!body.byteLength || body.byteLength > MAX) return res('Forkert størrelse', 413);
      if (await env.KV.get(kind + id)) return res('Findes allerede', 409); // skrives kun én gang
      if (kind === 'r' && !(await env.KV.get('d' + id))) return res('Ikke fundet', 404);
      await env.KV.put(kind + id, body, { expirationTtl: TTL });
      return res(null, 201);
    }
    if (req.method === 'DELETE' && kind === 'd') { // køber har hentet underskriften
      await Promise.all([env.KV.delete('d' + id), env.KV.delete('r' + id)]);
      return res(null, 204);
    }
    return res('Ikke tilladt', 405);
  },
};
