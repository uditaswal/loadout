/* The screen. It only draws what the controller returns and sends back what was clicked. */
(() => {
  const $ = (id) => document.getElementById(id);
  const SOURCES = { upload: 'Your uploads', directory: 'Plugin directory', account: 'claude.ai skills', personal: 'Your skills folder', marketplace: 'Marketplace', project: 'Project folder' };
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is optional */ } };

  const snapshot = JSON.parse($('snapshot').textContent);
  let call = null;             // (method, args) => Promise, set by connect()
  let live = false;            // false while showing a saved snapshot
  let state = null;            // what the screen shows: the saved settings plus any unsaved switches
  let saved = null;            // what is in the files
  let savedNote = '';          // said after a save, until the next switch
  const draft = new Map();     // unsaved Claude Code switches
  const serverDraft = new Map(); // unsaved MCP server switches
  let view = read('loadout.view', 'overview');
  if (!['overview', 'skills', 'map', 'agents', 'mcp', 'guide'].includes(view)) view = 'overview';
  let agentFilter = read('loadout.agent', '');
  let wantProject = null;      // set when a link jumps to one project, used by the next draw
  let wantScope = null;
  let openRow = null;
  let sourceFilter = '';
  let busy = false;
  const selected = new Set();
  const picked = new Set();     // skill names ticked under Skill sharing
  const send = { move: false, from: 'claude', to: 'antigravity' };
  const cache = new Map();     // per-view scans, cleared after any change
  const pending = new Map();   // snapshot mode only

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'onclick' || key === 'onchange') node[key] = value;
      else if (key === 'checked' || key === 'disabled') node[key] = value;
      else if (value !== null && value !== undefined) node.setAttribute(key, value);
    }
    node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }
  const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
  const swatch = (source) => el('span', { class: 'swatch', style: `background:var(--${source})`, title: SOURCES[source], role: 'img', 'aria-label': SOURCES[source] });

  /* ---- Claude Code settings, as the page sees them ---- */
  const modeIn = (settings, item) => window.Core.modeIn(settings, item);
  const effective = (item, project) => {
    if (item.project && (!project || project.path !== item.project)) return 'absent';
    return (project && (modeIn(project.local, item) || modeIn(project.shared, item))) || modeIn(state.user, item) || 'on';
  };
  const isLoaded = (mode) => mode === 'on' || mode === 'name-only';
  const cost = (item, mode) => {
    if (mode === 'on') return item.tokens;
    return mode === 'name-only' ? item.skills.reduce((n, s) => n + Math.ceil(s.name.length / 4), 0) : 0;
  };
  const current = () => state.projects.find((p) => p.path === $('project').value) || null;
  /* Set when the app was opened for one folder. The server refuses everything else; the page just does not offer it. */
  const locked = () => (state && state.lock) || null;
  const scopePath = () => (locked() ? locked().path : $('scope').value || null);

  /* ---- tools and their projects ---- */
  const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', windsurf: 'Windsurf', copilot: 'Copilot' };
  const AGENT_ORDER = Object.keys(AGENT_NAMES);
  const visibleProjects = () => state.projects.filter((p) => !agentFilter || p.agents.some((t) => t.id === agentFilter));
  const projectLabel = (p) => (p.agents.length ? `${p.name} (${p.agents.map((t) => AGENT_NAMES[t.id]).join(', ')})` : p.name);

  function agentChips() {
    const ids = AGENT_ORDER.filter((id) => state.projects.some((p) => p.agents.some((t) => t.id === id)));
    if (agentFilter && !ids.includes(agentFilter)) agentFilter = '';
    $('agentLabel').hidden = ids.length < 2;
    const choices = [['', 'All', state.projects.length], ...ids.map((id) => [id, AGENT_NAMES[id], state.projects.filter((p) => p.agents.some((t) => t.id === id)).length])];
    $('agentFilter').replaceChildren(...choices.map(([id, name, n]) => el('button', {
      'aria-pressed': String(agentFilter === id), title: count(n, 'project'),
      onclick: () => { agentFilter = id; write('loadout.agent', id); openRow = null; render(); },
    }, `${name} ${n}`)));
  }

  function jump(to, project) {
    if (project) {
      if (!visibleProjects().some((p) => p.path === project)) { agentFilter = ''; write('loadout.agent', ''); }
      if (to === 'skills') { wantProject = project; write('loadout.project', project); } else wantScope = project;
    }
    view = to;
    write('loadout.view', to);
    openRow = null;
    render();
  }

  /* ---- talking to the controller ---- */
  function fail(error) {
    $('errorText').textContent = error.message || String(error);
    $('error').hidden = false;
  }
  async function guard(work) {
    if (busy) return;
    busy = true;
    $('error').hidden = true;
    try { await work(); } catch (error) { fail(error); }
    busy = false;
    render();
  }
  function showDraft() {
    for (const [key, c] of draft) {
      if (!saved.items.some((i) => i.id === c.item.id) || (c.project && !saved.projects.some((p) => p.path === c.project))) draft.delete(key);
    }
    state = draft.size ? structuredClone(saved) : saved;
    for (const c of draft.values()) window.Core.switchIn(state, c);
  }
  async function refresh() {
    cache.clear();
    saved = await call('state', { extra: read('loadout.extra', []) });
    showDraft();
  }

  const wire = (changes) => changes.map(({ item, project, mode }) => ({ id: item.id, project, mode }));
  function change(changes, label) {
    if (!changes.length || busy) return;
    /* A saved snapshot cannot write anyway: it lists the changes to copy instead. */
    if (!live) {
      return guard(async () => { saved = await call('apply', { changes: wire(changes), label }); showDraft(); cache.clear(); });
    }
    savedNote = '';
    window.Core.draftSwitches(saved, draft, changes);
    showDraft();
    render();
  }
  const unsaved = () => draft.size + serverDraft.size;
  function save() {
    return guard(async () => {
      const total = unsaved();
      try {
        if (draft.size) {
          await call('apply', { changes: wire([...draft.values()]), label: count(draft.size, 'saved switch', 'saved switches') });
          draft.clear();
        }
        for (const [key, intent] of serverDraft) {
          const plan = await call('plan', { intent });
          await call('run', { id: plan.id });
          serverDraft.delete(key);
        }
        savedNote = `Saved ${count(total, 'change')}.`;
      } finally {
        await refresh();
      }
    });
  }
  function discard() {
    draft.clear();
    serverDraft.clear();
    showDraft();
    render();
  }
  /* The change that makes one project follow the Everywhere mode. A project whose shared settings say otherwise
     needs an entry of its own; any other just loses the one it has. */
  function follow(item, project, mode) {
    const shared = modeIn(project.shared, item);
    if (shared && isLoaded(shared) !== isLoaded(mode)) return [{ item, project: project.path, mode }];
    return modeIn(project.local, item) ? [{ item, project: project.path, mode: 'inherit' }] : [];
  }
  /* Off everywhere, on in this one project. */
  function onlyHere(item, project) {
    const others = state.projects.filter((p) => p.path !== project.path);
    return [{ item, project: null, mode: 'off' }, { item, project: project.path, mode: 'on' }, ...others.flatMap((p) => follow(item, p, 'off'))];
  }
  function everywhere(item, mode) {
    return [{ item, project: null, mode }, ...state.projects.flatMap((p) => follow(item, p, mode))];
  }

  /* ---- file changes: list the steps first, run them after a yes ---- */
  async function propose(intent) {
    $('error').hidden = true;
    try {
      const plan = await call('plan', { intent, cloud: $('cloud').checked });
      $('planTitle').textContent = plan.title;
      $('planSteps').replaceChildren(...plan.lines.map((line) => el('li', {}, line)));
      $('planWarnings').replaceChildren(...plan.warnings.map((text) => el('li', {}, text)));
      $('planNote').textContent = plan.note || 'Files that are replaced or moved are kept as backups.';
      $('planRun').disabled = !plan.lines.length;
      $('planRun').onclick = () => {
        $('planRun').disabled = true;
        guard(async () => {
          try { await call('run', { id: plan.id }); picked.clear(); } finally { $('plan').close(); await refresh(); }
        });
      };
      $('plan').showModal();
    } catch (error) { fail(error); }
  }
  /* A server switch waits for Save like any other. Flipping it back drops it. */
  function flip(intent) {
    if (busy) return;
    const key = JSON.stringify(intent);
    savedNote = '';
    if (!serverDraft.delete(key)) serverDraft.set(key, intent);
    render();
  }

  function scoped(method, args) {
    const key = method + '|' + JSON.stringify(args);
    if (!cache.has(key)) cache.set(key, call(method, args));
    return cache.get(key);
  }

  /* ---- shared pieces ---- */
  const headline = (title, finding) => {
    $('headline').textContent = title;
    $('finding').textContent = finding || '';
  };
  const switchFor = (label, mode, onclick, disabled) => el('button', {
    class: 'switch', role: 'switch', 'aria-label': label, title: label, disabled: !!disabled, onclick,
    'aria-checked': mode === 'on' ? 'true' : mode === 'off' ? 'false' : 'mixed',
  });
  const segment = (label, options, value, choose) => el('span', { class: 'seg', role: 'group', 'aria-label': label },
    options.map(([mode, text, hint]) => el('button', { 'aria-pressed': String(value === mode), title: hint, onclick: () => choose(mode) }, text)));
  const toggleOpen = (name) => () => { openRow = openRow === name ? null : name; render(); };
  const nameButton = (key, text, title) => el('button', { class: 'name', 'aria-expanded': String(openRow === key), title, onclick: toggleOpen(key) }, text);
  const emptyRow = (columns, text) => el('tr', {}, el('td', { colspan: columns, class: 'empty' }, text));
  const table = (className, head, body) => el('table', { class: className }, el('thead', {}, el('tr', {}, head)), el('tbody', {}, body));
  const query = () => $('search').value.trim().toLowerCase();

  /* ---- Skills view ---- */
  const ON = ['on', 'On', 'Claude sees it and can use it'];
  const OFF = ['off', 'Off', 'Not loaded'];
  const SLASH = ['user-invocable-only', 'Slash only', 'Costs no context. You run it by typing /name'];
  const NAME = ['name-only', 'Name only', 'Claude sees the name without the description'];
  const AUTO = ['inherit', 'Auto', 'Follow the Everywhere setting'];
  const choices = (item) => (item.kind === 'skill' ? [ON, NAME, SLASH, OFF] : [ON, OFF]);
  const modeWord = { 'name-only': 'name only', 'user-invocable-only': 'slash only' };

  function visibleItems() {
    const project = current();
    const words = query();
    return state.items
      .filter((i) => !sourceFilter || i.source === sourceFilter)
      .filter((i) => !i.project || view === 'map' || (project && i.project === project.path))
      .filter((i) => !words || (i.name + ' ' + i.description + ' ' + i.skills.map((s) => s.name).join(' ')).toLowerCase().includes(words))
      .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  }

  function whereItLoads(item) {
    if (item.project) return 'Only in ' + item.project.split('/').pop();
    const on = state.projects.filter((p) => isLoaded(effective(item, p)));
    const names = (list) => list.map((p) => p.name).join(', ');
    if (isLoaded(effective(item, null))) {
      const off = state.projects.filter((p) => !on.includes(p));
      return off.length ? 'Everywhere except ' + names(off) : '';
    }
    return on.length ? 'Only in ' + names(on) : 'Loads nowhere';
  }

  function itemDetail(item, project) {
    const global = modeIn(state.user, item) || 'on';
    const local = project ? modeIn(project.local, item) || 'inherit' : 'inherit';
    return el('tr', { class: 'detail' }, el('td', { colspan: locked() ? 5 : 6 }, el('div', { class: 'inner' },
      el('p', {}, item.description || 'No description.'),
      el('p', { class: 'meta' }, SOURCES[item.source] + (item.mcp ? '. Also adds an MCP server, which goes when the plugin is off.' : '.')),
      item.skills.length > 1 ? el('div', { class: 'chips' }, item.skills.map((s) => el('span', { class: 'chip', title: 'Estimated tokens' }, `${s.name} ${s.tokens}`))) : null,
      item.kind === 'skill' && !item.project && !locked() ? el('div', { class: 'actions' }, el('span', {}, 'Everywhere'),
        segment(item.name + ' everywhere', choices(item), global, (mode) => change([{ item, project: null, mode }], `${item.name} everywhere`))) : null,
      project && !item.required ? el('div', { class: 'actions' }, el('span', {}, 'In ' + project.name),
        segment(item.name + ' in ' + project.name, [AUTO, ...choices(item)], local, (mode) => change([{ item, project: project.path, mode }], `${item.name} in ${project.name}`))) : null,
      project && !item.project && !item.required && !locked() ? el('div', { class: 'actions' },
        el('button', { onclick: () => change(onlyHere(item, project), `${item.name} only in ${project.name}`) }, `Keep only in ${project.name}`)) : null)));
  }

  function skillsTable() {
    const project = current();
    const items = visibleItems();
    const biggest = Math.max(1, ...state.items.map((i) => i.tokens));
    const selectable = items.filter((i) => !i.project);
    const lock = locked();
    const head = [
      lock ? null : el('th', { class: 'fit' }, el('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: selectable.length > 0 && selectable.every((i) => selected.has(i.id)), onchange: (e) => {
        for (const i of selectable) e.target.checked ? selected.add(i.id) : selected.delete(i.id);
        render();
      } })),
      el('th', {}, 'Skill or plugin'), el('th', { class: 'fit num' }, 'Tokens'), el('th', { class: 'fit' }, lock ? 'By default' : 'Everywhere'),
      el('th', { class: 'fit' }, project ? 'This project' : 'Project'), el('th', { class: 'fit wide' }, ''),
    ].filter(Boolean);
    const body = items.flatMap((item) => {
      const global = modeIn(state.user, item) || 'on';
      const local = project ? modeIn(project.local, item) || 'inherit' : 'inherit';
      const shared = project && modeIn(project.shared, item);
      const where = lock ? '' : whereItLoads(item);
      const row = el('tr', {},
        lock ? null : el('td', { class: 'fit' }, item.project ? null : el('input', { type: 'checkbox', 'aria-label': 'Select ' + item.name, checked: selected.has(item.id), onchange: (e) => {
          e.target.checked ? selected.add(item.id) : selected.delete(item.id); render();
        } })),
        el('td', {},
          el('div', { class: 'title' }, swatch(item.source), nameButton(item.id, item.name, item.description),
            item.skills.length > 1 ? el('span', { class: 'meta' }, item.skills.length + ' skills') : null,
            item.mcp ? el('span', { class: 'meta' }, 'MCP') : null),
          where ? el('div', { class: 'sub accent' }, where) : null,
          shared && local === 'inherit' ? el('div', { class: 'sub' }, 'Shared project settings say ' + shared) : null),
        el('td', { class: 'fit num' }, el('div', { class: 'cost' },
          el('span', { class: 'wide' }, el('i', { style: `width:${(item.tokens / biggest) * 100}%;background:var(--${item.source})` })),
          el('b', {}, item.tokens.toLocaleString()))),
        el('td', { class: 'fit' }, item.project ? el('span', { class: 'meta' }, 'project only')
          : item.required ? el('span', { class: 'meta' }, 'required by your org')
          : lock ? el('span', { class: 'meta' }, modeWord[global] || global)
          : el('span', {}, switchFor(`${item.name} everywhere`, global, () => change([{ item, project: null, mode: global === 'on' ? 'off' : 'on' }], `${item.name} everywhere`)),
            modeWord[global] ? el('span', { class: 'state' }, modeWord[global]) : null)),
        el('td', { class: 'fit' }, !project || item.required ? null
          : el('span', {}, segment(`${item.name} in ${project.name}`, [AUTO, ON, OFF], local, (mode) => change([{ item, project: project.path, mode }], `${item.name} in ${project.name}`)),
            modeWord[local] ? el('span', { class: 'state' }, modeWord[local]) : null)),
        el('td', { class: 'fit wide' }, project && !item.project && !item.required && !lock
          ? el('button', { class: 'small-button', title: `Off everywhere, on in ${project.name}`, onclick: () => change(onlyHere(item, project), `${item.name} only in ${project.name}`) }, 'Only here') : null));
      return openRow === item.id ? [row, itemDetail(item, project)] : [row];
    });
    if (!body.length) body.push(emptyRow(lock ? 5 : 6, state.items.length ? 'Nothing matches. Clear the search or the source filter.' : 'No skills or plugins found. Install one in Claude Code, then reload.'));
    return table('skills', head, body);
  }

  /* ---- Project map ---- */
  /* One menu per row, so keeping something to a single project does not take a click per column. */
  function rowMenu(item) {
    if (item.project || item.required) return null;
    const select = el('select', { class: 'row-menu', 'aria-label': 'Set ' + item.name + ' for all projects' },
      el('option', { value: '' }, 'Set all…'),
      el('option', { value: 'on' }, 'On everywhere'),
      el('option', { value: 'off' }, 'Off everywhere'),
      el('optgroup', { label: 'Only in' }, visibleProjects().map((p) => el('option', { value: 'only:' + p.path }, p.name))));
    select.onchange = () => {
      const value = select.value;
      const project = value.startsWith('only:') && state.projects.find((p) => p.path === value.slice(5));
      if (project) change(onlyHere(item, project), `${item.name} only in ${project.name}`);
      else if (value) change(everywhere(item, value), `${item.name} ${value} everywhere`);
    };
    return select;
  }
  /* Says where an item loads in words, naming whichever side is shorter: the exceptions or the few that have it. */
  function loadsIn(item) {
    if (item.project) return [`Only in ${item.project.split('/').pop()}, its own folder`];
    const projects = visibleProjects();
    const byDefault = isLoaded(effective(item, null));
    const on = projects.filter((p) => isLoaded(effective(item, p)));
    const off = projects.filter((p) => !on.includes(p));
    if (!off.length && byDefault) return [el('span', { class: 'muted' }, 'All projects')];
    if (!on.length && !byDefault) return ['Nowhere'];
    const named = (list) => [list.slice(0, 3).map((p) => el('span', { class: 'chip' }, p.name)), list.length > 3 ? el('span', { class: 'meta' }, `+${list.length - 3} more`) : null];
    return byDefault && off.length < on.length ? ['All except', named(off)] : on.length ? ['Only in', named(on)] : ['Only in projects not listed'];
  }
  function toggles(item) {
    const chip = (project, text) => {
      const mode = effective(item, project);
      const loaded = isLoaded(mode);
      return el('button', {
        class: 'toggle', 'aria-pressed': String(loaded), disabled: !!item.required, title: `Turn ${loaded ? 'off' : 'on'}`,
        onclick: () => change([{ item, project: project ? project.path : null, mode: loaded ? 'off' : 'on' }], `${item.name} in ${text}`),
      }, text, modeWord[mode] && mode !== 'off' ? ` (${modeWord[mode]})` : null);
    };
    return el('tr', { class: 'detail' }, el('td', { colspan: 3 }, el('div', { class: 'inner' },
      el('p', {}, item.description || 'No description.'),
      el('div', { class: 'chips' }, visibleProjects().map((p) => chip(p, p.name))),
      el('div', { class: 'actions' }, el('span', { class: 'meta' }, 'Projects with no setting of their own, including new ones:'), chip(null, 'By default')))));
  }
  function mapTable() {
    const head = [el('th', {}, 'Skill or plugin'), el('th', {}, 'Loads in'), el('th', { class: 'fit' }, '')];
    const body = visibleItems().flatMap((item) => {
      const key = 'map:' + item.id;
      const row = el('tr', {},
        el('td', { class: 'fit' }, el('div', { class: 'title' }, swatch(item.source),
          item.project ? el('b', {}, item.name) : nameButton(key, item.name, item.description))),
        el('td', {}, el('div', { class: 'loads' }, loadsIn(item))),
        el('td', { class: 'fit' }, item.project ? null : el('span', { class: 'actions' },
          el('button', { class: 'small-button choose', 'aria-expanded': String(openRow === key), onclick: toggleOpen(key) }, openRow === key ? 'Close' : 'Choose projects'),
          rowMenu(item))));
      return openRow === key && !item.project ? [row, toggles(item)] : [row];
    });
    if (!body.length) body.push(emptyRow(3, 'Nothing matches.'));
    return table('map', head, body);
  }

  /* ---- context budget ---- */
  function meter(prefix, project, scale) {
    const usable = state.items.filter((i) => !i.project || (project && i.project === project.path));
    const bySource = {};
    let tokens = 0;
    let loaded = 0;
    for (const item of usable) {
      const mode = effective(item, project);
      const used = cost(item, mode);
      tokens += used;
      bySource[item.source] = (bySource[item.source] || 0) + used;
      if (isLoaded(mode)) loaded++;
    }
    $(prefix + 'Tokens').textContent = '~' + tokens.toLocaleString();
    $(prefix + 'Count').textContent = `tokens, ${loaded} of ${usable.length} on`;
    const bar = $(prefix + 'Bar');
    /* Segments are kept between renders so a switch animates their width. */
    for (const source of Object.keys(SOURCES)) {
      const part = bar.querySelector(`[data-source="${source}"]`) || bar.appendChild(el('i', { 'data-source': source }));
      const used = bySource[source] || 0;
      part.style.width = (used / scale) * 100 + '%';
      part.style.background = `var(--${source})`;
      part.hidden = !used;
      part.title = `${SOURCES[source]}: ~${used.toLocaleString()} tokens`;
    }
    return { tokens, bySource, usable };
  }

  function budget() {
    const project = current();
    const scale = state.items.reduce((n, i) => n + (i.project ? 0 : i.tokens), 0) || 1;
    const global = meter('global', null, scale);
    const here = meter('project', project, scale);
    $('globalBar').previousElementSibling.textContent = locked() ? 'By default' : 'Every project';
    $('projectBarLabel').textContent = project ? 'In ' + project.name : 'This project';
    $('projectBarLabel').parentElement.hidden = !project;
    $('legend').replaceChildren(...Object.keys(SOURCES).filter((s) => state.items.some((i) => i.source === s)).map((source) =>
      el('button', { 'aria-pressed': String(sourceFilter === source), title: 'Show only this source', onclick: () => { sourceFilter = sourceFilter === source ? '' : source; render(); } },
        swatch(source), SOURCES[source], el('b', {}, ((project ? here : global).bySource[source] || 0).toLocaleString()))));
    return project ? here : global;
  }

  /* ---- Agents view ---- */
  const AGENT_PILLS = { differs: ['differs', 'different'], copy: ['copy', 'own copy'], linked: ['linked', 'linked'], shared: ['shared', 'from shared'], 'claude.ai': ['linked', 'claude.ai'] };
  const pill = (kind, text) => el('span', { class: 'pill ' + kind }, text);
  const agentCell = ({ how, off }) => (off ? pill('off', 'off') : !how ? pill('none', '—') : pill(...(AGENT_PILLS[how] || ['via', how])));
  const actionButtons = (actions) => actions.map((a) => el('button', { disabled: !live || !!a.blocked, title: !live ? 'Run the app to change files' : a.blocked || null, onclick: () => propose(a.intent) }, a.label));

  function skillDetail(data, row, columns) {
    const names = Object.fromEntries([...data.present.map((a) => [a.id, a.name]), ['shared', 'Shared folder'], ['claude.ai', 'claude.ai']]);
    let move = null;
    if (!data.project && state.projects.length) {
      const pick = el('select', { 'aria-label': 'Project to move into' }, state.projects.map((p) => el('option', { value: p.path }, p.name)));
      move = el('div', { class: 'actions' }, el('span', {}, 'Keep to one project'), pick,
        el('button', { disabled: !live, onclick: () => propose({ kind: 'skill', name: row.name, action: 'move', project: null, to: pick.value }) }, 'Move there'));
    }
    return el('tr', { class: 'detail' }, el('td', { colspan: columns }, el('div', { class: 'inner' },
      el('p', {}, row.description || 'No description.'),
      el('div', { class: 'where' }, row.places.map((p) => [el('span', { class: 'meta' }, names[p.at] || p.at), el('span', { class: 'mono' }, p.path + (p.link ? ' (link)' : ''))])),
      el('div', { class: 'actions' }, actionButtons(row.actions)), move)));
  }

  /* Add or move many skills between two agents at once. The steps are listed for a yes before anything happens. */
  function sendBar(data) {
    const targets = data.present.filter((a) => !data.project || a.inProjects);
    if (data.present.length < 2 || !targets.length) return null;
    if (!data.present.some((a) => a.id === send.from)) send.from = data.present[0].id;
    if (send.to === send.from || !targets.some((a) => a.id === send.to)) send.to = (targets.find((a) => a.id !== send.from) || targets[0]).id;

    const names = data.rows.filter((r) => r.cells[send.from].how && (!picked.size || picked.has(r.name))).map((r) => r.name);
    const menu = (label, list, value, choose) => {
      const select = el('select', { 'aria-label': label }, list.map(([v, text]) => el('option', { value: v }, text)));
      select.value = value;
      select.onchange = () => { choose(select.value); render(); };
      return select;
    };
    const agents = (list) => list.map((a) => [a.id, a.name]);
    return el('div', { class: 'send' },
      menu('Add or move', [['add', 'Add'], ['move', 'Move']], send.move ? 'move' : 'add', (v) => { send.move = v === 'move'; }),
      el('span', {}, picked.size ? `${names.length} selected` : `all ${count(names.length, 'skill')}`),
      el('span', {}, 'from'), menu('From agent', agents(data.present), send.from, (v) => { send.from = v; }),
      el('span', {}, 'to'), menu('To agent', agents(targets), send.to, (v) => { send.to = v; }),
      el('button', { disabled: !live || !names.length || send.from === send.to, title: live ? null : 'Run the app to change files',
        onclick: () => propose({ kind: 'skill', action: 'send', project: data.project, from: send.from, to: send.to, move: send.move, names: picked.size ? names : null }) }, 'Review steps'),
      picked.size ? el('button', { class: 'ghost', onclick: () => { picked.clear(); render(); } }, 'Clear selection') : null,
      data.project || $('cloud').checked ? null : el('span', { class: 'meta' }, 'Skills inside claude.ai plugins are listed only when you tick Include claude.ai skills.'));
  }

  function agentsView(data) {
    const words = query();
    const rows = data.rows.filter((r) => !words || (r.name + ' ' + r.description).toLowerCase().includes(words));
    const columns = data.present.length + 2;
    headline('Skills across your agents', !data.rows.length ? (data.project ? 'This project has no skills of its own yet.' : 'No skills found in any agent folder.')
      : data.repeated ? `${count(data.repeated, 'skill is', 'skills are')} copied into more than one place, ${data.repeated - data.identical} with different contents. Separate copies drift apart when you edit one.`
      : `${count(data.rows.length, 'skill')}, each with a single copy.`);
    $('shareSame').hidden = !data.identical || !live;
    $('shareSame').textContent = data.identical === 1 ? 'Share the identical one' : `Share the ${data.identical} identical ones`;
    $('shareSame').onclick = () => propose({ kind: 'skill', action: 'share-identical', project: data.project });
    for (const name of picked) if (!data.rows.some((r) => r.name === name)) picked.delete(name);
    const tick = (label, checked, onchange) => el('input', { type: 'checkbox', 'aria-label': label, checked, onchange });
    const all = tick('Select all shown', rows.length > 0 && rows.every((r) => picked.has(r.name)), (e) => {
      for (const r of rows) e.target.checked ? picked.add(r.name) : picked.delete(r.name);
      render();
    });
    const head = [el('th', {}, el('div', { class: 'title' }, all, 'Skill')), el('th', { class: 'fit' }, 'Shared folder'), data.present.map((a) => el('th', { class: 'fit' }, a.name))].flat();
    const body = rows.flatMap((row) => {
      const tr = el('tr', {},
        el('td', {}, el('div', { class: 'title' }, tick('Select ' + row.name, picked.has(row.name), (e) => {
          e.target.checked ? picked.add(row.name) : picked.delete(row.name); render();
        }), nameButton(row.name, row.name)), el('div', { class: 'desc', title: row.description }, row.description)),
        el('td', { class: 'fit' }, row.shared ? pill('copy', 'master') : pill('none', '—')),
        data.present.map((a) => el('td', { class: 'fit' }, agentCell(row.cells[a.id]))));
      return openRow === row.name ? [tr, skillDetail(data, row, columns)] : [tr];
    });
    if (!body.length) body.push(emptyRow(columns, data.rows.length ? 'Nothing matches the search.' : locked() ? 'This folder has no skills of its own.' : data.project ? 'Open a skill under Global folders and choose Move there.' : 'Nothing to show.'));
    return el('div', {}, sendBar(data), table('grid', head, body));
  }

  /* ---- MCP view ---- */
  const WHERE = { user: 'global', local: 'this project, private', project: 'project file' };
  const cellOf = (row, tool) => {
    const list = row.cells[tool] || [];
    return list.find((c) => !c.inherited && c.where === 'local') || list.find((c) => !c.inherited) || list[0];
  };

  function mcpCell(row, tool) {
    const cell = cellOf(row, tool.id);
    if (!cell) {
      const copy = row.actions.find((a) => a.tool === tool.id && a.intent.action === 'copy' && !a.blocked);
      if (!copy) return el('span', { class: 'meta', title: row.actions.find((a) => a.tool === tool.id && a.blocked)?.blocked }, 'not supported');
      return el('button', { class: 'small-button ghost', disabled: !live, title: copy.label, 'aria-label': copy.label, onclick: () => propose(copy.intent) }, 'Add');
    }
    const toggle = row.actions.find((a) => a.tool === tool.id && a.intent.action === 'toggle');
    const note = cell.inherited ? el('span', { class: 'state' }, 'global') : null;
    if (!toggle) return el('span', {}, cell.off ? pill('off', 'off') : pill('linked', 'on'), note);
    const off = serverDraft.has(JSON.stringify(toggle.intent)) ? !cell.off : cell.off;
    return el('span', {}, switchFor(toggle.label, off ? 'off' : 'on', () => flip(toggle.intent), !live), note);
  }

  function serverDetail(data, row, columns) {
    const names = Object.fromEntries(data.present.map((id) => [id, toolName(id)]));
    const places = Object.entries(row.cells).flatMap(([tool, list]) => list.map((c) => [
      el('span', { class: 'meta' }, names[tool]),
      el('div', {},
        el('div', { class: 'mono' }, c.summary),
        el('div', { class: 'meta' }, `${c.transport}, ${WHERE[c.where] || c.where}, ${c.file}` + (c.off ? ', off' : '')),
        c.env.length ? el('div', { class: 'meta' }, 'Environment: ' + c.env.join(', ')) : null,
        c.headers.length ? el('div', { class: 'meta' }, 'Headers: ' + c.headers.join(', ')) : null),
    ]));
    return el('tr', { class: 'detail' }, el('td', { colspan: columns }, el('div', { class: 'inner' },
      el('div', { class: 'where' }, places), el('div', { class: 'actions' }, actionButtons(row.actions)))));
  }

  const TOOL_NAMES = AGENT_NAMES;
  const toolName = (id) => TOOL_NAMES[id] || id;

  function mcpView(data) {
    const words = query();
    const tools = data.present.map((id) => ({ id, name: toolName(id) }));
    const rows = data.rows.filter((r) => !words || r.name.toLowerCase().includes(words));
    const lonely = data.rows.filter((r) => Object.keys(r.cells).length === 1).length;
    const differ = data.rows.filter((r) => r.differs).length;
    headline('MCP servers', !data.rows.length ? 'No MCP servers are configured here.'
      : `${count(data.rows.length, 'server')}. ${lonely} in only one tool, ${differ} set up differently between tools.`);
    if (data.problems.length) fail(new Error(data.problems.join(' ')));
    const columns = tools.length + 1;
    const head = [el('th', {}, 'Server'), tools.map((t) => el('th', { class: 'fit' }, t.name))].flat();
    const body = rows.flatMap((row) => {
      const first = Object.keys(row.cells)[0];
      const summary = cellOf(row, first).summary;
      const tr = el('tr', {},
        el('td', {}, el('div', { class: 'title' }, nameButton('mcp:' + row.name, row.name), row.differs ? pill('differs', 'differs') : null),
          el('div', { class: 'desc mono', title: summary }, summary)),
        tools.map((t) => el('td', { class: 'fit' }, mcpCell(row, t))));
      return openRow === 'mcp:' + row.name ? [tr, serverDetail(data, row, columns)] : [tr];
    });
    if (!body.length) body.push(emptyRow(columns, data.rows.length ? 'Nothing matches the search.' : 'Add a server in any of the three tools, then reload. You can copy it to the others from here.'));
    return table('grid', head, body);
  }

  /* ---- drawing ---- */
  function options(select, list, value) {
    select.replaceChildren(...list.map(([v, text]) => el('option', { value: v }, text)));
    select.value = list.some(([v]) => v === value) ? value : list[0] ? list[0][0] : '';
  }

  let drawing = 0;
  async function render() {
    if (!state) return;
    const mine = ++drawing;
    const lock = locked();
    /* These two tabs compare projects, and a folder page has only one. */
    if (lock && (view === 'overview' || view === 'map')) view = 'skills';
    if (lock) agentFilter = '';
    const claudeView = view === 'skills' || view === 'map';
    for (const button of document.querySelectorAll('.tabs button')) {
      button.hidden = !!lock && ['overview', 'map'].includes(button.dataset.view);
      button.dataset.view === view ? button.setAttribute('aria-current', 'page') : button.removeAttribute('aria-current');
    }

    agentChips();
    if (lock) $('agentLabel').hidden = true;
    $('lockNote').hidden = !lock;
    $('lockText').textContent = lock ? `This page controls only ${lock.name} (${lock.path}). Global settings and other projects are read-only here. For everything, run: loadout ui --all` : '';
    const visible = visibleProjects();
    const list = visible.map((p) => [p.path, projectLabel(p)]);
    const remembered = wantProject || $('project').value || read('loadout.project', '');
    options($('project'), list, list.some(([v]) => v === remembered) ? remembered : list[0] ? list[0][0] : '');
    options($('scope'), lock ? list : [['', 'Global'], ...list], wantScope !== null ? wantScope : $('scope').value);
    wantProject = null;
    wantScope = null;
    const guide = view === 'guide';
    $('view').classList.toggle('plain', view === 'overview' || guide);
    $('filters').hidden = view === 'overview' || guide;

    $('projectLabel').hidden = !claudeView || !list.length || !!lock;
    $('scopeLabel').hidden = claudeView || view === 'overview' || guide || !!lock;
    $('budget').hidden = !claudeView;
    $('cloudLabel').hidden = view !== 'agents' || !!scopePath();
    $('key').hidden = view !== 'agents';
    $('shareSame').hidden = true;
    $('addBox').hidden = !live || !!lock;
    $('refresh').hidden = !live;
    $('undo').hidden = !live || !state.undo;
    $('undo').title = state.undo ? 'Undo: ' + state.undo : '';
    $('savebar').hidden = !live || (!unsaved() && !savedNote);
    $('saveText').textContent = unsaved() ? count(unsaved(), 'unsaved change') : savedNote;
    $('save').hidden = $('discardDraft').hidden = !unsaved();
    $('saveUndo').hidden = !!unsaved() || !state.undo;
    $('tray').hidden = !selected.size || view !== 'skills';
    $('selected').textContent = selected.size + ' selected';
    $('pendingBox').hidden = !pending.size;
    $('pending').value = changeText();
    const project = current();
    const overridden = project ? state.items.filter((i) => modeIn(project.local, i)) : [];
    $('reset').hidden = view !== 'skills' || !overridden.length;
    $('reset').onclick = () => change(overridden.map((item) => ({ item, project: project.path, mode: 'inherit' })), `reset ${project.name}`);
    if (state.problems.length) fail(new Error(state.problems.join(' ')));

    $('footnote').textContent = guide
      ? 'Run loadout help <command> in a terminal for more about one command.'
      : view === 'overview'
      ? 'Skills counts the standalone skills in a tool\'s own global folders. Skills that arrive inside a plugin are counted with the plugin. A tool counts as found when its settings folder exists.'
      : view === 'mcp'
      ? 'Values of environment variables and headers are never shown. Servers that arrive with a Claude plugin or a claude.ai connector are not listed here. Restart a tool after changing its servers.'
      : view === 'agents'
        ? 'The shared folder is ~/.agents/skills. Codex, Cursor, Windsurf and Copilot read it; Claude Code and Antigravity get a link to it.'
        : 'Token figures are estimates from the length of each name and description. Built-in skills and MCP tool definitions are not counted; /context in a session gives the measured number. Changes apply to new sessions.';

    if (claudeView) {
      const totals = budget();
      const scroll = $('view').scrollLeft;
      $('view').replaceChildren(view === 'skills' ? skillsTable() : mapTable());
      $('view').scrollLeft = scroll;
      if (view === 'skills') {
        const loaded = totals.usable.filter((i) => isLoaded(effective(i, project))).sort((a, b) => b.tokens - a.tokens)[0];
        headline(`~${totals.tokens.toLocaleString()} tokens of skill descriptions load ${project ? 'into ' + project.name : 'into every project'}`,
          loaded && loaded.tokens ? `${loaded.name} is the largest at ${loaded.tokens.toLocaleString()}. Switch off what a project does not need.` : 'Nothing is loaded here.');
      } else {
        const limited = state.items.filter((i) => !i.project && whereItLoads(i)).length;
        headline('What loads where', limited ? `${count(limited, 'item is', 'items are')} limited to some projects or switched off.` : 'Everything loads in every project.');
      }
      return;
    }

    if (guide) {
      headline('Terminal commands', 'The same switches from a shell. In a project folder, start with: loadout here');
      $('view').replaceChildren(guideView());
      return;
    }

    if (view === 'overview') {
      try {
        const [data, sk, mc] = await Promise.all([scoped('overview', {}), scoped('skills', { project: null, cloud: false }), scoped('mcp', { project: null })]);
        if (mine !== drawing) return;
        const scroll = $('view').scrollLeft;
        $('view').replaceChildren(overviewView(data, attention(sk, mc)));
        $('view').scrollLeft = scroll;
      } catch (error) {
        if (mine !== drawing) return;
        headline('Overview', '');
        $('view').replaceChildren(el('div', { class: 'empty' }, error.message));
      }
      return;
    }

    const args = view === 'mcp' ? { project: scopePath() } : { project: scopePath(), cloud: $('cloud').checked && !scopePath() };
    try {
      const data = await scoped(view === 'mcp' ? 'mcp' : 'skills', args);
      if (mine !== drawing) return;
      if (view === 'agents' && !$('key').childElementCount) {
        $('key').replaceChildren(...[['copy', 'own copy', 'has its own files'], ['linked', 'linked', 'points at the master'], ['shared', 'from shared', 'reads the shared folder'], ['differs', 'different', 'contents have drifted']]
          .map(([kind, label, meaning]) => el('span', {}, pill(kind, label), meaning)));
      }
      const scroll = $('view').scrollLeft;
      $('view').replaceChildren(view === 'mcp' ? mcpView(data) : agentsView(data));
      $('view').scrollLeft = scroll;
    } catch (error) {
      if (mine !== drawing) return;
      headline(view === 'mcp' ? 'MCP servers' : 'Skills across your agents', '');
      $('view').replaceChildren(el('div', { class: 'empty' }, error.message));
    }
  }

  /* ---- Commands ---- */
  const guideView = () => el('div', { class: 'col' }, window.Guide.SECTIONS.map((section) => [
    el('h2', {}, section.title),
    el('div', { class: 'panel' }, el('table', { class: 'guide' }, el('tbody', {}, section.rows.map(([usage, text]) =>
      el('tr', {}, el('td', {}, el('code', {}, usage)), el('td', {}, text)))))),
  ]));

  /* ---- Overview ---- */
  function attention(sk, mc) {
    const notes = [];
    const loaded = state.items.filter((i) => !i.project && isLoaded(effective(i, null)));
    const tokens = loaded.reduce((n, i) => n + cost(i, effective(i, null)), 0);
    const biggest = [...loaded].sort((a, b) => b.tokens - a.tokens)[0];
    if (tokens) notes.push({ text: `~${tokens.toLocaleString()} tokens of Claude Code skill descriptions load into every project by default. The largest is ${biggest.name} (${biggest.tokens.toLocaleString()}).`, to: 'skills', label: 'Trim per project' });
    const drifted = sk.repeated - sk.identical;
    if (drifted > 0) notes.push({ text: `${count(drifted, 'skill has', 'skills have')} copies that differ between tools.`, to: 'agents', label: 'Compare' });
    if (sk.identical > 0) notes.push({ text: `${count(sk.identical, 'skill is', 'skills are')} copied into several folders unchanged.`, to: 'agents', label: 'Share one copy' });
    const lonely = mc.rows.filter((r) => Object.keys(r.cells).length === 1).length;
    if (lonely > 0 && mc.present.length > 1) notes.push({ text: `${count(lonely, 'MCP server is', 'MCP servers are')} set up in only one tool.`, to: 'mcp', label: 'Compare' });
    const differ = mc.rows.filter((r) => r.differs).length;
    if (differ > 0) notes.push({ text: `${count(differ, 'MCP server is', 'MCP servers are')} set up differently between tools.`, to: 'mcp', label: 'Compare' });
    return notes;
  }

  function overviewView(data, notes) {
    const found = data.agents.filter((a) => a.detected);
    const shown = data.agents.filter((a) => !agentFilter || a.id === agentFilter);
    const projects = data.projects.filter((p) => !agentFilter || p.agents.some((t) => t.id === agentFilter));
    const several = data.projects.filter((p) => p.agents.length > 1).length;
    headline(`${count(found.length, 'AI tool')} found on this computer`,
      `${found.map((a) => a.name).join(', ') || 'None'}. ${count(data.projects.length, 'project')} listed, ${several} set up for more than one tool.`);

    const group = (label, list, render, none) => [
      el('span', { class: 'meta' }, label),
      list === null ? el('span', { class: 'meta' }, none) : list.length ? el('div', { class: 'chips' }, list.map(render)) : el('span', { class: 'meta' }, 'None'),
    ];
    const chip = (name, off, title) => el('span', { class: 'chip' + (off ? ' off' : ''), title }, name);
    const num = (n, extra) => el('td', { class: 'fit num' }, n === null ? '—' : String(n), extra ? el('span', { class: 'state' }, extra) : null);

    const toolRows = shown.flatMap((a) => {
      const offPlugins = a.plugins ? a.plugins.filter((p) => p.on === false).length : 0;
      const row = el('tr', { class: a.detected ? '' : 'dim' },
        el('td', {}, el('div', { class: 'title' }, nameButton('agent:' + a.id, a.name), a.detected ? null : el('span', { class: 'meta' }, 'not found'))),
        a.detected ? [num(a.skills.length), num(a.plugins ? a.plugins.length : null, offPlugins ? offPlugins + ' off' : ''), num(a.mcp ? a.mcp.length : null), num(a.projects.length)]
          : [num(null), num(null), num(null), num(null)]);
      if (openRow !== 'agent:' + a.id) return [row];
      const detail = el('tr', { class: 'detail' }, el('td', { colspan: 5 }, el('div', { class: 'inner' },
        a.detected ? el('div', { class: 'where' }, [
          ...group('Plugins', a.plugins, (p) => chip(p.name, p.on === false, p.from + (p.on === null ? ', installed' : '')), 'This tool has no plugin list here.'),
          ...group('Skills', a.skills, (s) => chip(s.name, s.off, s.how)),
          ...group('MCP servers', a.mcp, (m) => chip(m.name, m.off, m.transport), 'This tool is not managed here.'),
          ...group('Projects', a.projects, (p) => chip(p.name, false, p.known ? 'Opened in ' + a.name : 'Has a ' + a.name + ' folder')),
        ]) : el('p', { class: 'meta' }, 'The settings folder for this tool was not found on this computer.'))));
      return [row, detail];
    });
    const tools = table('', [el('th', {}, 'Tool'), el('th', { class: 'fit num' }, 'Skills'), el('th', { class: 'fit num' }, 'Plugins'), el('th', { class: 'fit num' }, 'MCP servers'), el('th', { class: 'fit num' }, 'Projects')], toolRows);

    const tag = (t) => el('span', { class: 'pill ' + (t.known ? 'linked' : 'via'), title: t.known ? AGENT_NAMES[t.id] + ' has opened this folder' : 'Has a ' + AGENT_NAMES[t.id] + ' folder' }, AGENT_NAMES[t.id]);
    const projectRows = projects.map((p) => el('tr', {},
      el('td', {}, el('b', {}, p.name)),
      el('td', {}, el('div', { class: 'chips' }, p.agents.length ? p.agents.map(tag) : el('span', { class: 'meta' }, 'none'))),
      el('td', { class: 'wide' }, el('span', { class: 'meta mono' }, p.where)),
      el('td', { class: 'fit' }, el('span', { class: 'actions' },
        el('button', { class: 'small-button', onclick: () => jump('skills', p.path) }, 'Skills'),
        el('button', { class: 'small-button', onclick: () => jump('mcp', p.path) }, 'MCP')))));
    if (!projectRows.length) projectRows.push(emptyRow(4, 'No projects match.'));
    const places = table('', [el('th', {}, 'Project'), el('th', {}, 'Tools'), el('th', { class: 'wide' }, 'Folder'), el('th', { class: 'fit' }, '')], projectRows);

    return el('div', { class: 'col' },
      notes.length ? [el('h2', {}, 'Worth a look'), el('div', { class: 'notes' }, notes.map((n) => el('div', {}, el('span', {}, n.text), el('button', { class: 'small-button', onclick: () => jump(n.to) }, n.label))))] : null,
      el('h2', {}, 'Tools'), el('div', { class: 'panel' }, tools),
      el('h2', {}, 'Projects'), el('div', { class: 'panel' }, places));
  }

  function changeText() {
    const lines = ['Apply these Claude Code settings changes. Keep every other key in each file.'];
    for (const { item, project, mode } of pending.values()) {
      const file = project ? project + '/.claude/settings.local.json' : '~/.claude/settings.json';
      const value = mode === 'inherit' ? 'remove the entry' : item.kind === 'plugin' ? String(mode !== 'off') : `"${mode}"`;
      lines.push(`${file}: ${item.kind === 'plugin' ? 'enabledPlugins' : 'skillOverrides'}["${item.key}"] = ${value}`);
    }
    return lines.join('\n');
  }

  /* ---- where the data comes from ---- */
  function banner(text, label, action) {
    $('mode').hidden = false;
    $('modeText').textContent = text;
    $('modeButton').hidden = !label;
    $('modeButton').textContent = label || '';
    $('modeButton').onclick = action || null;
  }

  function serverCall() {
    const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
    let token = fromLink;
    try {
      if (fromLink) sessionStorage.setItem('loadout.token', fromLink);
      else token = sessionStorage.getItem('loadout.token');
    } catch { /* a reload will need the link again */ }
    if (fromLink) history.replaceState(null, '', location.pathname);
    return async (method, args) => {
      let response;
      try {
        response = await fetch('/api/rpc', { method: 'POST', headers: { 'content-type': 'application/json', 'x-loadout-token': token || '' }, body: JSON.stringify({ method, args }) });
      } catch { throw new Error('The app is not running any more. Start it again and open the new link.'); }
      const reply = await response.json();
      if (reply.error) throw new Error(reply.error);
      return reply.result;
    };
  }

  /* A saved copy: switches draft a change list, nothing touches a file. */
  function snapshotCall() {
    const saved = structuredClone(snapshot);
    return async (method, args) => {
      if (method === 'state') return saved.state;
      if (method === 'skills') return saved.skills[args.project || (args.cloud ? '+cloud' : '')];
      if (method === 'mcp') return saved.mcp[args.project || ''];
      if (method === 'overview') return saved.overview;
      if (method === 'apply') {
        for (const { id, project, mode } of args.changes) {
          const item = saved.state.items.find((i) => i.id === id);
          const target = project ? saved.state.projects.find((p) => p.path === project).local : saved.state.user;
          const next = window.Core.edit(target, item, mode, !project);
          target.enabledPlugins = next.enabledPlugins || {};
          target.skillOverrides = next.skillOverrides || {};
          pending.set((project || '') + '|' + id, { item, project, mode });
        }
        return saved.state;
      }
      throw new Error('This is a saved snapshot. Run the app to change files.');
    };
  }

  async function goLive(desktop) {
    const env = { fs: desktop.fs, exec: (command) => desktop.childProcess.exec(command), platform: await desktop.os.platform(), home: await desktop.os.homedir() };
    const controller = window.Controller.create(env);
    const previous = { call, live, state };
    call = (method, args) => controller[method](args || {});
    live = true;
    try {
      pending.clear();
      await refresh();
      $('mode').hidden = true;
    } catch (error) {
      ({ call, live, state } = previous);
      banner('The app could not read your settings: ' + error.message, 'Try again', () => goLive(desktop));
    }
    render();
  }

  async function connect() {
    if (!snapshot) {
      call = serverCall();
      live = true;
      await refresh();
      return render();
    }
    call = snapshotCall();
    await refresh();
    render();
    const notice = `Snapshot taken on ${snapshot.taken}. Switches here only draft changes.`;
    banner(notice);
    const desktop = window.claude?.use ? await window.claude.use('desktop') : null;
    if (desktop?.fs) {
      const ask = async () => {
        const result = await desktop.permissions.request(['full-access']);
        if (result['full-access'] === 'granted') return goLive(desktop);
        banner('Access was not allowed, so this is still the snapshot.', 'Open permissions', () => desktop.permissions.manage().then(ask));
      };
      if ((await desktop.permissions.state('full-access')) === 'granted') return goLive(desktop);
      banner('Allow file access so the switches can read and edit your settings files.', 'Allow access', () => ask().catch(fail));
    } else if (desktop?.install) {
      const status = await desktop.install.state();
      if (status === 'available') banner(notice + ' Install this page as an app to change things for real.', 'Install as app', () => desktop.install.request().catch(fail));
      else if (status === 'installed') banner(notice + ' Open the installed app to change things for real.', desktop.install.open ? 'Open app' : null, () => desktop.install.open().catch(fail));
    }
  }

  /* ---- controls ---- */
  const hostTheme = document.documentElement.getAttribute('data-theme');
  function theme(choice) {
    write('loadout.theme', choice);
    const value = choice === 'auto' ? hostTheme : choice;
    value ? document.documentElement.setAttribute('data-theme', value) : document.documentElement.removeAttribute('data-theme');
    for (const button of $('theme').children) button.setAttribute('aria-pressed', String(button.dataset.themeChoice === choice));
  }
  theme(read('loadout.theme', 'auto'));
  $('theme').onclick = (e) => { if (e.target.dataset.themeChoice) theme(e.target.dataset.themeChoice); };

  for (const button of document.querySelectorAll('.tabs button')) {
    button.onclick = () => {
      view = button.dataset.view;
      write('loadout.view', view);
      openRow = null;
      $('error').hidden = true;
      render();
    };
  }
  $('project').onchange = () => { write('loadout.project', $('project').value); openRow = null; render(); };
  $('scope').onchange = () => { picked.clear(); openRow = null; $('error').hidden = true; render(); };
  $('search').oninput = render;
  $('cloud').onchange = render;
  $('errorClose').onclick = () => { $('error').hidden = true; };
  $('planCancel').onclick = () => $('plan').close();
  $('plan').onclick = (e) => { if (e.target === $('plan')) $('plan').close(); };
  $('refresh').onclick = () => guard(refresh);
  const undo = () => guard(async () => { await call('undo'); savedNote = ''; await refresh(); });
  $('undo').onclick = undo;
  $('saveUndo').onclick = undo;
  $('save').onclick = save;
  $('discardDraft').onclick = discard;
  window.addEventListener('beforeunload', (e) => { if (unsaved()) e.preventDefault(); });
  $('addButton').onclick = () => guard(async () => {
    const { extra } = await call('addProject', { path: $('addPath').value });
    write('loadout.extra', extra);
    $('addPath').value = '';
    await refresh();
  });
  $('tray').onclick = async (event) => {
    const action = event.target.dataset.bulk;
    if (!action) return;
    const items = state.items.filter((i) => selected.has(i.id) && !i.required);
    const project = current();
    selected.clear();
    if (action === 'only' && project) await change(items.flatMap((i) => onlyHere(i, project)), `${count(items.length, 'item')} only in ${project.name}`);
    else if (action === 'everywhere') await change(items.flatMap((i) => everywhere(i, 'on')), `${count(items.length, 'item')} on everywhere`);
    else if (action === 'nowhere') await change(items.flatMap((i) => everywhere(i, 'off')), `${count(items.length, 'item')} off everywhere`);
    render();
  };
  $('copy').onclick = () => navigator.clipboard.writeText($('pending').value)
    .then(() => { $('copy').textContent = 'Copied'; }, () => $('pending').select());
  $('discard').onclick = () => guard(async () => { pending.clear(); call = snapshotCall(); await refresh(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) { e.preventDefault(); $('search').focus(); }
  });

  connect().catch((error) => { headline('Loadout', ''); fail(error); });
})();
