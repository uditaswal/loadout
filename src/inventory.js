/* Which AI tools are on this computer, which projects each one knows, and what each one has installed. */
(function (root) {
  const node = typeof require !== 'undefined';
  const Toml = node ? require('./toml.js') : root.Toml;
  const S = node ? require('./core.js') : root.Core;
  const A = node ? require('./agents.js') : root.Agents;
  const M = node ? require('./mcp.js') : root.Mcp;

  /* Folders whose presence says "this project is set up for that tool". */
  const MARKERS = {
    claude: ['.claude', '.mcp.json', 'CLAUDE.md'],
    codex: ['.codex'],
    antigravity: ['.agents/mcp_config.json', '.agents/skills.json'],
    cursor: ['.cursor'],
    windsurf: ['.windsurf'],
    copilot: ['.github/skills', '.github/copilot-instructions.md'],
  };

  const clean = (path) => String(path).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '');
  const same = (a, b) => S.samePath(a, b);

  async function text(fs, file) {
    try { return await fs.readFile(file, 'utf8'); } catch { return ''; }
  }
  async function json(fs, file) {
    try { return JSON.parse(await text(fs, file)) || {}; } catch { return {}; }
  }

  /* The project folders each tool has recorded, as written in its own files. Nothing is checked on disk here. */
  async function registered(fs, home) {
    let codex = [];
    try { codex = Object.keys(Toml.parse(await text(fs, '~/.codex/config.toml')).data.projects || {}); } catch { /* unreadable: no projects */ }
    const own = (list) => list.filter((p) => !home || !same(p, home));
    return {
      claude: own(Object.keys((await json(fs, '~/.claude.json')).projects || {})),
      codex: own(codex),
      antigravity: own(Object.keys((await json(fs, '~/.gemini/projects.json')).projects || {})),
    };
  }

  /* For each project path: the tools that know it (known) or that have their own folder in it (folder). */
  async function tag(fs, paths, known) {
    const out = {};
    for (const path of paths) {
      const tags = [];
      for (const agent of A.AGENTS) {
        /* A tool that wrote the exact spelling of another project is not credited to this one. */
        const claims = (p) => (paths.some((other) => S.tidy(other) === S.tidy(p)) ? S.tidy(p) === S.tidy(path) : same(p, path));
        const isKnown = (known[agent.id] || []).some(claims);
        let hasFolder = false;
        for (const marker of MARKERS[agent.id] || []) {
          if (await fs.exists(path + '/' + marker)) { hasFolder = true; break; }
        }
        if (isKnown || hasFolder) tags.push({ id: agent.id, known: isKnown, folder: hasFolder });
      }
      out[path] = tags;
    }
    return out;
  }

  const SOURCE_NAMES = { upload: 'Your uploads', directory: 'Plugin directory', marketplace: 'Marketplace' };

  async function codexPlugins(fs) {
    try {
      const plugins = Toml.parse(await text(fs, '~/.codex/config.toml')).data.plugins || {};
      return Object.entries(plugins).map(([id, value]) => {
        const [name, from] = id.split('@');
        return { name, from: from || 'Codex', on: !(value && value.enabled === false) };
      });
    } catch { return []; }
  }

  async function antigravityPlugins(fs) {
    const found = new Map();
    const configured = (await json(fs, '~/.gemini/config/config.json')).plugins || {};
    for (const [name, value] of Object.entries(configured)) found.set(name, { name, from: 'Antigravity', on: !(value && value.enabled === false) });
    try {
      for (const entry of await fs.readdir('~/.gemini/config/plugins')) {
        if (!found.has(entry.name)) found.set(entry.name, { name: entry.name, from: 'Antigravity', on: null });
      }
    } catch { /* no plugin folder */ }
    return [...found.values()];
  }

  /*
   * found: the Claude Code scan. tags: the result of tag(). short: turns a path into a display path.
   * Skills and servers are the global ones; project-level ones are on the other screens.
   */
  async function overview(fs, found, tags, short = (p) => p) {
    const scope = await A.scanScope(fs, found, null, false);
    const servers = M.view(await M.scan(fs, null));
    const claudePlugins = found.items.filter((i) => i.kind === 'plugin').map((i) => ({
      name: i.name, from: SOURCE_NAMES[i.source] || i.source, on: S.effective(found, i, null) !== 'off', skills: i.skills.length,
    }));

    const pluginsFor = { claude: claudePlugins, codex: await codexPlugins(fs), antigravity: await antigravityPlugins(fs) };
    const agents = [];
    for (const agent of A.AGENTS) {
      const detected = scope.present.includes(agent.id);
      const skills = scope.rows.map((row) => ({ name: row.name, ...A.status(scope, row, agent.id) })).filter((s) => s.how)
        .map((s) => ({ name: s.name, how: s.how, off: !!s.off }));
      const mcp = ['claude', 'codex', 'antigravity'].includes(agent.id)
        ? servers.rows.filter((r) => (r.cells[agent.id] || []).length).map((r) => {
          const cell = r.cells[agent.id][0];
          return { name: r.name, off: !!cell.off, transport: cell.transport };
        })
        : null;
      const projects = found.projects.filter((p) => (tags[p.path] || []).some((t) => t.id === agent.id)).map((p) => {
        const tagged = tags[p.path].find((t) => t.id === agent.id);
        return { path: p.path, name: p.name, known: tagged.known, folder: tagged.folder };
      });
      agents.push({ id: agent.id, name: agent.name, detected, skills, plugins: pluginsFor[agent.id] || null, mcp, projects });
    }

    return {
      agents,
      projects: found.projects.map((p) => ({ path: p.path, name: p.name, where: short(p.path), agents: tags[p.path] || [] })),
    };
  }

  const api = { MARKERS, registered, tag, overview };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Inventory = api;
})(this);
