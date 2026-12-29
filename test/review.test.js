/* One test for each fault found in review, so none of them can come back unnoticed. Folder links are made as
   junctions, which Windows allows without extra rights and other systems treat as ordinary links. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const vm = require('vm');
const cli = require('../src/cli.js');
const Core = require('../src/core.js');
const Agents = require('../src/agents.js');
const Mcp = require('../src/mcp.js');
const Toml = require('../src/toml.js');
const Controller = require('../src/controller.js');
const { assemble } = require('../src/assemble.js');
const { nodeEnv } = require('../src/nodefs.js');
const { start } = require('../src/server.js');
const { sandbox, carryOut } = require('./helpers.js');

const slashes = (p) => p.replace(/\\/g, '/');
const mkdir = (...parts) => {
  const full = path.join(...parts);
  fs.mkdirSync(full, { recursive: true });
  return slashes(full);
};
const write = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
};
const link = (target, at) => fs.symlinkSync(target, at, 'junction');
const lockedTo = (box, name) => Controller.create(nodeEnv(box.home), { only: box.project(name) });
const local = (name) => `projects/${name}/.claude/settings.local.json`;
const run = async (box, args, cwd = box.home) => {
  const lines = [];
  await cli.run(args, { controller: box.controller, cwd, out: (t) => lines.push(t) });
  return lines.join('\n');
};

/* ---- the page's unsaved switches ---- */
const saved = () => ({
  user: { enabledPlugins: {}, skillOverrides: {} },
  projects: [{ path: '/p', local: { enabledPlugins: {}, skillOverrides: {} }, shared: { enabledPlugins: {}, skillOverrides: {} } }],
});
const item = { id: 'a@synced', key: 'a@synced', kind: 'plugin', source: 'directory' };

test('"Only here" keeps the project switched on even after an unsaved Off there', () => {
  const draft = new Map();
  Core.draftSwitches(saved(), draft, [{ item, project: '/p', mode: 'off' }]);
  Core.draftSwitches(saved(), draft, [{ item, project: null, mode: 'off' }, { item, project: '/p', mode: 'on' }]);
  assert.deepStrictEqual([...draft.values()].map((c) => [c.project, c.mode]), [['/p', 'on'], [null, 'off']]);
});

test('a switch put back where it was leaves nothing to save', () => {
  for (const source of ['directory', 'marketplace']) {
    const draft = new Map();
    const change = (mode) => Core.draftSwitches(saved(), draft, [{ item: { ...item, source }, project: null, mode }]);
    change('off');
    change('on');
    assert.strictEqual(draft.size, 0, source);
  }
});

/* ---- finding the folder ---- */
test('a temporary folder that was asked for by name is listed; one a tool merely recorded is not', async () => {
  const box = sandbox('review-temp');
  const temp = slashes(fs.mkdtempSync(path.join(os.tmpdir(), 'loadout-')));
  const env = nodeEnv(box.home);
  try {
    write(box.file('.claude.json'), { projects: { [temp]: {} } });
    const listed = async (options) => (await Core.scan(env.fs, options.explicit || [], options)).projects.some((p) => Core.samePath(p.path, temp));
    assert.strictEqual(await listed({ only: temp }), true);
    assert.strictEqual(await listed({ explicit: [temp] }), true);
    if (/\/AppData\/Local\/Temp\/|^\/tmp\//i.test(temp)) assert.strictEqual(await listed({}), false);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test('the search upwards never treats the drive root as a project', async () => {
  const box = sandbox('review-root');
  const root = path.parse(box.home).root;
  const looked = [];
  const real = fs.existsSync;
  fs.existsSync = (p) => { looked.push(slashes(String(p))); return real(p); };
  try {
    await cli.currentProject(box.controller, path.join(root, 'loadout-no-such-folder', 'deeper'));
  } finally {
    fs.existsSync = real;
  }
  assert.ok(!looked.includes(slashes(root) + '.git'));
});

test('the home folder reached through a link is still not a project', async () => {
  const box = sandbox('review-homelink');
  const alias = path.join(__dirname, '.tmp', 'review-homelink-alias');
  fs.rmSync(alias, { recursive: true, force: true });
  link(box.home, alias);
  try {
    assert.strictEqual((await cli.currentProject(box.controller, alias)).project, null);
  } finally {
    fs.unlinkSync(alias);
  }
});

test('--demo refuses a real folder, even when it is named', async () => {
  const box = sandbox('review-demo');
  const outside = mkdir(__dirname, '.tmp', 'review-demo-outside');
  await assert.rejects(() => run(box, ['off', 'seo-kit', '--demo', '-p', outside]), /only works on the sample projects/);
  assert.ok(!fs.existsSync(`${outside}/.claude`));
});

test('the sample folder test respects folder boundaries', () => {
  assert.ok(cli.inside('/h/.loadout/demo/projects/a', '/h/.loadout/demo'));
  assert.ok(!cli.inside('/h/.loadout/demo2', '/h/.loadout/demo'));
});

/* ---- the folder lock ---- */
test('a locked page reports no problem from another project', async () => {
  const box = sandbox('review-problems');
  write(box.file(local('billing-api')), '{ broken');
  assert.ok((await box.controller.state()).problems.some((p) => p.includes('billing-api')));
  assert.deepStrictEqual((await lockedTo(box, 'shop-website').state()).problems, []);
});

test('a locked folder that has gone is reported, not swapped for one that differs only by case', async () => {
  const box = sandbox('review-gone');
  /* As on a case-sensitive volume under macOS or Windows: the locked spelling is gone, its twin is still there. */
  const gone = box.project('Shop-Website');
  const env = { ...nodeEnv(box.home), platform: 'win32' };
  const stat = env.fs.stat;
  env.fs.stat = async (p) => {
    if (p === gone) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
    return stat(p);
  };
  try {
    await assert.rejects(() => Controller.create(env, { only: gone }).state(), /no longer there/);
  } finally {
    Core.setPlatform(process.platform);
  }
});

test('Undo checks the folder again, so a link added after a switch cannot redirect it', async () => {
  const box = sandbox('review-undo-link');
  const project = box.project('shop-website');
  const controller = lockedTo(box, 'shop-website');
  await controller.apply({ changes: [{ id: 'seo-kit@synced', project, mode: 'off' }] });
  const elsewhere = mkdir(box.home, 'elsewhere');
  fs.renameSync(`${project}/.claude/settings.local.json`, `${elsewhere}/settings.local.json`);
  fs.rmdirSync(`${project}/.claude`);
  link(elsewhere, `${project}/.claude`);
  const before = fs.readFileSync(`${elsewhere}/settings.local.json`, 'utf8');
  await assert.rejects(() => controller.undo(), /leads outside this folder/);
  assert.strictEqual(fs.readFileSync(`${elsewhere}/settings.local.json`, 'utf8'), before);
});

test('a backup is never written through a link', async () => {
  const box = sandbox('review-backup-link');
  const project = box.project('shop-website');
  write(box.file(local('shop-website')), {});
  const target = path.join(box.home, 'not-there-yet');
  link(target, `${project}/.claude/settings.local.json.loadout-backup`);
  await assert.rejects(() => lockedTo(box, 'shop-website').apply({ changes: [{ id: 'seo-kit@synced', project, mode: 'off' }] }), /is a link/);
  assert.ok(!fs.existsSync(target));
  assert.deepStrictEqual(box.json(local('shop-website')), {});
});

test('a locked page will not copy files that a link inside a skill pulls in from outside', async () => {
  const box = sandbox('review-nested-link');
  const project = box.project('shop-website');
  write(`${project}/.claude/skills/deploy/SKILL.md`, '---\nname: deploy\ndescription: Deploy it.\n---\n');
  write(box.file('private/key.txt'), 'not for the project');
  link(path.join(box.home, 'private'), `${project}/.claude/skills/deploy/extra`);
  const controller = lockedTo(box, 'shop-website');
  await assert.rejects(() => carryOut(controller, { kind: 'skill', action: 'share', name: 'deploy', project }), /leads outside its skill/);
  assert.ok(!fs.existsSync(`${project}/.agents`));
});

/* ---- switches ---- */
test('the same item switched twice in one batch can still be undone', async () => {
  const box = sandbox('review-twice');
  await run(box, ['off', 'seo-kit', 'seo-kit', '-p', 'shop-website']);
  await box.controller.undo();
  assert.strictEqual(box.json(local('shop-website')).enabledPlugins, undefined);
});

test('reset clears a stale switch on an item the organisation requires', async () => {
  const box = sandbox('review-required');
  write(box.file('.claude/plugins/synced/demo/seo-kit.meta.json'), { marketplace_kind: 'directory', installation_preference: 'required' });
  write(box.file(local('shop-website')), { enabledPlugins: { 'seo-kit@synced': false, 'three-js@synced': false } });
  await run(box, ['reset', '-p', 'shop-website']);
  assert.strictEqual(box.json(local('shop-website')).enabledPlugins, undefined);
  await assert.rejects(() => run(box, ['off', 'seo-kit', '-p', 'shop-website']), /required by your organisation/);
});

test('"only" also switches off a project whose shared settings turn the item on', async () => {
  const box = sandbox('review-only-shared');
  write(box.file('projects/billing-api/.claude/settings.json'), { enabledPlugins: { 'three-js@synced': true } });
  await run(box, ['only', 'three-js', '-p', 'video-studio']);
  assert.strictEqual(box.json(local('billing-api')).enabledPlugins['three-js@synced'], false);
  assert.match(await run(box, ['list', '-p', 'billing-api']), /three-js\s+plugin\s+\(117\)\s+off/);
});

test('a skill named like a built-in property has no setting until one is written', () => {
  const settings = { skillOverrides: {}, enabledPlugins: {} };
  for (const key of ['constructor', 'toString']) assert.strictEqual(Core.modeIn(settings, { kind: 'skill', key }), null);
});

/* ---- other tools' files ---- */
test('Codex skills with spaces or quotes in the name go off and back on', () => {
  for (const name of ['my skill', 'say "hi"', 'back\\slash']) {
    const off = Agents.codexEdit('model = "m"\n', name, false);
    assert.strictEqual(Toml.parse(off).data.skills.config[0].name, name);
    assert.ok(!Agents.codexEdit(off, name, true).includes('[[skills.config]]'), name);
  }
  const single = "[[skills.config]]\r\nname = 'my skill'\r\nenabled = false\r\n";
  assert.ok(!Agents.codexEdit(single, 'my skill', true).includes('[[skills.config]]'));
});

test('a multiline TOML string may hold an escaped quote after a backslash', () => {
  const source = 'a = """x\\\\\\""" y"""\nb = 1\n';
  assert.strictEqual(Toml.parse(source).data.b, 1);
});

test('files saved with a byte order mark are still read and switched', async () => {
  const box = sandbox('review-bom');
  write(box.file('.gemini/config/skills.json'), '﻿{ "exclude": ["release-notes"] }');
  await carryOut(box.controller, { kind: 'skill', action: 'toggle', name: 'commit-style', agent: 'antigravity', on: false, project: null });
  assert.deepStrictEqual(box.json('.gemini/config/skills.json').exclude.sort(), ['commit-style', 'release-notes']);
});

test('an agent can only be asked for what it can do', async () => {
  const box = sandbox('review-agents');
  const project = box.project('video-studio');
  const plan = (intent) => box.controller.plan({ intent: { kind: 'skill', name: 'render-presets', project, ...intent } });
  for (const agent of ['codex', 'antigravity', 'shared', undefined]) await assert.rejects(() => plan({ action: 'add', agent }), /no skills folder/);
  for (const agent of ['cursor', 'codex', 'shared']) await assert.rejects(() => plan({ action: 'toggle', agent, on: false }), /cannot switch/);
});

/* ---- secrets and paths on screen ---- */
test('a header passed as one argument is hidden even without a name', () => {
  assert.deepStrictEqual(Mcp.redactArgs(['--header=sk-abc']), ['--header=••••']);
  assert.deepStrictEqual(Mcp.redactArgs(['--header=X-Key: abc']), ['--header=X-Key: ••••']);
});

test('the home folder is shortened however its slashes are written', async () => {
  const box = sandbox('review-home');
  write(box.file('.claude.json'), { mcpServers: { s: { command: 'node', args: [box.home.replace(/\//g, '\\') + '\\s.js'] } } });
  const view = await box.controller.mcp({ project: null });
  assert.strictEqual(view.rows.find((r) => r.name === 's').cells.claude[0].summary, 'node ~\\s.js');
});

test('replacing a Codex server that something else removed adds it, and Undo takes it out', async () => {
  const box = sandbox('review-codex-gone');
  write(box.file('.codex/config.toml'), 'model = "m"\n');
  const env = nodeEnv(box.home);
  const step = { type: 'mcp-add', tool: 'codex', name: 'x', replace: true, file: '~/.codex/config.toml', raw: '[mcp_servers.x]\ncommand = "node"\n' };
  const inverse = await Mcp.runStep(env.fs, step);
  assert.match(box.text('.codex/config.toml'), /mcp_servers\.x/);
  await Mcp.runStep(env.fs, inverse);
  assert.doesNotMatch(box.text('.codex/config.toml'), /mcp_servers/);
});

test('listing servers does not read skills or plugins', async () => {
  const box = sandbox('review-light');
  const env = nodeEnv(box.home);
  const read = [];
  const real = env.fs.readFile;
  env.fs.readFile = (p, encoding) => { read.push(String(p)); return real(p, encoding); };
  const view = await Controller.create(env).mcp({ project: box.project('video-studio') });
  assert.ok(view.rows.some((r) => r.name === 'render-queue'));
  assert.deepStrictEqual(read.filter((p) => /SKILL\.md$|plugin\.json$/.test(p)), []);
});

/* ---- files and folders ---- */
test('a folder is moved even when the backup folder is on another drive', async () => {
  const box = sandbox('review-exdev');
  write(box.file('from/skill/SKILL.md'), 'text');
  const env = nodeEnv(box.home);
  const real = fsp.rename;
  fsp.rename = async () => { throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }); };
  try {
    await env.fs.rename('~/from/skill', '~/from/moved');
  } finally {
    fsp.rename = real;
  }
  assert.strictEqual(box.text('from/moved/SKILL.md'), 'text');
  assert.ok(!box.exists('from/skill'));
});

test('a move to another drive never removes what is already at the destination', async () => {
  const box = sandbox('review-exdev-exists');
  write(box.file('from/skill/SKILL.md'), 'new');
  write(box.file('from/moved/SKILL.md'), 'already here');
  const env = nodeEnv(box.home);
  const real = fsp.rename;
  fsp.rename = async () => { throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' }); };
  try {
    await assert.rejects(() => env.fs.rename('~/from/skill', '~/from/moved'), /already exists/);
  } finally {
    fsp.rename = real;
  }
  assert.strictEqual(box.text('from/moved/SKILL.md'), 'already here');
  assert.strictEqual(box.text('from/skill/SKILL.md'), 'new');
});

test('the snapshot page\'s own logic loads without Node', () => {
  const html = assemble({ standalone: true, snapshot: {} });
  const scripts = [...html.matchAll(/<script(?![^>]*type="application\/json")[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  const page = vm.createContext({});
  page.window = page;
  for (const code of scripts.slice(0, -1)) vm.runInContext(code, page); // all but the page itself, which needs a DOM
  for (const name of ['Toml', 'Core', 'Agents', 'Mcp', 'Inventory', 'Controller', 'Guide']) assert.ok(page[name], name);
});

test('a skill with a link back to itself, or to nothing, does not hang or break the list', async () => {
  const box = sandbox('review-loop');
  const project = box.project('shop-website');
  for (const dir of ['.claude/skills/loop', '.agents/skills/loop']) write(`${project}/${dir}/SKILL.md`, '---\nname: loop\n---\n');
  link(`${project}/.claude/skills/loop`, `${project}/.claude/skills/loop/again`);
  link(path.join(box.home, 'nowhere'), `${project}/.agents/skills/loop/gone`);
  assert.ok((await box.controller.skills({ project })).rows.some((r) => r.name === 'loop'));
  await assert.rejects(() => carryOut(box.controller, { kind: 'skill', action: 'use', from: 'claude', name: 'loop', project }), /loops back/);
});

test('a request arriving as the server closes is dropped quietly', async () => {
  const app = await start({ home: sandbox('review-close').home });
  await new Promise((resolve) => app.server.close(resolve));
  let dropped = false;
  app.server.emit('request', { headers: {} }, { destroy: () => { dropped = true; } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(dropped);
});

test('sample Antigravity projects are found in a folder with capital letters', async () => {
  const { controller } = sandbox('review-Capitals');
  const { projects } = await controller.state();
  assert.deepStrictEqual(projects.find((p) => p.name === 'mobile-app').agents.map((t) => t.id).sort(), ['antigravity', 'codex']);
});
