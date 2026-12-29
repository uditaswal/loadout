// The file system the controller runs on under Node. "~" means the given home folder.
const fsp = require('fs/promises');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { exec } = require('child_process');

const flags = (s) => ({ isFile: s.isFile(), isDirectory: s.isDirectory(), isSymbolicLink: s.isSymbolicLink() });

function nodeEnv(home = os.homedir()) {
  const real = (p) => p.replace(/^~(?=\/|$)/, home);

  /* Written beside the target and renamed over it, so a crash cannot leave half a settings file. */
  async function writeFile(path, data, encoding) {
    let target = real(path);
    let mode;
    try {
      target = await fsp.realpath(target);
      mode = (await fsp.stat(target)).mode;
    } catch { /* a new file */ }
    /* A name nobody can guess, and never an existing file or link. */
    const temp = `${target}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fsp.writeFile(temp, data, { encoding, mode, flag: 'wx' });
    try {
      await fsp.rename(temp, target);
    } catch (error) {
      await fsp.rm(temp, { force: true });
      throw error;
    }
  }

  /* Copying onto a link would write wherever it points, even where nothing exists yet. */
  async function copyFile(a, b) {
    const there = await fsp.lstat(real(b)).catch(() => null);
    if (there && there.isSymbolicLink()) throw new Error(`${real(b)} is a link, so nothing was copied over it.`);
    await fsp.copyFile(real(a), real(b));
  }

  /* A rename cannot cross drives, and the backup folder may be on another one than the project. The copy is
     completed before the original is removed. */
  async function rename(a, b) {
    const [from, to] = [real(a), real(b)];
    try {
      return await fsp.rename(from, to);
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
    }
    /* Checked first, so clearing up after a failed copy can only ever remove what this call made. */
    if (await fsp.lstat(to).catch(() => null)) throw new Error(`${to} already exists, so nothing was moved over it.`);
    try {
      if ((await fsp.lstat(from)).isSymbolicLink()) {
        await fsp.symlink(await fsp.readlink(from), to, process.platform === 'win32' ? 'junction' : null);
      } else {
        await fsp.cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
      }
    } catch (error) {
      await fsp.rm(to, { recursive: true, force: true });
      throw error;
    }
    await fsp.rm(from, { recursive: true, force: true });
  }

  const nodeFs = {
    writeFile,
    readFile: (p, encoding) => fsp.readFile(real(p), encoding),
    readdir: async (p) => (await fsp.readdir(real(p), { withFileTypes: true })).map((e) => ({ name: e.name, ...flags(e) })),
    stat: async (p) => { const s = await fsp.stat(real(p)); return { mtimeMs: s.mtimeMs, ...flags(s) }; },
    lstat: async (p) => { const s = await fsp.lstat(real(p)); return { mtimeMs: s.mtimeMs, ...flags(s) }; },
    exists: async (p) => fs.existsSync(real(p)),
    mkdir: (p, options) => fsp.mkdir(real(p), options),
    copyFile,
    rename,
    realpath: (p) => fsp.realpath(real(p)),
    /* The same folder reached by two spellings has the same identity; null when the file system does not say. */
    identity: async (p) => {
      const s = await fsp.stat(real(p), { bigint: true });
      return s.ino ? `${s.dev}:${s.ino}` : null;
    },
  };

  return {
    fs: nodeFs,
    home,
    platform: process.platform,
    exec: (command) => new Promise((resolve) => {
      exec(command, { windowsHide: true }, (error, stdout, stderr) => resolve({ code: error ? error.code || 1 : 0, stdout, stderr }));
    }),
  };
}

module.exports = { nodeEnv };
