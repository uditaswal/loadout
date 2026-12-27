const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const { sandbox, carryOut } = require('./helpers.js');

const send = (extra) => ({ kind: 'skill', action: 'send', project: null, from: 'claude', to: 'antigravity', names: null, move: false, ...extra });
const AGY = '.gemini/config/skills';

test('adds every skill of one agent to another, leaving the source as it was', async () => {
  const box = sandbox('send-add');
  const plan = await carryOut(box.controller, send());
  assert.ok(box.exists(`${AGY}/db-migrations/SKILL.md`));
  assert.ok(box.exists('.claude/skills/db-migrations/SKILL.md'));
  /* Antigravity already reads this one from the shared folder. */
  assert.ok(!box.exists(`${AGY}/release-notes`));
  assert.ok(plan.warnings.some((w) => w.startsWith('Already in Antigravity') && w.includes('release-notes')));
});

test('a move leaves alone a skill the target has in a different version', async () => {
  const box = sandbox('send-differs');
  const plan = await carryOut(box.controller, send({ from: 'codex', names: ['release-notes'], move: true }));
  assert.match(box.text('.codex/skills/release-notes/SKILL.md'), /older version/);
  assert.ok(plan.warnings.some((w) => w.includes('different version')));
});

test('adds only the chosen skills', async () => {
  const box = sandbox('send-chosen');
  await carryOut(box.controller, send({ names: ['db-migrations'] }));
  assert.ok(box.exists(`${AGY}/db-migrations/SKILL.md`));
  assert.ok(!box.exists(`${AGY}/release-notes`));
});

test('moving leaves the target with its own files and takes them from the source', async () => {
  const box = sandbox('send-move');
  await carryOut(box.controller, send({ names: ['db-migrations'], move: true }));
  assert.ok(!box.exists('.claude/skills/db-migrations'));
  assert.ok(!fs.lstatSync(box.file(`${AGY}/db-migrations`)).isSymbolicLink());
  assert.match(box.text(`${AGY}/db-migrations/SKILL.md`), /schema changes/);
});

test('moving after adding does not leave the target with a broken link', async () => {
  const box = sandbox('send-add-move');
  await carryOut(box.controller, send({ names: ['db-migrations'] }));
  await carryOut(box.controller, send({ names: ['db-migrations'], move: true }));
  assert.ok(!box.exists('.claude/skills/db-migrations'));
  assert.ok(!fs.lstatSync(box.file(`${AGY}/db-migrations`)).isSymbolicLink());
  assert.match(box.text(`${AGY}/db-migrations/SKILL.md`), /schema changes/);
});

test('moving keeps a third agent that linked to the source working', async () => {
  const box = sandbox('send-third');
  await carryOut(box.controller, send({ to: 'cursor', names: ['db-migrations'] }));
  await carryOut(box.controller, send({ to: 'codex', names: ['db-migrations'] }));
  await carryOut(box.controller, send({ names: ['db-migrations'], move: true }));
  for (const dir of [AGY, '.codex/skills']) assert.match(box.text(`${dir}/db-migrations/SKILL.md`), /schema changes/, dir);
});

test('a plugin skill from claude.ai is copied and stays in Claude', async () => {
  const box = sandbox('send-cloud');
  const plan = await carryOut(box.controller, send({ names: ['shaders'], move: true }), true);
  assert.ok(box.exists(`${AGY}/shaders/SKILL.md`));
  assert.ok(plan.warnings.some((w) => w.includes('keeps these') && w.includes('shaders')));
});

test('refuses the same agent twice', async () => {
  const box = sandbox('send-same');
  await assert.rejects(() => box.controller.plan({ intent: send({ to: 'claude' }) }), /two different/);
});
