import { App, Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, debounce, requestUrl } from "obsidian";
import { ParsedReminder, markLineDone, parseFile } from "./parse";
import { Http, MAX_REMINDERS, ServerClient, ServerError, VaultCredentials, buildPayload, pairLink, payloadFingerprint, qrPath } from "./sync";

interface VaultRemindersSettings {
  serverUrl: string;
  defaultTime: string;
  includeDueDates: boolean;
  hideTitles: boolean;
  /** Send note paths and the vault name so a notification can open its note. */
  noteLinks: boolean;
  horizonDays: number;
  credentials: VaultCredentials | null;
  /** Past reminders the server asked the plugin to keep sending (snoozed, or gone off recently). */
  keepIds: string[];
}

const DEFAULT_SETTINGS: VaultRemindersSettings = {
  serverUrl: "https://vault-reminders.vault-reminders-server.workers.dev",
  defaultTime: "09:00",
  includeDueDates: true,
  hideTitles: false,
  noteLinks: false,
  horizonDays: 60,
  credentials: null,
  keepIds: [],
};

const PERIODIC_SYNC_MS = 10 * 60 * 1000;
// Upload at least this often, so the server drops expired reminders and Done items even in a quiet vault.
const MAX_UPLOAD_GAP_MS = 60 * 60 * 1000;

const obsidianHttp: Http = async (req) => {
  const res = await requestUrl({
    url: req.url,
    method: req.method,
    headers: req.headers,
    body: req.body,
    contentType: "application/json",
    throw: false,
  });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = null;
  }
  return { status: res.status, json };
};

export default class VaultRemindersPlugin extends Plugin {
  settings: VaultRemindersSettings = { ...DEFAULT_SETTINGS };
  private lastFingerprint = "";
  private lastUploadAt = 0;
  private lastSkipped = 0;
  private index = new Map<string, ParsedReminder>();
  private syncing = false;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new VaultRemindersSettingTab(this.app, this));

    this.addCommand({
      id: "sync-now",
      name: "Sync reminders now",
      callback: () => this.sync(true),
    });
    this.addCommand({
      id: "pair-phone",
      name: "Pair an iPhone",
      callback: () => this.startPairing(),
    });

    const debounced = debounce(() => this.sync(false), 3000, true);
    this.registerEvent(this.app.vault.on("modify", (f) => f instanceof TFile && f.extension === "md" && debounced()));
    this.registerEvent(this.app.vault.on("delete", () => debounced()));
    this.registerEvent(this.app.vault.on("rename", () => debounced()));
    this.registerInterval(window.setInterval(() => void this.sync(false), PERIODIC_SYNC_MS));
    this.app.workspace.onLayoutReady(() => this.sync(false));
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<VaultRemindersSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...saved };
    // Settings saved by older versions can hold an empty address, which can never pair.
    if (!this.settings.serverUrl.trim()) this.settings.serverUrl = DEFAULT_SETTINGS.serverUrl;
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.lastFingerprint = "";
  }

  client(): ServerClient | null {
    if (!this.settings.serverUrl.startsWith("https://")) return null;
    return new ServerClient(this.settings.serverUrl, obsidianHttp);
  }

  async scanVault(): Promise<ParsedReminder[]> {
    const opts = { defaultTime: this.settings.defaultTime, includeDueDates: this.settings.includeDueDates };
    const all: ParsedReminder[] = [];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const content = await this.app.vault.cachedRead(file);
      if (!content.includes("[")) continue;
      all.push(...parseFile(file.path, content, opts));
    }
    this.index = new Map(all.map((r) => [r.id, r]));
    return all;
  }

  /** Note links need paths, and Hide titles keeps paths in the vault too. */
  sendsNoteLinks(): boolean {
    return this.settings.noteLinks && !this.settings.hideTitles;
  }

  async sync(userAsked: boolean): Promise<void> {
    const client = this.client();
    const creds = this.settings.credentials;
    if (!client || !creds) {
      if (userAsked) new Notice("Vault Reminders: pair an iPhone first (Settings → Vault Reminders).");
      return;
    }
    if (this.syncing) return;
    this.syncing = true;
    try {
      // Scan after ticking Done tasks, so a task the phone finished isn't uploaded again.
      await this.applyDoneFromPhone(client, creds);
      const reminders = await this.scanVault();
      const payload = buildPayload(reminders, {
        keepIds: new Set(this.settings.keepIds),
        hideTitles: this.settings.hideTitles,
        sendPaths: this.sendsNoteLinks(),
        now: new Date(),
        horizonDays: this.settings.horizonDays,
        maxReminders: MAX_REMINDERS,
      });
      const vaultName = this.sendsNoteLinks() ? this.app.vault.getName() : undefined;
      const fingerprint = payloadFingerprint(payload) + (vaultName ?? "");
      if (fingerprint !== this.lastFingerprint || userAsked || Date.now() - this.lastUploadAt >= MAX_UPLOAD_GAP_MS) {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const res = await client.putReminders(creds, payload, tz, vaultName, this.settings.hideTitles);
        this.lastFingerprint = fingerprint;
        this.lastUploadAt = Date.now();
        if (res.keep && res.keep.join() !== this.settings.keepIds.join()) {
          this.settings.keepIds = res.keep;
          await this.saveSettings();
        }
        const skipped = res.skipped ?? 0;
        // Say so when the free plan starts leaving reminders out, not on every sync.
        if (skipped > 0 && (userAsked || this.lastSkipped === 0)) {
          new Notice(
            `Vault Reminders: the free plan sends 3 alerts a day. ${skipped} upcoming ${skipped === 1 ? "reminder is" : "reminders are"} past that and won't alert. Get Pro in the iPhone app for all of them.`,
          );
        } else if (userAsked) {
          new Notice(`Vault Reminders: ${res.scheduled} reminders scheduled.`);
        }
        this.lastSkipped = skipped;
      }
    } catch (err) {
      console.error("Vault Reminders sync failed", err);
      if (err instanceof ServerError && err.status === 401) {
        new Notice("Vault Reminders: this vault is no longer paired. Pair again in settings.");
      } else if (userAsked) {
        new Notice("Vault Reminders: sync failed. Check the server address and your connection.");
      }
    } finally {
      this.syncing = false;
    }
  }

  /** Ticks off tasks the user marked done from the iPhone app. */
  private async applyDoneFromPhone(client: ServerClient, creds: VaultCredentials): Promise<void> {
    const { ids } = await client.fetchDone(creds);
    if (ids.length === 0) return;
    // Fresh index: it is empty after Obsidian starts, and line numbers move when notes change.
    await this.scanVault();
    const handled: string[] = [];
    for (const id of ids) {
      const hit = this.index.get(id);
      if (!hit) {
        handled.push(id); // already gone from the vault
        continue;
      }
      const file = this.app.vault.getAbstractFileByPath(hit.path);
      if (!(file instanceof TFile)) {
        handled.push(id);
        continue;
      }
      await this.app.vault.process(file, (content) => {
        const lines = content.split("\n");
        const updated = lines[hit.line] === undefined ? null : markLineDone(lines[hit.line]);
        if (updated === null) return content;
        lines[hit.line] = updated;
        return lines.join("\n");
      });
      handled.push(id);
    }
    await client.ackDone(creds, handled);
  }

  async startPairing(): Promise<void> {
    const client = this.client();
    if (!client) {
      new Notice("Vault Reminders: set an https server address first.");
      return;
    }
    try {
      if (!this.settings.credentials) {
        this.settings.credentials = await client.registerVault();
        await this.saveSettings();
      }
      const { code, expiresAt } = await client.createPairCode(this.settings.credentials);
      new PairModal(this.app, code, expiresAt).open();
      await this.sync(false);
    } catch (err) {
      console.error("Vault Reminders pairing failed", err);
      new Notice("Vault Reminders: couldn't reach the server to pair.");
    }
  }

  async unpair(): Promise<void> {
    const client = this.client();
    const creds = this.settings.credentials;
    if (client && creds) {
      try {
        await client.deleteVault(creds);
      } catch (err) {
        // A 401 means the server already deleted the vault, so unpairing here is still right.
        if (!(err instanceof ServerError && err.status === 401)) {
          console.error("Vault Reminders unpair failed", err);
          new Notice("Vault Reminders: couldn't reach the server, so your reminders are still there. Try Unpair again.");
          return;
        }
      }
    }
    this.settings.credentials = null;
    this.settings.keepIds = [];
    await this.saveSettings();
    new Notice("Vault Reminders: unpaired. Reminders on the server were deleted.");
  }
}

class PairModal extends Modal {
  constructor(app: App, private code: string, private expiresAt: string) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "Pair your iPhone" });
    contentEl.createEl("p", { text: "Scan this QR code with your iPhone camera, or enter the code in the Vault Reminders app." });
    const link = pairLink(this.code);
    const { size, d } = qrPath(link);
    const qr = contentEl.createSvg("svg", {
      cls: "vault-reminders-qr",
      attr: { viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": "QR code that pairs your iPhone" },
    });
    // White behind the code, so it scans in a dark theme too.
    qr.createSvg("rect", { attr: { width: size, height: size, fill: "#fff" } });
    qr.createSvg("path", { attr: { d, fill: "#000", "shape-rendering": "crispEdges" } });
    // A device can't scan its own screen. iPad can run the iPhone app too.
    if (Platform.isIosApp) {
      contentEl.createEl("a", { text: "Open in Vault Reminders", href: link, cls: "vault-reminders-open" });
    }
    contentEl.createDiv({ text: this.code, cls: "vault-reminders-code" });
    const minutes = Math.max(1, Math.round((Date.parse(this.expiresAt) - Date.now()) / 60000));
    contentEl.createEl("p", { text: `The code works for about ${minutes} minutes.`, cls: "setting-item-description" });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

class VaultRemindersSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: VaultRemindersPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("p", {
      text:
        "So that your iPhone can alert you when Obsidian is closed, this plugin sends some data to the push server. " +
        "For each reminder, it sends the title, time, and priority, plus a short ID made from the note's path and " +
        "the task title. It also sends your time zone and whether titles are hidden. With 'Open notes from " +
        "notifications' on and 'Hide titles' off, it also sends each note's path and your vault's name. It sends " +
        "no other note content. Turn on 'Hide titles' to leave out the titles, note paths, and vault name.",
    });

    new Setting(containerEl)
      .setName("Server address")
      .setDesc("The push server's https address.")
      .addText((t) =>
        t.setPlaceholder("https://…").setValue(this.plugin.settings.serverUrl).onChange(async (v) => {
          this.plugin.settings.serverUrl = v.trim();
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Default time")
      .setDesc("Used when a task has a date but no time (24-hour, like 09:00).")
      .addText((t) =>
        t.setValue(this.plugin.settings.defaultTime).onChange(async (v) => {
          if (/^\d{1,2}:\d{2}$/.test(v.trim())) {
            this.plugin.settings.defaultTime = v.trim();
            await this.plugin.saveSettings();
          }
        }),
      );

    new Setting(containerEl)
      .setName("Remind me of due dates")
      .setDesc("Also alert for Tasks due dates (📅) that have no reminder time.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.includeDueDates).onChange(async (v) => {
          this.plugin.settings.includeDueDates = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Hide titles")
      .setDesc("Leave out task titles. Notifications will read 'Reminder from your vault'.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.hideTitles).onChange(async (v) => {
          this.plugin.settings.hideTitles = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Open notes from notifications")
      .setDesc("Also sends each task's note path and your vault's name, so tapping a notification opens the note. Off when Hide titles is on.")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.noteLinks).onChange(async (v) => {
          this.plugin.settings.noteLinks = v;
          await this.plugin.saveSettings();
        }),
      );

    const paired = this.plugin.settings.credentials !== null;
    new Setting(containerEl)
      .setName(paired ? "Pair another iPhone" : "Pair an iPhone")
      .setDesc("Shows a QR code to scan with your iPhone camera, and a code to type into the app instead.")
      .addButton((b) => b.setButtonText("Show code").setCta().onClick(() => this.plugin.startPairing()));

    if (paired) {
      new Setting(containerEl)
        .setName("Unpair")
        .setDesc("Deletes this vault's reminders and devices from the server.")
        .addButton((b) => {
          b.setButtonText("Unpair").onClick(async () => {
            await this.plugin.unpair();
            this.display();
          });
          // setDestructive is new in Obsidian 1.13. Older versions get the red style from the mod-warning class.
          if (b.setDestructive) b.setDestructive();
          else b.buttonEl.addClass("mod-warning");
        });
    }
  }
}
