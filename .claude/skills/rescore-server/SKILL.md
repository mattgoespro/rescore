---
name: rescore-server
description: Runs Rescore's Linux catalogue server scripts. Use when asked to deploy or release the API, set up a server, check the server's status, health or cataloguing progress, read its logs, set its sign-in password, or list, add or revoke its devices.
---

# Rescore server

You run these commands; Matt does not. Run them from the repository root and report what they print.

The server is the SSH config Host `rescore` unless the user names another target (`<user>@<address>` or a Host); pass that target after the subcommand.

## Commands

| Asked to                             | Run                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy or release the API            | `npx tsx scripts/deploy-server.ts release`, then the status command (Release, below)                                                                                                                                |
| Check status or health               | `npx tsx scripts/server.ts status`. Exit 1 means a row needs attention: report that row.                                                                                                                            |
| Follow cataloguing or TMDb hydration | `npx tsx scripts/server.ts progress`. It runs until both finish, possibly hours: run it in the background and read its output.                                                                                      |
| Read the logs                        | `ssh rescore "sudo -n journalctl -u rescore -n 100 --no-pager -o cat"`. `npx tsx scripts/server.ts logs` follows the log without end.                                                                               |
| Set the sign-in password             | Give the user `npx tsx scripts/server.ts password` to run in their own terminal. It asks for the password on the server's terminal, so the password stays out of the conversation.                                  |
| List, add or revoke devices          | `ssh rescore "sudo -n rescore-clients list"`, then `add '<name>'` or `revoke '<name>'` in place of `list`. `add` prints a device key: pass it on only to the user.                                                  |
| Set up a new server                  | `npx tsx scripts/deploy-server.ts setup <user>@<address> [--host <name>] [--region <XX>]`. It turns off SSH password login and sets the firewall, so confirm with the user first. An SSH Host alias needs `--host`. |

## Release

1. Check that `apps/api/src/tmdb-keys.local.ts` exists. The release carries those TMDb keys, so it goes only to the user's own server.
2. Run the release. Done when it prints `Released <id>.`
3. Run the status command. Done when its Release row shows that `<id>` and it ends with `Running.` If the Release row shows an older id, `release.sh` rolled back because `/health` did not answer within a minute: read the logs and report why.

Release the API before installing desktop or Android builds that call new endpoints.

Setup steps, backups and upkeep: `docs/server-deployment.md`.
