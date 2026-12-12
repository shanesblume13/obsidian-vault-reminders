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

export function buildPayload(reminders: ParsedReminder[], opts: PayloadOptions): WireReminder[] {
  const from = opts.now.getTime() - 60_000;
  const until = opts.now.getTime() + opts.horizonDays * 86_400_000;
  return reminders
    .filter((r) => {
      const t = Date.parse(r.fireAt);
      return t >= from && t <= until;
    })
    .sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt) || a.id.localeCompare(b.id))
    .slice(0, opts.maxReminders)
    .map((r) => ({ id: r.id, title: opts.hideTitles ? null : shortTitle(r.title), fireAt: r.fireAt, ...(r.urgency && { urgency: r.urgency }) }));
}

// The server refuses the whole upload when one title is longer than this.
const MAX_TITLE = 200;

function shortTitle(title: string): string {
  if (title.length <= MAX_TITLE) return title;
  // Drop a lone high surrogate so the cut never splits an emoji.
  return title.slice(0, MAX_TITLE - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

/** Cheap fingerprint so the plugin skips uploads when nothing changed. */
export function payloadFingerprint(payload: WireReminder[]): string {
  return JSON.stringify(payload.map((r) => [r.id, r.title, r.fireAt, r.urgency ?? ""]));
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

  putReminders(creds: VaultCredentials, reminders: WireReminder[], timeZone: string): Promise<{ scheduled: number }> {
    return this.call("PUT", `/v1/vaults/${creds.vaultId}/reminders`, creds.vaultToken, { reminders, timeZone });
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
