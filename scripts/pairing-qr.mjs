// Shows a pairing link as a QR code in the terminal, for the Android app's
// Settings → Scan pairing code. The link comes from the API's clients command
// on a server (`node dist/cli/clients.js add <name>` with RESCORE_PUBLIC_URL
// set) and holds a device key, so it is drawn here and never sent anywhere.
//
//   node scripts/pairing-qr.mjs        then paste the link and press Enter
//
// The link is read from the input rather than the command line: its `&` breaks
// a command line that runs through cmd.exe, as Node shims on Windows do.
import { createInterface } from "node:readline/promises";
import QRCode from "qrcode";

const input = createInterface({ input: process.stdin, output: process.stdout });
const link = (await input.question("Pairing link: ")).trim();
input.close();
let parsed;
try {
  parsed = new URL(link);
} catch {
  parsed = null;
}
if (
  !parsed ||
  parsed.protocol !== "rescore:" ||
  !parsed.searchParams.get("url") ||
  !parsed.searchParams.get("key")
) {
  console.error("That is not a pairing link: rescore://pair?url=…&key=…");
  process.exit(2);
}
console.log(await QRCode.toString(link, { type: "terminal", small: true }));
console.log(`Address: ${parsed.searchParams.get("url")}`);
