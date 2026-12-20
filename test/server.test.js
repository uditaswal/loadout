const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { start } = require('../src/server.js');
const { sandbox } = require('./helpers.js');

let app;
let port;
test.before(async () => {
  app = await start({ home: sandbox('server').home });
  port = app.server.address().port;
});
test.after(() => app.server.close());

const send = ({ method = 'POST', path = '/api/rpc', headers = {}, body }) => new Promise((resolve, reject) => {
  const request = http.request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
  });
  request.on('error', reject);
  request.end(body);
});
const call = (method, extra = {}) => send({
  headers: { 'content-type': 'application/json', 'x-switchboard-token': app.token, ...extra },
  body: JSON.stringify({ method }),
});

test('serves the page with a policy that only runs its own script, and holds no data', async () => {
  const page = await send({ method: 'GET', path: '/' });
  assert.strictEqual(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'nonce-/);
  assert.ok(!page.text.includes('__SCRIPTS__'));
  assert.ok(!page.text.includes(app.token));
  assert.ok(!page.text.includes('video-studio'));
});

test('answers a call that carries the token', async () => {
  const reply = await call('state');
  assert.strictEqual(reply.status, 200);
  assert.ok(JSON.parse(reply.text).result.items.length > 3);
});

test('refuses a missing or wrong token', async () => {
  assert.strictEqual((await call('state', { 'x-switchboard-token': '' })).status, 401);
  assert.strictEqual((await call('state', { 'x-switchboard-token': 'x'.repeat(app.token.length) })).status, 401);
});

test('refuses another host name or origin', async () => {
  assert.strictEqual((await call('state', { host: 'evil.example' })).status, 403);
  assert.strictEqual((await call('state', { origin: 'https://evil.example' })).status, 403);
  assert.strictEqual((await send({ method: 'GET', path: '/', headers: { host: 'evil.example:' + port } })).status, 403);
});

test('only offers its listed methods', async () => {
  assert.strictEqual((await call('constructor')).status, 404);
  assert.strictEqual((await call('__proto__')).status, 404);
});
