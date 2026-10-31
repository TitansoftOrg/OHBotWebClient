// Read the launch request first and take it out of the environment, so no child process (renderers, the Flash
// plugin) inherits the session id it carries.
const launch = require("./launch").take();

const Core = require("./core");
const Client = require("./client");

(async () => {
    let core = await new Core(launch);
    await new Client(core, launch);
})();
