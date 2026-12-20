const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { sandbox, carryOut } = require('./helpers.js');

const item = (state, name) => state.items.find((i) => i.name === name);

test('lists skills and plugins with their context cost', async () => {
  const state = await sandbox('list').controller.state();
  assert.deepStrictEqual(state.projects.map((p) => p.name), ['billing-api', 'mobile-app', 'shop-website', 'video-studio']);
  assert.strictEqual(item(state, 'three-js').skills.length, 3);
  assert.strictEqual(item(state, 'design-taste').source, 'upload');
  assert.strictEqual(item(state, 'spreadsheets').source, 'account');
  assert.strictEqual(item(state, 'render-presets').source, 'project');
  assert.ok(item(state, 'seo-kit').tokens > 30);
});

test('keeps a plugin to one project: off globally, on in that project, and undoable', async () => {
  const box = sandbox('only-here');
  const project = box.project('video-studio');
  const id = item(await box.controller.state(), 'three-js').id;
  await box.controller.apply({ changes: [{ id, project: null, mode: 'off' }, { id, project, mode: 'on' }] });
  assert.strictEqual(box.json('.claude/settings.json').enabledPlugins['three-js@synced'], false);
  assert.strictEqual(box.json('projects/video-studio/.claude/settings.local.json').enabledPlugins['three-js@synced'], true);
  await box.controller.undo();
  assert.strictEqual((await box.controller.state()).user.enabledPlugins['three-js@synced'], undefined);
});

test('refuses unknown items, folders and settings', async () => {
  const box = sandbox('refuse');
  const id = item(await box.controller.state(), 'three-js').id;
  await assert.rejects(box.controller.apply({ changes: [{ id: 'nope', project: null, mode: 'off' }] }), /no longer installed/);
  await assert.rejects(box.controller.apply({ changes: [{ id, project: box.home + '/elsewhere', mode: 'off' }] }), /not on the list/);
  await assert.rejects(box.controller.apply({ changes: [{ id, project: null, mode: 'sideways' }] }), /Unknown setting/);
  assert.ok(!box.exists('.claude/settings.json'));
});

test('invalid settings are never overwritten', async () => {
  const box = sandbox('invalid');
  fs.writeFileSync(box.file('.claude/settings.json'), '{ broken');
  const state = await box.controller.state();
  assert.match(state.problems.join(' '), /not valid JSON/);
  await assert.rejects(box.controller.apply({ changes: [{ id: item(state, 'three-js').id, project: null, mode: 'off' }] }), /not valid JSON/);
  assert.strictEqual(box.text('.claude/settings.json'), '{ broken');
});

test('shares a skill: one master, links for the agents that need them, old copies kept', async () => {
  const box = sandbox('share');
  let skills = await box.controller.skills({});
  const notes = () => skills.rows.find((r) => r.name === 'release-notes');
  assert.strictEqual(notes().cells.codex.how, 'differs');
  await carryOut(box.controller, notes().actions.find((a) => a.label === 'Share with all agents').intent);
  assert.ok(fs.lstatSync(box.file('.claude/skills/release-notes')).isSymbolicLink());
  assert.ok(fs.lstatSync(box.file('.gemini/config/skills/release-notes')).isSymbolicLink());
  assert.ok(!box.exists('.codex/skills/release-notes'));
  assert.ok(box.exists('.skill-switchboard/removed'));
  skills = await box.controller.skills({});
  assert.strictEqual(notes().cells.claude.how, 'linked');
  assert.strictEqual(notes().cells.codex.how, 'shared');
});

test('a plan runs once, and only from its id', async () => {
  const box = sandbox('once');
  const skills = await box.controller.skills({});
  const plan = await box.controller.plan({ intent: skills.rows.find((r) => r.name === 'commit-style').actions[0].intent });
  await box.controller.run({ id: plan.id });
  await assert.rejects(box.controller.run({ id: plan.id }), /expired/);
});
