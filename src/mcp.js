/* MCP servers in Claude Code, Codex and Antigravity: read each format, convert between them, and edit in place. */
(function (root) {
  const node = typeof require !== 'undefined';
  const S = node ? require('./core.js') : root.Core;
  const T = node ? require('./toml.js') : root.Toml;

  const TOOLS = [
    { id: 'claude', name: 'Claude Code', detect: ['~/.claude', '~/.claude.json'] },
    { id: 'codex', name: 'Codex', detect: ['~/.codex'] },
    { id: 'antigravity', name: 'Antigravity', detect: ['~/.gemini/antigravity', '~/.gemini/config'] },
  ];
  const toolName = (id) => TOOLS.find((t) => t.id === id).name;
  const CLAUDE_USER = '~/.claude.json';

  const join = (...parts) => parts.join('/').replace(/\\/g, '/').replace(/([^:])\/{2,}/g, '$1/');
  const norm = (p) => S.fold(p);
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object || {}, key);
  const put = (object, key, value) => Object.defineProperty(object, key, { value, enumerable: true, writable: true, configurable: true });

  function places(tool, project) {
    if (tool === 'claude') {
      return project
        ? [{ where: 'local', file: CLAUDE_USER }, { where: 'project', file: join(project, '.mcp.json') }]
        : [{ where: 'user', file: CLAUDE_USER }];
    }
    if (tool === 'codex') return [{ where: project ? 'project' : 'user', file: project ? join(project, '.codex/config.toml') : '~/.codex/config.toml' }];
    return [{ where: project ? 'project' : 'user', file: project ? join(project, '.agents/mcp_config.json') : '~/.gemini/config/mcp_config.json' }];
  }

  /* ---- one shape for every format ---- */
  const KNOWN_JSON = ['type', 'command', 'args', 'env', 'cwd', 'url', 'serverUrl', 'headers', 'disabled'];
  const KNOWN_CODEX = ['command', 'args', 'env', 'cwd', 'url', 'http_headers', 'env_http_headers', 'bearer_token_env_var', 'enabled'];

  function fromJson(v) {
    const url = v.serverUrl || v.url || '';
    let transport = v.type === 'streamable-http' ? 'http' : v.type;
    if (!transport) transport = url ? 'http' : 'stdio';
    return {
      transport, url, command: v.command || '', args: (v.args || []).map(String), env: v.env || {}, cwd: v.cwd || '',
      headers: v.headers || {}, bearerEnv: '', envHeaders: {}, enabled: v.disabled !== true,
      extra: Object.keys(v).filter((k) => !KNOWN_JSON.includes(k)),
    };
  }
  function fromCodex(v) {
    return {
      transport: v.url ? 'http' : 'stdio', url: v.url || '', command: v.command || '', args: (v.args || []).map(String), env: v.env || {}, cwd: v.cwd || '',
      headers: v.http_headers || {}, bearerEnv: v.bearer_token_env_var || '', envHeaders: v.env_http_headers || {}, enabled: v.enabled !== false,
      extra: Object.keys(v).filter((k) => !KNOWN_CODEX.includes(k)),
    };
  }

  const hasVar = (value) => /\$\{[^}]+\}/.test(String(value));
  const tidy = (object) => Object.fromEntries(Object.entries(object).filter(([, v]) =>
    !(v === '' || v === undefined || (Array.isArray(v) && !v.length) || (v && typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))));

  /* Returns { value, warnings } in the target tool's own format, or { error } when it cannot run there. */
  function convert(entry, tool) {
    const warnings = [];
    if (entry.extra.length) warnings.push('These settings are not carried over: ' + entry.extra.join(', ') + '.');
    const stdio = entry.transport === 'stdio';
    if (!stdio && entry.transport !== 'http' && tool !== 'claude') {
      return { error: `${toolName(tool)} does not support the ${entry.transport.toUpperCase()} transport this server uses.` };
    }
    const headers = { ...entry.headers };
    if (tool === 'claude') {
      if (entry.bearerEnv) headers.Authorization = 'Bearer ${' + entry.bearerEnv + '}';
      for (const [name, variable] of Object.entries(entry.envHeaders)) headers[name] = '${' + variable + '}';
      if (stdio && entry.cwd) warnings.push('Claude Code has no working-folder setting for a server, so cwd is dropped.');
      return { value: stdio ? tidy({ type: 'stdio', command: entry.command, args: entry.args, env: entry.env }) : tidy({ type: entry.transport, url: entry.url, headers }), warnings };
    }
    if (stdio && Object.values(entry.env).some(hasVar)) warnings.push(`An environment value uses \${VAR}, which ${toolName(tool)} may pass through as literal text.`);
    if (tool === 'codex') {
      if (stdio) return { value: tidy({ command: entry.command, args: entry.args, cwd: entry.cwd, env: entry.env }), warnings };
      let bearer = entry.bearerEnv;
      const envHeaders = { ...entry.envHeaders };
      for (const [name, value] of Object.entries(headers)) {
        const token = name.toLowerCase() === 'authorization' && String(value).match(/^Bearer \$\{([A-Za-z_]\w*)\}$/);
        const variable = String(value).match(/^\$\{([A-Za-z_]\w*)\}$/);
        if (token) bearer = token[1];
        else if (variable) envHeaders[name] = variable[1];
        else {
          if (hasVar(value)) warnings.push(`The ${name} header mixes text and \${VAR}; Codex will send it literally.`);
          continue;
        }
        delete headers[name];
      }
      return { value: tidy({ url: entry.url, bearer_token_env_var: bearer, http_headers: headers, env_http_headers: envHeaders }), warnings };
    }
    if (stdio) return { value: tidy({ command: entry.command, args: entry.args, env: entry.env, cwd: entry.cwd }), warnings };
    const fromVars = [entry.bearerEnv && 'Authorization', ...Object.keys(entry.envHeaders)].filter(Boolean);
    if (fromVars.length) warnings.push(`Antigravity cannot read a header from an environment variable. Add ${fromVars.join(', ')} there yourself.`);
    if (Object.values(headers).some(hasVar)) warnings.push('A header uses ${VAR}, which Antigravity may send as literal text.');
    return { value: tidy({ serverUrl: entry.url, headers }), warnings };
  }

  const sorted = (object) => Object.entries(object || {}).sort(([a], [b]) => (a < b ? -1 : 1));
  /* Equal signatures mean two tools would start the same server the same way. */
  function signature(entry) {
    const headers = convert({ ...entry, extra: [] }, 'claude').value.headers;
    return JSON.stringify([entry.transport, entry.command, entry.args, sorted(entry.env), entry.url, sorted(headers)]);
  }

  /* ---- keeping secrets off the screen ---- */
  const MASK = '••••';
  const SECRET_WORD = /(key|token|secret|passw|pwd|auth|credential|cookie|bearer|signature|session|private)/i;
  const HEADER_FLAG = /^(-H|--headers?|--header-[\w-]+)$/i;
  const LOOKS_SECRET = (s) => /^(sk-|sk_|pk_|rk_|ghp_|gho_|github_pat_|xox[abp]-|AIza|ya29\.|eyJ|napi_|glpat-)/.test(s) || (/^[A-Za-z0-9_+=.-]{28,}$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s) && !/[.-].*\.(js|mjs|py|json)$/.test(s));

  /* A URL path piece that could be a credential: digits mixed with letters, a long number, or a long unbroken token.
     Over-hiding is the safe side; the same test drives the warning before a server is copied into a project. */
  const credentialish = (part) => /^[A-Za-z0-9_-]+$/.test(part) && (
    (part.length >= 6 && /[A-Za-z]/.test(part) && /\d/.test(part)) || /^\d{6,}$/.test(part) ||
    (part.length >= 20 && (/\d/.test(part) || !/[-_]/.test(part))));

  function redactUrl(url) {
    return String(url)
      .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, `$1${MASK}@`)
      .replace(/([?&#][^=&#\s]+=)[^&#\s]+/g, `$1${MASK}`)
      /* Only the path is looked at, never the host name. */
      .replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)([^?#]*)/i, (whole, start, path) =>
        start + path.replace(/\/([A-Za-z0-9_-]{6,})(?=\/|$)/g, (piece, part) => (credentialish(part) ? '/' + MASK : piece)));
  }
  function redactArgs(args) {
    let hideNext = false;
    let headerNext = false;
    return args.map((arg) => {
      const hide = hideNext;
      const header = headerNext;
      hideNext = /^--?[\w-]+$/.test(arg) && SECRET_WORD.test(arg);
      headerNext = HEADER_FLAG.test(arg);
      if (hide) return MASK;
      /* The value of any header passed on the command line is hidden, whatever the header is called. */
      if (header) return /^[^:=]+[:=]/.test(arg) ? arg.replace(/^([^:=]+[:=]\s*)[\s\S]*$/, `$1${MASK}`) : MASK;
      const flagged = arg.match(/^(--?headers?=)([\s\S]+)$/i);
      if (flagged) return flagged[1] + flagged[2].replace(/^([^:=]+[:=]\s*)[\s\S]*$/, `$1${MASK}`);
      const pair = arg.match(/^([\w.-]*)([=:]\s*)(.+)$/);
      if (pair && SECRET_WORD.test(pair[1]) && !arg.includes('://')) return pair[1] + pair[2] + MASK;
      if (/^bearer\s+/i.test(arg)) return 'Bearer ' + MASK;
      if (arg.includes('://')) return redactUrl(arg);
      if (LOOKS_SECRET(arg)) return MASK;
      return arg;
    });
  }
  const summary = (entry) => (entry.transport === 'stdio' ? [entry.command, ...redactArgs(entry.args)].join(' ') : redactUrl(entry.url));
  const hasSecrets = (entry) =>
    [...Object.values(entry.env), ...Object.values(entry.headers)].some((v) => String(v) && !hasVar(v)) ||
    redactArgs(entry.args).join('\u0000') !== entry.args.join('\u0000') || redactUrl(entry.url) !== entry.url;

  /* ---- reading ---- */
  async function textOf(fs, file) {
    return (await fs.exists(file)) ? (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '') : '';
  }
  async function jsonOf(fs, file) {
    return parseText(await textOf(fs, file), file);
  }
  function parseText(text, file) {
    const raw = text.trim();
    if (!raw) return {};
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch { /* reported below */ }
    throw new Error(`${file} is not valid JSON, so it was left untouched.`);
  }
  const claudeKey = (json, project) => S.findPath(Object.keys(json.projects || {}), project);

  async function read(fs, tool, project, place) {
    if (tool === 'codex') {
      const servers = T.parse(await textOf(fs, place.file)).data.mcp_servers || {};
      return Object.entries(servers).map(([name, v]) => ({ name, entry: fromCodex(v) }));
    }
    const json = await jsonOf(fs, place.file);
    const holder = place.where === 'local' ? (json.projects || {})[claudeKey(json, project)] : json;
    return Object.entries((holder && holder.mcpServers) || {}).map(([name, v]) => ({ name, entry: fromJson(v) }));
  }

  /* What Claude Code has switched off inside one project. */
  async function claudeOff(fs, project) {
    const soft = async (file) => { try { return await jsonOf(fs, file); } catch { return {}; } };
    const user = await soft(CLAUDE_USER);
    const record = (user.projects || {})[claudeKey(user, project)] || {};
    const local = await soft(S.localFile(project));
    const shared = await soft(join(project, '.claude/settings.json'));
    return {
      list: record.disabledMcpServers || [],
      mcpjson: [...(local.disabledMcpjsonServers || []), ...(shared.disabledMcpjsonServers || []), ...(record.disabledMcpjsonServers || [])],
    };
  }

  async function scan(fs, project) {
    const present = [];
    for (const tool of TOOLS) for (const path of tool.detect) if (await fs.exists(path)) { present.push(tool.id); break; }
    const rows = new Map();
    const problems = [];
    const off = project ? await claudeOff(fs, project) : null;
    for (const tool of present) {
      const scopes = project ? [{ inherited: true, project: null }, { inherited: false, project }] : [{ inherited: false, project: null }];
      for (const scope of scopes) {
        for (const place of places(tool, scope.project)) {
          let found = [];
          try { found = await read(fs, tool, scope.project, place); }
          catch (error) { problems.push(`${place.file}: ${error.message}`); }
          for (const { name, entry } of found) {
            if (!rows.has(name)) rows.set(name, { name, cells: {} });
            const cells = rows.get(name).cells;
            if (!own(cells, tool)) put(cells, tool, []);
            let isOff = !entry.enabled;
            if (tool === 'claude' && off) isOff = off.list.includes(name) || (place.where === 'project' && off.mcpjson.includes(name));
            cells[tool].push({ where: place.where, file: place.file, inherited: scope.inherited, off: isOff, entry });
          }
        }
      }
    }
    for (const row of rows.values()) {
      row.differs = new Set(Object.keys(row.cells).map((t) => signature(effective(row, t).entry))).size > 1;
    }
    return { project: project || null, present, problems: [...new Set(problems)], rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /* Which definition wins for one tool: private project, then project file, then global. */
  function effective(row, tool) {
    const list = row.cells[tool] || [];
    return list.find((c) => !c.inherited && c.where === 'local') || list.find((c) => !c.inherited) || list[0] || null;
  }

  /* ---- what can be done to one row ---- */
  function actions(scope, row) {
    const project = scope.project;
    const out = [];
    const add = (label, tool, intent, extra) => out.push({ label, tool, intent: { kind: 'mcp', name: row.name, tool, project, ...intent }, ...extra });
    const holders = Object.keys(row.cells);
    for (const tool of scope.present) {
      const cell = effective(row, tool);
      const mine = (row.cells[tool] || []).filter((c) => !c.inherited);
      for (const from of holders) {
        if (from === tool) continue;
        const source = effective(row, from);
        const same = cell && signature(cell.entry) === signature(source.entry);
        if (same) continue;
        const label = cell ? `Replace in ${toolName(tool)} with the ${toolName(from)} version` : `Copy from ${toolName(from)} to ${toolName(tool)}`;
        const blocked = convert(source.entry, tool).error;
        add(label, tool, { action: 'copy', from }, blocked ? { blocked } : {});
      }
      if (cell) {
        const canToggle = tool === 'claude' ? !!project : mine.length > 0;
        if (canToggle) add(`Turn ${cell.off ? 'on' : 'off'} in ${toolName(tool)}`, tool, { action: 'toggle', on: cell.off });
      }
      if (mine.length) add(`Remove from ${toolName(tool)}`, tool, { action: 'remove' });
    }
    return out;
  }

  /* ---- planning ---- */
  function plan(scope, intent) {
    const row = scope.rows.find((r) => r.name === intent.name);
    if (!row || !scope.present.includes(intent.tool)) throw new Error('That server is no longer there. Reload and try again.');
    const { name, tool, action } = intent;
    const project = scope.project;
    const mine = (row.cells[tool] || []).filter((c) => !c.inherited);
    const base = { tool, name, project };
    if (action === 'remove') {
      return { title: `Remove ${name} from ${toolName(tool)}`, warnings: [], steps: mine.map((c) => ({ type: 'mcp-remove', ...base, where: c.where, file: c.file })) };
    }
    if (action === 'toggle') {
      const cell = effective(row, tool);
      if (!cell) throw new Error(`${toolName(tool)} does not have ${name}.`);
      const title = `Turn ${intent.on ? 'on' : 'off'} ${name} in ${toolName(tool)}`;
      if (tool === 'claude') {
        if (!project) throw new Error('Claude Code switches servers off per project, not everywhere.');
        const mcpjson = cell.where === 'project' && !cell.inherited;
        return { title, warnings: [], steps: [{ type: 'mcp-toggle', ...base, on: !!intent.on, where: mcpjson ? 'mcpjson' : 'list', file: mcpjson ? S.localFile(project) : CLAUDE_USER }] };
      }
      return { title, warnings: [], steps: mine.map((c) => ({ type: 'mcp-toggle', ...base, on: !!intent.on, where: c.where, file: c.file })) };
    }
    if (action === 'copy') {
      const source = effective(row, intent.from);
      if (!source) throw new Error('The server to copy from is no longer there.');
      const result = convert(source.entry, tool);
      if (result.error) throw new Error(result.error);
      const all = places(tool, project);
      /* Claude keeps a new project server private; the others only have a file inside the project. */
      const place = mine.length ? { where: effective(row, tool).where, file: effective(row, tool).file } : all[0];
      const warnings = [...result.warnings];
      const inProject = !!project && place.where === 'project';
      if (inProject && hasSecrets(source.entry)) warnings.push(`This writes secret values into ${place.file}, inside the project. Keep that file out of git.`);
      if (tool === 'codex' && project) warnings.push('Codex reads a project config only after you mark the project as trusted.');
      if (!source.entry.enabled) warnings.push('It is off where it comes from. The copy will be on.');
      return {
        title: `${mine.length ? 'Replace' : 'Add'} ${name} in ${toolName(tool)}`,
        warnings,
        steps: [{ type: 'mcp-add', ...base, where: place.where, file: place.file, value: result.value, replace: mine.length > 0 }],
      };
    }
    throw new Error('Unknown action.');
  }

  function describe(step) {
    if (step.type === 'mcp-add') return `${step.replace ? 'Rewrite' : 'Write'} the ${step.name} server in ${step.file}`;
    if (step.type === 'mcp-remove') return `Remove the ${step.name} server from ${step.file}`;
    return `Turn ${step.name} ${step.on ? 'on' : 'off'} in ${step.file}`;
  }

  /* ---- editing ---- */
  /* expected: the text this edit was made from. If the file is different now, something else wrote to it. */
  async function save(fs, file, content, expected) {
    if (expected !== undefined && (await textOf(fs, file)) !== expected) {
      throw Object.assign(new Error(`${file} was changed by something else while Loadout was working. Nothing was written to it. Try again.`), { conflict: true });
    }
    const existed = await fs.exists(file);
    if (existed && !(await fs.exists(file + '.loadout-backup'))) await fs.copyFile(file, file + '.loadout-backup');
    if (!existed) await fs.mkdir(file.slice(0, file.lastIndexOf('/')), { recursive: true });
    await fs.writeFile(file, content, 'utf8');
  }

  const startsWith = (path, name) => path[0] === 'mcp_servers' && path[1] === name;

  /* Returns { text, removed } after one change to a Codex config, and refuses anything it cannot do cleanly. */
  function codexEdit(text, step) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const before = T.parse(text);
    const sections = before.tables.filter((t) => startsWith(t.path, step.name));
    const present = own(before.data.mcp_servers, step.name);
    const refuse = () => { throw new Error(`${step.name} is written in a form this tool does not edit. Change ${step.file} by hand.`); };
    const looseKey = before.tables.some((t) => t.keys.some((k) => {
      const full = [...t.path, ...k.path];
      return full[0] === 'mcp_servers' && (full.length === 1 || full[1] === step.name) && !startsWith(t.path, step.name);
    }));
    if (looseKey || (present && !sections.length)) refuse();

    let next = text;
    let removed = '';
    const cut = () => {
      for (const t of [...sections].reverse()) {
        removed = next.slice(t.start, t.end) + (removed ? eol + removed : '');
        next = next.slice(0, t.start) + next.slice(t.end).replace(/^(\r?\n)+/, '');
      }
      next = next.replace(/(\r?\n){3,}$/, eol);
    };
    const append = (block) => {
      next = (next.trim() ? next.replace(/\s*$/, '') + eol + eol : '') + block.replace(/\r?\n/g, eol).replace(/\s*$/, '') + eol;
    };

    if (step.type === 'mcp-remove') {
      if (!present) throw new Error(`${step.name} is not in ${step.file}.`);
      cut();
    } else if (step.type === 'mcp-add') {
      if (present && !step.replace) throw new Error(`${step.name} is already in ${step.file}.`);
      if (present) cut();
      append(step.raw || codexBlock(step.name, step.value));
    } else {
      const main = sections.find((t) => t.path.length === 2);
      if (!main) refuse();
      const flag = main.keys.find((k) => k.path.length === 1 && k.path[0] === 'enabled');
      const line = step.on ? '' : 'enabled = false' + eol;
      if (flag) next = next.slice(0, flag.start) + line + next.slice(flag.end);
      else if (!step.on) {
        const head = next.slice(0, main.headerEnd);
        next = head + (head.endsWith('\n') ? '' : eol) + line + next.slice(main.headerEnd);
      }
    }

    /* Nothing but this server may have changed. */
    const after = T.parse(next).data;
    const others = (data) => JSON.stringify({ ...data, mcp_servers: Object.entries(data.mcp_servers || {}).filter(([k]) => k !== step.name) });
    if (others(before.data) !== others(after)) refuse();
    return { text: next, removed };
  }

  function codexBlock(name, value) {
    const header = `mcp_servers.${T.bareKey(name)}`;
    const plain = [];
    const nested = [];
    for (const [key, v] of Object.entries(value)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        nested.push('', `[${header}.${T.bareKey(key)}]`, ...Object.entries(v).map(([k, x]) => `${T.bareKey(k)} = ${T.literal(x)}`));
      } else plain.push(`${T.bareKey(key)} = ${T.literal(v)}`);
    }
    return [`[${header}]`, ...plain, ...nested].join('\n');
  }

  /* Applies one step and returns the step that reverses it. */
  async function runStep(fs, step) {
    if (step.tool === 'codex') {
      const text = await textOf(fs, step.file);
      const previous = step.type === 'mcp-add' && step.replace ? codexEdit(text, { ...step, type: 'mcp-remove' }).removed : '';
      const result = codexEdit(text, step);
      /* The reverse of a switch is what the server was before, not the opposite of what was asked. */
      const server = (T.parse(text).data.mcp_servers || {})[step.name];
      await save(fs, step.file, result.text, text);
      if (step.type === 'mcp-toggle') return { ...step, on: !server || server.enabled !== false };
      if (step.type === 'mcp-remove') return { ...step, type: 'mcp-add', raw: result.removed, replace: false };
      return previous ? { ...step, raw: previous } : { ...step, type: 'mcp-remove' };
    }
    const before = await textOf(fs, step.file);
    const json = parseText(before, step.file);
    if (step.type === 'mcp-toggle' && step.tool === 'claude') {
      let holder = json;
      let field = 'disabledMcpjsonServers';
      if (step.where === 'list') {
        holder = claudeProject(json, step.project);
        field = 'disabledMcpServers';
      }
      const set = new Set(holder[field] || []);
      const wasOn = !set.has(step.name);
      step.on ? set.delete(step.name) : set.add(step.name);
      holder[field] = [...set];
      await save(fs, step.file, JSON.stringify(json, null, 2) + '\n', before);
      return { ...step, on: wasOn };
    }
    const holder = step.where === 'local' ? claudeProject(json, step.project) : json;
    if (!holder.mcpServers) holder.mcpServers = {};
    const servers = holder.mcpServers;
    const previous = own(servers, step.name) ? servers[step.name] : undefined;
    let inverse;
    if (step.type === 'mcp-add') {
      if (previous !== undefined && !step.replace) throw new Error(`${step.name} is already in ${step.file}.`);
      put(servers, step.name, step.value);
      inverse = previous === undefined ? { ...step, type: 'mcp-remove' } : { ...step, value: previous };
    } else {
      if (previous === undefined) throw new Error(`${step.name} is not in ${step.file}.`);
      if (step.type === 'mcp-remove') {
        delete servers[step.name];
        inverse = { ...step, type: 'mcp-add', value: previous, replace: false };
      } else {
        const wasOn = previous.disabled !== true;
        if (step.on) delete previous.disabled;
        else previous.disabled = true;
        inverse = { ...step, on: wasOn };
      }
    }
    await save(fs, step.file, JSON.stringify(json, null, 2) + '\n', before);
    return inverse;
  }

  function claudeProject(json, project) {
    if (!json.projects) json.projects = {};
    const key = claudeKey(json, project) || project;
    if (!json.projects[key]) json.projects[key] = {};
    return json.projects[key];
  }

  /* The rows as the page may show them: no environment values, no header values, no tokens. */
  function view(scope) {
    return {
      project: scope.project, present: scope.present, problems: scope.problems,
      rows: scope.rows.map((row) => ({
        name: row.name,
        differs: row.differs,
        actions: actions(scope, row),
        cells: Object.fromEntries(Object.entries(row.cells).map(([tool, list]) => [tool, list.map((c) => ({
          where: c.where, file: c.file, inherited: c.inherited, off: c.off, transport: c.entry.transport, summary: summary(c.entry),
          env: Object.keys(c.entry.env), headers: [...Object.keys(c.entry.headers), ...Object.keys(c.entry.envHeaders), ...(c.entry.bearerEnv ? ['Authorization'] : [])],
        }))])),
      })),
    };
  }

  const api = { TOOLS, scan, view, plan, describe, runStep, convert, fromJson, fromCodex, codexEdit, redactArgs, redactUrl, signature };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Mcp = api;
})(this);
