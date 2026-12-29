# Loadout

[![npm version](https://img.shields.io/npm/v/@uditaswal/agentloadout)](https://www.npmjs.com/package/@uditaswal/agentloadout)
[![CI status](https://github.com/uditaswal/loadout/actions/workflows/ci.yml/badge.svg)](https://github.com/uditaswal/loadout/actions/workflows/ci.yml)
[![Node.js 20 or newer](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](#installation)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Choose which skills, plugins and MCP servers each project carries.**

Loadout shows what Claude Code, Codex and Antigravity load, what each item costs in context, and lets you switch it off globally or per project. It works from a local web page or from your terminal. It runs on your computer, has no dependencies and sends nothing anywhere.

![The Overview screen: every tool found on the machine, what each has installed, and the projects each one knows](docs/overview.png)

## Contents

- [Why Loadout](#why-loadout)
- [Features](#features)
- [Supported tools](#supported-tools)
- [Installation](#installation)
- [Usage](#usage)
- [How it works](#how-it-works)
- [Safety and privacy](#safety-and-privacy)
- [Limitations](#limitations)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Why Loadout

In games and in the military, a loadout is the gear you choose to carry into one mission. You don't bring everything you own, because extra weight slows you down and the wrong kit gets in the way.

Coding agents have the same problem. Most load their extensions in every session and every project, whether or not the work needs them:

| What | When it enters the context window |
| --- | --- |
| A skill's **name and description** | At the start of every session where the skill is enabled |
| A skill's **SKILL.md body** and bundled files | Only when the skill is used |
| A **plugin** | All of its skills, commands and agents, plus any MCP server it bundles |
| An **MCP server** | Its tool definitions (names, descriptions, JSON schemas), unless the client defers them |

You pay for the descriptions up front. Each has to tell the model when to use the skill, so one can easily run to 100 tokens. Thirty such skills put about 3,000 tokens in the context before you type anything.

Installing globally is the default, so the cost grows with each install:

- **Context and usage.** The tokens stay in the window for the whole session, leaving less room for your code. They count toward your usage limits or API cost on every request, and prompt caching makes the repeats cheaper, not free.
- **Selection accuracy.** The model picks a skill by reading the list of descriptions. A three.js skill is noise while you edit an invoicing API, and each unrelated entry makes a wrong match more likely.
- **Drift.** With more than one agent, the same skill is copied into several folders, the copies diverge, and each MCP server has to be set up again in a different file format.

The fix is to sort what you install into three scopes:

| Scope | What belongs there | Example |
| --- | --- | --- |
| **Global** | Small, general, used in most projects | Writing style, code review, art direction |
| **Project** | Specific to one codebase or domain | Three.js, a payments API, a video editor |
| **Off** | Installed but not needed now | Anything you used once |

The controls for this already exist, spread across JSON and TOML files. Loadout reads those files, shows the cost of each item and makes the edits safely.

## Features

![The Skills screen: token cost per skill, with switches for everywhere and for this project](docs/skills-dark.png)

### See what loads

- **Overview**: the AI tools on your computer, each with its skills, plugins, MCP servers and projects. A "Worth a look" list points at what to fix first.
- **Projects from every tool**: projects are collected from Claude Code, Codex and Antigravity and tagged with the tools that know them. A tool filter narrows every screen to one tool.
- **Project map**: which projects load each skill or plugin, with a toggle per project and an **Only in** menu to keep one to a single project.

### Change it

- **Skills and plugins (Claude Code)**: cost per item, global and per-project switches, **Only here**, bulk actions and a reset for one project.
- **Skill sharing**: which tools can see each skill, and which copies differ. Share one master copy through `~/.agents/skills`, add or move skills between tools, or move a global skill into one project.
- **MCP servers**: one table across the three tools, global or per project. Copy a server between tools (JSON and TOML are converted for you), turn it off or remove it.
- **Undo and preview**: undo switches and MCP changes, and read the list of file steps before anything is moved or rewritten.

### Work from the terminal

- **Commands**: `loadout here`, `loadout only three-js` and the rest do the same work from a shell. See the [command guide](#command-guide).
- **One folder at a time**: run Loadout inside a project to see only that project, in the terminal or in a page that can change nothing else.

<p>
  <img src="docs/skills-light.png" alt="The Skills screen in light mode" width="49%">
  <img src="docs/sharing.png" alt="The Skill sharing screen, with one skill whose copies differ" width="49%">
</p>
<p>
  <img src="docs/mcp.png" alt="The MCP servers screen comparing three tools" width="49%">
</p>

All screenshots use the built-in sample data. The interface has dark and light themes.

## Supported tools

| Tool | Skills on and off | Share skills | Plugins listed | MCP servers | Projects found |
| --- | --- | --- | --- | --- | --- |
| Claude Code | Yes, globally and per project | Yes | Yes | Yes | Yes |
| Codex | Yes, globally | Yes | Yes | Yes | Yes |
| Antigravity | Yes | Yes | Yes | Yes | Yes |
| Cursor, Windsurf, Copilot | No | Yes | No | No | From their folders only |

## Installation

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing else to install and no build step.

### Try it on sample data

This opens the app on made-up data, so your own setup is not touched:

```bash
npx github:uditaswal/loadout --demo
```

### Install the command

Clone the repository and install the `loadout` command from it:

```bash
git clone https://github.com/uditaswal/loadout.git
cd loadout
npm install -g .
```

To skip the install, run `node bin/loadout.js` in the cloned folder. Wherever this page says `loadout`, you can write `node /path/to/loadout/bin/loadout.js` instead.

The package is also on npm as [`@uditaswal/agentloadout`](https://www.npmjs.com/package/@uditaswal/agentloadout). The npm release can trail this repository: version 0.2.0 does not include folder mode or the `here` and `ui` commands, so install from source to get them.

### Update

Pull the latest changes, then install again if you installed the command:

```bash
git pull
npm install -g .
```

With `npx`, npm may reuse a cached copy. Run `npm cache clean --force` to make the next run fetch the latest.

### Uninstall

Loadout installs nothing outside its own folder, so removal is short:

1. Stop it with `Ctrl+C`.
2. Run `npm uninstall -g @uditaswal/agentloadout` if you installed the command, then delete the cloned folder.
3. Optional: delete `~/.loadout`. It holds the demo data and any skill folders you removed or replaced through the app, so look inside first.
4. Optional: delete the `*.loadout-backup` files next to your settings. They are the copies taken before the first change to each file.

The switches you set stay in your tool's own settings files and keep working without Loadout. To reverse them, use **Reset this project** and **Undo** before you uninstall, or restore a file from its backup.

## Usage

```text
loadout [command] [options]
```

Run `loadout` outside a project to open the app in your browser. Keep the terminal open while you use it, and press `Ctrl+C` to stop.

Add `--demo` to explore with sample data, which lists made-up projects such as `video-studio`. Serving the page with `--demo` resets the sample data. Terminal commands keep it between runs, so you can follow a change with `list`. Delete `~/.loadout/demo` to start over.

### Work in one project folder

Open a terminal in a project and run `loadout` to see what that project loads:

```text
$ cd video-studio
$ loadout
video-studio
/home/you/code/video-studio
Tools: Claude Code, Codex

Skills and plugins (Claude Code): ~409 tokens load here, 9 of 9 on

NAME            KIND    TOKENS  STATE  SET AT   FROM
three-js        plugin     117  on     default  plugin directory
...

MCP servers
...

This folder's own switches: none
```

From there you have two ways to change that folder:

- **In the terminal**: `loadout only three-js`, `loadout off seo-kit`, `loadout reset` and the other commands act on the folder you are in.
- **In the page**: `loadout ui` (or `loadout ui --port 4321`) serves a page limited to that folder. `loadout ui --all` opens the full app.

![The page limited to one folder: a banner naming the project, its token cost, and switches for this project only](docs/folder.png)

The folder page shows that project's skills and plugins, skill sharing and MCP servers. Global settings and other projects are read-only context or hidden. The server refuses any change to them, including a write that a link would carry outside the folder. Server switches that Claude Code keeps in `~/.claude.json` under this project's entry count as part of the folder.

A folder counts as a project when Claude Code, Codex or Antigravity has opened it, or when it holds `.git` or a tool's own config (`.claude`, `.mcp.json`, `CLAUDE.md`, `.codex`, `.cursor` and the like). The nearest such folder upwards wins. Your home folder never counts, so `loadout` there opens the full app.

### Command guide

The same list is in `loadout help` and in the **Commands** tab of the page. `loadout help <command>` says more about one command.

```text
Start in a project folder
  loadout                          in a project folder: what that project loads. Anywhere else: open the app
  loadout here                     skills, plugins, MCP servers and switches of the folder you are in
  loadout ui                       open the page; inside a project it controls that folder only
  loadout ui --port <number>       the same, on a port you choose
  loadout ui --all                 open the page for everything, even inside a project

See what you have
  loadout list                     skills and plugins in this project, with token cost
  loadout tools                    every AI tool found, with its skills, plugins, servers, projects
  loadout projects                 projects from Claude Code, Codex and Antigravity
  loadout mcp                      MCP servers across the three tools

Change it (Claude Code skills and plugins)
  loadout only <name...>           off everywhere, on in this project
  loadout off <name...>            switch off in this project (with --global: by default everywhere)
  loadout on <name...>             switch on in this project
  loadout set <mode> <name...>     on, off, name-only, user-invocable-only or inherit
  loadout reset                    remove this project's own switches

Options
  -p, --project <name|folder>      the project to look at or change (default: the folder you are in)
  -g, --global                     ignore the folder you are in; use the defaults
  -n, --dry-run                    show what would change and change nothing
  --json                           machine-readable output (here, list, tools, projects, mcp)
  --port <number>                  port for the page (default: any free port)
  --no-open                        do not open the browser
  --all                            the page controls everything, not only this folder
  --demo                           use made-up sample data; your files are not touched
  -h, --help                       show help; after a command, help for that command
```

Keep these rules in mind:

- **Where a command acts**: inside a project folder it works on that project. Elsewhere, or with `--global`, `list`, `off`, `on` and `set` use the defaults that every project starts from. `only`, `reset` and `here` always need a project.
- **Names**: you can shorten a name when it is unambiguous (`loadout only three`).
- **Unrecorded folders**: name a folder that no tool has opened, and that has none of the files above, by its path: `loadout only three-js --project ./new-site`.
- **Scope of changes**: the commands change Claude Code skills and plugins, which is where the per-project switches are. `loadout mcp` only lists servers. Copy or switch servers, and share skills, in the app.
- **Reversing a change**: **Undo** lives in the running app, and a command exits when it is done. Use `loadout reset` (it removes all of that project's own switches) or set the item back with `loadout on`. `--dry-run` shows an edit before you make it.

For example, keep two plugins to one project:

```text
$ cd video-studio
$ loadout only three-js seo-kit
Set three-js: off everywhere (default)
Set three-js: on in video-studio
Set seo-kit: off everywhere (default)
Set seo-kit: on in video-studio

video-studio: ~409 tokens, unchanged
Other projects, by default: ~389 -> ~201 tokens (-188)
This changes Claude Code. Start a new session for it to take effect.
```

### Keep a skill to one project in the app

1. On **Skills**, choose the project at the top right. The **Tool** filter next to it limits the list to one tool's projects.
2. Find the skill or plugin and press **Only here**, then **Save**.

It is now off globally and on in that project. Start a new session for the change to apply.

If a project is missing from the list, open **A project is missing from the list** at the bottom of the page and paste its folder path.

### Keep one copy of a skill for all your agents

1. On **Skill sharing**, open the skill.
2. Press **Share with all agents**, read the list of file steps, then confirm.

The shared folder holds the master copy. Edit it once and every agent sees the change.

### Run it inside Claude (optional)

This command writes `dist/loadout.html`, a single page you can ask Claude Code to publish as an artifact with desktop access:

```bash
node scripts/build-artifact.js
```

Installed as an app, the page reads and changes your files. Opened in a browser, it shows a snapshot. The file lists your own skills, servers and project folders, so do not share it. It is git-ignored.

## How it works

Loadout is a small Node.js server with a page in front of it. It keeps no database: it reads from, and writes to, the files your tools already use.

### Which switch wins

Claude Code resolves each switch in this order, most specific first:

```text
<project>/.claude/settings.local.json   (yours, git-ignored)
<project>/.claude/settings.json         (shared with the team)
~/.claude/settings.json                 (global)
```

Skills have four levels, and plugins are on or off:

| Level | Effect |
| --- | --- |
| `on` | The name and description load |
| `name-only` | The name stays in the list and the description is dropped |
| `user-invocable-only` | Costs no context. You start the skill by typing `/name` |
| `off` | The skill does not load |

**Only here** writes `off` globally and `on` in one project, and removes stale overrides from other projects, so a skill loads in exactly the places you chose.

### Where it reads

| What | Files |
| --- | --- |
| Claude Code skills and plugins | `~/.claude/skills`, `<project>/.claude/skills`, `~/.claude/plugins`, plus the claude.ai items synced under `~/.claude` |
| Codex skills and plugins | `~/.codex/skills`, and `[plugins."name@source"]` in `~/.codex/config.toml` |
| Antigravity skills and plugins | `~/.gemini/config/skills`, and `plugins` in `~/.gemini/config/config.json` |
| Shared skills | `~/.agents/skills`, `<project>/.agents/skills` |
| MCP servers | `~/.claude.json`, `<project>/.mcp.json`, `[mcp_servers.*]` in `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`, `<project>/.agents/mcp_config.json` |
| Projects | `projects` in `~/.claude.json`, `[projects.*]` in `~/.codex/config.toml`, `projects` in `~/.gemini/projects.json`, plus any folder that has a tool's own config folder in it |

A project counts for a tool if that tool has recorded it, or if the folder holds that tool's config (`.claude`, `.codex`, `.agents/mcp_config.json`, `.cursor` and so on). Your home folder is skipped, and so are temporary folders unless you name one. A project must exist on disk to be listed.

### Where it writes

| Tool | Skill or plugin | MCP server |
| --- | --- | --- |
| Claude Code | `skillOverrides` or `enabledPlugins` in `.claude/settings.local.json` (project) or `~/.claude/settings.json` (global) | `disabledMcpServers` for the project in `~/.claude.json`, or `disabledMcpjsonServers` for servers from `.mcp.json` |
| Codex | A `[[skills.config]]` block with `enabled = false` in `~/.codex/config.toml` (global only) | `enabled = false` in the server's table (global only) |
| Antigravity | The `exclude` list in `skills.json` (global or per project) | `"disabled": true` in `mcp_config.json` (global or per project) |

Copying, sharing and removing also change the skill folders and server entries themselves. Folders you remove or replace are moved to `~/.loadout/removed/`.

Token figures are estimates at roughly 4 characters per token, taken from each skill's name and description.

## Safety and privacy

Loadout edits files that your tools depend on, so it is careful about who can reach it and what it writes.

### Access and data

- The server listens on `127.0.0.1` only. Each run has a new random token, and requests with a foreign `Host` or `Origin` are refused.
- It makes no network requests and collects no data.

### Secrets

- Values of environment variables and headers are never sent to the page. Secrets in URLs and command arguments are masked.
- Masking works by pattern: environment values, header values and header arguments are always masked. Tokens, long keys and URL path pieces that mix letters and digits (or are long numbers) are masked by how they look.
- A secret in an unusual form can slip through, so treat the page as showing your config, not a scrubbed copy.
- Copying an MCP server copies its keys into the destination file. The app warns you when that file is inside a project, where it could be committed. The warning uses the same test as the masking.

### Writing files

- Changes that move or rewrite folders and servers list their file steps before anything runs.
- Switches in the app wait until you press **Save**, and **Discard** drops them. Terminal commands write at once.
- A settings file is copied to `<name>.loadout-backup` before its first change. A file that cannot be parsed is left untouched.
- A settings file is read again before it is replaced. If another program changed it in the meantime (Claude Code writes `~/.claude.json` often), nothing is written and you are asked to try again.
- A switch that spans several files is rolled back if a later file cannot be written. The rollback leaves alone any file that something else has changed since, and says so.
- Skill copies are finished beside their destinations before any folder is moved, so a failed copy changes nothing, and replacing a shared skill never leaves it missing. If a later step fails, moved folders are put back.
- An unfinished copy is kept in `~/.loadout/removed/`. Git history inside a skill folder is copied with it.

### Undo

- **Undo** reverses saved switches and MCP changes made since the app started.
- Each switch records the exact entry before and after, so Undo restores what was there, including no entry at all.
- Undo acts only while the setting still holds what Loadout wrote. If an Undo fails because of the disk, it stays in the list so you can try again.
- Moved or removed skill folders are not undone for you. They are in `~/.loadout/removed/`.

## Limitations

**Platforms**

- Loadout is used day to day on Windows 11.
- On Linux (Debian 13, Node.js 24) the tests, the terminal commands and the app have been tried on sample data, with the page opened from another computer over SSH. Read-only commands have also run against a real setup. A Linux desktop browser and changes to real settings there have not been tried.
- macOS has not been tried by hand. If you test it there, please report what you find in an [issue](https://github.com/uditaswal/loadout/issues).
- The test suite runs in CI on Windows, macOS and Linux with Node.js 20, 22 and 24.

**Tools**

- MCP files written for Codex and Claude Code were read back with their command line tools. Antigravity support follows its documented file format and has not been checked against the app.
- MCP servers that arrive with a Claude plugin or a claude.ai connector are not listed.
- Claude Code has no global off switch for an MCP server. Turn it off per project, or remove it.
- Codex skill and MCP switches are global. Codex reads a project's `.codex/config.toml` only if you have marked the project as trusted.
- Plugin lists for Codex and Antigravity are read-only for now.
- The switches affect Claude Code, including the Code tab of the desktop app. They do not change claude.ai chat.
- These file formats belong to other vendors and can change.

**Safety nets**

- The check before writing narrows the window for a clash with another program but is not a lock: a write in the last instant can still be overwritten, and two Loadout windows are not coordinated. Close your Claude Code sessions if you are editing a file they are busy with.
- Undo for MCP servers and skill folders does not check for outside changes first.
- Token figures are estimates. Run `/context` in a session for the measured number.

## Development

Run the tests with Node's built-in test runner:

```bash
node --test
```

The tests run in throwaway folders under `test/.tmp` and never touch your own settings.

```text
bin/        command line launcher
src/        reading and changing each tool's files, and the local server
src/ui/     the page: HTML, CSS and one script, no framework
scripts/    single-file build
test/       tests
docs/       screenshots
```

### Releasing

This part is for the maintainer. A release publishes `@uditaswal/agentloadout` to npm from GitHub, with no stored password or token:

1. Raise `version` in `package.json` and commit.
2. Tag and push the release, using the same number:

   ```bash
   git tag v<version>
   git push origin v<version>
   ```

The **Release** workflow checks that the tag matches `package.json`, runs the tests (through `prepublishOnly`) and runs `npm publish`. It relies on this repository and `release.yml` being listed under the package's **Trusted Publisher** settings on npmjs.com.

## Contributing

Issues and pull requests are welcome. For a bug, say which tool and operating system you use, and include the relevant part of the config file with keys removed. Please add a test for any change that writes to a file.

## License

Released under the [MIT License](LICENSE).
