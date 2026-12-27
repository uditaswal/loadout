# Loadout

Choose which skills, plugins and MCP servers each project carries. Loadout shows what Claude Code, Codex and Antigravity load, what each item costs in context, and lets you switch it off globally or per project. It runs on your computer, has no dependencies and sends nothing anywhere.

A loadout is the gear you equip before a mission: only what that mission needs, not everything you own.

![The Overview screen: every tool found on the machine, what each has installed, and the projects each one knows](docs/overview.png)

## The problem

Most coding agents load their extensions on every session, in every project, whether or not that project needs them. The mechanics matter, because they decide what it costs you:

| What | When it enters the context window |
| --- | --- |
| A skill's **name and description** | At the start of every session where the skill is enabled |
| A skill's **SKILL.md body** and bundled files | Only when the skill is actually used |
| A **plugin** | All of its skills, commands and agents, plus any MCP server it bundles |
| An **MCP server** | Its tool definitions (names, descriptions, JSON schemas), unless the client defers them |

The descriptions are the part you pay for up front. They have to be long enough for the model to know when to use the skill, so one is easily 100 tokens. As an illustration, thirty skills at 100 tokens each is about 3,000 tokens in the context before you type anything, and that cost repeats in every project and every session.

Installing a skill globally is the default, so the cost grows with each install:

- **Context and usage.** Those tokens sit in the window for the whole session. They leave less room for your code, and they count toward your usage limits or API cost on every request. Prompt caching makes the repeats cheaper, not free.
- **Selection accuracy.** The model chooses a skill by reading the list of descriptions. A three.js skill in the list while you edit an invoicing API is noise, and every unrelated entry makes a wrong match more likely.
- **Drift.** If you use more than one agent, the same skill ends up copied into several folders, the copies diverge, and each MCP server has to be configured again in a different file format.

The fix is to sort what you install into scopes and load only what a project needs. The controls exist, but they are spread across JSON and TOML files in several places.

## The approach

Treat every skill, plugin and server as belonging to one of three scopes:

| Scope | What belongs there | Example |
| --- | --- | --- |
| **Global** | Small, general, used in most projects | Writing style, code review, art direction |
| **Project** | Specific to one codebase or domain | Three.js, a payments API, a video editor |
| **Off** | Installed but not needed now | Anything you used once |

Claude Code resolves each switch in this order, most specific first:

```text
<project>/.claude/settings.local.json   (yours, git-ignored)
<project>/.claude/settings.json         (shared with the team)
~/.claude/settings.json                 (global)
```

Skills have four levels: `on`, `name-only` (the name stays in the list, the description is dropped), `user-invocable-only` (costs no context; you start it by typing `/name`) and `off`. Plugins are on or off. "Only here" in this app writes `off` globally and `on` in one project, and removes stale overrides from other projects, so a skill ends up loaded in exactly the places you chose.

Loadout reads the files for you, shows the cost of each item, and makes those edits safely.

## Why "Loadout"?

In games and in the military, a loadout is the gear you choose to carry into one mission. You don't bring everything you own, because extra weight slows you down and the wrong kit gets in the way.

Coding agents have the same problem. Every skill, plugin and MCP server you install goes along on every session, whether or not the project needs it, and each one uses up context. Loadout lets you choose the kit per project: a small set that travels everywhere, plus the specialist tools only where the work calls for them.

The three scopes follow the same idea. **Global** is the kit you take on every mission, **Project** is gear for one mission, and **Off** stays at base.

## What it does

![The Skills screen: token cost per skill, with switches for everywhere and for this project](docs/skills-dark.png)

**See everything**

- **Overview.** Which AI tools are installed, and for each one its skills, plugins, MCP servers and projects. A "Worth a look" list points at what to fix first.
- **Projects from every tool.** Projects are collected from Claude Code, Codex and Antigravity, and each one is tagged with the tools that know it. A tool filter limits every screen to one tool's projects.
- **Project map.** Which projects load each skill or plugin, in words, with a toggle per project and an **Only in** menu to keep one to a single project.

**Control it**

- **Skills and plugins (Claude Code).** Per-item cost, global and per-project switches, "Only here", bulk actions, and a reset for one project.
- **Skill sharing.** Shows which tools can see each skill and flags copies whose contents differ. Shares one master copy through `~/.agents/skills`, adds or moves all or selected skills from one tool to another, and moves a global skill into one project.
- **MCP servers.** One table across the three tools, global or per project. Copy a server between tools (JSON and TOML are converted for you), turn it off, or remove it.
- **Undo** for switches and MCP changes, and a preview of the file steps before anything is moved or rewritten.
- **Terminal commands.** `loadout list`, `loadout only three-js` and the rest do the same from a shell, without opening the app. See [From the terminal](#from-the-terminal).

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

## Install

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing else to install and no build step.

```bash
git clone https://github.com/uditaswal/loadout.git
cd loadout
node bin/loadout.js
```

Your browser opens on the app. Keep the terminal open while you use it and press `Ctrl+C` to stop.

To run it without cloning:

```bash
npx github:uditaswal/loadout
```

To get a `loadout` command everywhere, run `npm install -g .` inside the cloned folder. The npm package is named `@uditaswal/agentloadout` and the command it installs is `loadout`.

### Update

```bash
cd loadout
git pull
```

If you installed the command with `npm install -g .`, run that again after pulling. With `npx` there is nothing to update by hand, but npm may reuse a cached copy; `npm cache clean --force` makes the next run fetch the latest.

### Uninstall

The tool installs nothing outside its own folder, so removal is short:

1. Stop it with `Ctrl+C`.
2. Delete the cloned folder, or run `npm uninstall -g @uditaswal/agentloadout` if you installed it globally.
3. Optional: delete `~/.loadout`. It holds the demo data and any skill folders you removed or replaced through the app. Look inside first if you might want one back.
4. Optional: delete the `*.loadout-backup` files next to your settings. They are the copies taken before the first change to each file.

The switches you set stay in your tool's own settings files, so they keep working after you remove the app. To undo them, use **Reset this project** and **Undo** before you uninstall, or restore a file from its backup.

## Usage

```text
loadout [options]            open the app

  --port <number>   port to listen on (default: any free port)
  --no-open         do not open the browser
  --demo            run on made-up sample data; your own files are not read or changed
  --help            show this text

loadout <command> [options]  work from the terminal (see below)
```

Try `node bin/loadout.js --demo` first if you want to click around without touching your setup. The demo lists projects such as `video-studio` that do not exist on your machine. Without `--demo` it lists your real ones. Starting the app with `--demo` resets the sample data; the terminal commands keep it between runs, so you can follow a change with a `list`. Delete `~/.loadout/demo` to start over.

### From the terminal

Every command that changes something makes the same edit as the page. **Undo** lives inside the running app and a command exits when it is done, so to reverse a terminal change use `loadout reset` (it removes all of that project's own switches) or set the item back with `loadout on`. `--dry-run` shows the edit first.

```text
See what you have
  loadout list                     skills and plugins in this project, with token cost
  loadout tools                    every AI tool found, with its skills, plugins, servers, projects
  loadout projects                 projects from Claude Code, Codex and Antigravity
  loadout mcp                      MCP servers across the three tools

Change it (Claude Code skills and plugins)
  loadout only <name...>           off everywhere, on in this project
  loadout off <name...>            switch off in this project
  loadout on <name...>             switch on in this project
  loadout set <mode> <name...>     on, off, name-only, user-invocable-only or inherit
  loadout reset                    remove this project's own switches

Options
  -p, --project <name|folder>      the project to look at or change (default: the folder you are in)
  -g, --global                     ignore the folder you are in; use the defaults
  -n, --dry-run                    show what would change and change nothing
      --json                       machine-readable output for list, tools, projects and mcp
```

Run a command inside a project folder and it works on that project. Elsewhere, or with `--global`, `list`, `off`, `on` and `set` use the defaults that every project starts from. `only` and `reset` always need a project. A name can be shortened when it is unambiguous (`loadout only three`).

```text
$ cd video-studio
$ loadout list
Claude Code skills and plugins in video-studio

NAME           KIND    TOKENS  STATE  SET AT   FROM
three-js       plugin     117  on     default  plugin directory
seo-kit        plugin      71  on     default  plugin directory
...
~409 tokens of descriptions load in video-studio (9 of 9 on).

$ loadout only three-js seo-kit
Set three-js: off everywhere (default)
Set three-js: on in video-studio
Set seo-kit: off everywhere (default)
Set seo-kit: on in video-studio

video-studio: ~409 tokens, unchanged
Other projects, by default: ~389 -> ~201 tokens (-188)
```

A folder that no tool has opened yet can be named by its path: `loadout only three-js --project ./new-site`. The commands that change things work on Claude Code skills and plugins, which is where the per-project switches are. `loadout mcp` only lists servers; copying or switching them, and sharing skills between tools, are done in the app.

### Keep a skill to one project

1. On **Skills**, choose the project at the top right. The **Tool** filter next to it limits the list to one tool's projects.
2. Find the skill or plugin and press **Only here**.

It is now off globally and on in that project. Start a new session for the change to apply.

If a project is missing from the list, open **A project is missing from the list** at the bottom of the page and paste its folder path.

### Keep one copy of a skill for all your agents

1. On **Skill sharing**, open the skill.
2. Press **Share with all agents**, read the list of file steps, then confirm.

The shared folder holds the master copy. Edit it once and every agent sees the change.

### Run it inside Claude (optional)

`node scripts/build-artifact.js` writes `dist/loadout.html`, a single page you can ask Claude Code to publish as an artifact with desktop access. Installed as an app, it reads and changes your files. Opened in a browser, it shows a snapshot.

That file lists your own skills, servers and project folders. It is git-ignored. Do not share it.

## How it works

The app is a small Node server with a page in front of it. It keeps no database: the screen is read from, and written to, the same files your tools already use.

**Where it reads**

| What | Files |
| --- | --- |
| Claude Code skills and plugins | `~/.claude/skills`, `<project>/.claude/skills`, `~/.claude/plugins`, plus the claude.ai items synced under `~/.claude` |
| Codex skills and plugins | `~/.codex/skills`, and `[plugins."name@source"]` in `~/.codex/config.toml` |
| Antigravity skills and plugins | `~/.gemini/config/skills`, and `plugins` in `~/.gemini/config/config.json` |
| Shared skills | `~/.agents/skills`, `<project>/.agents/skills` |
| MCP servers | `~/.claude.json`, `<project>/.mcp.json`, `[mcp_servers.*]` in `~/.codex/config.toml`, `~/.gemini/config/mcp_config.json`, `<project>/.agents/mcp_config.json` |
| Projects | `projects` in `~/.claude.json`, `[projects.*]` in `~/.codex/config.toml`, `projects` in `~/.gemini/projects.json`, plus any folder that has a tool's own config folder in it |

A project counts for a tool if that tool has recorded it, or if the folder holds that tool's config (`.claude`, `.codex`, `.agents/mcp_config.json`, `.cursor` and so on). Your home folder and temporary folders are skipped, and a project must exist on disk to be listed.

**Where it writes**

| | Skill or plugin | MCP server |
| --- | --- | --- |
| Claude Code | `skillOverrides` or `enabledPlugins` in `.claude/settings.local.json` (project) or `~/.claude/settings.json` (global) | `disabledMcpServers` for the project in `~/.claude.json`, or `disabledMcpjsonServers` for servers from `.mcp.json` |
| Codex | A `[[skills.config]]` block with `enabled = false` in `~/.codex/config.toml` (global only) | `enabled = false` in the server's table (global only) |
| Antigravity | The `exclude` list in `skills.json` (global or per project) | `"disabled": true` in `mcp_config.json` (global or per project) |

Copying, sharing and removing also touch the skill folders and server entries themselves. Folders you remove or replace are moved to `~/.loadout/removed/`.

Token figures are estimates at roughly 4 characters per token, taken from each skill's name and description.

## Safety and privacy

- The server listens on `127.0.0.1` only. Each run has a new random token, and requests with a foreign `Host` or `Origin` are refused.
- It makes no network requests and collects no data.
- Values of environment variables and headers are never sent to the page. Secrets in URLs and command arguments are masked.
- Changes that move or rewrite folders and servers list their file steps before anything runs.
- Switches wait until you press **Save**, and **Discard** drops them. Terminal commands write at once.
- A settings file is copied to `<name>.loadout-backup` before its first change. A file that cannot be parsed is left untouched.
- Before a settings file is replaced, it is read again. If another program (Claude Code writes `~/.claude.json` often) changed it in the meantime, nothing is written and you are asked to try again. A switch that spans several files is rolled back if a later file cannot be written, and the rollback leaves alone any file that something else has changed since, and says so.
- **Undo** reverses saved switches and MCP changes made since the app started. Each switch records the exact entry before and after, so Undo puts back precisely what was there (including no entry at all), and only while the setting still holds what Loadout wrote; if something else changed it, Undo leaves it alone. If an Undo fails because of the disk, it stays in the list to try again. Skill folders that were moved or removed are not undone for you; they are in `~/.loadout/removed/`.
- Skill copies are all finished beside their destinations before any folder is moved, so a copy that fails changes nothing, and replacing a shared skill never leaves it missing. If a later step fails, folders that were moved are put back. An unfinished copy is kept in `~/.loadout/removed/`. Git history inside a skill folder is copied with it.
- Secrets are masked by pattern: environment values and header values always, header arguments always, and tokens, long keys and URL path pieces that mix letters and digits (or are long numbers) by how they look. The warning before a server is copied into a project uses the same test, so what is hidden on screen is also what triggers the warning. A secret in an unusual form can slip through, so treat the page as showing your config, not a scrubbed copy.
- Copying an MCP server copies its keys into the destination file. The app warns you when that file is inside a project, where it could be committed.

## Limitations

- Used day to day on Windows 11. On Linux (Debian 13, Node 24) the tests, the terminal commands and the app have been tried on sample data, with the page opened from another computer over SSH; a Linux desktop browser and real tool settings there have not been tried. The test suite also runs in CI on Windows, macOS and Linux with Node 20, 22 and 24.
- Not tried by hand on macOS (I don't own a Mac). If you test it there, please leave a comment in an [issue](https://github.com/uditaswal/loadout/issues).
- MCP files written for Codex and Claude Code were read back with their command line tools. Antigravity support follows its documented file format and has not been checked against the app.
- The check before writing narrows the window for a clash with another program but is not a lock: a write in the last instant can still be overwritten, and two Loadout windows are not coordinated. Close Claude Code's sessions if you are editing a file it is busy with.
- Undo for MCP servers and skill folders does not check for outside changes first.
- Token figures are estimates. Run `/context` in a session for the measured number.
- MCP servers that arrive with a Claude plugin or a claude.ai connector are not listed.
- Claude Code has no global off switch for an MCP server. Turn it off per project, or remove it.
- Codex skill and MCP switches are global. Codex reads a project's `.codex/config.toml` only if you have marked the project as trusted.
- Plugin lists for Codex and Antigravity are read-only for now.
- The switches affect Claude Code, including the Code tab of the desktop app. They do not change claude.ai chat.
- These file formats belong to other vendors and can change.

## Development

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
```

### Releasing

For the maintainer. A release publishes the `@uditaswal/agentloadout` package to npm from GitHub, with no stored password or token:

1. Raise `version` in `package.json`, commit, then `git tag v<version>` and `git push origin v<version>`.
2. The **Release** workflow checks that the tag matches `package.json`, runs the tests (through `prepublishOnly`) and runs `npm publish`.

The first release is done by hand with `npm login` and `npm publish`. After that, add this repo and `release.yml` under the package's **Trusted Publisher** settings on npmjs.com.

## Contributing

Issues and pull requests are welcome. For a bug, say which tool and operating system you use and include the relevant part of the config file with keys removed. Please add a test for any change that writes to a file.

## License

[MIT](LICENSE)
