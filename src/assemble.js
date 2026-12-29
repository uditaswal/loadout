// Joins the page, its styles and its scripts into one HTML document.
const fs = require('fs');
const path = require('path');

const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');

/* The browser only needs the logic itself when there is no server behind the page, except core.js, which it
   always uses to show unsaved switches, and guide.js, which fills the Commands tab. */
const LOGIC = ['toml.js', 'core.js', 'agents.js', 'mcp.js', 'inventory.js', 'controller.js'];

function assemble({ standalone = false, snapshot = null, nonce = '' } = {}) {
  const scripts = [...(standalone ? LOGIC : ['core.js']), 'guide.js', 'ui/app.js'];
  const attribute = nonce ? ` nonce="${nonce}"` : '';
  const data = JSON.stringify(snapshot).replace(/</g, '\\u003c');
  return read('ui/index.html')
    .replace('/*__STYLES__*/', () => read('ui/styles.css'))
    .replace('<!--__SCRIPTS__-->', () => [
      `<script type="application/json" id="snapshot">${data}</script>`,
      ...scripts.map((name) => `<script${attribute}>\n${read(name)}\n</script>`),
    ].join('\n'));
}

module.exports = { assemble };
