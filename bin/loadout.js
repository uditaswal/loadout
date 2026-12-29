#!/usr/bin/env node
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cli = require('../src/cli.js');

/* The sample data is kept between commands so a change can be followed by a list. Serving the page resets it. */
function homeFor(demo, { fresh = false } = {}) {
  if (!demo) return process.env.LOADOUT_HOME || os.homedir();
  const sample = path.join(os.homedir(), '.loadout', 'demo');
  if (!fresh && fs.existsSync(path.join(sample, '.loadout-demo'))) return sample;
  return require('../src/demo.js').build(sample);
}

async function main(argv) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Loadout needs Node 20 or newer.');
  const home = homeFor(cli.parse(argv).flags.demo);
  const controller = require('../src/controller.js').create(require('../src/nodefs.js').nodeEnv(home));
  const action = await cli.route(argv, { controller });
  if (action.run) return cli.run(action.run, { controller, found: action.found });
  return serve(action.serve);
}

async function serve({ port, open, demo, project }) {
  /* Resetting would delete the sample folder from under you if you are standing in it. */
  const standingInSample = cli.inside(process.cwd(), path.join(os.homedir(), '.loadout', 'demo'));
  const home = homeFor(demo, { fresh: !standingInSample });
  let app;
  try {
    app = await require('../src/server.js').start({ home, port, project: project && project.path });
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use. Pick another with --port, or leave it out.`);
    throw error;
  }
  const scoped = project ? `\nThis page controls only ${project.name} (${project.path}).\nFor everything, run: loadout ui --all\n` : '';
  console.log(`Loadout is running${demo ? ' on sample data' : ''}.\n\n  ${app.url}\n${scoped}\nKeep this window open. Press Ctrl+C to stop.`);

  if (!open) return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', app.url]]
    : process.platform === 'darwin' ? ['open', [app.url]] : ['xdg-open', [app.url]];
  execFile(command, args, () => { /* the link is printed above if no browser opens */ });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
