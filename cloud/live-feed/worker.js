// MarketPulse real-time relay (Cloudflare Worker + one Durable Object, free plan).
// scripts/feed.py (inside tick.py on GitHub Actions) sends a small JSON message twice a second in market hours over one
// WebSocket to /pubws (or POSTs it to /pub as a fallback); the Durable Object forwards it to every page connected to /ws.
// Free plan: WebSocket messages into the object count 20:1 as requests, so 2 a second stays far inside the daily limit. Pages fall back to the 30-second tick files on GitHub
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
      const n = this.fan(body);
      return new Response(JSON.stringify({ ok: true, viewers: n }), { headers: CORS });
    }
    if (path === '/pubws') {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['pub']);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (path === '/ws') {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['view']);
      if (this.last) server.send(this.last);
      if (this.lastOf) server.send(this.lastOf);
      if (this.lastW) server.send(this.lastW);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response(this.last || '{}', { headers: CORS });   // /last
  }
  fan(body) {
    let n = 0;
    for (const ws of this.ctx.getWebSockets('view')) { try { ws.send(body); n++; } catch (e) { /* closing */ } }
    return n;
  }
  webSocketMessage(ws, msg) {   // viewers only listen; the publishers' sockets carry the messages
    if (typeof msg !== 'string' || msg.length > 65536 || !this.ctx.getTags(ws).includes('pub')) return;
    if (msg.startsWith('{"of"')) this.lastOf = msg;        // order flow (orderflow.py)
    else if (msg.startsWith('{"w"')) this.lastW = msg;     // world markets (world.py), every 10 s
    else this.last = msg;                                  // prices (feed.py)
    this.fan(msg);
  }
  webSocketClose(ws, code) { try { ws.close(code === 1005 ? 1000 : code, 'bye'); } catch (e) { /* already closed */ } }
  webSocketError(ws) { try { ws.close(1011, 'error'); } catch (e) { /* already closed */ } }
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...CORS, 'Access-Control-Allow-Headers': '*' } });
    if (path === '/pubws') {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('expected a WebSocket', { status: 426 });
      if (!env.FEED_KEY || req.headers.get('Authorization') !== `Bearer ${env.FEED_KEY}`) return new Response('forbidden', { status: 403 });
    } else if (path === '/pub') {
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
