/* The one API the screen talks to. The local server and the installed app both use it. */
(function (root) {
  const node = typeof require !== 'undefined';
  const S = node ? require('./core.js') : root.Core;
  const A = node ? require('./agents.js') : root.Agents;
  const M = node ? require('./mcp.js') : root.Mcp;
  const I = node ? require('./inventory.js') : root.Inventory;

  const MODES = ['on', 'off', 'name-only', 'user-invocable-only', 'inherit'];
  const clip = (text, length = 240) => (text.length > length ? text.slice(0, length - 3) + '...' : text);

  /* env: { fs, exec, platform, home } */
  function create(env) {
    let extra = [];
    let counter = 0;
    const plans = new Map();
    const history = [];

    S.setPlatform(env.platform);
    const home = String(env.home || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const homePattern = home && new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), env.platform === 'win32' ? 'gi' : 'g');
    const short = (text) => (homePattern ? String(text).replace(homePattern, '~') : String(text));

    /* Folders any of the tools has opened are listed too, with the tools that know each one. */
    async function scanned() {
      const known = await I.registered(env.fs, home);
      const found = await S.scan(env.fs, [...extra, ...known.codex, ...known.antigravity], { home });
      Object.defineProperty(found, 'known', { value: known });
      return found;
    }
    async function tags(found) {
      return I.tag(env.fs, found.projects.map((p) => p.path), found.known);
    }
    function knownProject(state, path) {
      if (!path) return null;
      const hit = state.projects.find((p) => S.samePath(p.path, path));
      if (!hit) throw new Error('That project folder is not on the list.');
      return hit.path;
    }
    /* atomic: a failed undo changed nothing, so it stays in the list to be tried again. */
    const remember = (label, run, atomic = false) => {
      history.push({ label, run, atomic });
      if (history.length > 30) history.shift();
    };

    async function state(args = {}) {
      if (Array.isArray(args.extra)) extra = args.extra.filter((p) => typeof p === 'string').slice(0, 100);
      const found = await scanned();
      const by = await tags(found);
      const projects = found.projects.map((p) => ({ ...p, agents: by[p.path] }));
      return { ...found, projects, problems: found.problems.map(short), undo: history.length ? history[history.length - 1].label : null };
    }

    async function overview() {
      const found = await scanned();
      const view = await I.overview(env.fs, found, await tags(found), short);
      for (const agent of view.agents) for (const project of agent.projects) delete project.path;
      return view;
    }

    /* changes: [{ id, project, mode }] */
    async function apply({ changes, label }) {
      const found = await scanned();
      const resolved = changes.map(({ id, project, mode }) => {
        const item = found.items.find((i) => i.id === id);
        if (!item) throw new Error('That item is no longer installed. Reload and try again.');
        if (!MODES.includes(mode)) throw new Error('Unknown setting.');
        if (item.required) throw new Error(item.name + ' is required by your organisation.');
        return { item, project: knownProject(found, project), mode };
      });
      const inverse = resolved.map(({ item, project }) => {
        const settings = project ? found.projects.find((p) => p.path === project).local : found.user;
        return { item, project, mode: S.modeIn(settings, item) || (project ? 'inherit' : 'on') };
      });
      await S.apply(env.fs, resolved);

      /* Undo only goes ahead if each setting still holds what this change wrote. */
      const now = await scanned();
      const settingsOf = (path) => (path ? now.projects.find((p) => S.samePath(p.path, path)).local : now.user);
      const wrote = resolved.map(({ item, project }) => ({ item, project, mode: S.modeIn(settingsOf(project), item) }));
      remember(String(label || 'the last switch change').slice(0, 120), async () => {
        const fresh = await scanned();
        for (const { item, project, mode } of wrote) {
          const settings = project ? (fresh.projects.find((p) => S.samePath(p.path, project)) || {}).local : fresh.user;
          if (!settings || S.modeIn(settings, item) !== mode) {
            throw Object.assign(new Error(`${item.name} was changed outside Loadout after this switch, so Undo left it alone.`), { conflict: true });
          }
        }
        await S.apply(env.fs, inverse);
      }, true);
      return state();
    }

    async function skillScope(found, project, cloud) {
      return A.scanScope(env.fs, found, knownProject(found, project), !!cloud && !project);
    }

    async function skills({ project, cloud }) {
      const scope = await skillScope(await scanned(), project, cloud);
      const repeated = scope.rows.filter((r) => A.separateCopies(r) > 1);
      return {
        project: scope.project,
        present: scope.present.map((id) => ({ id, name: A.AGENTS.find((a) => a.id === id).name })),
        repeated: repeated.length,
        identical: repeated.filter((r) => !A.copiesDiffer(r)).length,
        rows: scope.rows.map((row) => ({
          name: row.name,
          description: clip(row.description || ''),
          shared: !!row.copies.shared,
          cells: Object.fromEntries(scope.present.map((id) => [id, A.status(scope, row, id)])),
          places: [
            ...Object.entries(row.copies).flatMap(([loc, copies]) => copies.map((c) => ({ at: loc, path: short(c.path), link: c.link }))),
            ...(row.cloud ? [{ at: 'claude.ai', path: short(row.cloud.path), link: false }] : []),
          ],
          actions: A.actions(scope, row),
        })),
      };
    }

    async function mcp({ project }) {
      const found = await scanned();
      const view = M.view(await M.scan(env.fs, knownProject(found, project)));
      view.problems = view.problems.map(short);
      for (const row of view.rows) {
        for (const list of Object.values(row.cells)) for (const cell of list) { cell.file = short(cell.file); cell.summary = short(cell.summary); }
      }
      return view;
    }

    /* Nothing runs here: the steps are kept until the same id comes back to run(). */
    async function plan({ intent, cloud }) {
      const found = await scanned();
      const project = knownProject(found, intent.project);
      let result;
      if (intent.kind === 'mcp') {
        result = M.plan(await M.scan(env.fs, project), intent);
      } else {
        if (intent.action === 'move') knownProject(found, intent.to);
        result = A.plan(await skillScope(found, project, cloud), intent);
      }
      const id = 'plan-' + (++counter) + '-' + Date.now().toString(36);
      plans.set(id, { kind: intent.kind, title: result.title, steps: result.steps });
      if (plans.size > 20) plans.delete(plans.keys().next().value);
      return {
        id, title: result.title, note: result.note || null, warnings: (result.warnings || []).map(short),
        lines: result.steps.map((step) => short((intent.kind === 'mcp' ? M : A).describe(step))),
      };
    }

    async function run({ id }) {
      const planned = plans.get(id);
      if (!planned) throw new Error('That list of steps has expired. Open it again.');
      plans.delete(id);
      if (planned.kind === 'mcp') {
        const inverse = [];
        try {
          for (const step of planned.steps) inverse.unshift(await M.runStep(env.fs, step));
        } finally {
          if (inverse.length) remember(planned.title, async () => { for (const step of inverse) await M.runStep(env.fs, step); });
        }
      } else {
        const inverse = await A.run(env, planned.steps);
        /* Moved and linked folders are kept in the backup folder; only switches can be undone here. */
        if (inverse.length === planned.steps.length) remember(planned.title, () => A.run(env, inverse));
      }
      return { done: planned.steps.length };
    }

    async function undo() {
      const last = history[history.length - 1];
      if (!last) throw new Error('There is nothing to undo.');
      try {
        await last.run();
      } catch (error) {
        /* A switch undo that failed changed nothing, so keep it to retry, unless it can never apply. */
        if (!last.atomic || error.conflict) history.pop();
        throw error;
      }
      history.pop();
      return { undone: last.label };
    }

    async function addProject({ path }) {
      const clean = String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
      if (!clean || !(await env.fs.exists(clean))) throw new Error('No folder at ' + clean);
      extra = [...new Set([...extra, clean])];
      return { extra };
    }

    return { state, overview, apply, skills, mcp, plan, run, undo, addProject };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Controller = api;
})(this);
