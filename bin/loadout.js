#!/usr/bin/env node
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

const cli = require('../src/cli.js');

async function main(argv) {
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Loadout needs Node 20 or newer.');
  if (cli.isCommand(argv)) return commands(argv);
  if (argv.includes('--help') || argv.includes('-h')) return console.log(cli.HELP);
  if (argv[0] === 'ui') argv = argv.slice(1);

  const at = argv.indexOf('--port');
  const port = at >= 0 ? Number(argv[at + 1]) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port needs a number from 0 to 65535.');

  let home = process.env.LOADOUT_HOME || os.homedir();
  if (argv.includes('--demo')) home = require('../src/demo.js').build(path.join(os.homedir(), '.loadout', 'demo'));

  const { url } = await require('../src/server.js').start({ home, port });
  console.log(`Loadout is running${argv.includes('--demo') ? ' on sample data' : ''}.\n\n  ${url}\n\nKeep this window open. Press Ctrl+C to stop.`);

  if (argv.includes('--no-open')) return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(command, args, () => { /* the link is printed above if no browser opens */ });
}

/* Terminal commands: the same controller as the page, run once and exit. */
async function commands(argv) {
  /* The sample data is kept between commands so a change can be followed by a list. Starting the app resets it. */
  const sample = path.join(os.homedir(), '.loadout', 'demo');
  const made = require('fs').existsSync(path.join(sample, '.loadout-demo'));
  const home = argv.includes('--demo') ? (made ? sample : require('../src/demo.js').build(sample)) : process.env.LOADOUT_HOME || os.homedir();
  const controller = require('../src/controller.js').create(require('../src/nodefs.js').nodeEnv(home));
  await cli.run(argv, { controller });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
