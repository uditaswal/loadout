/* The one API the screen talks to. The local server and the installed app both use it. */
(function (root) {
  const node = typeof require !== 'undefined';
  const S = node ? require('./core.js') : root.Core;
  const A = node ? require('./agents.js') : root.Agents;
  const M = node ? require('./mcp.js') : root.Mcp;
  const I = node ? require('./inventory.js') : root.Inventory;

  const MODES = ['on', 'off', 'name-only', 'user-invocable-only', 'inherit'];
  const clip = (text, length = 240) => (text.length > length ? text.slice(0, length - 3) + '...' : text);

  /* env: { fs, exec, platform, home }
     options.only: one project folder. The controller then reads and changes nothing that belongs elsewhere:
     no global switches, no other project, whatever the caller asks. */
  function create(env, options = {}) {
    const only = options.only ? S.tidy(options.only) : null;
    let extra = [];
    let counter = 0;
    const plans = new Map();
    const history = [];

    S.setPlatform(env.platform);
    const home = String(env.home || '').replace(/\\/g, '/').replace(/\/+$/, '');
    /* Windows writes the same folder with either slash. */
    const homePattern = home && new RegExp(home.split('/').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]'), env.platform === 'win32' ? 'gi' : 'g');
    const short = (text) => (homePattern ? String(text).replace(homePattern, '~') : String(text));

    /* Folders any of the tools has opened are listed too, with the tools that know each one. */
    async function scanned({ projectsOnly = false } = {}) {
      const known = await I.registered(env.fs, home);
      /* Without this, a deleted folder could be answered by one spelled the same but for its case. */
      if (only && !(await S.isFolder(env.fs, only))) throw new Error('The folder this page was opened for is no longer there: ' + only);
      const found = await S.scan(env.fs, [...extra, ...known.codex, ...known.antigravity], { home, explicit: extra, only, projectsOnly });
      Object.defineProperty(found, 'known', { value: known });
      return found;
    }
    function lockedProject(found) {
      const hit = S.findPath(found.projects, only, (p) => p.path);
      if (!hit) throw new Error('The folder this page was opened for is no longer there: ' + only);
      return hit;
    }
    /* The project a call is about. A locked controller accepts its own folder and nothing else. */
    function targetOf(found, path) {
      if (!only) return knownProject(found, path);
      const { name, path: mine } = lockedProject(found);
      if (!path || !S.findPath([mine], path)) throw new Error(`This page only controls ${name}. Run \`loadout ui --all\` to change other things.`);
      return mine;
    }
    /* A link inside the locked folder must not carry a write outside it. A file that is rewritten is followed to
       where it really is; a folder that is created or moved away is judged by the folder that holds it. */
    async function confined(path, rewrites) {
      const parent = (p) => p.slice(0, p.lastIndexOf('/'));
      const real = async (p) => S.fold(await env.fs.realpath(p));
      let at = rewrites && (await env.fs.exists(path)) ? path : parent(path);
      while (at.includes('/') && !(await env.fs.exists(at))) at = parent(at);
      const [target, root] = await Promise.all([real(at), real(only)]);
      if (target !== root && !target.startsWith(root + '/')) {
        throw new Error(`${short(path)} leads outside this folder through a link, so it was left alone.`);
      }
    }
    /* A link inside a skill that points elsewhere would be followed, and the files behind it copied into the folder. */
    async function noLinksOut(dir, root) {
      for (const entry of await env.fs.readdir(dir)) {
        const path = dir + '/' + entry.name;
        if (entry.isSymbolicLink) {
          let target = null;
          try { target = S.fold(await env.fs.realpath(path)); } catch { continue; } // leads nowhere, so nothing is copied
          if (target !== root && !target.startsWith(root + '/')) throw new Error(`${short(path)} is a link that leads outside its skill, so the skill was not copied.`);
        } else if (entry.isDirectory) await noLinksOut(path, root);
      }
    }
    /* Claude Code keeps some per-project server settings in ~/.claude.json, under the project's own key. */
    async function confineStep(step) {
      if (step.type === 'mcp-add' || step.type === 'mcp-remove' || step.type === 'mcp-toggle') {
        if (step.file === '~/.claude.json' && (step.where === 'local' || step.where === 'list')) return;
        return confined(step.file, true);
      }
      if (step.type === 'copy') {
        await noLinksOut(step.from, S.fold(await env.fs.realpath(step.from)));
        return confined(step.to, false);
      }
      if (step.type === 'link' || step.type === 'stash') return confined(step.path, false);
      if (step.agent === 'claude') return confined(S.localFile(step.project), true);
      if (step.agent === 'antigravity') return confined(step.project + '/.agents/skills.json', true);
      throw new Error('That switch is global, so it cannot be changed from a folder page.');
    }
    async function tags(found) {
      return I.tag(env.fs, found.projects.map((p) => p.path), found.known);
    }
    function knownProject(state, path) {
      if (!path) return null;
      const hit = S.findPath(state.projects, path, (p) => p.path);
      if (!hit) throw new Error('That project folder is not on the list.');
      return hit.path;
    }
    /* atomic: a failed undo changed nothing, so it stays in the list to be tried again.
       check: what a folder page must confirm again, just before the undo writes. */
    const remember = (label, run, { atomic = false, check = null } = {}) => {
      history.push({ label, run, atomic, check });
      if (history.length > 30) history.shift();
    };

    async function state(args = {}) {
      if (!only && Array.isArray(args.extra)) extra = args.extra.filter((p) => typeof p === 'string').slice(0, 100);
      const found = await scanned();
      const by = await tags(found);
      const projects = found.projects.map((p) => ({ ...p, agents: by[p.path] }));
      const hit = only && lockedProject(found);
      const lock = hit ? { name: hit.name, path: hit.path } : null;
      return { ...found, projects, lock, problems: found.problems.map(short), undo: history.length ? history[history.length - 1].label : null };
    }

    async function overview() {
      if (only) throw new Error('The overview covers every project, so a folder page does not have it.');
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
        /* Removing an entry is always allowed: it is how a stale switch on a required item is cleared. */
        if (item.required && mode !== 'inherit') throw new Error(item.name + ' is required by your organisation.');
        return { item, project: targetOf(found, project), mode };
      });
      const check = only ? () => confined(S.localFile(lockedProject(found).path), true) : null;
      if (check && resolved.length) await check();
      /* The write reports the exact entry before and after. Undo puts the first back, and only while the second is still there. */
      const { effects } = await S.apply(env.fs, resolved);
      /* Last change first: the same item may have been switched twice in one batch. */
      const inverse = effects.map((e) => ({ item: e.item, project: e.project, raw: e.before, expect: e.after })).reverse();
      remember(String(label || 'the last switch change').slice(0, 120), () => S.apply(env.fs, inverse), { atomic: true, check });
      return state();
    }

    async function skillScope(found, project, cloud) {
      return A.scanScope(env.fs, found, targetOf(found, project), !!cloud && !project);
    }

    async function skills({ project, cloud }) {
      const scope = await skillScope(await scanned(), project, cloud);
      const repeated = scope.rows.filter((r) => A.separateCopies(r) > 1);
      return {
        project: scope.project,
        present: scope.present.map((id) => { const a = A.AGENTS.find((x) => x.id === id); return { id, name: a.name, inProjects: !!a.project.length }; }),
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
      const found = await scanned({ projectsOnly: true }); // only to check the folder is on the list
      const view = M.view(await M.scan(env.fs, targetOf(found, project)));
      view.problems = view.problems.map(short);
      for (const row of view.rows) {
        for (const list of Object.values(row.cells)) for (const cell of list) { cell.file = short(cell.file); cell.summary = short(cell.summary); }
      }
      return view;
    }

    /* Nothing runs here: the steps are kept until the same id comes back to run(). */
    async function plan({ intent, cloud }) {
      const found = await scanned();
      const project = targetOf(found, intent.project);
      if (only && intent.action === 'move') throw new Error('Moving a skill changes the global folders, so a folder page cannot do it.');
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
      /* Checked again when it runs: links may have appeared since the steps were listed. */
      const confineAll = only ? async (steps) => { for (const step of steps) await confineStep(step); } : null;
      if (confineAll) await confineAll(planned.steps);
      if (planned.kind === 'mcp') {
        const inverse = [];
        try {
          for (const step of planned.steps) inverse.unshift(await M.runStep(env.fs, step));
        } finally {
          if (inverse.length) {
            remember(planned.title, async () => { for (const step of inverse) await M.runStep(env.fs, step); }, { check: confineAll && (() => confineAll(inverse)) });
          }
        }
      } else {
        const inverse = await A.run(env, planned.steps);
        /* Moved and linked folders are kept in the backup folder; only switches can be undone here. */
        if (inverse.length === planned.steps.length) remember(planned.title, () => A.run(env, inverse), { check: confineAll && (() => confineAll(inverse)) });
      }
      return { done: planned.steps.length };
    }

    async function undo() {
      const last = history[history.length - 1];
      if (!last) throw new Error('There is nothing to undo.');
      if (last.check) await last.check();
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
      if (only) throw new Error('This page is limited to one folder, so no other can be added.');
      const clean = String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
      if (!clean || !(await S.isFolder(env.fs, clean))) throw new Error('No folder at ' + clean);
      extra = [...new Set([...extra, clean])];
      return { extra };
    }

    return { home, state, overview, apply, skills, mcp, plan, run, undo, addProject };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Controller = api;
})(this);
