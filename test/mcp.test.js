const test = require('node:test');
const assert = require('node:assert');
const T = require('../src/toml.js');
const M = require('../src/mcp.js');
const { sandbox, carryOut } = require('./helpers.js');

const row = (view, name) => view.rows.find((r) => r.name === name);
const action = (view, name, label) => {
  const found = row(view, name).actions.find((a) => a.label === label);
  assert.ok(found, `no action "${label}" for ${name}: ${row(view, name).actions.map((a) => a.label).join(' | ')}`);
  return found.intent;
};

test('TOML reader handles the shapes found in Codex configs', () => {
  const { data } = T.parse([
    'a = "x\\ty"', "b = 'C:\\path'", 'list = [', '  "one", # comment', '  ["two"],', ']', "[projects.'C:\\Users\\me']", 'trust = "trusted"',
    '[mcp_servers."my server".env]', 'K = "v"', '[[skills.config]]', 'name = "n"', 'inline = { a = 1, b = true }', 'long = """', 'line', '"""',
  ].join('\n'));
  assert.strictEqual(data.a, 'x\ty');
  assert.strictEqual(data.b, 'C:\\path');
  assert.deepStrictEqual(data.list, ['one', ['two']]);
  assert.strictEqual(data.projects['C:\\Users\\me'].trust, 'trusted');
  assert.strictEqual(data.mcp_servers['my server'].env.K, 'v');
  assert.deepStrictEqual(data.skills.config[0].inline, { a: 1, b: true });
  assert.strictEqual(data.skills.config[0].long, 'line\n');
});

test('converts between the three formats, and says what cannot move', () => {
  const remote = M.fromJson({ type: 'http', url: 'https://x.example/mcp', headers: { Authorization: 'Bearer ${API_TOKEN}', 'X-Team': 'a' } });
  assert.deepStrictEqual(M.convert(remote, 'codex').value, { url: 'https://x.example/mcp', bearer_token_env_var: 'API_TOKEN', http_headers: { 'X-Team': 'a' } });
  assert.strictEqual(M.convert(remote, 'antigravity').value.serverUrl, 'https://x.example/mcp');
  const back = M.convert(M.fromCodex(M.convert(remote, 'codex').value), 'claude').value;
  assert.deepStrictEqual(back.headers, { 'X-Team': 'a', Authorization: 'Bearer ${API_TOKEN}' });
  const sse = M.fromJson({ type: 'sse', url: 'https://x.example/sse' });
  assert.match(M.convert(sse, 'codex').error, /SSE/);
  assert.match(M.convert(sse, 'antigravity').error, /SSE/);
});

test('secrets are masked in what the page receives', async () => {
  assert.deepStrictEqual(M.redactArgs(['--api-key', 'abc', 'TOKEN=abc', '-y', 'pkg@latest']), ['--api-key', '••••', 'TOKEN=••••', '-y', 'pkg@latest']);
  assert.strictEqual(M.redactUrl('https://u:p@x.example/mcp?key=abc'), 'https://••••@x.example/mcp?key=••••');
  const box = sandbox('redaction');
  const view = await box.controller.mcp({});
  assert.ok(!JSON.stringify(view).includes('demo-value-not-a-real-token'));
  assert.deepStrictEqual(row(view, 'docs-search').cells.claude[0].headers, ['Authorization']);
});

test('finds servers in all three tools and marks definitions that differ', async () => {
  const view = await sandbox('scan').controller.mcp({});
  assert.deepStrictEqual(view.present, ['claude', 'codex', 'antigravity']);
  assert.deepStrictEqual(Object.keys(row(view, 'library-docs').cells).sort(), ['antigravity', 'claude', 'codex']);
  assert.strictEqual(row(view, 'library-docs').differs, true);
  assert.strictEqual(row(view, 'browser').cells.codex[0].off, true);
});

test('copies a server into another tool, then undoes it', async () => {
  const box = sandbox('copy');
  const before = box.text('.codex/config.toml');
  let view = await box.controller.mcp({});
  await carryOut(box.controller, action(view, 'docs-search', 'Copy from Claude Code to Codex'));
  const written = T.parse(box.text('.codex/config.toml')).data.mcp_servers['docs-search'];
  assert.strictEqual(written.url, 'https://docs.example.com/mcp');
  assert.strictEqual(written.http_headers.Authorization, 'Bearer demo-value-not-a-real-token');
  assert.ok(box.text('.codex/config.toml').startsWith(before.trimEnd()), 'what was there stays as it was');
  assert.strictEqual(box.text('.codex/config.toml.switchboard-backup'), before);
  await box.controller.undo();
  assert.strictEqual(box.text('.codex/config.toml').trim(), before.trim());

  view = await box.controller.mcp({});
  await carryOut(box.controller, action(view, 'browser', 'Copy from Codex to Antigravity'));
  assert.deepStrictEqual(box.json('.gemini/config/mcp_config.json').mcpServers.browser, { command: 'npx', args: ['@playwright/mcp@latest'] });
});

test('turns servers off and on, and removes them, in each format', async () => {
  const box = sandbox('toggle');
  let view = await box.controller.mcp({});
  await carryOut(box.controller, action(view, 'library-docs', 'Turn off in Codex'));
  await carryOut(box.controller, action(view, 'library-docs', 'Turn off in Antigravity'));
  assert.strictEqual(T.parse(box.text('.codex/config.toml')).data.mcp_servers['library-docs'].enabled, false);
  assert.strictEqual(box.json('.gemini/config/mcp_config.json').mcpServers['library-docs'].disabled, true);

  view = await box.controller.mcp({});
  await carryOut(box.controller, action(view, 'browser', 'Turn on in Codex'));
  assert.ok(!box.text('.codex/config.toml').includes('enabled = false\n\n[mcp_servers.browser]'));
  assert.strictEqual(T.parse(box.text('.codex/config.toml')).data.mcp_servers.browser.enabled, undefined);

  await carryOut(box.controller, action(view, 'library-docs', 'Remove from Codex'));
  const left = box.text('.codex/config.toml');
  assert.deepStrictEqual(Object.keys(T.parse(left).data.mcp_servers), ['browser']);
  assert.ok(left.includes('model = "example-model"'));
  await box.controller.undo();
  assert.ok(T.parse(box.text('.codex/config.toml')).data.mcp_servers['library-docs']);
});

test('Claude servers are switched off per project', async () => {
  const box = sandbox('claude-project');
  const project = box.project('video-studio');
  const global = await box.controller.mcp({});
  assert.ok(!row(global, 'docs-search').actions.some((a) => a.label === 'Turn off in Claude Code'));

  let view = await box.controller.mcp({ project });
  assert.strictEqual(row(view, 'render-queue').cells.claude[0].where, 'local');
  await carryOut(box.controller, action(view, 'docs-search', 'Turn off in Claude Code'));
  assert.deepStrictEqual(box.json('.claude.json').projects[project].disabledMcpServers, ['docs-search']);
  view = await box.controller.mcp({ project });
  assert.strictEqual(row(view, 'docs-search').cells.claude[0].off, true);

  const plan = await carryOut(box.controller, action(view, 'render-queue', 'Copy from Claude Code to Codex'));
  assert.match(plan.warnings.join(' '), /trusted/);
  assert.ok(box.exists('projects/video-studio/.codex/config.toml'));
});

test('warns before secrets go into a file inside a project', async () => {
  const box = sandbox('secrets');
  const view = await box.controller.mcp({ project: box.project('shop-website') });
  const plan = await box.controller.plan({ intent: action(view, 'docs-search', 'Copy from Claude Code to Antigravity') });
  assert.match(plan.warnings.join(' '), /secret values/);
  assert.ok(!plan.lines.join(' ').includes('demo-value'));
});

test('refuses to edit a Codex config written in a form it cannot keep intact', () => {
  const inline = 'mcp_servers = { a = { command = "x" } }\n';
  assert.throws(() => M.codexEdit(inline, { type: 'mcp-remove', name: 'a', file: 'config.toml' }), /does not edit/);
  assert.throws(() => M.codexEdit('[mcp_servers]\na = { command = "x" }\n', { type: 'mcp-toggle', name: 'a', on: false, file: 'c' }), /does not edit/);
});

test('broken files are reported and left alone', async () => {
  const box = sandbox('broken');
  require('fs').writeFileSync(box.file('.gemini/config/mcp_config.json'), '{ not json');
  const view = await box.controller.mcp({});
  assert.match(view.problems.join(' '), /mcp_config\.json/);
  const plan = await box.controller.plan({ intent: action(view, 'docs-search', 'Copy from Claude Code to Antigravity') });
  await assert.rejects(box.controller.run({ id: plan.id }), /not valid JSON/);
  assert.strictEqual(box.text('.gemini/config/mcp_config.json'), '{ not json');
});
