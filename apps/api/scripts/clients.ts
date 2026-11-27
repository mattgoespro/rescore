// Pairs and revokes the devices allowed to call the catalogue over the network.
// Use it where no Rescore desktop manages the API, such as a web server. It
// edits the keys file beside the catalogue; a running API applies the change
// on its next request.
//
//   npm run clients --workspace=@rescore/api -- list
//   npm run clients --workspace=@rescore/api -- add "Pixel 9"
//   npm run clients --workspace=@rescore/api -- revoke "Pixel 9"
import { CLIENTS_FILE } from "../src/config.js";
import { ClientKeys } from "../src/services/client-keys.js";

const [command, ...rest] = process.argv.slice(2);
const argument = rest.join(" ").trim();
const keys = new ClientKeys(CLIENTS_FILE);

switch (command) {
  case "list": {
    const devices = keys.list();
    if (!devices.length) console.log(`No paired devices in ${CLIENTS_FILE}.`);
    for (const device of devices)
      console.log(`${device.name}  ${device.id}  paired ${device.createdAt}`);
    break;
  }
  case "add": {
    if (!argument) usage();
    const { device, key } = keys.create(argument);
    console.log(`Paired ${device.name} (${device.id}).`);
    console.log(`Key, shown once: ${key}`);
    break;
  }
  case "revoke": {
    if (!argument) usage();
    if (!keys.revoke(argument)) {
      console.error(`No device named or with id ${argument}.`);
      process.exit(1);
    }
    console.log(`Revoked ${argument}.`);
    break;
  }
  default:
    usage();
}

function usage(): never {
  console.error("Usage: clients list | add <name> | revoke <name or id>");
  process.exit(2);
}
