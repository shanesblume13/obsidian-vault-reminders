// Loads the built plugin in Obsidian, in a new unpaired vault and a separate Obsidian profile, and
// saves screenshots of the plugin's settings and its Pair modal. The profile has no other vaults.
// The pairing step uses the plugin's own ServerClient with a fake Http function, so the plugin
// sends no request off the Mac. Run `npm run build` first.
// Usage: node tool/obsidian-check.mjs <folder for settings.png and pair.png>
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2] ?? ".");
const repo = resolve(import.meta.dirname, "..");
const app = "/Applications/Obsidian.app/Contents/MacOS/Obsidian";
const port = 9333;
const dir = mkdtempSync(join(tmpdir(), "vault-reminders-check-"));
const vault = join(dir, "vault");
const profile = join(dir, "profile");

// The vault: one note with reminders. The plugin goes in after the vault opens: a new vault that
// already has plugins makes Obsidian ask whether to trust it.
const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
mkdirSync(vault);
writeFileSync(join(vault, "Reminders.md"), `- [ ] Call Mom (@${day} 18:00)\n- [ ] Pay rent 📅 ${day} ⏰ 09:00 ⏰ 16:00\n- [x] Done already (@${day} 10:00)\n`);

// The profile: this vault only, no updates, and the same Obsidian version as the main profile.
mkdirSync(profile);
writeFileSync(join(profile, "obsidian.json"), JSON.stringify({ vaults: { a0b1c2d3e4f5a6b7: { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }));
const mainProfile = join(homedir(), "Library", "Application Support", "obsidian");
for (const f of readdirSync(mainProfile).filter((f) => /^obsidian-[\d.]+\.asar$/.test(f))) copyFileSync(join(mainProfile, f), join(profile, f));

// The last two switches keep a window that other windows cover drawing frames for the screenshots.
// shortcut: Obsidian 1.15.1 replaces ~/.obsidian-cli.sock at start and deletes it at quit, so an open
// Obsidian with its command line interface on loses that interface until it restarts. Quit Obsidian first if you use it.
const obsidian = spawn(app, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((ts) => ts.filter((t) => t.type === "page"), () => []);

// A Chrome DevTools Protocol connection to one Obsidian window.
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let next = 0;
  const call = (method, params = {}, ms = 15_000) =>
    new Promise((ok, fail) => {
      const id = ++next;
      setTimeout(() => fail(new Error(`${method} timed out`)), ms).unref();
      const on = (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== id) return;
        ws.removeEventListener("message", on);
        m.error ? fail(new Error(m.error.message)) : ok(m.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expr) => {
    const r = await call("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  // A second Obsidian window sometimes sends no new frame, and the capture waits for one. Retry.
  const shot = async (file) => {
    for (let i = 1; ; i++) {
      await call("Page.bringToFront");
      await run("return document.body.offsetHeight");
      try {
        return writeFileSync(file, Buffer.from((await call("Page.captureScreenshot", { format: "png" }, 5_000)).data, "base64"));
      } catch (e) {
        if (i === 3) throw e;
      }
    }
  };
  return { run, shot, close: () => ws.close() };
}

try {
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    page = (await targets()).find((t) => t.url.includes("index.html"));
  }
  if (!page) throw new Error("Obsidian didn't open the vault");
  const main = await connect(page);

  // Wait for the workspace, add the built plugin, turn off Restricted mode, and turn the plugin on.
  for (let i = 0; i < 60 && !(await main.run("return !!window.app?.workspace?.layoutReady")); i++) await sleep(500);
  const plugin = join(vault, ".obsidian", "plugins", "vault-reminders");
  mkdirSync(plugin, { recursive: true });
  for (const f of ["main.js", "manifest.json", "styles.css"]) copyFileSync(join(repo, f), join(plugin, f));
  const loaded = await main.run(`await app.plugins.loadManifests(); await app.plugins.setEnable(true); await app.plugins.enablePluginAndSave("vault-reminders"); return !!app.plugins.plugins["vault-reminders"];`);
  if (!loaded) throw new Error("The plugin didn't load");
  const found = await main.run(`const p = app.plugins.plugins["vault-reminders"]; return { paired: p.settings.credentials !== null, reminders: (await p.scanVault()).map((r) => r.title + " " + r.fireAt) };`);
  console.log(JSON.stringify(found, null, 2));
  if (found.paired) throw new Error("The check vault is paired");

  // Obsidian 1.15.1 opens Settings in a window of its own.
  const before = new Set((await targets()).map((t) => t.id));
  await main.run(`app.setting.open(); app.setting.openTabById("vault-reminders");`);
  let win;
  for (let i = 0; i < 20 && !win; i++) {
    await sleep(500);
    win = (await targets()).find((t) => !before.has(t.id));
  }
  const settings = win ? await connect(win) : main;
  await sleep(1000);
  mkdirSync(out, { recursive: true });
  await settings.shot(join(out, "settings.png"));

  // Pair through a fake server: the real ServerClient and PairModal run, and the fake records each call.
  await main.run(`
    const p = app.plugins.plugins["vault-reminders"];
    const Client = p.client().constructor;
    window.checkCalls = [];
    const fake = async (req) => {
      const path = new URL(req.url).pathname;
      window.checkCalls.push({ call: req.method + " " + path, body: req.body && JSON.parse(req.body) });
      if (path === "/v1/vaults") return { status: 201, json: { vaultId: "check", vaultToken: "check-token" } };
      if (path.endsWith("/pair-codes")) return { status: 201, json: { code: "K7QM-2XPA", expiresAt: new Date(Date.now() + 600_000).toISOString() } };
      if (path.endsWith("/reminders")) return { status: 200, json: { scheduled: JSON.parse(req.body).reminders.length } };
      if (path.endsWith("/done")) return { status: 200, json: { ids: [] } };
      return { status: 404, json: { error: "the check server has no " + path } };
    };
    p.client = () => new Client("https://check.invalid", fake);`);
  await settings.run(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Show code").click();`);
  await sleep(1500);
  const where = await settings.run(`return !!document.querySelector(".vault-reminders-code");`) ? settings : main;
  const modal = await where.run(`return document.querySelector(".vault-reminders-code")?.closest(".modal")?.innerText ?? null;`);
  if (!modal) throw new Error("The Pair modal didn't open");
  await where.shot(join(out, "pair.png"));
  console.log(JSON.stringify({ modal, calls: await main.run("return window.checkCalls;") }, null, 2));
  console.log(`Saved settings.png and pair.png in ${out}`);
  settings.close();
  main.close();
} finally {
  if (obsidian.exitCode === null && obsidian.signalCode === null) {
    const exited = new Promise((r) => obsidian.once("exit", r));
    obsidian.kill();
    await exited;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
