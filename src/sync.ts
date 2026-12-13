// Talks to the push server. The HTTP function is injected, so tests can fake it and the
// plugin can use Obsidian's requestUrl (which works on iOS without CORS trouble).

import type { ParsedReminder, Urgency } from "./parse";

export interface HttpRequest {
  url: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  json: unknown;
}

export type Http = (req: HttpRequest) => Promise<HttpResponse>;

/** What leaves the vault for each reminder: an opaque id, the title (or null) and the time. */
export interface WireReminder {
  id: string;
  title: string | null;
  fireAt: string;
  urgency?: Urgency;
  /** Vault-relative note path, so tapping an alert can open the note. Left out with hidden titles. */
  path?: string;
  /** Set on extra alarms: the id of the task's first alarm. */
  task?: string;
}

export interface PayloadOptions {
  hideTitles: boolean;
  now: Date;
  /** Only send reminders due within this many days. */
  horizonDays: number;
  /** Server-side cap; extra reminders are dropped, latest first. */
  maxReminders: number;
}

export const MAX_REMINDERS = 500;
/** The server rejects the whole sync if any title is longer than this, in UTF-16 code units. */
export const MAX_TITLE = 200;

/** Cuts a long title to MAX_TITLE on a code point boundary and ends it with "…". */
export function clipTitle(title: string): string {
  if (title.length <= MAX_TITLE) return title;
  // shortcut: can split a multi-code-point emoji (ZWJ sequence); use Intl.Segmenter if that shows up.
  let out = "";
  for (const ch of title) {
    if (out.length + ch.length > MAX_TITLE - 1) break;
    out += ch;
  }
  return out.trimEnd() + "…";
}

/** How long after its time an unticked task stays on the server. Matches the phone's "Needs you" window. */
export const RECENT_MS = 12 * 60 * 60 * 1000;

export function buildPayload(reminders: ParsedReminder[], opts: PayloadOptions): WireReminder[] {
  // Tasks whose alert went off in the last 12 hours stay on the server, so a snooze, Done or "Needs you" survives a sync.
  const from = opts.now.getTime() - RECENT_MS;
  const until = opts.now.getTime() + opts.horizonDays * 86_400_000;
  return reminders
    .filter((r) => {
      const t = Date.parse(r.fireAt);
      return t >= from && t <= until;
    })
    .sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt) || a.id.localeCompare(b.id))
    .slice(0, opts.maxReminders)
    .map((r) => ({ id: r.id, title: opts.hideTitles ? null : clipTitle(r.title), fireAt: r.fireAt, ...(r.urgency && { urgency: r.urgency }), ...(!opts.hideTitles && { path: r.path }), ...(r.task && { task: r.task }) }));
}

/** Cheap fingerprint so the plugin skips uploads when nothing changed. */
export function payloadFingerprint(payload: WireReminder[]): string {
  return JSON.stringify(payload.map((r) => [r.id, r.title, r.fireAt, r.urgency ?? "", r.path ?? "", r.task ?? ""]));
}

export class ServerError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface VaultCredentials {
  vaultId: string;
  vaultToken: string;
}

export class ServerClient {
  constructor(private baseUrl: string, private http: Http) {}

  private url(path: string): string {
    return this.baseUrl.replace(/\/+$/, "") + path;
  }

  private async call<T>(method: HttpRequest["method"], path: string, token?: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await this.http({
      url: this.url(path),
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status < 200 || res.status >= 300) {
      const msg = (res.json as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      throw new ServerError(res.status, msg);
    }
    return res.json as T;
  }

  registerVault(): Promise<VaultCredentials> {
    return this.call("POST", "/v1/vaults");
  }

  /** `skipped` counts upcoming reminders past the free plan's daily alerts. Older servers don't send it. */
  putReminders(creds: VaultCredentials, reminders: WireReminder[], timeZone: string, vaultName?: string): Promise<{ scheduled: number; skipped?: number }> {
    return this.call("PUT", `/v1/vaults/${creds.vaultId}/reminders`, creds.vaultToken, { reminders, timeZone, ...(vaultName && { vaultName }) });
  }

  createPairCode(creds: VaultCredentials): Promise<{ code: string; expiresAt: string }> {
    return this.call("POST", `/v1/vaults/${creds.vaultId}/pair-codes`, creds.vaultToken);
  }

  fetchDone(creds: VaultCredentials): Promise<{ ids: string[] }> {
    return this.call("GET", `/v1/vaults/${creds.vaultId}/done`, creds.vaultToken);
  }

  ackDone(creds: VaultCredentials, ids: string[]): Promise<{ ok: true }> {
    return this.call("POST", `/v1/vaults/${creds.vaultId}/done/ack`, creds.vaultToken, { ids });
  }

  deleteVault(creds: VaultCredentials): Promise<{ ok: true }> {
    return this.call("DELETE", `/v1/vaults/${creds.vaultId}`, creds.vaultToken);
  }
}
