/* The command guide, in one place: `loadout help` and the Commands tab of the page both read it, and a test
   checks that the README lists every line. */
(function (root) {
  const SECTIONS = [
    {
      title: 'Start in a project folder',
      rows: [
        ['loadout', 'in a project folder: what that project loads. Anywhere else: open the app'],
        ['loadout here', 'skills, plugins, MCP servers and switches of the folder you are in'],
        ['loadout ui', 'open the page; inside a project it controls that folder only'],
        ['loadout ui --port <number>', 'the same, on a port you choose'],
        ['loadout ui --all', 'open the page for everything, even inside a project'],
      ],
    },
    {
      title: 'See what you have',
      rows: [
        ['loadout list', 'skills and plugins in this project, with token cost'],
        ['loadout tools', 'every AI tool found, with its skills, plugins, servers, projects'],
        ['loadout projects', 'projects from Claude Code, Codex and Antigravity'],
        ['loadout mcp', 'MCP servers across the three tools'],
      ],
    },
    {
      title: 'Change it (Claude Code skills and plugins)',
      rows: [
        ['loadout only <name...>', 'off everywhere, on in this project'],
        ['loadout off <name...>', 'switch off in this project (with --global: by default everywhere)'],
        ['loadout on <name...>', 'switch on in this project'],
        ['loadout set <mode> <name...>', 'on, off, name-only, user-invocable-only or inherit'],
        ['loadout reset', 'remove this project\'s own switches'],
      ],
    },
    {
      title: 'Options',
      rows: [
        ['-p, --project <name|folder>', 'the project to look at or change (default: the folder you are in)'],
        ['-g, --global', 'ignore the folder you are in; use the defaults'],
        ['-n, --dry-run', 'show what would change and change nothing'],
        ['--json', 'machine-readable output (here, list, tools, projects, mcp)'],
        ['--port <number>', 'port for the page (default: any free port)'],
        ['--no-open', 'do not open the browser'],
        ['--all', 'the page controls everything, not only this folder'],
        ['--demo', 'use made-up sample data; your files are not touched'],
        ['-h, --help', 'show help; after a command, help for that command'],
      ],
    },
  ];

  /* What `loadout help <command>` adds to the one-line description. */
  const DETAILS = {
    here: ['loadout here [--json] [--project <name|folder>]', 'A folder counts as a project when a tool has opened it, or it holds .git or a tool\'s own config. Your home folder never does.'],
    ui: ['loadout ui [--port <number>] [--no-open] [--all] [--project <name|folder>] [--demo]', 'In folder mode the page cannot change global settings or other projects. The server refuses it, not only the page.'],
    list: ['loadout list [--global] [--project <name|folder>] [--json]', 'A number in brackets is what the item would cost if it were on.'],
    tools: ['loadout tools [--json]', 'Lists every supported tool and whether it was found on this computer.'],
    projects: ['loadout projects [--json]', 'The folder you are in is marked with *.'],
    mcp: ['loadout mcp [--global] [--project <name|folder>] [--json]', 'Lists only. Copy or switch servers in the page.'],
    only: ['loadout only <name...> [--project <name|folder>] [--dry-run]', 'Writes off to your global settings and on to this project. Other projects that would still load it are set back, or get their own off where their shared settings turn it on.'],
    off: ['loadout off <name...> [--global] [--project <name|folder>] [--dry-run]', 'Outside a project this changes the default for all of them.'],
    on: ['loadout on <name...> [--global] [--project <name|folder>] [--dry-run]', 'Outside a project this changes the default for all of them.'],
    set: ['loadout set <mode> <name...> [--global] [--project <name|folder>] [--dry-run]', 'Plugins take on, off or inherit. name-only and user-invocable-only are for skills.'],
    reset: ['loadout reset [--project <name|folder>] [--dry-run]', 'Removes what settings.local.json of the project switches. Shared project settings stay.'],
  };

  const api = { SECTIONS, DETAILS };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Guide = api;
})(this);
