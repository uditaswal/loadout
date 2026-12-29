// Builds a made-up home folder, for trying the app and for tests. Nothing here comes from a real machine.
const fs = require('fs');
const path = require('path');

function build(home) {
  const marker = path.join(home, '.loadout-demo');
  if (fs.existsSync(home)) {
    if (!fs.existsSync(marker)) throw new Error(home + ' exists and was not made by the demo, so it was left alone.');
    fs.rmSync(home, { recursive: true, force: true });
  }
  const write = (file, content) => {
    const full = path.join(home, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n');
  };
  const skill = (dir, name, description, body = 'Follow the steps in this file.') =>
    write(`${dir}/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
  write('.loadout-demo', 'Sample data. Safe to delete.\n');

  const synced = '.claude/plugins/synced/demo';
  write(`${synced}/.last-complete-round`, '');
  const plugin = (name, kind, description, skills) => {
    write(`${synced}/${name}/.claude-plugin/plugin.json`, { name, description });
    write(`${synced}/${name}.meta.json`, { marketplace_kind: kind });
    for (const [skillName, text] of skills) skill(`${synced}/${name}/skills`, skillName, text);
  };
  plugin('three-js', 'directory', 'Three.js scenes, shaders and model loading for the web.', [
    ['scene-setup', 'Set up a Three.js scene with camera, lights, renderer and a resize handler. Use when starting any 3D view on the web, or when a canvas renders black.'],
    ['shaders', 'Write GLSL vertex and fragment shaders for Three.js materials, with uniforms, varyings and noise. Use for custom surface effects and post-processing.'],
    ['model-loading', 'Load glTF and Draco compressed models, set up animation mixers and dispose of memory. Use when a model is missing, too dark or too large.'],
  ]);
  plugin('design-taste', 'account_uploads', 'Art direction for websites and app screens.', [
    ['design-taste', 'Creates and reviews websites and app screens with researched art direction, browser inspection and screenshot passes. Use for design, redesign or polish.'],
  ]);
  plugin('seo-kit', 'directory', 'Search audits for websites.', [
    ['seo-audit', 'Audit a site for search problems: indexing, titles, links, structured data and speed. Use for any question about ranking or traffic drops.'],
    ['page-audit', 'Check one page for title, description, headings and structured data. Use when asked why a page is not showing up in results.'],
  ]);
  plugin('video-editor', 'account_uploads', 'Cut, caption and render short videos.', [
    ['video-editor', 'Cut clips, remove pauses, add captions and render vertical short videos from a long recording. Use for Reels, Shorts and highlight edits.'],
  ]);

  const account = '.claude/skills/synced/demo';
  write(`${account}/.last-complete-round`, '');
  skill(account, 'spreadsheets', 'Read, edit and create spreadsheet files with formulas, formatting and charts. Use when a spreadsheet is the input or the output.');
  skill(account, 'slide-decks', 'Create and edit presentation decks. Use whenever a slide, deck or presentation is involved.');

  const notes = 'Write release notes from merged changes, grouped by what a user would notice. Use before tagging a release.';
  skill('.claude/skills', 'release-notes', notes);
  skill('.agents/skills', 'release-notes', notes);
  skill('.codex/skills', 'release-notes', notes, 'An older version of these steps.');
  skill('.claude/skills', 'db-migrations', 'Plan safe database schema changes with a rollback for each step. Use before altering a production table.');
  skill('.agents/skills', 'commit-style', 'Write short, specific commit messages that say why. Use when committing.');
  for (const dir of ['.cursor', '.gemini/config', '.codex']) fs.mkdirSync(path.join(home, dir), { recursive: true });

  const projects = ['video-studio', 'shop-website', 'billing-api', 'mobile-app'].map((n) => path.join(home, 'projects', n).replace(/\\/g, '/'));
  for (const project of projects) fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(projects[3], '.codex'), { recursive: true });
  skill('projects/video-studio/.claude/skills', 'render-presets', 'Export presets for vertical and widescreen video in this studio.');

  write('.claude.json', {
    mcpServers: {
      'docs-search': { type: 'http', url: 'https://docs.example.com/mcp', headers: { Authorization: 'Bearer demo-value-not-a-real-token' } },
      'library-docs': { type: 'stdio', command: 'npx', args: ['-y', '@upstash/context7-mcp'] },
    },
    projects: {
      [projects[0]]: { mcpServers: { 'render-queue': { type: 'stdio', command: 'node', args: ['render-server.js'] } } },
      [projects[1]]: {},
      [projects[2]]: {},
    },
  });
  /* mobile-app is known only to Codex and Antigravity, so it is missing from the Claude list. */
  write('.codex/config.toml', [
    'model = "example-model"',
    '',
    '# Docs for any library',
    `[projects.'${projects[0].replace(/\//g, '\\')}']`,
    'trust_level = "trusted"',
    '',
    `[projects.'${projects[3].replace(/\//g, '\\')}']`,
    'trust_level = "trusted"',
    '',
    '[plugins."documents@primary-runtime"]',
    'enabled = true',
    '',
    '[plugins."browser@bundled"]',
    'enabled = true',
    '',
    '[plugins."slack@curated"]',
    'enabled = false',
    '',
    '[mcp_servers.library-docs]',
    'command = "npx"',
    'args = ["-y", "@upstash/context7-mcp"]',
    '',
    '[mcp_servers.browser]',
    'command = "npx"',
    'args = ["@playwright/mcp@latest"]',
    'enabled = false',
    '',
  ].join('\n'));
  /* Gemini CLI lowercases these paths on Windows only. Elsewhere case tells folders apart. */
  const recorded = (p) => (process.platform === 'win32' ? p.toLowerCase().replace(/\//g, '\\') : p);
  write('.gemini/projects.json', { projects: Object.fromEntries([projects[1], projects[3]].map((p) => [recorded(p), {}])) });
  write('.gemini/config/config.json', { plugins: { swarm: { enabled: false } } });
  write('.gemini/config/mcp_config.json', {
    mcpServers: { 'library-docs': { command: 'npx', args: ['-y', '@upstash/context7-mcp@1.0.0'] } },
  });
  return home;
}

module.exports = { build };
