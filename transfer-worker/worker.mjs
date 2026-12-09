const trusted = new Set(['https://kd88.com', 'https://www.kd88.com', 'https://54maxwu.github.io']);
const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };

function originAllowed(origin) {
  if (trusted.has(origin)) return true;
  try { return ['localhost', '127.0.0.1'].includes(new URL(origin).hostname); }
  catch { return false; }
}

async function turn(env, authorization) {
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN || !env.RELAY_PASSCODE)
    return new Response(null, { status: 503, headers });
  const encoder = new TextEncoder();
  const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  const [provided, expected] = await Promise.all([digest(authorization ?? ''), digest('Bearer ' + env.RELAY_PASSCODE)]);
  if (!crypto.subtle.timingSafeEqual(provided, expected))
    return new Response(null, { status: 403, headers });
  try {
    const result = await fetch(
      'https://rtc.live.cloudflare.com/v1/turn/keys/' + encodeURIComponent(env.TURN_KEY_ID) + '/credentials/generate-ice-servers',
      { method: 'POST', headers: { Authorization: 'Bearer ' + env.TURN_API_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 600 }), signal: AbortSignal.timeout(8000) }
    );
    if (!result.ok) throw Error();
    const { iceServers } = await result.json();
    const servers = (Array.isArray(iceServers) ? iceServers : [iceServers]).map(server => ({
      ...server, urls: [server.urls].flat().filter(url => /^(turn|turns):/.test(url) && !/:53(?:\?|$)/.test(url))
    })).filter(server => server.urls.length);
    if (!servers.length) throw Error();
    return new Response(JSON.stringify({ iceServers: servers }), { headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return Response.redirect(new URL('/transfer/', url), 302);
    if (url.pathname === '/tool.htm') return Response.redirect('https://kd88.com/tool.htm', 302);
    if (url.pathname === '/health') return new Response('quick-transfer OK');
    const origin = request.headers.get('Origin');
    if (origin !== url.origin && !originAllowed(origin)) return new Response(null, { status: 403 });
    if (url.pathname === '/turn') {
      const cors = { 'Access-Control-Allow-Origin': origin, 'Vary': 'Origin' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
        ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Authorization'
      } });
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      const result = await turn(env, request.headers.get('Authorization'));
      for (const [key, value] of Object.entries(cors)) result.headers.set(key, value);
      return result;
    }
    if (url.pathname === '/discovery') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        return new Response(null, { status: 426 });
      // Only trust Cloudflare's connecting address, never a client-supplied network key.
      const ip = request.headers.get('CF-Connecting-IP') ||
        (['localhost', '127.0.0.1'].includes(url.hostname) ? 'local-development' : null);
      if (!ip) return new Response(null, { status: 503 });
      return env.DISCOVERY.get(env.DISCOVERY.idFromName(ip)).fetch(request);
    }
    const match = /^\/room\/([0-9A-HJKMNP-TV-Z]{20})$/.exec(url.pathname);
    if (!match) return new Response(null, { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return new Response(null, { status: 426 });
    return env.ROOM.get(env.ROOM.idFromName(match[1])).fetch(request);
  }
};

const uuid = value => typeof value === 'string' && /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(value);

export class Discovery {
  constructor(ctx) { this.ctx = ctx; }
  peers() { return this.ctx.getWebSockets(); }
  send(ws, message) { try { ws.send(JSON.stringify(message)); } catch { /* Closing peer. */ } }
  fetch() {
    if (this.peers().length >= 64) return new Response(null, { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({});
    return new Response(null, { status: 101, webSocket: client });
  }
  broadcast() {
    const peers = this.peers().map(ws => ({ ws, state: ws.deserializeAttachment() }));
    for (const { ws, state } of peers) {
      if (!state.id) continue;
      this.send(ws, { type: 'devices', devices: peers.filter(p => p.ws !== ws && p.state.id &&
        p.state.id !== state.id && !p.state.busy && !p.state.pending &&
        !state.blocked.includes(p.state.id) && !p.state.blocked.includes(state.id))
        .map(p => ({ id: p.state.id, name: p.state.name })) });
    }
  }
  clear(ws, reason) {
    const state = ws.deserializeAttachment();
    if (!state.pending) return;
    const pending = state.pending;
    delete state.pending;
    ws.serializeAttachment(state);
    this.send(ws, { type: 'result', reason });
    for (const peer of this.peers()) {
      if (peer === ws) continue;
      const other = peer.deserializeAttachment();
      if (other.pending?.id !== pending.id) continue;
      delete other.pending;
      peer.serializeAttachment(other);
      this.send(peer, { type: 'result', reason });
    }
  }
  webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 8192) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    let state = ws.deserializeAttachment();
    if (msg.type === 'announce') {
      if (!uuid(msg.id) || typeof msg.name !== 'string' || !msg.name.trim() || msg.name.length > 32 ||
          !Array.isArray(msg.blocked) || msg.blocked.length > 100 || !msg.blocked.every(uuid)) return;
      if (state.id && state.id !== msg.id) return;
      if (msg.busy) this.clear(ws, 'cancelled');
      state = ws.deserializeAttachment();
      ws.serializeAttachment({ ...state, id: msg.id, name: msg.name.trim(), blocked: msg.blocked, busy: !!msg.busy });
      this.broadcast();
      return;
    }
    if (!state.id) return;
    if (msg.type === 'cancel') { this.clear(ws, 'cancelled'); this.broadcast(); return; }
    if (msg.type === 'request') {
      if (state.busy || state.pending) return;
      if (Date.now() - (state.lastRequest || 0) < 5000) {
        this.send(ws, { type: 'result', reason: 'unavailable' }); return;
      }
      const peer = this.peers().find(p => p !== ws && p.deserializeAttachment().id === msg.target);
      const other = peer?.deserializeAttachment();
      if (!other || other.id === state.id || other.busy || other.pending ||
          other.blocked.includes(state.id) || state.blocked.includes(other.id)) {
        this.send(ws, { type: 'result', reason: 'unavailable' }); return;
      }
      const pending = { id: crypto.randomUUID(), from: state.id, to: other.id, expires: Date.now() + 30000 };
      ws.serializeAttachment({ ...state, pending, lastRequest: Date.now() });
      peer.serializeAttachment({ ...other, pending });
      this.send(ws, { type: 'waiting', id: pending.id });
      this.send(peer, { type: 'invitation', id: pending.id, from: state.id, name: state.name });
      this.ctx.storage.setAlarm(Math.min(...this.peers().map(p =>
        p.deserializeAttachment().pending?.expires || Infinity)));
      this.broadcast();
      return;
    }
    if (msg.type !== 'respond' || !state.pending || msg.id !== state.pending.id || state.pending.to !== state.id) return;
    const peer = this.peers().find(p => p !== ws && p.deserializeAttachment().pending?.id === msg.id);
    if (!peer || state.pending.expires <= Date.now()) { this.clear(ws, 'expired'); this.broadcast(); return; }
    if (msg.accept !== true) { this.clear(ws, 'rejected'); this.broadcast(); return; }
    const code = Array.from(crypto.getRandomValues(new Uint8Array(20)), n => '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[n & 31]).join('');
    for (const p of [ws, peer]) {
      const s = p.deserializeAttachment();
      delete s.pending;
      p.serializeAttachment({ ...s, busy: true });
      this.send(p, { type: 'accepted', code });
    }
    this.broadcast();
  }
  async alarm() {
    let next = Infinity;
    for (const ws of this.peers()) {
      const pending = ws.deserializeAttachment().pending;
      if (pending?.expires <= Date.now()) this.clear(ws, 'expired');
      else if (pending) next = Math.min(next, pending.expires);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
    this.broadcast();
  }
  webSocketClose(ws) {
    this.clear(ws, 'unavailable');
    ws.serializeAttachment({});
    try { ws.close(); } catch { /* Already closed. */ }
    this.broadcast();
  }
  webSocketError(ws) { this.webSocketClose(ws); }
}

export class Room {
  constructor(ctx) { this.ctx = ctx; }

  fetch() {
    const peers = this.ctx.getWebSockets();
    const [client, server] = Object.values(new WebSocketPair());
    if (peers.length >= 2) {
      server.accept();
      server.send('{"type":"full"}');
      server.close(1008, 'Room full');
    } else {
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ sent: false });
      server.send('{"type":"ready"}');
      if (peers.length) {
        peers[0].serializeAttachment({ sent: false, role: 'offer' });
        server.serializeAttachment({ sent: false, role: 'answer' });
        peers[0].send('{"type":"pair","offer":true}');
        server.send('{"type":"pair","offer":false}');
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, message) {
    const peer = this.ctx.getWebSockets().find(other => other !== ws);
    if (!peer || typeof message !== 'string' || message.length > 32768) return;
    const state = ws.deserializeAttachment();
    if (!state?.role || state.sent) return;
    try {
      const { type, sdp } = JSON.parse(message);
      if (type !== state.role || typeof sdp !== 'string' || !sdp.startsWith('v=0')) return;
      ws.serializeAttachment({ ...state, sent: true });
      peer.send(JSON.stringify({ type, sdp }));
    } catch { /* Ignore invalid signals. */ }
  }

  webSocketClose(ws) {
    try { ws.close(); } catch { /* Already closed. */ }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try {
        peer.serializeAttachment({ sent: false });
        peer.send('{"type":"left"}');
      } catch { /* Peer also left. */ }
    }
  }

  webSocketError(ws) { this.webSocketClose(ws); }
}
