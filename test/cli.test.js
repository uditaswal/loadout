const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const cli = require('../src/cli.js');
const { sandbox } = require('./helpers.js');

/* Runs one command the way the launcher does, and returns what it printed. */
async function loadout(box, args, cwd = box.home) {
  const lines = [];
  await cli.run(args, { controller: box.controller, cwd, out: (text) => lines.push(text) });
  return lines.join('\n');
}
const fails = (box, args, pattern, cwd) => assert.rejects(() => loadout(box, args, cwd), pattern);
const userSettings = (box) => (box.exists('.claude/settings.json') ? box.json('.claude/settings.json') : {});
const localSettings = (box, name) => {
  const file = `projects/${name}/.claude/settings.local.json`;
  return box.exists(file) ? box.json(file) : {};
};
const row = (text, name) => text.split('\n').find((l) => l.startsWith(name + ' '));

test('only the commands are routed to the terminal; flags alone open the app', async () => {
  const box = sandbox('cli-routing');
  const route = (args) => cli.route(args, { controller: box.controller, cwd: box.home });
  for (const args of [['list'], ['only', 'three-js']]) assert.deepStrictEqual((await route(args)).run, args);
  for (const args of [[], ['--demo'], ['ui']]) assert.ok((await route(args)).serve, args.join(' '));
});

test('list shows the cost of each item for one project, biggest first, with its own folder skills', async () => {
  const box = sandbox('cli-list');
  const text = await loadout(box, ['list', '-p', 'video-studio']);
  assert.match(text, /in video-studio/);
  assert.match(text, /~409 tokens .* \(9 of 9 on\)/);
  assert.match(row(text, 'three-js'), /plugin\s+117\s+on\s+default/);
  assert.match(row(text, 'render-presets'), /project folder/);
  const names = text.split('\n').slice(3, 12).map((l) => l.split(/\s+/)[0]);
  assert.deepStrictEqual(names.slice(0, 3), ['three-js', 'seo-kit', 'design-taste']);
  assert.strictEqual(names[8], 'render-presets');

  const elsewhere = await loadout(box, ['list', '-p', 'shop-website']);
  assert.ok(!elsewhere.includes('render-presets'), 'a skill from another project folder is not listed');
  assert.match(elsewhere, /~389 tokens/);
});

test('list reads the project from the folder you are in, and the defaults from anywhere else', async () => {
  const box = sandbox('cli-cwd');
  assert.match(await loadout(box, ['list'], box.project('video-studio')), /in video-studio/);
  assert.match(await loadout(box, ['list'], box.project('video-studio') + '/src/deeper'), /in video-studio/);
  assert.match(await loadout(box, ['list'], box.home), /by default/);
  assert.match(await loadout(box, ['list', '--global'], box.project('video-studio')), /by default/);
});

test('list --json is plain data', async () => {
  const box = sandbox('cli-json');
  const data = JSON.parse(await loadout(box, ['list', '-p', 'video-studio', '--json']));
  assert.strictEqual(data.project.name, 'video-studio');
  assert.strictEqual(data.tokens, 409);
  const three = data.items.find((i) => i.name === 'three-js');
  assert.deepStrictEqual([three.state, three.tokens, three.setAt], ['on', 117, 'default']);
  assert.strictEqual(JSON.parse(await loadout(box, ['projects', '--json'])).length, 4);
  assert.strictEqual(JSON.parse(await loadout(box, ['tools', '--json'])).agents.length, 6);
  assert.ok(JSON.parse(await loadout(box, ['mcp', '--json'])).servers.some((s) => s.name === 'library-docs'));
});

test('only keeps an item to one project: off by default, on there, and no other project keeps an "on"', async () => {
  const box = sandbox('cli-only');
  fs.mkdirSync(`${box.project('billing-api')}/.claude`, { recursive: true });
  fs.writeFileSync(`${box.project('billing-api')}/.claude/settings.local.json`, JSON.stringify({ enabledPlugins: { 'three-js@synced': true } }));

  const text = await loadout(box, ['only', 'three-js', '-p', 'video-studio']);
  assert.match(text, /three-js: off everywhere/);
  assert.match(text, /three-js: on in video-studio/);
  assert.match(text, /Other projects, by default: ~389 -> ~272 tokens \(-117\)/);
  assert.strictEqual(userSettings(box).enabledPlugins['three-js@synced'], false);
  assert.strictEqual(localSettings(box, 'video-studio').enabledPlugins['three-js@synced'], true);
  assert.strictEqual((localSettings(box, 'billing-api').enabledPlugins || {})['three-js@synced'], undefined);

  assert.match(row(await loadout(box, ['list', '-p', 'video-studio']), 'three-js'), /on\s+project/);
  assert.match(row(await loadout(box, ['list', '-p', 'shop-website']), 'three-js'), /\(117\)\s+off\s+global/);
});

test('--dry-run says what would change and writes nothing', async () => {
  const box = sandbox('cli-dry');
  const text = await loadout(box, ['only', 'three-js', '-p', 'video-studio', '--dry-run']);
  assert.match(text, /Would set three-js: off everywhere/);
  assert.match(text, /Nothing was changed/);
  assert.deepStrictEqual(userSettings(box), {});
  assert.deepStrictEqual(localSettings(box, 'video-studio'), {});
});

test('off and on apply to the project you are in, or to the defaults with --global', async () => {
  const box = sandbox('cli-offon');
  await loadout(box, ['off', 'seo-kit'], box.project('shop-website'));
  assert.strictEqual(localSettings(box, 'shop-website').enabledPlugins['seo-kit@synced'], false);
  assert.deepStrictEqual(userSettings(box), {});

  await loadout(box, ['on', 'seo-kit'], box.project('shop-website'));
  assert.strictEqual(localSettings(box, 'shop-website').enabledPlugins['seo-kit@synced'], true);

  await loadout(box, ['off', 'seo-kit', '--global'], box.project('shop-website'));
  assert.strictEqual(userSettings(box).enabledPlugins['seo-kit@synced'], false);

  await loadout(box, ['off', 'design-taste'], box.home);
  assert.strictEqual(userSettings(box).enabledPlugins['design-taste@synced'], false, 'outside a project it changes the defaults');
});

test('set picks a skill mode, and a plugin only takes on, off or inherit', async () => {
  const box = sandbox('cli-set');
  const text = await loadout(box, ['set', 'name-only', 'release-notes', '-p', 'billing-api']);
  assert.match(text, /release-notes: name-only in billing-api/);
  assert.strictEqual(localSettings(box, 'billing-api').skillOverrides['release-notes'], 'name-only');
  assert.match(row(await loadout(box, ['list', '-p', 'billing-api']), 'release-notes'), /name-only\s+project/);
  await fails(box, ['set', 'name-only', 'three-js', '-p', 'billing-api'], /plugin; it can be set to on, off, inherit/);
});

test('reset removes only the switches a project made for itself', async () => {
  const box = sandbox('cli-reset');
  await loadout(box, ['off', 'seo-kit', 'design-taste'], box.project('billing-api'));
  assert.strictEqual(Object.keys(localSettings(box, 'billing-api').enabledPlugins).length, 2);
  const text = await loadout(box, ['reset', '-p', 'billing-api']);
  assert.match(text, /Set seo-kit: back to the default in billing-api/);
  assert.strictEqual(localSettings(box, 'billing-api').enabledPlugins, undefined);
  assert.match(await loadout(box, ['reset', '-p', 'billing-api']), /Nothing to reset/);
});

test('a folder no tool has opened yet can be named by its path', async () => {
  const box = sandbox('cli-path');
  const fresh = `${box.home}/projects/fresh-start`;
  fs.mkdirSync(fresh, { recursive: true });
  await fails(box, ['only', 'three-js'], /not a project Claude Code knows/, fresh);
  await loadout(box, ['only', 'three-js', '--project', fresh]);
  assert.strictEqual(JSON.parse(fs.readFileSync(`${fresh}/.claude/settings.local.json`, 'utf8')).enabledPlugins['three-js@synced'], true);
  await fails(box, ['list', '-p', 'no-such-project'], /No project called no-such-project\. Known projects: .*video-studio/);
});

test('mistakes get a plain answer and change nothing', async () => {
  const box = sandbox('cli-errors');
  await fails(box, ['only', 'nothing-like-it', '-p', 'video-studio'], /Nothing is called nothing-like-it/);
  await fails(box, ['on', 'name-only'], /use `loadout set name-only <name>`/);
  await fails(box, ['only', 'e', '-p', 'video-studio'], /could mean more than one/);
  await fails(box, ['only', 'render-presets', '-p', 'video-studio'], /already loads only there/);
  await fails(box, ['off', 'render-presets', '--global'], /Nothing is called render-presets/);
  await fails(box, ['only', 'three-js', '--global'], /cannot be used with --global/);
  await fails(box, ['list', '--bogus'], /Unknown option --bogus/);
  await fails(box, ['list', '-p'], /needs a project name or folder/);
  await fails(box, ['list', '-g', '-p', 'video-studio'], /either --global or --project/);
  await fails(box, ['only'], /Name at least one/, box.project('video-studio'));
  assert.deepStrictEqual(userSettings(box), {});
  assert.deepStrictEqual(localSettings(box, 'video-studio'), {});
});

test('a switch made in the terminal can be undone with the controller, like one made in the page', async () => {
  const box = sandbox('cli-undo');
  await loadout(box, ['only', 'three-js', '-p', 'video-studio']);
  const { undone } = await box.controller.undo();
  assert.match(undone, /three-js only in video-studio/);
  assert.deepStrictEqual(userSettings(box), {});
});

test('tools, projects and mcp print what the page shows', async () => {
  const box = sandbox('cli-views');
  const tools = await loadout(box, ['tools']);
  assert.match(row(tools, 'Claude Code'), /yes\s+2\s+4\s+2\s+3/);
  assert.match(row(tools, 'Windsurf'), /no/);
  assert.match(tools, /Switched off: Codex: slack/);

  const projects = await loadout(box, ['projects'], box.project('video-studio'));
  assert.match(row(projects, 'mobile-app'), /Codex, Antigravity/);
  assert.match(row(projects, 'video-studio *'), /Claude Code, Codex/);

  const servers = await loadout(box, ['mcp', '-p', 'video-studio']);
  assert.match(row(servers, 'library-docs'), /on\s+on\s+on\s+set up differently/);
  assert.match(row(servers, 'browser'), /off\s+-\s+only in Codex/);
});
