const fs = require('fs');
const path = require('path');
const demo = require('../src/demo.js');
const Controller = require('../src/controller.js');
const { nodeEnv } = require('../src/nodefs.js');

/* Inside the repo, not the system temp folder: project scanning skips temp folders on purpose. */
function sandbox(name) {
  const home = demo.build(path.join(__dirname, '.tmp', name)).replace(/\\/g, '/');
  const controller = Controller.create(nodeEnv(home));
  const file = (relative) => path.join(home, relative);
  return {
    home,
    controller,
    file,
    text: (relative) => fs.readFileSync(file(relative), 'utf8'),
    json: (relative) => JSON.parse(fs.readFileSync(file(relative), 'utf8')),
    exists: (relative) => fs.existsSync(file(relative)),
    project: (folder) => `${home}/projects/${folder}`,
  };
}

/* Plans an intent and runs it, as the page does when the dialog is confirmed. */
async function carryOut(controller, intent, cloud) {
  const plan = await controller.plan({ intent, cloud });
  await controller.run({ id: plan.id });
  return plan;
}

module.exports = { sandbox, carryOut };
