/* The terminal commands. They use the same controller as the page, so a switch made here is the
   same edit the page would make. Node only. */
const fs = require('fs');
const path = require('path');
const Core = require('./core.js');
const Inventory = require('./inventory.js');
const Guide = require('./guide.js');

const COMMANDS = ['here', 'list', 'tools', 'projects', 'mcp', 'only', 'on', 'off', 'set', 'reset', 'help'];
/* A folder holding one of these is a project even before any tool has opened it. */
const MARKS = ['.git', ...Object.values(Inventory.MARKERS).flat()];
const TOOL_NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', windsurf: 'Windsurf', copilot: 'Copilot' };
const SKILL_MODES = ['on', 'off', 'name-only', 'user-invocable-only', 'inherit'];
const PLUGIN_MODES = ['on', 'off', 'inherit'];
const SOURCES = {
  personal: 'skills folder', upload: 'your uploads', directory: 'plugin directory',
  marketplace: 'marketplace', account: 'claude.ai', project: 'project folder',
};

const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
const same = (a, b) => Core.samePath(a, b);

function portNumber(text) {
  const port = /^\d+$/.test(text || '') ? Number(text) : -1;
  if (port < 0 || port > 65535) throw new Error('--port needs a number from 0 to 65535.');
  return port;
}

function parse(argv) {
  const flags = { project: null, global: false, json: false, dryRun: false, demo: false, help: false, port: null, noOpen: false, all: false };
  const words = [];
  const projectArg = (name, value) => {
    if (!value || value.startsWith('-')) throw new Error(`${name} needs a project name or folder.`);
    flags.project = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--project' || a === '-p') projectArg(a, argv[++i]);
    else if (a.startsWith('--project=')) projectArg('--project', a.slice('--project='.length));
    else if (a === '--port') flags.port = portNumber(argv[++i]);
    else if (a.startsWith('--port=')) flags.port = portNumber(a.slice('--port='.length));
    else if (a === '--global' || a === '-g') flags.global = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--dry-run' || a === '-n') flags.dryRun = true;
    else if (a === '--demo') flags.demo = true;
    else if (a === '--no-open') flags.noOpen = true;
    else if (a === '--all') flags.all = true;
    else if (a === '--help' || a === '-h') flags.help = true;
    else if (a.startsWith('-')) throw new Error(`Unknown option ${a}. Run loadout --help.`);
    else words.push(a);
  }
  if (flags.global && flags.project) throw new Error('Use either --global or --project, not both.');
  if (flags.all && flags.project) throw new Error('Use either --all or --project, not both.');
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

const inside = (dir, parent) => Core.fold(dir) === Core.fold(parent) || Core.fold(dir).startsWith(Core.fold(parent) + '/');
/* Where a folder really is, so a home reached through a link is still recognised as home. */
const realOf = (dir) => { try { return norm(fs.realpathSync.native(dir)); } catch { return norm(dir); } };

/* The project you are standing in: the nearest folder upwards that a tool knows or that is set up as a project.
   The home folder ends the search, and sample data never looks outside its own home. */
async function currentProject(controller, cwd, { demo = false, state = null } = {}) {
  state = state || await controller.state();
  const home = controller.home && realOf(controller.home);
  /* The drive or file system root ends the loop; it is never a project. */
  for (let at = path.resolve(cwd); path.dirname(at) !== at; at = path.dirname(at)) {
    const dir = norm(at);
    if ((home && same(realOf(dir), home)) || (demo && !inside(realOf(dir), home))) break;
    const known = Core.findPath(state.projects, dir, (p) => p.path);
    if (known) return { state, project: known };
    if (MARKS.some((mark) => fs.existsSync(dir + '/' + mark))) {
      const next = await controller.state({ extra: [dir] });
      const added = Core.findPath(next.projects, dir, (p) => p.path);
      if (added) return { state: next, project: added };
    }
  }
  return { state, project: null };
}

/* wanted: 'optional' (use the folder you are in, if it is a project) | 'required' | 'none' */
async function scope(controller, flags, cwd, wanted) {
  let state = await controller.state();
  if (flags.global || wanted === 'none') return { state, project: null };
  if (flags.project) {
    const found = findProject(state.projects, flags.project, cwd);
    const folder = found.project ? found.project.path : found.register;
    if (flags.demo && !inside(realOf(folder), realOf(controller.home))) {
      throw new Error(`--demo only works on the sample projects. Leave out --demo to use ${folder}.`);
    }
    if (found.project) return { state, project: found.project };
    state = await controller.state({ extra: [found.register] });
    const registered = Core.findPath(state.projects, found.register, (p) => p.path);
    if (!registered) throw new Error(`${found.register} could not be used as a project.`);
    return { state, project: registered };
  }
  const found = await currentProject(controller, cwd, { demo: flags.demo, state });
  if (!found.project && wanted === 'required') {
    throw new Error('This folder is not a project Claude Code knows. Run the command inside a project, or pass --project <name or folder>.');
  }
  return found;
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
  const loaded = (mode) => mode === 'on' || mode === 'name-only';
  for (const other of state.projects) {
    if (other.path === project.path) continue;
    const local = Core.modeIn(other.local, item);
    /* Shared project settings that switch it on outrank "off by default", so that project needs its own "off". */
    if (loaded(Core.modeIn(other.shared, item))) {
      if (!local || loaded(local)) changes.push({ item, project: other.path, mode: 'off' });
    } else if (loaded(local)) changes.push({ item, project: other.path, mode: 'inherit' });
  }
  return changes;
}

function describe(change, projects) {
  const where = change.project ? 'in ' + projects.find((p) => p.path === change.project).name : 'everywhere (default)';
  return `${change.item.name}: ${change.mode === 'inherit' ? 'back to the default' : change.mode} ${where}`;
}

/* ---- the commands ---- */
const itemRows = (state, project) => state.items
  .map((item) => ({ item, mode: effective(state, item, project) }))
  .filter((r) => r.mode !== 'absent')
  .map((r) => ({ ...r, tokens: cost(r.item, r.mode) }))
  .sort((a, b) => b.tokens - a.tokens || b.item.tokens - a.item.tokens || a.item.name.localeCompare(b.item.name));

const itemJson = (state, project, rows) => rows.map(({ item, mode, tokens }) => ({
  name: item.name, kind: item.kind, source: item.source, tokens, fullTokens: item.tokens,
  state: mode, setAt: setAt(state, item, project),
}));

const itemTable = (state, project, rows) => table([
  ['NAME', 'KIND', 'TOKENS', 'STATE', 'SET AT', 'FROM'],
  ...rows.map(({ item, mode, tokens }) => [
    item.name, item.kind, tokens || (item.tokens ? `(${item.tokens})` : 0),
    mode, setAt(state, item, project), SOURCES[item.source] || item.source,
  ]),
], [2]);

const serverStatus = (cells) => (!cells || !cells.length ? '-' : cells.every((c) => c.off) ? 'off' : 'on');
const serverJson = (view) => view.rows.map((r) => ({ name: r.name, differs: r.differs, tools: Object.fromEntries(view.present.map((t) => [t, serverStatus(r.cells[t])])) }));
function serverTable(view) {
  const note = (row) => {
    const have = view.present.filter((t) => (row.cells[t] || []).length);
    if (row.differs) return 'set up differently between tools';
    if (view.present.length > 1 && have.length === 1) return 'only in ' + TOOL_NAMES[have[0]];
    return '';
  };
  return table([
    ['SERVER', ...view.present.map((t) => (TOOL_NAMES[t] || t).toUpperCase()), 'NOTE'],
    ...view.rows.map((r) => [r.name, ...view.present.map((t) => serverStatus(r.cells[t])), note(r)]),
  ]);
}

async function list({ controller, flags, cwd, out }) {
  const { state, project } = await scope(controller, flags, cwd, 'optional');
  const rows = itemRows(state, project);
  const sum = load(state, project);
  if (flags.json) {
    return out(JSON.stringify({
      tool: 'claude', project: project ? { name: project.name, path: project.path } : null, tokens: sum.tokens,
      items: itemJson(state, project, rows),
    }, null, 2));
  }
  out(`Claude Code skills and plugins ${project ? 'in ' + project.name : 'by default'}\n`);
  if (!rows.length) return out('Nothing is installed.');
  out(itemTable(state, project, rows));
  out(`\n~${sum.tokens} tokens of descriptions load ${project ? 'in ' + project.name : 'by default'} (${sum.on} of ${sum.total} on).`);
  if (!project) out('Run inside a project, or pass --project, to see one project.');
  else out(`Keep one to this project with \`loadout only <name>\`.`);
  state.problems.forEach((p) => out('Note: ' + p));
}

/* Everything about one project folder, and what to do next. */
async function here({ controller, flags, cwd, out, found }) {
  if (flags.global) throw new Error('`loadout here` describes one project, so it cannot be used with --global.');
  /* The launcher has usually just worked out the folder; scanning again would only repeat it. */
  const { state, project } = found || await scope(controller, flags, cwd, 'required');
  const rows = itemRows(state, project);
  const sum = load(state, project);
  const view = await controller.mcp({ project: project.path });
  const own = state.items.filter((i) => Core.modeIn(project.local, i)).map((i) => i.name);
  const agents = project.agents || [];
  if (flags.json) {
    return out(JSON.stringify({
      project: { name: project.name, path: project.path, tools: agents.map((a) => a.id) },
      tokens: sum.tokens, items: itemJson(state, project, rows), ownSwitches: own, servers: serverJson(view),
    }, null, 2));
  }
  out(`${project.name}\n${project.path}\nTools: ${agents.map((a) => TOOL_NAMES[a.id] || a.id).join(', ') || 'none has opened this folder yet'}\n`);
  out(`Skills and plugins (Claude Code): ~${sum.tokens} tokens load here, ${sum.on} of ${sum.total} on\n`);
  out(rows.length ? itemTable(state, project, rows) : 'Nothing is installed.');
  out('\nMCP servers\n');
  out(view.rows.length ? serverTable(view) : 'No MCP servers found.');
  out(`\nThis folder's own switches: ${own.join(', ') || 'none'}`);
  out(`
Change this folder from here
  loadout only <name>      keep a skill or plugin to this folder
  loadout off <name>       switch it off here
  loadout on <name>        switch it on here
  loadout reset            drop this folder's own switches
Or use the page, limited to this folder
  loadout ui [--port 4321]`);
  [...state.problems, ...view.problems].forEach((p) => out('Note: ' + p));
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
  const { state, project: current } = await currentProject(controller, cwd, { demo: flags.demo });
  if (flags.json) return out(JSON.stringify(state.projects.map((p) => ({ name: p.name, path: p.path, tools: p.agents.map((a) => a.id) })), null, 2));
  if (!state.projects.length) return out('No projects found. Open a folder in Claude Code, Codex or Antigravity first.');
  out(table([
    ['PROJECT', 'TOOLS', 'FOLDER'],
    ...state.projects.map((p) => [p.name + (current && current.path === p.path ? ' *' : ''), p.agents.map((a) => TOOL_NAMES[a.id] || a.id).join(', ') || '-', p.path]),
  ]));
  if (current) out('\n* the folder you are in');
}

async function mcp({ controller, flags, cwd, out }) {
  const { project } = await scope(controller, flags, cwd, 'optional');
  const view = await controller.mcp({ project: project ? project.path : null });
  if (flags.json) {
    return out(JSON.stringify({
      project: project ? { name: project.name, path: project.path } : null,
      servers: serverJson(view),
    }, null, 2));
  }
  out(`MCP servers ${project ? 'in ' + project.name : 'by default'}\n`);
  if (!view.rows.length) return out('No MCP servers found.');
  out(serverTable(view));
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

const HANDLERS = { here, list, tools, projects, mcp, only: (c) => change('only', c), on: (c) => change('on', c), off: (c) => change('off', c), set: (c) => change('set', c), reset: (c) => change('reset', c) };

const WIDTH = 33;
const HELP = [
  'Loadout: choose which skills, plugins and MCP servers each project carries.',
  '',
  'Usage',
  '  loadout [command] [options]',
  ...Guide.SECTIONS.flatMap(({ title, rows }) => ['', title, ...rows.map(([usage, text]) => `  ${usage.padEnd(WIDTH)}${text}`)]),
  '',
  'More about one command: loadout help <command>',
].join('\n');

/* The help for one command: its usage, what it does, and the note that goes with it. */
function helpFor(command) {
  if (!command || command === 'help') return HELP;
  if (!Object.prototype.hasOwnProperty.call(Guide.DETAILS, command)) throw new Error(`Unknown command ${command}. Run loadout --help.`);
  const [usage, note] = Guide.DETAILS[command];
  const rows = Guide.SECTIONS.flatMap((s) => s.rows).filter(([line]) => line.split(' ')[1] === command);
  return [usage, '', ...rows.map(([line, text]) => `${line}: ${text}`), '', note].join('\n');
}

/* What the launcher should do with argv, run from cwd: run a command, or serve the page (for one project or for all). */
async function route(argv, { controller, cwd = process.cwd() }) {
  const { flags, words } = parse(argv);
  const [command, ...rest] = words;
  if (command && command !== 'ui' && !COMMANDS.includes(command)) throw new Error(`Unknown command ${command}. Run loadout --help.`);
  if (flags.help || (command && command !== 'ui')) return { run: argv };
  if (rest.length) throw new Error(`\`loadout ui\` does not take ${rest.join(' ')}. Run loadout help ui.`);
  if (flags.dryRun) throw new Error('--dry-run does not apply to the page. Run loadout --help.');
  const asked = command === 'ui' || flags.port !== null || flags.noOpen || flags.all;
  if (asked && flags.json) throw new Error('--json does not apply to the page. Run loadout --help.');
  const found = flags.all || flags.global ? null : await scope(controller, flags, cwd, flags.project ? 'required' : 'optional');
  const project = found && found.project;
  /* A bare `loadout` inside a project reports on it. Asking for the page, in any way, serves it. */
  if (!asked && (project || flags.json)) return { run: ['here', ...argv], found: project ? found : null };
  return { serve: { port: flags.port || 0, open: !flags.noOpen, demo: flags.demo, project: project && { name: project.name, path: project.path } } };
}

async function run(argv, { controller, cwd = process.cwd(), out = console.log, found = null }) {
  const { flags, words } = parse(argv);
  const [command, ...rest] = words;
  if (command === 'help') return out(helpFor(rest[0]));
  if (flags.help) return out(helpFor(command === 'ui' || COMMANDS.includes(command) ? command : undefined));
  if (!command) return out(HELP);
  const handler = HANDLERS[command];
  if (!handler) throw new Error(`Unknown command ${command}. Run loadout --help.`);
  if (flags.port !== null || flags.noOpen || flags.all) throw new Error('--port, --no-open and --all are for the page. Run `loadout ui`.');
  return handler({ controller, flags, cwd, words: rest, out, found });
}

module.exports = { run, route, parse, inside, currentProject, helpFor, HELP, COMMANDS };
