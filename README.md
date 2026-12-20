# Skill Switchboard

See every skill, plugin and MCP server your coding agents load, and decide where each one belongs. Works with Claude Code, Codex and Antigravity. Runs on your computer, has no dependencies and sends nothing anywhere.

![The Skills screen in dark mode, showing what loads into one project](docs/skills-dark.jpg)

## The problem

You install a set of 3D skills for a video project. The next morning they are loaded into your invoicing app too, and your blog, and every other folder you open. Most installs are global by default, so each new skill or plugin adds its description to every session, in every project, whether or not it is any use there.

That has three costs:

- **Context.** Names and descriptions are read at the start of each session. The more you install, the less room is left for your code.
- **Accuracy.** A long menu of irrelevant skills makes it easier for the agent to pick the wrong one.
- **Upkeep.** If you use more than one agent, the same skill gets copied into several folders and the copies drift apart. MCP servers have to be set up again in each tool, in a different file format each time.

The settings to fix this exist, but they are spread across JSON and TOML files that are tedious to edit by hand.

## How it solves it

Skill Switchboard reads those files and shows them as one screen of switches.

| You want to | You do |
| --- | --- |
| Keep a skill or plugin in one project only | Choose the project, press **Only here** |
| Keep something available everywhere | Leave its **Everywhere** switch on |
| See what each project loads | Open **Project map** |
| Use one copy of a skill in every agent | Open **Agents**, press **Share with all agents** |
| Set up an MCP server in another tool | Open **MCP servers**, press **Add** in that tool's column |
| Take back a change | Press **Undo** |

## Features

**Skills and plugins (Claude Code)**

- Lists your personal skills, project skills, marketplace plugins, uploaded plugins and claude.ai skills together.
- Estimates the tokens each one adds, and totals them for every project and for one project.
- Four levels per skill: on, name only, slash command only, off. Plugins are on or off.
- Per-project overrides, bulk actions, search and filtering by source.

**Across agents**

- Shows which agents can see each skill, and flags copies whose contents differ.
- Shares a skill through one master folder, `~/.agents/skills`, with links for the agents that do not read it.
- Moves a global skill into a single project.
- Turns skills off in Codex and Antigravity without deleting them.

**MCP servers**

- One table of servers across Claude Code, Codex and Antigravity, global or per project.
- Copies a server from one tool to another, converting between JSON and TOML.
- Turns servers off or removes them, and marks servers that are set up differently between tools.

**The interface**

- Dark, light or matching your system.

<p>
  <img src="docs/skills-light.jpg" alt="The Skills screen in light mode" width="49%">
  <img src="docs/agents.jpg" alt="The Agents screen, with one skill whose copies differ" width="49%">
</p>
<p>
  <img src="docs/mcp.jpg" alt="The MCP servers screen comparing three tools" width="49%">
</p>

All screenshots use the built-in sample data.

## Supported tools

| Tool | Switch skills on and off | Share skills | MCP servers |
| --- | --- | --- | --- |
| Claude Code | Yes, globally and per project | Yes | Yes |
| Codex | Yes, globally | Yes | Yes |
| Antigravity | Yes | Yes | Yes |
| Cursor, Windsurf, Copilot | No | Yes | No |

## Install

You need [Node.js](https://nodejs.org) 20 or newer. There is nothing else to install and no build step.

```bash
git clone https://github.com/uditaswal/skill-switchboard.git
cd skill-switchboard
node bin/skill-switchboard.js
```

Your browser opens on the app. Keep the terminal open while you use it and press `Ctrl+C` to stop.

To run it without cloning:

```bash
npx github:uditaswal/skill-switchboard
```

To have a `skill-switchboard` command available everywhere, run `npm install -g .` inside the cloned folder.

## Usage

```text
skill-switchboard [options]

  --port <number>   port to listen on (default: any free port)
  --no-open         do not open the browser
  --demo            run on made-up sample data; your own files are not read or changed
  --help            show this text
```

Try `node bin/skill-switchboard.js --demo` first if you want to click around without touching your setup.

### Keep a skill to one project

1. On **Skills**, choose the project at the top right.
2. Find the skill or plugin and press **Only here**.

It is now off globally and on in that project. Start a new session for the change to apply.

If a project is missing from the list, open **A project is missing from the list** at the bottom of the page and paste its folder path.

### Keep one copy of a skill for all your agents

1. On **Agents**, open the skill.
2. Press **Share with all agents**, read the list of file steps, then confirm.

The shared folder holds the master copy. Edit it once and every agent sees the change.

### Run it inside Claude (optional)

`node scripts/build-artifact.js` writes `dist/skill-switchboard.html`, a single page you can ask Claude Code to publish as an artifact with desktop access. Installed as an app, it reads and changes your files. Opened in a browser, it shows a snapshot.

That file lists your own skills, servers and project folders. Do not share it.

## How it works

The app is a small Node server with a page in front of it. It keeps no database: the screen is read from, and written to, the same files your tools already use.

| What | Files |
| --- | --- |
| Claude Code switches | `~/.claude/settings.json`, `<project>/.claude/settings.local.json` |
| Claude Code MCP servers | `~/.claude.json`, `<project>/.mcp.json` |
| Codex | `~/.codex/config.toml`, `<project>/.codex/config.toml` |
| Antigravity | `~/.gemini/config/mcp_config.json`, `~/.gemini/config/skills.json`, `<project>/.agents/` |
| Shared skills | `~/.agents/skills`, `<project>/.agents/skills` |
| Removed or replaced skill folders | `~/.skill-switchboard/removed/` |

## Safety and privacy

- The server listens on `127.0.0.1` only. Each run has a new random token, and requests with a foreign `Host` or `Origin` are refused.
- It makes no network requests and collects no data.
- Values of environment variables and headers are never sent to the page. Secrets in URLs and command arguments are masked.
- Changes that move or rewrite folders and servers list their file steps before anything runs. Switches apply at once.
- A settings file is copied to `<name>.switchboard-backup` before its first change. A file that cannot be parsed is left untouched.
- **Undo** reverses switches and MCP changes made since the app started. Skill folders that were moved or removed are not undone for you; they are in `~/.skill-switchboard/removed/`.
- Copying an MCP server copies its keys into the destination file. The app warns you when that file is inside a project, where it could be committed.

## Limitations

- Tested on Windows 11. macOS and Linux have not been tried by hand yet.
- MCP files written for Codex and Claude Code were read back with their command line tools. Antigravity support follows its documented file format and has not been checked against the app.
- Token figures are estimates from the length of each name and description. Run `/context` in a session for the measured number.
- MCP servers that arrive with a Claude plugin or a claude.ai connector are not listed.
- Claude Code has no global off switch for an MCP server. Turn it off per project, or remove it.
- Codex reads a project's `.codex/config.toml` only if you have marked the project as trusted.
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

## Contributing

Issues and pull requests are welcome. For a bug, say which tool and operating system you use and include the relevant part of the config file with keys removed. Please add a test for any change that writes to a file.

## License

[MIT](LICENSE)
