// The file system the controller runs on under Node. "~" means the given home folder.
const fsp = require('fs/promises');
const fs = require('fs');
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
    const temp = `${target}.${process.pid}.tmp`;
    await fsp.writeFile(temp, data, { encoding, mode });
    try {
      await fsp.rename(temp, target);
    } catch (error) {
      await fsp.rm(temp, { force: true });
      throw error;
    }
  }

  const nodeFs = {
    writeFile,
    readFile: (p, encoding) => fsp.readFile(real(p), encoding),
    readdir: async (p) => (await fsp.readdir(real(p), { withFileTypes: true })).map((e) => ({ name: e.name, ...flags(e) })),
    stat: async (p) => { const s = await fsp.stat(real(p)); return { mtimeMs: s.mtimeMs, ...flags(s) }; },
    lstat: async (p) => { const s = await fsp.lstat(real(p)); return { mtimeMs: s.mtimeMs, ...flags(s) }; },
    exists: async (p) => fs.existsSync(real(p)),
    mkdir: (p, options) => fsp.mkdir(real(p), options),
    copyFile: (a, b) => fsp.copyFile(real(a), real(b)),
    rename: (a, b) => fsp.rename(real(a), real(b)),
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
