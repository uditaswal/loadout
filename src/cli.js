/* The terminal commands. They use the same controller as the page, so a switch made here is the
   same edit the page would make. Node only. */
const fs = require('fs');
const path = require('path');
const Core = require('./core.js');

const COMMANDS = ['list', 'tools', 'projects', 'mcp', 'only', 'on', 'off', 'set', 'reset'];
const SKILL_MODES = ['on', 'off', 'name-only', 'user-invocable-only', 'inherit'];
const PLUGIN_MODES = ['on', 'off', 'inherit'];
const SOURCES = {
  personal: 'skills folder', upload: 'your uploads', directory: 'plugin directory',
  marketplace: 'marketplace', account: 'claude.ai', project: 'project folder',
};

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const same = (a, b) => Core.samePath(a, b);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

function parse(argv) {
  const flags = { project: null, global: false, json: false, dryRun: false, demo: false, help: false };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project' || a === '-p') {
      flags.project = argv[++i];
      if (!flags.project || flags.project.startsWith('-')) throw new Error(`${a} needs a project name or folder.`);
    } else if (a.startsWith('--project=')) flags.project = a.slice('--project='.length);
    else if (a === '--global' || a === '-g') flags.global = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--dry-run' || a === '-n') flags.dryRun = true;
    else if (a === '--demo') flags.demo = true;
    else if (a === '--help' || a === '-h') flags.help = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run loadout --help.`);
    else words.push(a);
  }
  if (flags.global && flags.project) throw new Error('Use either --global or --project, not both.');
  return { flags, words };
}

function table(rows, right = []) {
  const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c] ?? '').length)));
  return rows.map((row) => row.map((cell, c) => {
    const text = String(cell ?? '');
    return right.includes(c) ? text.padStart(widths[c]) : text.padEnd(widths[c]);
  }).join('  ').trimEnd()).join('\n');
}

/* ---- Claude Code skills and plugins, as one project (or the defaults) sees them ---- */
const effective = (state, item, project) => Core.effective(state, item, project);
function cost(item, mode) {
  if (mode === 'on') return item.tokens;
  if (mode === 'name-only') return (item.skills || []).reduce((n, s) => n + Math.ceil(s.name.length / 4), 0);
  return 0;
}
function load(state, project) {
  let tokens = 0;
  let on = 0;
  let total = 0;
  for (const item of state.items) {
    const mode = effective(state, item, project);
    if (mode === 'absent') continue;
    total++;
    const c = cost(item, mode);
    if (c || mode === 'name-only') on++;
    tokens += c;
  }
  return { tokens, on, total };
}
function setAt(state, item, project) {
  if (project && Core.modeIn(project.local, item)) return 'project';
  if (project && Core.modeIn(project.shared, item)) return 'project (shared)';
  if (Core.modeIn(state.user, item)) return 'global';
  return 'default';
}

/* ---- finding the project and the items the person means ---- */
function findProject(projects, arg, cwd) {
  const abs = norm(path.resolve(cwd, arg));
  const byPath = Core.findPath(projects, abs, (p) => p.path);
  if (byPath) return { project: byPath };
  /* Something that looks like a folder is only ever a folder, never a name or the start of one. */
  if (/[\\/]/.test(arg) || arg.startsWith('.') || path.isAbsolute(arg) || /^[A-Za-z]:/.test(arg)) {
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return { register: abs };
    throw new Error(`There is no folder at ${abs}.`);
  }
  const wanted = arg.toLowerCase();
  const exact = projects.filter((p) => p.name === arg);
  const named = exact.length ? exact : projects.filter((p) => p.name.toLowerCase() === wanted);
  if (named.length === 1) return { project: named[0] };
  if (named.length > 1) throw new Error(`More than one project is called ${arg}:\n${named.map((p) => '  ' + p.path).join('\n')}\nUse the full folder path.`);
  const starts = projects.filter((p) => p.name.toLowerCase().startsWith(wanted));
  if (starts.length === 1) return { project: starts[0] };
  if (starts.length > 1) throw new Error(`${arg} matches ${starts.map((p) => p.name).join(', ')}. Be more specific.`);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return { register: abs };
  throw new Error(`No project called ${arg}. Known projects: ${projects.map((p) => p.name).join(', ') || 'none'}.\nPass a folder path to use a folder Claude Code has not opened yet.`);
}

function fromCwd(projects, cwd) {
  let dir = norm(path.resolve(cwd));
  for (;;) {
    const hit = Core.findPath(projects, dir, (p) => p.path);
    if (hit) return hit;
    const up = norm(path.dirname(dir));
    if (up === dir || !up) return null;
    dir = up;
  }
}

/* wanted: 'optional' (use the folder you are in, if it is a project) | 'required' | 'none' */
async function scope(controller, flags, cwd, wanted) {
  let state = await controller.state();
  if (flags.global || wanted === 'none') return { state, project: null };
  if (flags.project) {
    const found = findProject(state.projects, flags.project, cwd);
    if (found.project) return { state, project: found.project };
    state = await controller.state({ extra: [found.register] });
    const registered = Core.findPath(state.projects, found.register, (p) => p.path);
    if (!registered) throw new Error(`${found.register} could not be used as a project.`);
    return { state, project: registered };
  }
  const project = fromCwd(state.projects, cwd);
  if (!project && wanted === 'required') {
    throw new Error('This folder is not a project Claude Code knows. Run the command inside a project, or pass --project <name or folder>.');
  }
  return { state, project };
}

function findItems(state, queries, project) {
  if (!queries.length) throw new Error('Name at least one skill or plugin. Run `loadout list` to see them.');
  const visible = state.items.filter((i) => !i.project || (project && same(i.project, project.path)));
  return queries.map((query) => {
    const q = query.toLowerCase();
    const exact = visible.filter((i) => i.name.toLowerCase() === q);
    const near = exact.length ? exact : visible.filter((i) => i.name.toLowerCase().includes(q));
    if (near.length === 1) return near[0];
    const label = (i) => `  ${i.name} (${i.kind}, ${SOURCES[i.source] || i.source})`;
    if (!near.length) {
      const hint = SKILL_MODES.includes(q) ? ` To pick a mode, use \`loadout set ${q} <name>\`.` : '';
      throw new Error(`Nothing is called ${query}. Run \`loadout list\` to see what is installed.${hint}`);
    }
    throw new Error(`${query} could mean more than one:\n${near.map(label).join('\n')}\nUse the full name.`);
  });
}

function checkMode(item, mode) {
  const allowed = item.kind === 'plugin' ? PLUGIN_MODES : SKILL_MODES;
  if (!allowed.includes(mode)) {
    throw new Error(`${item.name} is a ${item.kind}; it can be set to ${allowed.join(', ')}. Not ${mode}.`);
  }
}

/* Off everywhere, on in this one project, and no other project keeps an "on" of its own. */
function onlyHere(state, item, project) {
  if (item.project) throw new Error(`${item.name} is a skill inside ${project.name}'s own folder, so it already loads only there.`);
  if (item.required) throw new Error(`${item.name} is required by your organisation.`);
  const changes = [{ item, project: null, mode: 'off' }, { item, project: project.path, mode: 'on' }];
  for (const other of state.projects) {
    const mode = Core.modeIn(other.local, item);
    if (other.path !== project.path && mode && mode !== 'off') changes.push({ item, project: other.path, mode: 'inherit' });
  }
  return changes;
}

function describe(change, projects) {
  const where = change.project ? 'in ' + projects.find((p) => p.path === change.project).name : 'everywhere (default)';
  return `${change.item.name}: ${change.mode === 'inherit' ? 'back to the default' : change.mode} ${where}`;
}

/* ---- the commands ---- */
async function list({ controller, flags, cwd, out }) {
  const { state, project } = await scope(controller, flags, cwd, 'optional');
  const rows = state.items
    .map((item) => ({ item, mode: effective(state, item, project) }))
    .filter((r) => r.mode !== 'absent')
    .map((r) => ({ ...r, tokens: cost(r.item, r.mode) }))
    .sort((a, b) => b.tokens - a.tokens || b.item.tokens - a.item.tokens || a.item.name.localeCompare(b.item.name));
  const sum = load(state, project);
  if (flags.json) {
    return out(JSON.stringify({
      tool: 'claude', project: project ? { name: project.name, path: project.path } : null, tokens: sum.tokens,
      items: rows.map(({ item, mode, tokens }) => ({
        name: item.name, kind: item.kind, source: item.source, tokens, fullTokens: item.tokens,
        state: mode, setAt: setAt(state, item, project),
      })),
    }, null, 2));
  }
  out(`Claude Code skills and plugins ${project ? 'in ' + project.name : 'by default'}\n`);
  if (!rows.length) return out('Nothing is installed.');
  out(table([
    ['NAME', 'KIND', 'TOKENS', 'STATE', 'SET AT', 'FROM'],
    ...rows.map(({ item, mode, tokens }) => [
      item.name, item.kind, tokens || (item.tokens ? `(${item.tokens})` : 0),
      mode, setAt(state, item, project), SOURCES[item.source] || item.source,
    ]),
  ], [2]));
  out(`\n~${sum.tokens} tokens of descriptions load ${project ? 'in ' + project.name : 'by default'} (${sum.on} of ${sum.total} on).`);
  if (!project) out('Run inside a project, or pass --project, to see one project.');
  else out(`Keep one to this project with \`loadout only <name>\`.`);
  state.problems.forEach((p) => out('Note: ' + p));
}

async function tools({ controller, flags, out }) {
  const view = await controller.overview();
  if (flags.json) return out(JSON.stringify(view, null, 2));
  out('AI tools on this computer\n');
  const dash = (v) => (v === null || v === undefined ? '-' : v);
  out(table([
    ['TOOL', 'FOUND', 'SKILLS', 'PLUGINS', 'MCP SERVERS', 'PROJECTS'],
    ...view.agents.map((a) => [a.name, a.detected ? 'yes' : 'no', a.detected ? a.skills.length : '-',
      a.detected ? dash(a.plugins && a.plugins.length) : '-', a.detected ? dash(a.mcp && a.mcp.length) : '-', a.detected ? a.projects.length : '-']),
  ], [2, 3, 4, 5]));
  const off = view.agents.flatMap((a) => (a.plugins || []).filter((p) => p.on === false).map((p) => `${a.name}: ${p.name}`));
  if (off.length) out(`\nSwitched off: ${off.join(', ')}`);
}

async function projects({ controller, flags, cwd, out }) {
  const state = await controller.state();
  const here = fromCwd(state.projects, cwd);
  const names = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', windsurf: 'Windsurf', copilot: 'Copilot' };
  if (flags.json) return out(JSON.stringify(state.projects.map((p) => ({ name: p.name, path: p.path, tools: p.agents.map((a) => a.id) })), null, 2));
  if (!state.projects.length) return out('No projects found. Open a folder in Claude Code, Codex or Antigravity first.');
  out(table([
    ['PROJECT', 'TOOLS', 'FOLDER'],
    ...state.projects.map((p) => [p.name + (here && here.path === p.path ? ' *' : ''), p.agents.map((a) => names[a.id] || a.id).join(', ') || '-', p.path]),
  ]));
  if (here) out('\n* the folder you are in');
}

async function mcp({ controller, flags, cwd, out }) {
  const { project } = await scope(controller, flags, cwd, 'optional');
  const view = await controller.mcp({ project: project ? project.path : null });
  const names = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
  const status = (cells) => (!cells || !cells.length ? '-' : cells.every((c) => c.off) ? 'off' : 'on');
  const note = (row) => {
    const have = view.present.filter((t) => (row.cells[t] || []).length);
    if (row.differs) return 'set up differently between tools';
    if (view.present.length > 1 && have.length === 1) return 'only in ' + names[have[0]];
    return '';
  };
  if (flags.json) {
    return out(JSON.stringify({
      project: project ? { name: project.name, path: project.path } : null,
      servers: view.rows.map((r) => ({ name: r.name, differs: r.differs, tools: Object.fromEntries(view.present.map((t) => [t, status(r.cells[t])])) })),
    }, null, 2));
  }
  out(`MCP servers ${project ? 'in ' + project.name : 'by default'}\n`);
  if (!view.rows.length) return out('No MCP servers found.');
  out(table([
    ['SERVER', ...view.present.map((t) => (names[t] || t).toUpperCase()), 'NOTE'],
    ...view.rows.map((r) => [r.name, ...view.present.map((t) => status(r.cells[t])), note(r)]),
  ]));
  view.problems.forEach((p) => out('Note: ' + p));
}

async function change(kind, { controller, flags, cwd, words, out }) {
  const dry = flags.dryRun;
  let mode = kind;
  let names = words;
  if (kind === 'set') {
    mode = words[0];
    names = words.slice(1);
    if (!mode) throw new Error(`Usage: loadout set <${SKILL_MODES.join('|')}> <name...>`);
  }
  const perProject = kind === 'only' || kind === 'reset';
  if (perProject && flags.global) throw new Error(`\`loadout ${kind}\` works on one project, so it cannot be used with --global.`);
  const { state, project } = await scope(controller, flags, cwd, perProject || flags.project ? 'required' : 'optional');

  let changes;
  if (kind === 'reset') {
    changes = state.items.filter((i) => Core.modeIn(project.local, i)).map((item) => ({ item, project: project.path, mode: 'inherit' }));
    if (!changes.length) return out(`${project.name} has no switches of its own. Nothing to reset.`);
  } else {
    const items = findItems(state, names, project);
    if (kind === 'only') changes = items.flatMap((item) => onlyHere(state, item, project));
    else {
      changes = items.map((item) => {
        checkMode(item, mode);
        if (item.required) throw new Error(`${item.name} is required by your organisation.`);
        if (item.project && !project) throw new Error(`${item.name} is a skill inside a project folder. Pass --project to change it there.`);
        return { item, project: project ? project.path : null, mode };
      });
    }
  }

  const before = load(state, project);
  const lines = changes.map((c) => describe(c, state.projects));
  if (dry) {
    lines.forEach((l) => out('Would set ' + l));
    return out('\nNothing was changed (--dry-run).');
  }
  const label = kind === 'reset' ? `reset ${project.name}` : kind === 'only' ? `${names.join(', ')} only in ${project.name}` : `${names.join(', ')} ${mode}`;
  const next = await controller.apply({ changes: changes.map(({ item, project: p, mode: m }) => ({ id: item.id, project: p, mode: m })), label });
  lines.forEach((l) => out('Set ' + l));
  const effect = (a, b) => (a === b ? `~${a} tokens, unchanged` : `~${a} -> ~${b} tokens (${b > a ? '+' : ''}${b - a})`);
  out('');
  if (project) {
    const nextProject = next.projects.find((p) => p.path === project.path);
    out(`${project.name}: ${effect(before.tokens, load(next, nextProject).tokens)}`);
  }
  if (!project || kind === 'only') out(`${project ? 'Other projects, by default' : 'By default'}: ${effect(load(state, null).tokens, load(next, null).tokens)}`);
  out('This changes Claude Code. Start a new session for it to take effect.');
}

const HANDLERS = { list, tools, projects, mcp, only: (c) => change('only', c), on: (c) => change('on', c), off: (c) => change('off', c), set: (c) => change('set', c), reset: (c) => change('reset', c) };

const HELP = `Loadout: choose which skills, plugins and MCP servers each project carries.

Usage
  loadout                          open the app in your browser
  loadout <command> [options]

See what you have
  list                             skills and plugins in this project, with token cost
  tools                            every AI tool found, with its skills, plugins, servers, projects
  projects                         projects from Claude Code, Codex and Antigravity
  mcp                              MCP servers across the three tools

Change it (Claude Code skills and plugins)
  only <name...>                   off everywhere, on in this project
  off <name...>                    switch off in this project (with --global: by default everywhere)
  on <name...>                     switch on
  set <mode> <name...>             on, off, name-only, user-invocable-only or inherit
  reset                            remove this project's own switches

Options
  -p, --project <name|folder>      the project to look at or change (default: the folder you are in)
  -g, --global                     ignore the folder you are in; use the defaults
  -n, --dry-run                    show what would change and change nothing
      --json                       machine-readable output (list, tools, projects, mcp)
      --demo                       use made-up sample data; your files are not touched
  -h, --help                       show this text

For the app itself: loadout [--port <number>] [--no-open] [--demo]`;

/* Returns true when argv holds a command, so the launcher knows not to start the app. */
const isCommand = (argv) => COMMANDS.includes(argv[0]);

async function run(argv, { controller, cwd = process.cwd(), out = console.log }) {
  const { flags, words } = parse(argv);
  const [command, ...rest] = words;
  if (flags.help || !command) return out(HELP);
  const handler = HANDLERS[command];
  if (!handler) throw new Error(`Unknown command ${command}. Run loadout --help.`);
  return handler({ controller, flags, cwd, words: rest, out });
}

module.exports = { run, parse, isCommand, HELP, COMMANDS };
