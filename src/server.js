// A local-only web server: serves the page and answers its calls.
const http = require('http');
const crypto = require('crypto');
const Controller = require('./controller.js');
const { nodeEnv } = require('./nodefs.js');
const { assemble } = require('./assemble.js');

const METHODS = ['state', 'overview', 'apply', 'skills', 'mcp', 'plan', 'run', 'undo', 'addProject'];
const BODY_LIMIT = 1024 * 1024;

const sameText = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) { reject(new Error('Request too large.')); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/* Resolves to { server, url, token }. project: the one folder the page may read and change; none means all. */
function start({ home, port = 0, project = null } = {}) {
  const controller = Controller.create(nodeEnv(home), { only: project });
  const token = crypto.randomBytes(24).toString('base64url');
  let queue = Promise.resolve(); // one call at a time, so two writes never cross

  const server = http.createServer(async (request, response) => {
    if (!server.address()) return response.destroy(); // the server closed while this request was arriving
    const address = server.address().port;
    const hosts = [`127.0.0.1:${address}`, `localhost:${address}`];
    const send = (status, type, body, extra) => {
      response.writeHead(status, {
        'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...extra,
      });
      response.end(body);
    };
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value));

    /* A web page that points its own domain at 127.0.0.1 arrives with its own Host name. */
    if (!hosts.includes(request.headers.host)) return send(403, 'text/plain', 'Forbidden');

    if (request.method === 'GET' && (request.url === '/' || request.url === '/index.html')) {
      const nonce = crypto.randomBytes(16).toString('base64');
      return send(200, 'text/html; charset=utf-8', assemble({ nonce }), {
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
    }

    if (request.method !== 'POST' || request.url !== '/api/rpc') return send(404, 'text/plain', 'Not found');
    const origin = request.headers.origin;
    if (origin && !hosts.some((h) => origin === 'http://' + h)) return json(403, { error: 'Wrong origin.' });
    if (!sameText(request.headers['x-loadout-token'] || '', token)) return json(401, { error: 'This tab is from an earlier run. Open the link printed in the terminal.' });
    if (!String(request.headers['content-type']).startsWith('application/json')) return json(415, { error: 'Send JSON.' });

    try {
      const { method, args } = JSON.parse(await readBody(request));
      if (!METHODS.includes(method)) return json(404, { error: 'Unknown method.' });
      const result = queue.then(() => controller[method](args || {}));
      queue = result.catch(() => {});
      return json(200, { result: await result });
    } catch (error) {
      return json(400, { error: error.message });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, token, url: `http://127.0.0.1:${server.address().port}/#token=${token}` }));
  });
}

module.exports = { start };
