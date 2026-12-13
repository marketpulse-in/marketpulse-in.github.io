// MarketPulse real-time relay (Cloudflare Worker + one Durable Object, free plan).
// scripts/feed.py (inside tick.py on GitHub Actions) POSTs a small JSON message to /pub every ~2 seconds in market hours;
// the Durable Object forwards it to every page connected to /ws. Pages fall back to the 30-second tick files on GitHub
// whenever this is unreachable. Public market data only; /pub needs the FEED_KEY secret.
const CORS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

export class Feed {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.last = null;
    // keep-alive pings are answered without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === '/pub') {
      const body = await req.text();
      this.last = body;
      let n = 0;
      for (const ws of this.ctx.getWebSockets()) { try { ws.send(body); n++; } catch (e) { /* closing */ } }
      return new Response(JSON.stringify({ ok: true, viewers: n }), { headers: CORS });
    }
    if (path === '/ws') {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      if (this.last) server.send(this.last);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response(this.last || '{}', { headers: CORS });   // /last
  }
  webSocketMessage() { /* viewers only listen */ }
  webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch (e) { /* already closed */ } }
  webSocketError(ws) { try { ws.close(1011, 'error'); } catch (e) { /* already closed */ } }
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...CORS, 'Access-Control-Allow-Headers': '*' } });
    if (path === '/pub') {
      if (req.method !== 'POST' || !env.FEED_KEY || req.headers.get('Authorization') !== `Bearer ${env.FEED_KEY}`) return new Response('forbidden', { status: 403 });
      if (+(req.headers.get('Content-Length') || 0) > 65536) return new Response('too large', { status: 413 });
    } else if (path === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a WebSocket', { status: 426 });
    } else if (path !== '/last') {
      return new Response('MarketPulse live feed: /ws (WebSocket), /last (latest message)', { headers: { 'Content-Type': 'text/plain' } });
    }
    return env.FEED.get(env.FEED.idFromName('live')).fetch(req);
  },
};
