const test = require('node:test');
const assert = require('node:assert');
const { sandbox } = require('./helpers.js');

const tagsOf = (projects, name) => projects.find((p) => p.name === name).agents.map((t) => t.id).sort();

test('every project a tool knows is listed, tagged with the tools that know it', async () => {
  const { controller } = sandbox('tags');
  const { projects } = await controller.state();
  assert.deepStrictEqual(tagsOf(projects, 'video-studio'), ['claude', 'codex']);
  assert.deepStrictEqual(tagsOf(projects, 'shop-website'), ['antigravity', 'claude']);
  assert.deepStrictEqual(tagsOf(projects, 'mobile-app'), ['antigravity', 'codex']);
  assert.deepStrictEqual(tagsOf(projects, 'billing-api'), ['claude']);
});

test('a folder that holds a tool\'s own config counts even when the tool has not recorded it', async () => {
  const { controller, project, home } = sandbox('folders');
  require('fs').mkdirSync(`${project('billing-api')}/.cursor`);
  const { projects } = await controller.state();
  const cursor = projects.find((p) => p.name === 'billing-api').agents.find((t) => t.id === 'cursor');
  assert.deepStrictEqual(cursor, { id: 'cursor', known: false, folder: true });
  assert.ok(home);
});

test('the overview lists each tool with its plugins, skills, servers and projects', async () => {
  const { controller } = sandbox('overview');
  const { agents, projects } = await controller.overview();
  const byId = Object.fromEntries(agents.map((a) => [a.id, a]));

  assert.deepStrictEqual(byId.claude.plugins.map((p) => p.name).sort(), ['design-taste', 'seo-kit', 'three-js', 'video-editor']);
  assert.deepStrictEqual(byId.codex.plugins.map((p) => [p.name, p.on]).sort(), [['browser', true], ['documents', true], ['slack', false]]);
  assert.deepStrictEqual(byId.antigravity.plugins.map((p) => [p.name, p.on]), [['swarm', false]]);
  assert.strictEqual(byId.cursor.plugins, null);

  assert.deepStrictEqual(byId.codex.mcp.map((m) => [m.name, m.off]).sort(), [['browser', true], ['library-docs', false]]);
  assert.deepStrictEqual(byId.codex.projects.map((p) => p.name).sort(), ['mobile-app', 'video-studio']);
  assert.ok(byId.claude.detected && byId.codex.detected && byId.antigravity.detected);
  assert.strictEqual(byId.windsurf.detected, false);

  assert.ok(projects.every((p) => !p.where.includes('..') && p.agents.length));
  assert.ok(agents.every((a) => a.projects.every((p) => p.path === undefined)), 'absolute paths stay out of the per-tool lists');
});

test('the home folder and temp folders are not listed as projects', async () => {
  const { controller, home, text } = sandbox('skipped');
  const file = `${home}/.codex/config.toml`;
  require('fs').appendFileSync(file, `\n[projects.'${home.replace(/\//g, '\\')}']\ntrust_level = "trusted"\n`);
  const { projects } = await controller.state();
  assert.ok(!projects.some((p) => p.path === home));
  assert.ok(text('.codex/config.toml').includes('trust_level'));
});
