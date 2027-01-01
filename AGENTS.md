# AGENTS.md

This repo is the Obsidian plugin for Vault Reminders. The plugin reads the timed tasks in a vault and sends them to the Vault Reminders push server, which sends alerts to the iPhone app. The server and the iPhone app are in a private repo, `shanesblume13/vault-reminders`, at `~/Development/vault-reminders` on Shane's Mac. `README.md` describes the task formats, the settings, and what the plugin sends.

## Definition of done

Shane approves every commit and every push. Before you ask him to commit, show him the proof.

1. Run `npm test`, `npx tsc --noEmit`, and `npm run build`. All three pass. CI runs the same three on each push.
2. If you changed what `src/parse.ts` or `src/sync.ts` does, add a test to `test/parse.test.ts` that fails without your change. `src/main.ts` needs Obsidian, so no test covers it. Put new logic in `parse.ts` or `sync.ts`, where a test can reach it.
3. If your change makes a sentence in `README.md` wrong, change that sentence in the same commit.
4. If you changed `src/main.ts` or `styles.css`, run `npm run build`, then `node tool/obsidian-check.mjs <folder>`. Use a folder outside the repo. The script opens the built plugin in a new, unpaired vault in its own Obsidian profile, so it doesn't open your vaults. It pairs through a fake server, so the plugin sends no request off the Mac. The script replaces Obsidian's command line socket, so if you use the Obsidian command line interface, quit Obsidian first. Show Shane `settings.png` and `pair.png` from the folder, and the calls that the script prints.

## Facts stated outside this repo

shasco.dev and the vault-reminders README state facts that come from this repo: the task formats, what the plugin sends, and how often it syncs. `docs/release.md` in vault-reminders lists each fact and its source here. If you change one of those sources, tell Shane which fact changed. Shane decides the words on the site.

## The server contract

The server rejects a whole upload if one reminder fails its checks. The checks are in `validateReminders` in `server/src/state.ts` in vault-reminders:

- An id is 8 lowercase hex characters, with an optional suffix of `-` and 1 to 4 digits. `fnv1a` and the duplicate suffix in `parseFile` make these ids. `parseFile` doesn't cap the suffix, so 10,000 tasks with one title in one note fail the upload.
- Each id is used once in an upload. A `task` value has the id format.
- A title has 200 UTF-16 code units or fewer. `MAX_TITLE` has the same value in both repos.
- `fireAt` is a date that `Date.parse` reads. `urgency` is `high`, `low`, or left out.
- An upload has 500 reminders or fewer. `MAX_REMINDERS` has the same value in both repos.

Done from the phone finds its task by id. So a task keeps its id when only its date changes, and a task's first ⏰ alarm keeps the id that the task had with one alarm. Tests in `test/parse.test.ts` check both. The server keeps a snooze only while the reminder's time stays the same.

If a change needs a new id format, a new limit, or a new field in `WireReminder`, the server must accept it first. The server is live, so ask Shane before you plan that change.

## High-risk areas

Shane reads every line of a change in these areas:

| Area | Code |
| --- | --- |
| Edits to notes (Done from the phone) | `markLineDone` in `src/parse.ts`, `applyDoneFromPhone` in `src/main.ts` |
| What leaves the vault | `buildPayload` in `src/sync.ts`, `sync` and the settings text in `src/main.ts`, "What the plugin sends" in `README.md` |
| Pairing, the vault token, and unpair | `ServerClient` in `src/sync.ts`, `startPairing` and `unpair` in `src/main.ts` |

When a commit touches one of these areas, add a `Full-read: <area>` trailer to the commit message, and name the area when you ask to commit.

## Releases

A release starts with a commit named `Release <version>`. It sets the version in `manifest.json` and `package.json`, and adds the version to `versions.json`. The tag and the GitHub release use the bare version, for example `0.1.4`, with no `v`. The GitHub release has `main.js`, `manifest.json`, and `styles.css` attached. Git ignores `main.js`, so run `npm run build` before you attach it. The repo is public, so ask Shane before you push a tag or publish a release.

## Known traps

When a bug gets past the tests to a real vault or the live server, add a test that fails without the fix. Then add a line here that names the fix's commit.

- The plugin also runs in Obsidian on iPhone (`isDesktopOnly` is false), where Node and Electron modules don't exist. Make HTTP calls through the `Http` function in `src/sync.ts`. The plugin gives it Obsidian's `requestUrl`.
- The Community directory review fails a manifest description that contains the word "Obsidian". The directory keeps its own copy of the description from the submission. After you change the description in `manifest.json`, tell Shane to change it under **Edit listing** too.
- Release 0.1.4 (df965e9) fixed what the directory review flagged in 0.1.3. Keep these fixes: `createDiv` for the pairing code, `void` before a promise that the code doesn't wait for, and a typed result from `loadData`.
- The directory review fails any API newer than `minAppVersion`, even behind a check, and a failed review keeps the plugin out of Obsidian's own plugin list. 0.1.4 failed this way: it called `setDestructive` (1.13) on the Unpair button. 0.1.5 went back to `setWarning`. The lint rules didn't catch it on Shane's Mac, so ask Shane to run **Review branch** on the plugin's directory page before each release.
- After Done from the phone ticks tasks off, scan the vault again before the upload. Otherwise the plugin sends the finished tasks back to the server (dcb872b).
