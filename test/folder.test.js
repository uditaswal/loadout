const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const cli = require('../src/cli.js');
const Guide = require('../src/guide.js');
const Controller = require('../src/controller.js');
const { nodeEnv } = require('../src/nodefs.js');
const { start } = require('../src/server.js');
const { sandbox } = require('./helpers.js');

async function loadout(box, args, cwd = box.home) {
  const lines = [];
  await cli.run(args, { controller: box.controller, cwd, out: (text) => lines.push(text) });
  return lines.join('\n');
}
const route = (box, args, cwd = box.home) => cli.route(args, { controller: box.controller, cwd });
const lockedTo = (box, name) => Controller.create(nodeEnv(box.home), { only: box.project(name) });
const userSettings = (box) => (box.exists('.claude/settings.json') ? box.text('.claude/settings.json') : null);
const folder = (box, ...parts) => {
  const full = path.join(box.home, ...parts);
  fs.mkdirSync(full, { recursive: true });
  return full.replace(/\\/g, '/');
};

/* ---- the terminal in a project folder ---- */
test('here reports the folder you are in: items, servers, its own switches and what to do next', async () => {
  const box = sandbox('folder-here');
  const text = await loadout(box, ['here'], box.project('video-studio'));
  assert.match(text, /^video-studio\n/);
  assert.match(text, /Tools: Claude Code, Codex/);
  assert.match(text, /~409 tokens load here, 9 of 9 on/);
  assert.match(text, /render-presets/);
  assert.match(text, /MCP servers[\s\S]*library-docs/);
  assert.match(text, /own switches: none/);
  assert.match(text, /loadout ui/);

  await loadout(box, ['off', 'seo-kit'], box.project('video-studio'));
  const data = JSON.parse(await loadout(box, ['here', '--json'], box.project('video-studio')));
  assert.deepStrictEqual(data.ownSwitches, ['seo-kit']);
  assert.strictEqual(data.project.name, 'video-studio');
  await assert.rejects(() => loadout(box, ['here'], box.home), /not a project/);
  await assert.rejects(() => loadout(box, ['here', '--global'], box.project('video-studio')), /cannot be used with --global/);
});

test('a folder with .git or a tool config is a project before any tool has opened it', async () => {
  const box = sandbox('folder-marked');
  const repo = folder(box, 'code', 'fresh');
  folder(box, 'code', 'fresh', '.git');
  const deeper = folder(box, 'code', 'fresh', 'src', 'lib');
  assert.match(await loadout(box, ['here'], deeper), /^fresh\n/);
  await loadout(box, ['off', 'seo-kit'], deeper);
  assert.strictEqual(JSON.parse(fs.readFileSync(`${repo}/.claude/settings.local.json`, 'utf8')).enabledPlugins['seo-kit@synced'], false);
  assert.strictEqual(userSettings(box), null, 'the switch stayed in the folder');
});

test('the nearest project wins, and the home folder never is one', async () => {
  const box = sandbox('folder-nearest');
  const inner = folder(box, 'projects', 'video-studio', 'packages', 'player');
  folder(box, 'projects', 'video-studio', 'packages', 'player', '.git');
  assert.strictEqual((await cli.currentProject(box.controller, inner)).project.name, 'player');
  assert.strictEqual((await cli.currentProject(box.controller, box.home)).project, null, 'home holds .claude and is still not a project');
});

test('sample data never picks up a real folder outside its own home', async () => {
  const box = sandbox('folder-demo');
  const outside = path.join(__dirname, '.tmp', 'folder-demo-outside');
  fs.mkdirSync(path.join(outside, '.git'), { recursive: true });
  assert.strictEqual((await cli.currentProject(box.controller, outside, { demo: true })).project, null);
  assert.deepStrictEqual((await route(box, ['--demo'], outside)).serve.project, null);
});

/* ---- what the launcher does ---- */
test('a bare loadout reports on a project and opens the app elsewhere', async () => {
  const box = sandbox('folder-route');
  const inProject = box.project('video-studio');
  assert.deepStrictEqual((await route(box, [], inProject)).run, ['here']);
  assert.deepStrictEqual(await route(box, [], box.home), { serve: { port: 0, open: true, demo: false, project: null } });
});

test('asking for the page in a project locks it to that project, unless --all', async () => {
  const box = sandbox('folder-ui');
  const inProject = box.project('video-studio');
  const served = await route(box, ['ui', '--port', '4321', '--no-open'], inProject);
  assert.strictEqual(served.serve.project.name, 'video-studio');
  assert.strictEqual(served.serve.port, 4321);
  assert.strictEqual(served.serve.open, false);
  assert.strictEqual((await route(box, ['--port=4000'], inProject)).serve.project.name, 'video-studio');
  assert.strictEqual((await route(box, ['ui', '--all'], inProject)).serve.project, null);
  assert.strictEqual((await route(box, ['ui', '--global'], inProject)).serve.project, null);
  assert.strictEqual((await route(box, ['ui', '-p', 'shop-website'], inProject)).serve.project.name, 'shop-website');
});

test('the launcher refuses what it cannot do instead of opening the app', async () => {
  const box = sandbox('folder-mistakes');
  await assert.rejects(() => route(box, ['lsit']), /Unknown command lsit/);
  await assert.rejects(() => route(box, ['ui', 'extra']), /does not take extra/);
  await assert.rejects(() => route(box, ['--port', 'abc']), /--port needs a number/);
  await assert.rejects(() => route(box, ['--port', '70000']), /--port needs a number/);
  await assert.rejects(() => route(box, ['--port']), /--port needs a number/);
  await assert.rejects(() => route(box, ['ui', '--dry-run']), /does not apply/);
  await assert.rejects(() => route(box, ['ui', '--all', '-p', 'video-studio']), /either --all or --project/);
  await assert.rejects(() => loadout(box, ['list', '--port', '1']), /are for the page/);
});

test('an option before the command still runs the command', async () => {
  const box = sandbox('folder-order');
  assert.deepStrictEqual((await route(box, ['-p', 'video-studio', 'list'])).run, ['-p', 'video-studio', 'list']);
});

/* ---- help and the guide ---- */
test('help describes every command, and the README lists every line of the guide', async () => {
  const box = sandbox('folder-help');
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
  for (const { rows } of Guide.SECTIONS) {
    for (const [usage, text] of rows) {
      assert.ok(cli.HELP.includes(usage) && cli.HELP.includes(text), `help is missing ${usage}`);
      assert.ok(readme.includes(usage) && readme.includes(text), `README is missing ${usage}`);
    }
  }
  for (const command of cli.COMMANDS.filter((c) => c !== 'help')) {
    assert.ok(Guide.DETAILS[command], `no details for ${command}`);
    assert.match(await loadout(box, ['help', command]), new RegExp(`^loadout ${command}`));
    assert.match(await loadout(box, [command, '--help']), new RegExp(`^loadout ${command}`));
  }
  assert.match(await loadout(box, ['help', 'ui']), /^loadout ui/);
  assert.strictEqual(await loadout(box, ['help']), cli.HELP);
  await assert.rejects(() => loadout(box, ['help', 'constructor']), /Unknown command constructor/);
});

/* ---- the page limited to one folder ---- */
test('a locked controller shows only its folder', async () => {
  const box = sandbox('folder-lock-state');
  const controller = lockedTo(box, 'shop-website');
  const state = await controller.state({ extra: [box.project('billing-api')] });
  assert.strictEqual(state.lock.name, 'shop-website');
  assert.deepStrictEqual(state.projects.map((p) => p.name), ['shop-website']);
  assert.ok(!state.items.some((i) => i.name === 'render-presets'), 'another project\'s own skill is not listed');
  await assert.rejects(() => controller.overview(), /covers every project/);
});

test('a locked controller refuses every change and scan outside its folder', async () => {
  const box = sandbox('folder-lock-refuse');
  const controller = lockedTo(box, 'video-studio');
  const id = 'seo-kit@synced';
  const mine = box.project('video-studio');
  for (const project of [null, box.project('billing-api')]) {
    await assert.rejects(() => controller.apply({ changes: [{ id, project, mode: 'off' }] }), /only controls video-studio/);
    await assert.rejects(() => controller.skills({ project }), /only controls/);
    await assert.rejects(() => controller.mcp({ project }), /only controls/);
    await assert.rejects(() => controller.plan({ intent: { kind: 'skill', action: 'share', name: 'release-notes', project } }), /only controls/);
  }
  /* One bad change in a batch stops the whole batch. */
  await assert.rejects(() => controller.apply({ changes: [{ id, project: mine, mode: 'off' }, { id, project: null, mode: 'off' }] }), /only controls/);
  await assert.rejects(() => controller.plan({ intent: { kind: 'skill', action: 'move', name: 'release-notes', project: mine, to: mine } }), /global folders/);
  await assert.rejects(() => controller.addProject({ path: box.project('billing-api') }), /limited to one folder/);
  assert.strictEqual(userSettings(box), null);
  assert.ok(!box.exists('projects/video-studio/.claude/settings.local.json'));
});

test('a locked controller still switches and undoes inside its folder', async () => {
  const box = sandbox('folder-lock-works');
  const controller = lockedTo(box, 'video-studio');
  const file = 'projects/video-studio/.claude/settings.local.json';
  await controller.apply({ changes: [{ id: 'seo-kit@synced', project: box.project('video-studio'), mode: 'off' }] });
  assert.strictEqual(box.json(file).enabledPlugins['seo-kit@synced'], false);
  await controller.undo();
  assert.strictEqual(box.json(file).enabledPlugins, undefined);
  assert.strictEqual(userSettings(box), null);
});

test('a link inside the folder cannot carry a write outside it', async () => {
  const box = sandbox('folder-lock-link');
  const elsewhere = folder(box, 'elsewhere');
  const project = box.project('shop-website');
  fs.symlinkSync(elsewhere, `${project}/.claude`, 'junction');
  const controller = lockedTo(box, 'shop-website');
  await assert.rejects(() => controller.apply({ changes: [{ id: 'seo-kit@synced', project, mode: 'off' }] }), /leads outside this folder/);
  assert.deepStrictEqual(fs.readdirSync(elsewhere), []);
});

test('the server started for a folder refuses a global change over HTTP', async () => {
  const box = sandbox('folder-server');
  const app = await start({ home: box.home, project: box.project('video-studio') });
  const port = app.server.address().port;
  const call = (method, args) => new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/rpc', headers: { 'content-type': 'application/json', 'x-loadout-token': app.token } }, (response) => {
      let text = '';
      response.on('data', (chunk) => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, ...JSON.parse(text) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify({ method, args }));
  });
  try {
    assert.strictEqual((await call('state', {})).result.lock.name, 'video-studio');
    const refused = await call('apply', { changes: [{ id: 'seo-kit@synced', project: null, mode: 'off' }] });
    assert.strictEqual(refused.status, 400);
    assert.match(refused.error, /only controls video-studio/);
    assert.strictEqual(userSettings(box), null);
  } finally {
    app.server.close();
  }
});

test('the page carries the command guide and a Commands tab', () => {
  const { assemble } = require('../src/assemble.js');
  const page = assemble({ nonce: 'x' });
  assert.match(page, /data-view="guide"/);
  assert.ok(page.includes('loadout ui --port <number>'));
});
