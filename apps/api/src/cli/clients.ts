// Sets the password new devices sign in with, and pairs and revokes the
// devices allowed to call the catalogue over the network.
// Use it where no Rescore desktop manages the API, such as a web server. It
// edits the keys file beside the catalogue; a running API applies the change
// within a few seconds, and opens its network listener for the first device.
//
//   npm run clients --workspace=@rescore/api -- password
//   npm run clients --workspace=@rescore/api -- list
//   npm run clients --workspace=@rescore/api -- add "Pixel 9"
//   npm run clients --workspace=@rescore/api -- revoke "Pixel 9"
//
// On a server, run the built copy: node dist/cli/clients.js add "Pixel 9".
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { CLIENTS_FILE, PASSWORD_FILE } from "../config.js";
import {
  AccessPassword,
  passwordProblem,
} from "../services/access-password.js";
import { ClientKeys } from "../services/client-keys.js";

const [command, ...rest] = process.argv.slice(2);
const argument = rest.join(" ").trim();
const keys = new ClientKeys(CLIENTS_FILE);

switch (command) {
  case "password": {
    const password = new AccessPassword(PASSWORD_FILE);
    if (argument === "off") {
      await password.clear();
      console.log("Password sign-in is off. Connected devices stay connected.");
      break;
    }
    if (argument) {
      usage();
    }
    await password.set(await askNewPassword());
    const publicUrl = process.env.RESCORE_PUBLIC_URL?.trim();
    console.log("Password set. Connected devices stay connected.");
    console.log(
      `On a new device, enter${publicUrl ? ` the address ${publicUrl} and` : ""} this password.`,
    );
    break;
  }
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
    const publicUrl = process.env.RESCORE_PUBLIC_URL?.trim();
    if (publicUrl) {
      console.log(`Address: ${publicUrl}`);
    }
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

function checkedPassword(password: string): string {
  const problem = passwordProblem(password);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  return password;
}

async function askNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) {
    const [firstLine = ""] = (await text(process.stdin)).split(/\r?\n/, 1);
    return checkedPassword(firstLine);
  }

  // The terminal would otherwise show each character as it is typed.
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
  });

  // Ctrl+C and Ctrl+D close it, and the question would then never settle.
  function cancel(): never {
    console.error("\nCancelled. Nothing was changed.");
    process.exit(130);
  }
  input.once("close", cancel);
  process.stdout.write("New password: ");
  const first = await input.question("");
  process.stdout.write("\n");
  checkedPassword(first);
  process.stdout.write("Again: ");
  const second = await input.question("");
  process.stdout.write("\n");
  input.off("close", cancel);
  input.close();
  if (first !== second) {
    console.error("The passwords differ. Nothing was changed.");
    process.exit(1);
  }
  return first;
}

function usage(): never {
  console.error(
    "Usage: clients password [off] | list | add <name> | revoke <name or id>",
  );
  process.exit(2);
}
