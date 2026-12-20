const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../src/core.js');
const M = require('../src/mcp.js');
const A = require('../src/agents.js');
const cli = require('../src/cli.js');
const Controller = require('../src/controller.js');
const { nodeEnv } = require('../src/nodefs.js');
const { sandbox } = require('./helpers.js');

/* A file system that does what the real one does, plus a hook to break it on purpose. */
function wrapped(home, hooks = {}) {
  const env = nodeEnv(home);
  const real = env.fs;
  env.fs = {
    ...real,
    readFile: async (p, enc) => {
      const out = await real.readFile(p, enc);
      if (hooks.afterRead) hooks.afterRead(p);
      return out;
    },
    writeFile: async (p, data, enc) => {
      if (hooks.beforeWrite) hooks.beforeWrite(p);
      const out = await real.writeFile(p, data, enc);
      if (hooks.afterWrite) hooks.afterWrite(p);
      return out;
    },
    copyFile: async (a, b) => {
      if (hooks.beforeCopy) hooks.beforeCopy(a);
      return real.copyFile(a, b);
    },
  };
  return env;
}
const onDisk = (box, file) => path.join(box.home, file);
const itemNamed = async (controller, name) => (await controller.state()).items.find((i) => i.name === name);

test('a settings file that changed while Loadout worked is left as the other program wrote it', async () => {
  const box = sandbox('safe-conflict');
  fs.mkdirSync(onDisk(box, '.claude'), { recursive: true });
  const file = onDisk(box, '.claude/settings.json');
  fs.writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(ls)'] } }));
  let touched = false;
  const env = wrapped(box.home, {
    afterRead: (p) => {
      if (touched || p !== '~/.claude/settings.json') return;
      touched = true;
      fs.writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(ls)', 'Bash(git status)'] } }));
    },
  });
  const item = await itemNamed(box.controller, 'three-js');
  await assert.rejects(() => S.apply(env.fs, [{ item, project: null, mode: 'off' }]), /changed by something else/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).permissions.allow, ['Bash(ls)', 'Bash(git status)']);
  assert.ok(!fs.existsSync(file + '.loadout-backup'), 'nothing was backed up or written');
});

test('an MCP file that changed while Loadout worked is not overwritten', async () => {
  const box = sandbox('safe-mcp-conflict');
  const file = onDisk(box, '.claude.json');
  let touched = false;
  const env = wrapped(box.home, {
    afterRead: (p) => {
      if (touched || p !== '~/.claude.json') return;
      touched = true;
      const json = JSON.parse(fs.readFileSync(file, 'utf8'));
      json.theme = 'changed-by-claude';
      fs.writeFileSync(file, JSON.stringify(json));
    },
  });
  const step = { type: 'mcp-toggle', tool: 'claude', name: 'docs-search', on: false, where: 'list', project: null, file: '~/.claude.json' };
  await assert.rejects(() => M.runStep(env.fs, step), /changed by something else/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).theme, 'changed-by-claude');
});

test('if a later file cannot be written, the earlier one is put back', async () => {
  const box = sandbox('safe-rollback');
  const env = wrapped(box.home, {
    beforeWrite: (p) => { if (p.endsWith('settings.local.json')) throw new Error('disk is full'); },
  });
  const item = await itemNamed(box.controller, 'three-js');
  await assert.rejects(
    () => S.apply(env.fs, [{ item, project: null, mode: 'off' }, { item, project: box.project('video-studio'), mode: 'on' }]),
    /disk is full/);
  const user = box.exists('.claude/settings.json') ? box.json('.claude/settings.json') : {};
  assert.deepStrictEqual(user, {}, 'the global switch is not left half done');
});

test('Undo stops when the setting was changed by someone else since', async () => {
  const box = sandbox('safe-undo-conflict');
  const item = await itemNamed(box.controller, 'three-js');
  await box.controller.apply({ changes: [{ id: item.id, project: null, mode: 'off' }], label: 'three-js off' });
  const file = onDisk(box, '.claude/settings.json');
  fs.writeFileSync(file, JSON.stringify({ enabledPlugins: { 'three-js@synced': true } }));
  await assert.rejects(() => box.controller.undo(), /changed outside Loadout/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).enabledPlugins['three-js@synced'], true, 'their change is kept');
  await assert.rejects(() => box.controller.undo(), /nothing to undo/, 'a conflict cannot be retried, so it is dropped');
});

test('an Undo that fails because of the disk can be tried again', async () => {
  const box = sandbox('safe-undo-retry');
  let broken = false;
  const env = wrapped(box.home, { beforeWrite: () => { if (broken) throw new Error('file is locked'); } });
  const controller = Controller.create(env);
  const item = (await controller.state()).items.find((i) => i.name === 'three-js');
  await controller.apply({ changes: [{ id: item.id, project: null, mode: 'off' }], label: 'three-js off' });
  broken = true;
  await assert.rejects(() => controller.undo(), /file is locked/);
  broken = false;
  assert.deepStrictEqual(await controller.undo(), { undone: 'three-js off' });
  assert.strictEqual(box.json('.claude/settings.json').enabledPlugins, undefined);
});

test('secrets in header arguments and in URL paths are hidden', () => {
  assert.deepStrictEqual(M.redactArgs(['--header', 'X-Api: abc123', '-H', 'Foo: bar baz', '--header=X-Thing: s3cret', '--port', '8080']),
    ['--header', 'X-Api: ••••', '-H', 'Foo: ••••', '--header=X-Thing: ••••', '--port', '8080']);
  assert.deepStrictEqual(M.redactArgs(['--header', 'abc123']), ['--header', '••••'], 'a header value with no name is hidden too');
  assert.strictEqual(M.redactUrl('https://example.com/mcp/abc123'), 'https://example.com/mcp/••••');
  assert.strictEqual(M.redactUrl('https://host123.com/v1/mcp'), 'https://host123.com/v1/mcp', 'host names and version pieces are left alone');
  assert.strictEqual(M.redactUrl('https://example.com/mcp/abcdefghijklmnopqrstuvwxyz'), 'https://example.com/mcp/••••');
  assert.strictEqual(M.redactUrl('https://example.com/mcp/sk1234567890abcdefghij'), 'https://example.com/mcp/••••');
  assert.strictEqual(M.redactUrl('https://example.com/docs/a-long-descriptive-slug-here'), 'https://example.com/docs/a-long-descriptive-slug-here');
  assert.ok(M.redactArgs(['--header', 'X-Api: abc123']).join(' ') !== '--header X-Api: abc123', 'the warning for copying into a project fires on the same test');
});

test('Undo of a Codex switch restores what the server was, not the opposite of the request', async () => {
  const box = sandbox('safe-codex-undo');
  const env = nodeEnv(box.home);
  const text = () => fs.readFileSync(onDisk(box, '.codex/config.toml'), 'utf8');
  assert.match(text(), /\[mcp_servers\.browser\][\s\S]*enabled = false/);
  const step = { type: 'mcp-toggle', tool: 'codex', name: 'browser', on: false, file: '~/.codex/config.toml' };
  const inverse = await M.runStep(env.fs, step);
  assert.strictEqual(inverse.on, false, 'it was already off, so undo keeps it off');
  await M.runStep(env.fs, inverse);
  assert.match(text(), /\[mcp_servers\.browser\][\s\S]*enabled = false/);
});

test('a skill copy that fails leaves nothing half done, keeps .git, and can be retried', async () => {
  const box = sandbox('safe-copy');
  const source = onDisk(box, 'elsewhere/my-skill');
  fs.mkdirSync(path.join(source, '.git'), { recursive: true });
  fs.writeFileSync(path.join(source, 'SKILL.md'), '---\nname: my-skill\ndescription: x\n---\n');
  fs.writeFileSync(path.join(source, 'zz-broken.txt'), 'x');
  fs.writeFileSync(path.join(source, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const step = { type: 'copy', from: source.replace(/\\/g, '/'), to: onDisk(box, 'elsewhere/copy-of-skill').replace(/\\/g, '/') };

  let fail = true;
  const env = wrapped(box.home, { beforeCopy: (a) => { if (fail && a.endsWith('zz-broken.txt')) throw new Error('cannot read this file'); } });
  await assert.rejects(() => A.run(env, [step]), /Stopped after 0 of 1 steps\. cannot read this file/);
  assert.ok(!fs.existsSync(step.to), 'no partial folder at the destination');
  assert.ok(!fs.existsSync(onDisk(box, 'elsewhere/.copy-of-skill.loadout-partial')), 'no staging folder left behind');
  const kept = path.join(box.home, '.loadout/removed');
  assert.ok(fs.existsSync(kept) && fs.readdirSync(kept).length === 1, 'the unfinished copy is kept for inspection');

  fail = false;
  await A.run(env, [step]);
  assert.ok(fs.existsSync(path.join(step.to, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(step.to, '.git', 'HEAD')), 'a skill that is a git checkout keeps its history');
});

test('the home folder is never a project, even when a tool recorded it', async () => {
  const box = sandbox('safe-home');
  const file = onDisk(box, '.claude.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.projects = { ...json.projects, [box.home]: {}, [box.home.toUpperCase()]: {} };
  fs.writeFileSync(file, JSON.stringify(json));
  const { projects } = await box.controller.state();
  assert.ok(projects.length > 0);
  assert.ok(!projects.some((p) => S.samePath(p.path, box.home)), 'the home folder is not listed');
  await assert.rejects(() => box.controller.apply({ changes: [{ id: 'three-js@synced', project: box.home, mode: 'on' }] }), /not on the list/);
});

/* A small in-memory file system: every path is a folder, and identity says which spellings are one folder. */
const memory = (identity) => {
  const none = async () => { throw new Error('missing'); };
  return { exists: async () => true, readFile: none, readdir: async () => [], lstat: none, stat: async () => ({ isDirectory: true }), ...(identity ? { identity } : {}) };
};

test('folders that differ only by case are one project where the file system says so, and two where it does not', async () => {
  const made = process.platform;
  try {
    S.setPlatform('linux');
    assert.ok(!S.samePath('/work/App', '/work/app'));
    assert.deepStrictEqual((await S.scan(memory(), ['/work/App', '/work/app', '/work/app/'])).projects.map((p) => p.path).sort(), ['/work/App', '/work/app']);

    S.setPlatform('darwin'); /* usually case-insensitive, but a volume can be case-sensitive: the file system decides */
    const together = memory(async () => '1:100');
    assert.strictEqual((await S.scan(together, ['/work/App', '/work/app'])).projects.length, 1, 'same folder under two spellings');
    const apart = memory(async (p) => (p === '/work/App' ? '1:100' : '1:200'));
    assert.deepStrictEqual((await S.scan(apart, ['/work/App', '/work/app'])).projects.map((p) => p.path).sort(), ['/work/App', '/work/app']);
    assert.strictEqual((await S.scan(memory(), ['/work/App', '/work/app'])).projects.length, 1, 'with no identity to go on, case is ignored here');

    const list = [{ path: '/work/app' }, { path: '/work/App' }];
    assert.strictEqual(S.findPath(list, '/work/App', (p) => p.path), list[1], 'the exact spelling wins');
    assert.strictEqual(S.findPath(list, 'C:\\nowhere', (p) => p.path), undefined);
    S.setPlatform('win32');
    assert.ok(S.samePath('C:\\Work\\App', 'c:/work/app/'));
  } finally {
    S.setPlatform(made);
  }
});

test('a tool that recorded one spelling is credited to that project only', async () => {
  const Inventory = require('../src/inventory.js');
  const none = { exists: async () => false };
  const tags = await Inventory.tag(none, ['/work/App', '/work/app'], { claude: ['/work/App'] });
  assert.deepStrictEqual(tags['/work/App'].map((t) => t.id), ['claude']);
  assert.deepStrictEqual(tags['/work/app'], []);
});

test('only folders count as projects, whether typed in or found in a tool\'s history', async () => {
  const box = sandbox('safe-folders');
  fs.writeFileSync(onDisk(box, 'notes.txt'), 'hello');
  const file = onDisk(box, '.claude.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.projects[`${box.home}/notes.txt`] = {};
  fs.writeFileSync(file, JSON.stringify(json));
  await assert.rejects(() => box.controller.addProject({ path: `${box.home}/notes.txt` }), /No folder at/);
  assert.ok(!(await box.controller.state()).projects.some((p) => p.name === 'notes.txt'));
});

test('rollback never writes over a file somebody else changed in the meantime', async () => {
  const box = sandbox('safe-rollback-external');
  fs.mkdirSync(onDisk(box, '.claude'), { recursive: true });
  const global = onDisk(box, '.claude/settings.json');
  fs.writeFileSync(global, JSON.stringify({ other: 1 }));
  const env = wrapped(box.home, {
    beforeWrite: (p) => {
      if (!p.endsWith('settings.local.json')) return;
      fs.writeFileSync(global, JSON.stringify({ other: 2 }));
      throw new Error('disk is full');
    },
  });
  const item = await itemNamed(box.controller, 'three-js');
  await assert.rejects(
    () => S.apply(env.fs, [{ item, project: null, mode: 'off' }, { item, project: box.project('video-studio'), mode: 'on' }]),
    /disk is full.*keep the new setting.*changed by something else/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(global, 'utf8')), { other: 2 }, 'the newer edit is still there');
});

test('replacing a shared skill that cannot be copied leaves the active one where it was', async () => {
  const box = sandbox('safe-replace');
  const shared = onDisk(box, '.agents/skills/demo');
  const other = onDisk(box, '.claude/skills/demo');
  for (const [dir, text] of [[shared, 'old'], [other, 'new']]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: demo\ndescription: ${text}\n---\n`);
  }
  fs.writeFileSync(path.join(other, 'zz-broken.txt'), 'x');
  const slash = (p) => p.replace(/\\/g, '/');
  const steps = [{ type: 'stash', path: slash(shared), label: 'shared' }, { type: 'copy', from: slash(other), to: slash(shared) }, { type: 'stash', path: slash(other), label: 'claude' }];

  let fail = true;
  const env = wrapped(box.home, { beforeCopy: (a) => { if (fail && a.endsWith('zz-broken.txt')) throw new Error('cannot read this file'); } });
  await assert.rejects(() => A.run(env, steps), /Stopped after 0 of 3 steps\. cannot read this file/);
  assert.match(fs.readFileSync(path.join(shared, 'SKILL.md'), 'utf8'), /description: old/, 'the active shared skill never moved');
  assert.ok(fs.existsSync(other), 'the other copy is where it was');

  fail = false;
  await A.run(env, steps);
  assert.match(fs.readFileSync(path.join(shared, 'SKILL.md'), 'utf8'), /description: new/);
  assert.ok(!fs.existsSync(other));
});

test('a failure after folders were moved puts them back', async () => {
  const box = sandbox('safe-putback');
  const moved = onDisk(box, 'elsewhere/skill-a').replace(/\\/g, '/');
  fs.mkdirSync(moved, { recursive: true });
  fs.writeFileSync(path.join(moved, 'SKILL.md'), 'a');
  const taken = onDisk(box, 'elsewhere/taken').replace(/\\/g, '/');
  fs.mkdirSync(taken, { recursive: true });
  const env = nodeEnv(box.home);
  await assert.rejects(
    () => A.run(env, [{ type: 'stash', path: moved, label: 'x' }, { type: 'link', target: moved, path: taken }]),
    /Stopped after 1 of 2 steps\..*already exists.*Folders that had been moved were put back/);
  assert.ok(fs.existsSync(path.join(moved, 'SKILL.md')), 'the folder is back');
});

test('undo restores the exact entry, including having none, and refuses if it is no longer what was written', async () => {
  const box = sandbox('safe-exact');
  const env = nodeEnv(box.home);
  const item = { kind: 'plugin', key: 'demo@market', name: 'demo', source: 'marketplace' };
  const file = onDisk(box, '.claude/settings.json');

  const { effects } = await S.apply(env.fs, [{ item, project: null, mode: 'off' }]);
  assert.deepStrictEqual([effects[0].before, effects[0].after], [{ present: false }, { present: true, value: false }]);
  const inverse = effects.map((e) => ({ item, project: e.project, raw: e.before, expect: e.after }));

  fs.writeFileSync(file, JSON.stringify({ enabledPlugins: { 'demo@market': true } }));
  await assert.rejects(() => S.apply(env.fs, inverse), (error) => error.conflict && /changed outside Loadout/.test(error.message));
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).enabledPlugins['demo@market'], true, 'left alone');

  fs.writeFileSync(file, JSON.stringify({ enabledPlugins: { 'demo@market': false } }));
  await S.apply(env.fs, inverse);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).enabledPlugins, undefined, 'back to no entry, not an explicit true');
});

test('an outside edit made right after Loadout wrote cannot be taken for Loadout\'s own change', async () => {
  const box = sandbox('safe-after-write');
  const file = onDisk(box, '.claude/settings.json');
  let armed = false;
  const env = wrapped(box.home, {
    afterWrite: (p) => {
      if (!armed || p !== '~/.claude/settings.json') return;
      armed = false;
      fs.writeFileSync(file, JSON.stringify({ skillOverrides: { 'release-notes': 'name-only' } }));
    },
  });
  const controller = Controller.create(env);
  const item = (await controller.state()).items.find((i) => i.name === 'release-notes');
  armed = true;
  await controller.apply({ changes: [{ id: item.id, project: null, mode: 'off' }], label: 'release-notes off' });
  await assert.rejects(() => controller.undo(), /changed outside Loadout/);
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).skillOverrides['release-notes'], 'name-only');
});

test('copying a server into a project warns about anything that could be a credential', async () => {
  const box = sandbox('safe-warn');
  const file = onDisk(box, '.claude.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.mcpServers = { ...json.mcpServers, leaky: { type: 'http', url: 'https://example.com/mcp/abc123' }, fine: { type: 'http', url: 'https://example.com/v1/mcp' } };
  fs.writeFileSync(file, JSON.stringify(json));
  const warnings = async (name) => (await box.controller.plan({ intent: { kind: 'mcp', name, tool: 'codex', project: box.project('billing-api'), action: 'copy', from: 'claude' } })).warnings;
  assert.ok((await warnings('leaky')).some((w) => /secret values/.test(w)));
  assert.ok(!(await warnings('fine')).some((w) => /secret values/.test(w)));
});

test('a folder path is never mistaken for the name of a project that starts the same way', async () => {
  const box = sandbox('safe-cli-path');
  const old = `${box.home}/projects/new-site-old`;
  fs.mkdirSync(`${old}/.claude`, { recursive: true });
  const file = onDisk(box, '.claude.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  json.projects[old] = {};
  fs.writeFileSync(file, JSON.stringify(json));
  fs.mkdirSync(`${box.home}/projects/new-site`, { recursive: true });

  const lines = [];
  const cwd = `${box.home}/projects`;
  await cli.run(['only', 'three-js', '--project', './new-site'], { controller: box.controller, cwd, out: (t) => lines.push(t) });
  assert.ok(fs.existsSync(`${box.home}/projects/new-site/.claude/settings.local.json`), 'the folder named by path was used');
  assert.ok(!fs.existsSync(`${old}/.claude/settings.local.json`), 'the project with a similar name was not touched');
  await assert.rejects(() => cli.run(['list', '-p', './nope'], { controller: box.controller, cwd, out: () => {} }), /There is no folder at/);
});
