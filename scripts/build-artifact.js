// Builds dist/loadout.html: one file holding the app and a read-only snapshot of THIS computer.
// The result lists your own skills, servers and project folders. It is in .gitignore; do not share it.
const fs = require('fs');
const path = require('path');
const Controller = require('../src/controller.js');
const { nodeEnv } = require('../src/nodefs.js');
const { assemble } = require('../src/assemble.js');

const HEAD = '<script type="application/json" id="claude-artifacts-manifest">{"permissions": ["full-access"]}</script>';

async function main() {
  const env = nodeEnv(process.env.LOADOUT_HOME || undefined);
  const controller = Controller.create(env);
  const state = await controller.state();
  const projects = [null, ...state.projects.map((p) => p.path)];
  const snapshot = { taken: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), state, skills: {}, mcp: {} };
  for (const project of projects) {
    snapshot.skills[project || ''] = await controller.skills({ project });
    snapshot.mcp[project || ''] = await controller.mcp({ project });
  }
  snapshot.overview = await controller.overview();
  snapshot.skills['+cloud'] = await controller.skills({ project: null, cloud: true });

  state.undo = null;
  for (const item of state.items) {
    if (item.description.length > 220) item.description = item.description.slice(0, 217) + '...';
    item.skills = item.skills.map((s) => ({ name: s.name, tokens: s.tokens }));
  }
  /* In the JSON text a Windows backslash is written twice. */
  const home = env.home.replace(/\\/g, '/').split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:/|\\\\\\\\)');
  const clean = JSON.parse(JSON.stringify(snapshot).replace(new RegExp(home, 'gi'), '~'));

  const page = assemble({ standalone: true, snapshot: clean }).replace('<!--__HEAD__-->', HEAD);
  const out = path.join(__dirname, '..', 'dist', 'loadout.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, page);
  console.log(`${state.items.length} items, ${state.projects.length} projects, ${Math.round(page.length / 1024)} KB -> ${out}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
