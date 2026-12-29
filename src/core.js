/* Scanning and settings edits. Runs in the installed app (desktop.fs) and in Node (tests, snapshot). */
(function (root) {
  const USER_SETTINGS = '~/.claude/settings.json';
  const BACKUP_SUFFIX = '.loadout-backup';

  /* Paths on Windows and macOS usually ignore case; on Linux /work/App and /work/app are two folders. */
  let caseless = typeof process !== 'undefined' && process.platform ? process.platform !== 'linux' : true;
  const setPlatform = (platform) => { caseless = platform !== 'linux'; };
  const fold = (p) => {
    const s = String(p).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
    return caseless ? s.toLowerCase() : s;
  };
  const samePath = (a, b) => fold(a) === fold(b);
  const tidy = (p) => String(p).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  /* The exact spelling wins; only then a spelling that differs by case. */
  const findPath = (list, path, get = (x) => x) => list.find((x) => tidy(get(x)) === tidy(path)) || list.find((x) => samePath(get(x), path));
  /* Two spellings are one folder if the file system says so. Without that, case decides by platform. */
  async function sameFolder(fs, a, b) {
    if (tidy(a) === tidy(b)) return true;
    if (fs.identity) {
      try {
        const [x, y] = await Promise.all([fs.identity(a), fs.identity(b)]);
        if (x && y) return x === y;
      } catch { /* fall back to the case rule */ }
    }
    return samePath(a, b);
  }
  const isFolder = async (fs, path) => {
    try { return (await fs.stat(path)).isDirectory; } catch { return false; }
  };

  const join = (...parts) => parts.join('/').replace(/\\/g, '/').replace(/([^:])\/{2,}/g, '$1/');
  const localFile = (project) => join(project, '.claude/settings.local.json');
  const sharedFile = (project) => join(project, '.claude/settings.json');

  async function list(fs, dir) {
    try { return await fs.readdir(dir); } catch { return []; }
  }
  const dirsOf = async (fs, dir) =>
    (await list(fs, dir)).filter((e) => (e.isDirectory || e.isSymbolicLink) && !e.name.startsWith('.'));

  async function text(fs, file) {
    try { return await fs.readFile(file, 'utf8'); } catch { return null; }
  }

  function parseJson(raw, file) {
    const body = String(raw || '').replace(/^﻿/, '');
    if (!body.trim()) return {};
    try {
      const value = JSON.parse(body);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* reported below */ }
    throw new Error(`${file} is not valid JSON, so it was left untouched.`);
  }
  /* The exact text of a file, or null when there is none. */
  async function rawOf(fs, file) {
    return (await fs.exists(file)) ? fs.readFile(file, 'utf8') : null;
  }
  /* Returns {} for a missing file; throws for a file that exists but cannot be read as JSON. */
  async function readJson(fs, file) {
    return parseJson(await rawOf(fs, file), file);
  }
  const softJson = async (fs, file) => { try { return await readJson(fs, file); } catch { return {}; } };

  function frontmatter(md) {
    const out = {};
    const match = md && md.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!match) return out;
    const lines = match[1].split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const pair = lines[i].match(/^([A-Za-z][\w-]*):\s*(.*)$/);
      if (!pair) continue;
      let value = pair[2].trim();
      if (/^[>|][+-]?$/.test(value)) value = '';
      while (i + 1 < lines.length && /^(\s+\S|\s*$)/.test(lines[i + 1])) value += ' ' + lines[++i].trim();
      out[pair[1]] = value.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
    }
    return out;
  }

  async function skillAt(fs, file, fallbackName) {
    const md = await text(fs, file);
    if (md === null) return null;
    const meta = frontmatter(md);
    const name = meta.name || fallbackName;
    const description = [meta.description, meta.when_to_use].filter(Boolean).join(' ').slice(0, 1536);
    const hidden = String(meta['disable-model-invocation']) === 'true';
    return { name, folder: fallbackName, dir: /\/SKILL\.md$/.test(file) ? file.slice(0, -9) : null, description, tokens: hidden ? 0 : Math.ceil((name.length + description.length) / 4) };
  }

  async function skillsIn(fs, dir) {
    const found = await Promise.all((await dirsOf(fs, dir)).map((e) => skillAt(fs, join(dir, e.name, 'SKILL.md'), e.name)));
    return found.filter(Boolean);
  }

  async function pluginAt(fs, dir) {
    const manifest = await softJson(fs, join(dir, '.claude-plugin/plugin.json'));
    const skillDirs = [...new Set(['skills', ...[].concat(manifest.skills || [])].map((p) => String(p).replace(/^\.\//, '').replace(/\/$/, '')))];
    const skills = [];
    for (const rel of skillDirs) {
      const own = await skillAt(fs, join(dir, rel, 'SKILL.md'), rel.split('/').pop());
      if (own) skills.push(own);
      else skills.push(...(await skillsIn(fs, join(dir, rel))));
    }
    if (!skills.length) {
      const rootSkill = await skillAt(fs, join(dir, 'SKILL.md'), manifest.name || 'skill');
      if (rootSkill) skills.push(rootSkill);
    }
    for (const entry of await list(fs, join(dir, 'commands'))) {
      if (!entry.name.endsWith('.md')) continue;
      const command = await skillAt(fs, join(dir, 'commands', entry.name), entry.name.slice(0, -3));
      if (command && !skills.some((s) => s.name === command.name)) skills.push(command);
    }
    const mcp = !!manifest.mcpServers || (await fs.exists(join(dir, '.mcp.json')));
    return { name: manifest.name, description: manifest.description || (skills[0] && skills[0].description) || '', skills, mcp };
  }

  const total = (skills) => skills.reduce((sum, s) => sum + s.tokens, 0);

  async function newestBucket(fs, dir) {
    let best = null;
    for (const entry of await dirsOf(fs, dir)) {
      const path = join(dir, entry.name);
      let time = 0;
      try { time = (await fs.stat(join(path, '.last-complete-round'))).mtimeMs; } catch { /* no marker */ }
      if (!best || time > best.time) best = { path, time };
    }
    return best && best.path;
  }

  async function syncedPlugins(fs) {
    const bucket = await newestBucket(fs, '~/.claude/plugins/synced');
    if (!bucket) return [];
    const latest = new Map();
    for (const entry of await dirsOf(fs, bucket)) {
      const [base, generation] = entry.name.split('~g');
      const rank = Number(generation || 1);
      if (!latest.has(base) || latest.get(base).rank < rank) latest.set(base, { rank, dir: entry.name });
    }
    const items = await Promise.all([...latest.values()].map(async ({ dir }) => {
      const plugin = await pluginAt(fs, join(bucket, dir));
      if (!plugin.name) return null;
      const meta = await softJson(fs, join(bucket, dir + '.meta.json'));
      return {
        key: plugin.name + '@synced', kind: 'plugin', name: plugin.name,
        source: meta.marketplace_kind === 'account_uploads' ? 'upload' : 'directory',
        description: plugin.description, skills: plugin.skills, mcp: plugin.mcp,
        required: meta.installation_preference === 'required', tokens: total(plugin.skills),
      };
    }));
    return items.filter(Boolean);
  }

  async function marketplacePlugins(fs) {
    const installed = (await softJson(fs, '~/.claude/plugins/installed_plugins.json')).plugins || {};
    const items = [];
    for (const [id, installs] of Object.entries(installed)) {
      const install = installs[0];
      if (!install) continue;
      const plugin = await pluginAt(fs, install.installPath.replace(/\\/g, '/'));
      items.push({
        key: id, kind: 'plugin', name: id.split('@')[0], source: 'marketplace', scope: install.scope,
        description: plugin.description, skills: plugin.skills, mcp: plugin.mcp, tokens: total(plugin.skills),
      });
    }
    return items;
  }

  const skillItem = (skill, source, extra) => ({
    key: skill.name, kind: 'skill', name: skill.name, source, description: skill.description,
    skills: [skill], tokens: skill.tokens, ...extra,
  });

  /* explicit: folders a person named. only: list this one folder and no other. */
  async function projectPaths(fs, extra, { home, explicit = [], only = null }) {
    const known = only ? [] : Object.keys((await softJson(fs, '~/.claude.json')).projects || {});
    const named = new Set((only ? [only] : explicit).map(tidy));
    const seen = new Map();
    for (const raw of only ? [only] : [...known, ...extra]) {
      const path = raw.replace(/\\/g, '/').replace(/\/+$/, '');
      /* Tools record throwaway folders too. One that was asked for by name is wanted, wherever it is. */
      if (!path || (!named.has(tidy(path)) && /scratch-workspaces|\/AppData\/Local\/Temp\/|^\/tmp\//i.test(path))) continue;
      if (home && samePath(path, home)) continue;
      const group = seen.get(fold(path)) || [];
      if (group.includes(path) || !(await isFolder(fs, path))) continue;
      let alias = false;
      for (const other of group) if (await sameFolder(fs, other, path)) { alias = true; break; }
      if (!alias) seen.set(fold(path), [...group, path]);
    }
    const names = [...seen.values()].flat();
    return names.map((path) => ({ path, name: path.split('/').pop() })).sort((a, b) => a.name.localeCompare(b.name));
  }

  const pick = (settings) => ({ enabledPlugins: settings.enabledPlugins || {}, skillOverrides: settings.skillOverrides || {} });

  /* options.home: the person's home folder, which is never a project. options.explicit and options.only: see projectPaths.
     options.projectsOnly: list the project folders without reading any skill, plugin or setting. */
  async function scan(fs, extraProjects = [], options = {}) {
    if (options.projectsOnly) return { projects: await projectPaths(fs, extraProjects, options) };
    const problems = [];
    const settingsOf = async (file) => {
      try { return pick(await readJson(fs, file)); }
      catch (error) { problems.push(error.message); return { ...pick({}), broken: true }; }
    };

    const personal = (await skillsIn(fs, '~/.claude/skills')).filter((s) => s.folder !== 'synced').map((s) => skillItem(s, 'personal'));
    const bucket = await newestBucket(fs, '~/.claude/skills/synced');
    const account = bucket ? (await skillsIn(fs, bucket)).map((s) => skillItem(s, 'account')) : [];
    const items = [...personal, ...(await syncedPlugins(fs)), ...(await marketplacePlugins(fs)), ...account];

    const projects = await projectPaths(fs, extraProjects, options);
    for (const project of projects) {
      project.local = await settingsOf(localFile(project.path));
      project.shared = await settingsOf(sharedFile(project.path));
      for (const skill of await skillsIn(fs, join(project.path, '.claude/skills'))) {
        items.push(skillItem(skill, 'project', { project: project.path, id: project.path + '::' + skill.name }));
      }
    }
    for (const item of items) item.id = item.id || item.key;

    return { items, projects, user: await settingsOf(USER_SETTINGS), problems };
  }

  const fieldOf = (item) => (item.kind === 'plugin' ? 'enabledPlugins' : 'skillOverrides');

  /* The value written for one item in one settings object, as a UI mode. */
  function modeIn(settings, item) {
    const map = settings[fieldOf(item)];
    /* A skill may be called "constructor"; only an entry that is really there counts. */
    if (!hasOwn(map, item.key) || map[item.key] === undefined) return null;
    const value = map[item.key];
    if (item.kind === 'plugin') return value === false ? 'off' : 'on';
    return value;
  }

  /* What a new session would do. project may be null (any folder with no override). */
  function effective(state, item, project) {
    if (item.project && (!project || project.path !== item.project)) return 'absent';
    return (project && (modeIn(project.local, item) || modeIn(project.shared, item))) || modeIn(state.user, item) || 'on';
  }

  const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
  /* What a settings object holds for one item: whether there is an entry at all, and its raw value. */
  function entryOf(settings, item) {
    const map = settings[fieldOf(item)] || {};
    return hasOwn(map, item.key) ? { present: true, value: map[item.key] } : { present: false };
  }
  const sameEntry = (a, b) => a.present === b.present && JSON.stringify(a.value) === JSON.stringify(b.value);
  function restore(settings, item, entry) {
    const field = fieldOf(item);
    const map = { ...(settings[field] || {}) };
    if (entry.present) map[item.key] = entry.value;
    else delete map[item.key];
    const next = { ...settings };
    if (Object.keys(map).length) next[field] = map;
    else delete next[field];
    return next;
  }

  /* mode: on | off | name-only | user-invocable-only | inherit (removes the entry) */
  function edit(settings, item, mode, isUser) {
    const field = fieldOf(item);
    const map = { ...(settings[field] || {}) };
    const isDefault = isUser && mode === 'on' && (item.source !== 'marketplace');
    if (mode === 'inherit' || isDefault) delete map[item.key];
    else map[item.key] = item.kind === 'plugin' ? mode !== 'off' : mode;
    const next = { ...settings };
    if (Object.keys(map).length) next[field] = map;
    else delete next[field];
    return next;
  }

  const holderOf = (state, project) => (project ? state.projects.find((p) => p.path === project)?.local : state.user);
  const fill = (holder, next) => {
    holder.enabledPlugins = next.enabledPlugins || {};
    holder.skillOverrides = next.skillOverrides || {};
  };
  /* Makes one switch in settings the page holds in memory. No file is touched. */
  function switchIn(state, { item, project, mode }) {
    const holder = holderOf(state, project);
    if (holder) fill(holder, edit(holder, item, mode, !project));
  }

  /* Adds changes to the page's unsaved switches, in order, so a later one sees what an earlier one in the same batch
     did. A switch put back to what the files already say leaves the list. */
  function draftSwitches(saved, draft, changes) {
    const view = structuredClone(saved);
    for (const change of draft.values()) switchIn(view, change);
    for (const change of changes) {
      const { item, project, mode } = change;
      const key = (project || '') + '|' + item.id;
      const held = entryOf(holderOf(saved, project), item);
      const wanted = entryOf(edit(holderOf(saved, project), item, mode, !project), item);
      const inherited = project ? modeIn(view.projects.find((p) => p.path === project).shared, item) || modeIn(view.user, item) || 'on' : 'on';
      /* Where the file has no entry, switching back writes one that only repeats the default, so that counts too. */
      const reverted = draft.has(key) && !held.present && mode === inherited;
      if (reverted || sameEntry(held, wanted)) {
        draft.delete(key);
        fill(holderOf(view, project), restore(holderOf(view, project), item, held));
      } else {
        draft.set(key, change);
        switchIn(view, change);
      }
    }
  }

  /* changes: [{item, project: path|null, mode}]. Each file is read fresh, backed up once, then written.
     A change may instead carry raw (an exact entry to put back) and expect (what the entry must hold now).
     Returns the files and, for each change, the entry before and after, for an exact undo. */
  async function apply(fs, changes) {
    const byFile = new Map();
    for (const change of changes) {
      const file = change.project ? localFile(change.project) : USER_SETTINGS;
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push(change);
    }
    const planned = [];
    const effects = [];
    for (const [file, group] of byFile) {
      const before = await rawOf(fs, file);
      let settings = parseJson(before, file);
      for (const c of group) {
        const had = entryOf(settings, c.item);
        if (c.expect && !sameEntry(had, c.expect)) {
          throw Object.assign(new Error(`${c.item.name} was changed outside Loadout after this switch, so Undo left it alone.`), { conflict: true });
        }
        settings = c.raw ? restore(settings, c.item, c.raw) : edit(settings, c.item, c.mode, !c.project);
        effects.push({ item: c.item, project: c.project || null, before: had, after: entryOf(settings, c.item) });
      }
      planned.push({ file, before, settings, wrote: JSON.stringify(settings, null, 2) + '\n' });
    }
    /* Claude Code and Loadout can both write these files. Nothing is written if one changed while we worked. */
    const changed = async ({ file, before }) => (await rawOf(fs, file)) !== before;
    const conflict = (file) => Object.assign(new Error(`${file} was changed by something else while Loadout was working. Nothing was written to it. Try again.`), { conflict: true });
    for (const p of planned) if (await changed(p)) throw conflict(p.file);

    const written = [];
    try {
      for (const p of planned) {
        const existed = p.before !== null;
        if (!existed && !Object.keys(p.settings).length) continue;
        if (await changed(p)) throw conflict(p.file);
        if (existed && !(await fs.exists(p.file + BACKUP_SUFFIX))) await fs.copyFile(p.file, p.file + BACKUP_SUFFIX);
        if (!existed) await fs.mkdir(p.file.slice(0, p.file.lastIndexOf('/')), { recursive: true });
        await fs.writeFile(p.file, p.wrote, 'utf8');
        written.push(p);
      }
    } catch (error) {
      /* Put back what was already written, but never over a file someone else has changed since. */
      const kept = [];
      for (const p of written.reverse()) {
        try {
          if ((await rawOf(fs, p.file)) !== p.wrote) { kept.push(`${p.file} (changed by something else, so left as it is)`); continue; }
          await fs.writeFile(p.file, p.before === null ? '{}\n' : p.before, 'utf8');
        } catch { kept.push(p.file); }
      }
      if (kept.length) error.message += ` These files keep the new setting: ${kept.join(', ')}.`;
      throw error;
    }
    return { files: planned.map((p) => p.file), effects };
  }

  const api = { switchIn, draftSwitches, fold, tidy, samePath, findPath, sameFolder, isFolder, setPlatform, parseJson, rawOf, scan, apply, frontmatter, edit, effective, modeIn, fieldOf, localFile, USER_SETTINGS };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Core = api;
})(this);
