#!/usr/bin/env node
const { execFile } = require('child_process');
const os = require('os');
const path = require('path');

const HELP = `Skill Switchboard: manage skills, plugins and MCP servers for Claude Code, Codex and Antigravity.

  skill-switchboard [options]

  --port <number>   port to listen on (default: any free port)
  --no-open         do not open the browser
  --demo            run on made-up sample data; your own files are not read or changed
  --help            show this text`;

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) return console.log(HELP);
  if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Skill Switchboard needs Node 20 or newer.');

  const at = argv.indexOf('--port');
  const port = at >= 0 ? Number(argv[at + 1]) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port needs a number from 0 to 65535.');

  let home = process.env.SWITCHBOARD_HOME || os.homedir();
  if (argv.includes('--demo')) home = require('../src/demo.js').build(path.join(os.homedir(), '.skill-switchboard', 'demo'));

  const { url } = await require('../src/server.js').start({ home, port });
  console.log(`Skill Switchboard is running${argv.includes('--demo') ? ' on sample data' : ''}.\n\n  ${url}\n\nKeep this window open. Press Ctrl+C to stop.`);

  if (argv.includes('--no-open')) return;
  const [command, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(command, args, () => { /* the link is printed above if no browser opens */ });
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
