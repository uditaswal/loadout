/* Skills across coding agents: where each one reads from, what is copied or linked, and the steps to change that. */
(function (root) {
  const S = typeof require !== 'undefined' ? require('./core.js') : root.Core;
  const T = typeof require !== 'undefined' ? require('./toml.js') : root.Toml;

  /* own: folders only this agent owns (first one receives new links). shared: reads .agents/skills.
     also: other agents' folders it reads too. */
  const AGENTS = [
    { id: 'claude', name: 'Claude Code', detect: ['~/.claude'], global: ['~/.claude/skills'], project: ['.claude/skills'], shared: false, also: {} },
    { id: 'codex', name: 'Codex', detect: ['~/.codex'], global: ['~/.codex/skills'], project: [], shared: true, also: {} },
    { id: 'antigravity', name: 'Antigravity', detect: ['~/.gemini/antigravity', '~/.gemini/config'], global: ['~/.gemini/config/skills', '~/.gemini/antigravity/skills'], project: [], shared: true, also: {} },
    { id: 'cursor', name: 'Cursor', detect: ['~/.cursor'], global: ['~/.cursor/skills'], project: ['.cursor/skills'], shared: true, also: { global: ['claude', 'codex'], project: ['claude'] } },
    { id: 'windsurf', name: 'Windsurf', detect: ['~/.codeium/windsurf', '~/.windsurf'], global: ['~/.codeium/windsurf/skills'], project: ['.windsurf/skills'], shared: true, also: {} },
    { id: 'copilot', name: 'Copilot', detect: ['~/.copilot'], global: ['~/.copilot/skills'], project: ['.github/skills'], shared: true, also: { project: ['claude'] } },
  ];
  /* These two do not document reading the shared folder everywhere, so they get their own link. */
  const NEEDS_LINK = ['claude', 'antigravity'];

  const CODEX_CONFIG = '~/.codex/config.toml';
  const BACKUP_ROOT = '~/.loadout/removed';

  const norm = (p) => S.fold(p);
  const join = (...parts) => parts.join('/').replace(/\\/g, '/').replace(/([^:])\/{2,}/g, '$1/');

  function dirsFor(agent, project) {
    return project ? agent.project.map((d) => join(project, d)) : agent.global;
  }
  const sharedDir = (project) => (project ? join(project, '.agents/skills') : '~/.agents/skills');

  async function list(fs, dir) {
    try { return await fs.readdir(dir); } catch { return []; }
  }

  async function copiesIn(fs, dir) {
    const out = [];
    for (const entry of await list(fs, dir)) {
      if (entry.name.startsWith('.') || entry.name === 'synced' || !(entry.isDirectory || entry.isSymbolicLink)) continue;
      const path = join(dir, entry.name);
      let md;
      try { md = await fs.readFile(join(path, 'SKILL.md'), 'utf8'); } catch { continue; }
      const link = !!entry.isSymbolicLink || !!(await fs.lstat(path)).isSymbolicLink;
      const realPath = (await fs.realpath(path)).replace(/\\/g, '/');
      out.push({ name: entry.name, path, link, realPath, real: norm(realPath), description: (S.frontmatter(md).description || '').slice(0, 300) });
    }
    return out;
  }

  /* A comparable picture of a folder's contents. Line endings in text files are ignored. */
  async function fingerprint(fs, dir, prefix = '', above = new Set()) {
    /* A link back to a folder we are inside would never end. */
    const here = await fs.realpath(dir);
    if (above.has(here)) return prefix + '\u0000loop';
    const inner = new Set(above).add(here);
    const parts = [];
    const entries = (await list(fs, dir)).filter((e) => e.name !== '.git').sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const target = entry.isSymbolicLink ? await followed(fs, path) : entry;
      if (!target) parts.push(prefix + entry.name + '\u0000broken link');
      else if (target.isDirectory) parts.push(await fingerprint(fs, path, prefix + entry.name + '/', inner));
      else {
        const isText = !/\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|woff2?|ttf|otf|mp3|mp4|wav|webm|bin|exe|dll|wasm)$/i.test(entry.name);
        const data = await fs.readFile(path, isText ? 'utf8' : 'base64');
        parts.push(prefix + entry.name + '\u0000' + (isText ? data.replace(/\r\n/g, '\n') : data));
      }
    }
    return parts.join('\u0001');
  }

  const withoutBom = (text) => String(text).replace(/^\uFEFF/, '');

  /* What one [[skills.config]] block says, however its strings are quoted; null when it cannot be read. */
  function skillBlock(block) {
    if (block.header !== '[[skills.config]]') return null;
    try { return T.parse(block.lines.slice(1).map((l) => l.replace(/\r$/, '')).join('\n')).data; } catch { return null; }
  }

  async function codexOff(fs) {
    let toml = '';
    try { toml = withoutBom(await fs.readFile(CODEX_CONFIG, 'utf8')); } catch { return []; }
    const off = new Map();
    for (const block of tomlBlocks(toml)) {
      const data = skillBlock(block);
      if (data && typeof data.name === 'string' && typeof data.enabled === 'boolean') off.set(data.name, !data.enabled);
    }
    return [...off].filter(([, isOff]) => isOff).map(([name]) => name);
  }

  function tomlBlocks(toml) {
    const blocks = [{ header: '', lines: [] }];
    for (const line of toml.split('\n')) {
      const header = line.match(/^\s*(\[\[?[^\]=]+\]\]?)\s*(#.*)?\r?$/);
      if (header) blocks.push({ header: header[1], lines: [line] });
      else blocks[blocks.length - 1].lines.push(line);
    }
    return blocks;
  }

  /* Adds or removes only the simple name + enabled=false block this tool writes. */
  function codexEdit(toml, name, on) {
    if (/^\s*\[skills\]\s*$[\s\S]*?^\s*config\s*=/m.test(toml) || /^\s*skills(\.config)?\s*=/m.test(toml)) {
      throw new Error('Codex config.toml defines skills in a form this tool does not edit. Change it by hand.');
    }
    const eol = toml.includes('\r\n') ? '\r\n' : '\n';
    const kept = tomlBlocks(toml).filter((block) => {
      const data = skillBlock(block);
      return !(data && Object.keys(data).length === 2 && data.name === name && typeof data.enabled === 'boolean');
    });
    let next = kept.flatMap((b) => b.lines).join('\n');
    if (!on) next = next.replace(/\s*$/, '') + `${eol}${eol}[[skills.config]]${eol}name = ${T.literal(name)}${eol}enabled = false${eol}`;
    return next;
  }

  const agyFile = (project) => (project ? join(project, '.agents/skills.json') : '~/.gemini/config/skills.json');
  async function agyOff(fs, project) {
    try { return JSON.parse(withoutBom(await fs.readFile(agyFile(project), 'utf8'))).exclude || []; } catch { return []; }
  }

  /* state comes from core.scan. project is a path or null for the global folders. */
  async function scanScope(fs, state, project, includeCloud) {
    const present = [];
    for (const agent of AGENTS) {
      for (const dir of agent.detect) if (await fs.exists(dir)) { present.push(agent.id); break; }
    }
    const rows = new Map();
    const rowFor = (name) => {
      if (!rows.has(name)) rows.set(name, { name, description: '', copies: {} });
      return rows.get(name);
    };
    const add = (loc, copy) => {
      const row = rowFor(copy.name);
      (row.copies[loc] = row.copies[loc] || []).push(copy);
      row.description = row.description || copy.description;
    };
    for (const copy of await copiesIn(fs, sharedDir(project))) add('shared', copy);
    for (const agent of AGENTS) {
      if (!present.includes(agent.id)) continue;
      for (const dir of dirsFor(agent, project)) for (const copy of await copiesIn(fs, dir)) add(agent.id, copy);
    }
    if (includeCloud && !project) {
      for (const item of state.items.filter((i) => ['upload', 'directory', 'account'].includes(i.source))) {
        for (const skill of item.skills) {
          if (!skill.dir) continue;
          const row = rowFor(skill.folder);
          row.cloud = { path: skill.dir, plugin: item.name, item };
          row.description = row.description || skill.description || item.description;
        }
      }
    }

    const off = { codex: await codexOff(fs), antigravity: [...(await agyOff(fs, null)), ...(project ? await agyOff(fs, project) : [])], claude: [] };
    const scopeProject = state.projects.find((p) => p.path === project) || null;

    for (const row of rows.values()) {
      const places = ['shared', ...AGENTS.map((a) => a.id)].filter((l) => row.copies[l]);
      row.master = places.length ? row.copies[places[0]][0] : { path: row.cloud.path, realPath: row.cloud.path, real: norm(row.cloud.path), cloud: true };
      row.masterAt = places[0] || 'claude.ai';
      const reference = places.length > 1 || (places.length === 1 && row.copies[places[0]].length > 1) ? await fingerprint(fs, row.master.path) : null;
      for (const loc of places) {
        for (const copy of row.copies[loc]) {
          copy.differs = reference !== null && copy.real !== row.master.real && (await fingerprint(fs, copy.path)) !== reference;
        }
      }
      if (row.cloud && places.length) row.cloud.differs = (await fingerprint(fs, row.cloud.path)) !== (reference === null ? await fingerprint(fs, row.master.path) : reference);
      const claudeItem = { kind: 'skill', key: row.name, name: row.name };
      if ((row.copies.claude || row.cloud) && S.effective(state, claudeItem, scopeProject) === 'off') off.claude.push(row.name);
    }
    return { project, present, rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)), off };
  }

  /* What one agent gets for one skill. */
  function status(scope, row, agentId) {
    const agent = AGENTS.find((a) => a.id === agentId);
    const own = row.copies[agentId];
    const off = (scope.off[agentId] || []).includes(row.name);
    let how = null;
    if (own) how = own.some((c) => c.differs) ? 'differs' : own[0].link && own[0].real === row.master.real && row.masterAt !== agentId ? 'linked' : 'copy';
    else if (agent.shared && row.copies.shared) how = 'shared';
    else if (agentId === 'claude' && row.cloud) how = row.cloud.differs ? 'differs' : 'claude.ai';
    else {
      const via = (agent.also[scope.project ? 'project' : 'global'] || []).find((id) => row.copies[id]);
      if (via) how = 'via ' + AGENTS.find((a) => a.id === via).name;
    }
    return { how, off: off && !!how };
  }

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
  const scopeDir = (project, id) => (project ? join(project, AGENTS.find((a) => a.id === id).project[0] || '') : AGENTS.find((a) => a.id === id).global[0]);
  const allCopies = (row) => Object.entries(row.copies).flatMap(([loc, copies]) => copies.map((c) => ({ ...c, loc })));

  /* Steps that make one master copy in the shared folder and point every agent at it. */
  function planShare(scope, row, source = row.master) {
    const steps = [];
    const sharedPath = join(sharedDir(scope.project), row.name);
    const current = row.copies.shared && row.copies.shared[0];
    /* A shared entry that is itself a link is replaced by real files, so moving its target cannot break it. */
    const replace = !current || current.link || source.real !== current.real;
    if (replace) {
      if (current) steps.push({ type: 'stash', path: sharedPath, label: 'shared', differs: source.real !== current.real && !!(current.differs || source.differs) });
      steps.push({ type: 'copy', from: source.link ? source.realPath : source.path, to: sharedPath });
    }
    /* A link that already points at the shared copy cannot drift, so it stays. */
    const alreadyRight = (copy) => !replace && copy.link && copy.real === current.real;
    for (const copy of allCopies(row)) {
      if (copy.loc === 'shared' || alreadyRight(copy)) continue;
      steps.push({ type: 'stash', path: copy.path, label: copy.loc, differs: copy.real !== source.real && !!(copy.differs || source.differs) });
    }
    for (const id of NEEDS_LINK) {
      if (!scope.present.includes(id) || (scope.project && id === 'antigravity')) continue;
      if (id === 'claude' && row.cloud && !row.copies.claude) continue;
      if ((row.copies[id] || []).some(alreadyRight)) continue;
      steps.push({ type: 'link', target: sharedPath, path: join(scopeDir(scope.project, id), row.name) });
    }
    return steps;
  }

  function planAdd(scope, row, agentId) {
    const to = join(scopeDir(scope.project, agentId), row.name);
    const from = row.master.link ? row.master.realPath : row.master.path;
    return row.master.cloud ? [{ type: 'copy', from, to }] : [{ type: 'link', target: from, path: to }];
  }

  /* Moves an agent's own copy aside, along with any links that pointed into it. */
  function planRemove(scope, row, loc) {
    const gone = row.copies[loc] || [];
    const steps = [];
    for (const copy of allCopies(row)) {
      if (copy.loc !== loc && copy.link && gone.some((g) => !g.link && copy.real === g.real)) steps.push({ type: 'stash', path: copy.path, label: copy.loc });
    }
    return [...steps, ...gone.map((c) => ({ type: 'stash', path: c.path, label: loc }))];
  }

  /* One copy under <project>/.agents, linked for Claude; the global copies are moved aside. */
  function planMoveToProject(scope, row, project) {
    const to = join(project, '.agents/skills', row.name);
    const steps = [{ type: 'copy', from: row.master.link ? row.master.realPath : row.master.path, to }];
    if (scope.present.includes('claude')) steps.push({ type: 'link', target: to, path: join(project, '.claude/skills', row.name) });
    const links = allCopies(row).filter((c) => c.link);
    const real = allCopies(row).filter((c) => !c.link);
    for (const copy of [...links, ...real]) steps.push({ type: 'stash', path: copy.path, label: copy.loc });
    return steps;
  }

  /* The copy of a skill that one agent works from, or null when it does not have the skill. */
  function sourceOf(scope, row, agentId) {
    if (!status(scope, row, agentId).how) return null;
    const agent = AGENTS.find((a) => a.id === agentId);
    if (row.copies[agentId]) return row.copies[agentId][0];
    if (agent.shared && row.copies.shared) return row.copies.shared[0];
    if (agentId === 'claude' && row.cloud) return { path: row.cloud.path, realPath: row.cloud.path, real: norm(row.cloud.path), cloud: true };
    const via = (agent.also[scope.project ? 'project' : 'global'] || []).find((id) => row.copies[id]);
    return via ? row.copies[via][0] : null;
  }

  const folderOf = (copy) => (copy.link ? copy.realPath : copy.path);

  /* Gives one agent many skills from another. names: the chosen rows, or null for everything the source has.
     A move also takes away the source's own files, after the target has files that do not depend on them. */
  function planSend(scope, { from, to, names, move }) {
    const [source, target] = [from, to].map((id) => AGENTS.find((a) => a.id === id && scope.present.includes(id)));
    if (!source || !target) throw new Error('That agent is not installed here.');
    if (source === target) throw new Error('Choose two different agents.');
    if (scope.project && !target.project.length) throw new Error(target.name + ' has no skills folder of its own inside a project.');

    const steps = [];
    const left = { has: [], differs: [], stays: [] };
    let sent = 0;
    for (const row of scope.rows) {
      if (names && !names.includes(row.name)) continue;
      const copy = sourceOf(scope, row, from);
      if (!copy) continue;
      const at = join(scopeDir(scope.project, to), row.name);
      const has = !!status(scope, row, to).how;
      const give = () => (copy.cloud ? { type: 'copy', from: copy.path, to: at } : { type: 'link', target: folderOf(copy), path: at });
      const own = move ? row.copies[from] || [] : [];

      if (!own.length) {
        /* Nothing of the source's own to take away: add it, or say why there was nothing to do. */
        if (move) left.stays.push(row.name);
        if (has) { if (!move) left.has.push(row.name); continue; }
        steps.push(give());
        sent++;
        continue;
      }

      const real = own.filter((c) => !c.link);
      const depends = (c) => real.some((r) => r.real === c.real);
      const reads = [...(row.copies[to] || []), ...(target.shared ? row.copies.shared || [] : [])];
      const kept = reads.find((c) => !depends(c));
      if (kept && kept.real !== copy.real && (kept.differs || copy.differs)) { left.differs.push(row.name); continue; }

      /* Links that point into the files being taken away would break, so they are pointed at the new home. */
      const dependants = allCopies(row).filter((c) => c.loc !== from && c.link && depends(c));
      const home = kept ? folderOf(kept) : at;
      for (const c of dependants) steps.push({ type: 'stash', path: c.path, label: c.loc });
      if (!kept) steps.push({ type: 'copy', from: folderOf(copy), to: at });
      for (const c of dependants) if (c.path !== at) steps.push({ type: 'link', target: home, path: c.path });
      for (const c of [...own.filter((o) => o.link), ...real]) steps.push({ type: 'stash', path: c.path, label: from });
      sent++;
    }

    const warnings = [];
    if (left.has.length) warnings.push(`Already in ${target.name}, so left alone: ${left.has.join(', ')}`);
    if (left.differs.length) warnings.push(`${target.name} has a different version, so nothing changes for: ${left.differs.join(', ')}`);
    if (left.stays.length) warnings.push(`${source.name} keeps these, because it reads them from the shared folder, claude.ai or another agent: ${left.stays.join(', ')}`);
    return {
      title: `${move ? 'Move' : 'Add'} ${sent} ${sent === 1 ? 'skill' : 'skills'} from ${source.name} to ${target.name}`,
      note: move ? 'Folders that are taken away are kept in the backup folder. Undo does not reverse this.' : 'Where possible a link is made, so both agents use the same files. Undo does not reverse this.',
      warnings, steps,
    };
  }

  const planToggle = (scope, row, agentId, on) => [{ type: 'toggle', agent: agentId, name: row.name, on, project: scope.project }];

  function describe(step) {
    if (step.type === 'copy') return `Copy ${step.from} to ${step.to}`;
    if (step.type === 'link') return `Link ${step.path} to ${step.target}`;
    if (step.type === 'stash') return `Move ${step.path} to ${BACKUP_ROOT}${step.differs ? ' (its contents differ from the version being kept)' : ''}`;
    const file = step.agent === 'codex' ? CODEX_CONFIG : step.agent === 'antigravity' ? agyFile(step.project) : step.project ? S.localFile(step.project) : S.USER_SETTINGS;
    return `Turn ${step.name} ${step.on ? 'on' : 'off'} in ${file}`;
  }

  /* What a link leads to, or null when it leads nowhere. */
  async function followed(fs, path) {
    try { return await fs.stat(path); } catch { return null; }
  }

  async function copyTree(fs, from, to, above = new Set()) {
    const here = await fs.realpath(from);
    if (above.has(here)) throw new Error(from + ' is a link that loops back on itself, so the skill was not copied.');
    const inner = new Set(above).add(here);
    await fs.mkdir(to, { recursive: true });
    for (const entry of await fs.readdir(from)) {
      const src = join(from, entry.name);
      const target = entry.isSymbolicLink ? await followed(fs, src) : entry;
      if (!target) continue; // a link that leads nowhere has nothing to copy
      if (target.isDirectory) await copyTree(fs, src, join(to, entry.name), inner);
      else await fs.copyFile(src, join(to, entry.name));
    }
  }

  const parentOf = (p) => p.slice(0, p.lastIndexOf('/'));

  async function exists(fs, path) {
    try { await fs.lstat(path); return true; } catch { return false; }
  }

  async function makeLink(env, target, path) {
    const full = (p) => p.replace(/^~(?=\/)/, env.home).replace(/\\/g, '/');
    const [t, p] = [full(target), full(path)];
    if (/["%\r\n`$]/.test(t + p)) throw new Error('This folder name has characters that cannot be linked safely: ' + p);
    const windows = env.platform === 'win32';
    const command = windows ? `mklink /J "${p.replace(/\//g, '\\')}" "${t.replace(/\//g, '\\')}"` : `ln -s "${t}" "${p}"`;
    const result = await env.exec(command);
    if (result.code !== 0) throw new Error('Could not create the link: ' + (result.stderr || result.stdout).trim());
  }

  /* Returns the step that reverses this one. step.mode restores an exact Claude setting. */
  async function toggle(fs, step) {
    if (step.agent === 'claude') {
      const item = { kind: 'skill', key: step.name, name: step.name, source: 'personal' };
      const file = step.project ? S.localFile(step.project) : S.USER_SETTINGS;
      let previous = null;
      if (await fs.exists(file)) {
        try { previous = (JSON.parse(await fs.readFile(file, 'utf8')).skillOverrides || {})[step.name]; } catch { /* apply reports it */ }
      }
      await S.apply(fs, [{ item, project: step.project, mode: step.mode || (step.on ? 'on' : 'off') }]);
      return { ...step, on: !step.on, mode: previous || 'inherit' };
    }
    const file = step.agent === 'codex' ? CODEX_CONFIG : agyFile(step.project);
    const existed = await fs.exists(file);
    const before = existed ? withoutBom(await fs.readFile(file, 'utf8')) : '';
    let after;
    if (step.agent === 'codex') after = codexEdit(before, step.name, step.on);
    else {
      let json = {};
      if (before.trim()) {
        try { json = JSON.parse(before); } catch { throw new Error(file + ' is not valid JSON, so it was left untouched.'); }
      }
      const set = new Set(json.exclude || []);
      step.on ? set.delete(step.name) : set.add(step.name);
      if (set.size) json.exclude = [...set]; else delete json.exclude;
      after = JSON.stringify(json, null, 2) + '\n';
    }
    if (existed && !(await fs.exists(file + '.loadout-backup'))) await fs.copyFile(file, file + '.loadout-backup');
    if (!existed) await fs.mkdir(parentOf(file), { recursive: true });
    await fs.writeFile(file, after, 'utf8');
    return { ...step, on: !step.on };
  }

  /* env: { fs, exec, platform, home }. Every copy is finished beside its target before anything is moved, so a
     failed copy changes nothing. A failure later on puts moved folders back and says how far it got. */
  async function run(env, steps) {
    const { fs } = env;
    const batch = stamp();
    const staged = new Map();
    const stashed = [];
    const undo = [];
    let done = 0;
    const keep = async (dir, label) => {
      if (!(await exists(fs, dir))) return;
      const dest = join(BACKUP_ROOT, batch, label);
      try { await fs.mkdir(dest, { recursive: true }); await fs.rename(dir, join(dest, dir.split('/').pop())); } catch { /* the original error is what matters */ }
    };
    try {
      for (const step of steps) {
        if (step.type !== 'copy') continue;
        const staging = join(parentOf(step.to), '.' + step.to.split('/').pop() + '.loadout-partial');
        if (await exists(fs, staging)) throw new Error(staging + ' is left from an earlier attempt. Move it away and try again.');
        staged.set(step, staging);
        await copyTree(fs, step.from, staging);
      }
      for (const step of steps) {
        if (step.type === 'copy') {
          if (await exists(fs, step.to)) throw new Error(step.to + ' already exists, so nothing was copied over it.');
          await fs.rename(staged.get(step), step.to);
          staged.delete(step);
        } else if (step.type === 'link') {
          if (await exists(fs, step.path)) throw new Error(step.path + ' already exists, so no link was made there.');
          await fs.mkdir(parentOf(step.path), { recursive: true });
          await makeLink(env, step.target, step.path);
        } else if (step.type === 'stash') {
          const dest = join(BACKUP_ROOT, batch, `${done}-${step.label}`);
          const moved = join(dest, step.path.split('/').pop());
          await fs.mkdir(dest, { recursive: true });
          await fs.rename(step.path, moved);
          stashed.push({ path: step.path, moved });
        } else undo.unshift(await toggle(fs, step));
        done++;
      }
    } catch (error) {
      for (const dir of staged.values()) await keep(dir, 'unfinished-copy');
      const stuck = [];
      for (const s of stashed.reverse()) {
        try { if (!(await exists(fs, s.path))) await fs.rename(s.moved, s.path); } catch { stuck.push(s.moved); }
      }
      for (const inverse of undo) { try { await toggle(fs, inverse); } catch { /* reported by the step that failed */ } }
      const note = stashed.length ? (stuck.length ? ` Some moved folders could not be put back and are in ${BACKUP_ROOT}/${batch}.` : ' Folders that had been moved were put back.') : '';
      const links = steps.slice(0, done).some((s) => s.type === 'link') ? ' Links already made were kept.' : '';
      throw new Error(`Stopped after ${done} of ${steps.length} steps. ${error.message}${note}${links}`);
    }
    return undo;
  }

  const nameOf = (id) => (id === 'shared' ? 'the shared folder' : id === 'claude.ai' ? 'claude.ai' : AGENTS.find((a) => a.id === id).name);
  const copiesDiffer = (row) => allCopies(row).some((c) => c.differs);
  const separateCopies = (row) => allCopies(row).filter((c) => !c.link).length;

  /* Turns what was clicked into a title, a warning and the file steps. */
  function plan(scope, intent) {
    const { action, agent, from, to, on } = intent;
    if (action === 'share-identical') {
      const rows = scope.rows.filter((r) => separateCopies(r) > 1 && !copiesDiffer(r));
      return { title: 'Keep one copy of each identical skill', note: null, steps: rows.flatMap((r) => planShare(scope, r)) };
    }
    if (action === 'send') return planSend(scope, intent);
    const row = scope.rows.find((r) => r.name === intent.name);
    if (!row) throw new Error('That skill is no longer there. Reload and try again.');
    if (agent && agent !== 'shared' && !scope.present.includes(agent)) throw new Error('That agent is not installed here.');
    if (action === 'share') {
      return {
        title: `Share ${row.name} with all agents`, steps: planShare(scope, row),
        note: copiesDiffer(row) ? `The copies differ. This keeps the version in ${nameOf(row.masterAt)} and moves the others aside.` : null,
      };
    }
    if (action === 'use') {
      let source;
      if (from === 'claude.ai') source = row.cloud && { path: row.cloud.path, realPath: row.cloud.path, real: norm(row.cloud.path) };
      else source = (row.copies[from] || []).find((c) => c.differs);
      if (!source) throw new Error('That version is no longer there.');
      return { title: `Keep the ${nameOf(from)} version of ${row.name}`, note: null, steps: planShare(scope, row, source) };
    }
    if (action === 'remove') {
      return {
        title: `Remove ${row.name} from ${nameOf(agent)}`, steps: planRemove(scope, row, agent),
        note: agent === 'shared' ? 'Every agent that reads the shared folder loses this skill. It is kept in the backup folder.' : null,
      };
    }
    const info = AGENTS.find((a) => a.id === agent);
    if (action === 'add' && (!info || (scope.project && !info.project.length))) throw new Error('That agent has no skills folder of its own here.');
    if (action === 'toggle' && !(agent === 'claude' || agent === 'antigravity' || (agent === 'codex' && !scope.project))) {
      throw new Error('That agent cannot switch a skill here.');
    }
    if (action === 'add') return { title: `Add ${row.name} to ${nameOf(agent)}`, note: null, steps: planAdd(scope, row, agent) };
    if (action === 'toggle') {
      return {
        title: `Turn ${on ? 'on' : 'off'} ${row.name} in ${nameOf(agent)}`, steps: planToggle(scope, row, agent, !!on),
        note: agent === 'codex' ? 'Codex needs a restart to notice this.' : null,
      };
    }
    if (action === 'move') {
      return {
        title: `Keep ${row.name} to one project`, steps: planMoveToProject(scope, row, to),
        note: row.cloud ? 'This copies the skill. The claude.ai plugin stays global until you switch it off under Skills.' : 'The global copies are moved aside, so only this project has the skill.',
      };
    }
    throw new Error('Unknown action.');
  }

  /* The buttons a row offers. */
  function actions(scope, row) {
    const project = scope.project;
    const out = [];
    const add = (label, intent) => {
      const full = { kind: 'skill', name: row.name, project, ...intent };
      if (plan(scope, full).steps.length) out.push({ label, intent: full });
    };
    add('Share with all agents', { action: 'share' });
    for (const [loc, copies] of Object.entries(row.copies)) {
      if (copies.some((c) => c.differs)) add(`Use the ${nameOf(loc)} version everywhere`, { action: 'use', from: loc });
    }
    if (row.cloud && row.cloud.differs) add('Use the claude.ai version everywhere', { action: 'use', from: 'claude.ai' });
    if (row.copies.shared) add('Remove the shared copy', { action: 'remove', agent: 'shared' });
    for (const id of scope.present) {
      const info = AGENTS.find((a) => a.id === id);
      const { how, off } = status(scope, row, id);
      if (row.copies[id]) add('Remove from ' + info.name, { action: 'remove', agent: id });
      else if (!how && !(project && !info.project.length)) add('Add to ' + info.name, { action: 'add', agent: id });
      if (how && (id === 'claude' || id === 'antigravity' || (id === 'codex' && !project))) {
        add(`Turn ${off ? 'on' : 'off'} in ${info.name}`, { action: 'toggle', agent: id, on: off });
      }
    }
    return out;
  }

  const api = { AGENTS, scanScope, status, plan, actions, separateCopies, copiesDiffer, planShare, planAdd, planRemove, planMoveToProject, planToggle, describe, run, codexEdit };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Agents = api;
})(this);
