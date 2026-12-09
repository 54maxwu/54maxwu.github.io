import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Discovery } from './worker.mjs';

function setup() {
  const sockets = [];
  const ctx = { getWebSockets: () => sockets.filter(s => !s.closed),
    storage: { setAlarm: async time => { ctx.alarm = time; } } };
  const service = new Discovery(ctx);
  const add = name => {
    const socket = { state: {}, messages: [], serializeAttachment(s) { this.state = structuredClone(s); },
      deserializeAttachment() { return structuredClone(this.state); },
      send(raw) { this.messages.push(JSON.parse(raw)); }, close() { this.closed = true; } };
    sockets.push(socket);
    service.webSocketMessage(socket, JSON.stringify({ type: 'announce', id: crypto.randomUUID(), name, blocked: [], busy: false }));
    return socket;
  };
  const send = (ws, msg) => service.webSocketMessage(ws, JSON.stringify(msg));
  const request = (a, b) => send(a, { type: 'request', target: b.state.id });
  return { service, ctx, add, send, request };
}

test('devices are visible; no room until recipient accepts', () => {
  const { add, request, send } = setup();
  const a = add('甲'), b = add('乙');
  assert.equal(a.messages.at(-1).devices[0].name, '乙');
  request(a, b);
  assert.equal(b.messages.some(m => m.type === 'invitation'), true);
  assert.equal(a.messages.some(m => m.type === 'accepted'), false);
  send(a, { type: 'respond', id: a.state.pending.id, accept: true });
  assert.ok(a.state.pending, 'sender cannot accept its own request');
  send(b, { type: 'respond', id: b.state.pending.id, accept: true });
  const accepted = a.messages.find(m => m.type === 'accepted');
  assert.match(accepted.code, /^[0-9A-HJKMNP-TV-Z]{20}$/);
  assert.equal(b.messages.find(m => m.type === 'accepted').code, accepted.code);
  assert.equal(a.state.busy, true);
});

test('rejection, blocking, unblock and cancellation', () => {
  const { add, request, send } = setup();
  const a = add('甲'), b = add('乙');
  request(a, b);
  send(b, { type: 'respond', id: b.state.pending.id, accept: false });
  assert.equal(a.messages.find(m => m.type === 'result').reason, 'rejected');
  send(b, { type: 'announce', ...b.state, blocked: [a.state.id] });
  a.state.lastRequest = 0;
  request(a, b);
  assert.equal(a.messages.at(-1).reason, 'unavailable');
  assert.equal(b.state.pending, undefined);
  send(b, { type: 'announce', ...b.state, blocked: [] });
  request(a, b);
  assert.ok(b.state.pending);
  send(a, { type: 'cancel' });
  assert.equal(b.state.pending, undefined);
  assert.equal(b.messages.findLast(m => m.type === 'result').reason, 'cancelled');
});

test('expired, busy and disconnected peers cannot connect', async () => {
  const { service, add, request, send } = setup();
  const a = add('甲'), b = add('乙');
  request(a, b);
  a.state.pending.expires = b.state.pending.expires = Date.now() - 1;
  await service.alarm();
  assert.equal(a.messages.findLast(m => m.type === 'result').reason, 'expired');
  a.state.lastRequest = 0;
  send(b, { type: 'announce', ...b.state, busy: true });
  request(a, b);
  assert.equal(a.messages.at(-1).reason, 'unavailable');
  send(b, { type: 'announce', ...b.state, busy: false });
  request(a, b);
  service.webSocketClose(b);
  assert.equal(a.state.pending, undefined);
  assert.deepEqual(a.messages.at(-1).devices, []);
});
