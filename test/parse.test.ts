import { describe, expect, it } from "vitest";
import { cleanTitle, markLineDone, parseFile, parseTaskLine, ParseOptions } from "../src/parse";
import { buildPayload, MAX_TITLE, pairLink, qrPath, ServerClient } from "../src/sync";

// Treat wall-clock times as UTC so tests don't depend on the machine's zone.
const utc = (y: number, m: number, d: number, hh: number, mm: number) => new Date(Date.UTC(y, m - 1, d, hh, mm));
const opts: ParseOptions = { defaultTime: "09:00", includeDueDates: true, toInstant: utc };

describe("parseTaskLine", () => {
  it("reads urgency from the Tasks priority marks", () => {
    expect(parseTaskLine("- [ ] Pay rent ⏫ ⏰ 2026-12-14 09:00", opts)?.urgency).toBe("high");
    expect(parseTaskLine("- [ ] Pay rent 🔺 (@2026-12-14 09:00)", opts)?.urgency).toBe("high");
    expect(parseTaskLine("- [ ] Water plants 🔽 (@2026-12-14 09:00)", opts)?.urgency).toBe("low");
    expect(parseTaskLine("- [ ] Water plants ⏬ (@2026-12-14 09:00)", opts)?.urgency).toBe("low");
    expect(parseTaskLine("- [ ] Call Mom 🔼 (@2026-12-14 09:00)", opts)?.urgency).toBeUndefined();
    expect(parseTaskLine("- [ ] Call Mom (@2026-12-14 09:00)", opts)?.urgency).toBeUndefined();
    expect(parseTaskLine("- [ ] Pay rent ⏫ ⏰ 2026-12-14 09:00", opts)?.title).toBe("Pay rent");
  });

  it("reads the Reminder plugin format with a time", () => {
    const hit = parseTaskLine("- [ ] Submit the quarterly report (@2026-11-29 17:00)", opts);
    expect(hit?.title).toBe("Submit the quarterly report");
    expect(hit?.at.toISOString()).toBe("2026-11-29T17:00:00.000Z");
    expect(hit?.dateOnly).toBe(false);
    expect(hit?.source).toBe("reminder");
  });

  it("uses the default time for a date-only reminder", () => {
    const hit = parseTaskLine("- [ ] Book a haircut (@2026-12-03)", opts);
    expect(hit?.at.toISOString()).toBe("2026-12-03T09:00:00.000Z");
    expect(hit?.dateOnly).toBe(true);
  });

  it("reads Kanban dates and times", () => {
    const hit = parseTaskLine("- [ ] Call the marina @{2026-12-20} @@{14:30}", opts);
    expect(hit?.title).toBe("Call the marina");
    expect(hit?.at.toISOString()).toBe("2026-12-20T14:30:00.000Z");
    expect(hit?.source).toBe("kanban");
  });

  it("reads a Tasks alarm with a date and time", () => {
    const hit = parseTaskLine("- [ ] Renew fishing license ⏰ 2027-03-01 08:15 📅 2027-03-31", opts);
    expect(hit?.at.toISOString()).toBe("2027-03-01T08:15:00.000Z");
    expect(hit?.source).toBe("tasks-reminder");
    expect(hit?.title).toBe("Renew fishing license");
  });

  it("combines a Tasks alarm time with the due date", () => {
    const hit = parseTaskLine("- [ ] Pick up filament 📅 2026-12-18 ⏰ 16:00", opts);
    expect(hit?.at.toISOString()).toBe("2026-12-18T16:00:00.000Z");
  });

  it("falls back to the due date when there is no alarm", () => {
    const hit = parseTaskLine("- [ ] Pay the cottage tax ⏫ 📅 2026-12-15 ➕ 2026-12-01", opts);
    expect(hit?.source).toBe("tasks-due");
    expect(hit?.title).toBe("Pay the cottage tax");
    expect(hit?.at.toISOString()).toBe("2026-12-15T09:00:00.000Z");
  });

  it("skips due dates when the setting is off", () => {
    expect(parseTaskLine("- [ ] Pay 📅 2026-12-15", { ...opts, includeDueDates: false })).toBeNull();
  });

  it("ignores finished and cancelled tasks and plain text", () => {
    expect(parseTaskLine("- [x] Done thing (@2026-12-03 10:00)", opts)).toBeNull();
    expect(parseTaskLine("- [-] Cancelled (@2026-12-03 10:00)", opts)).toBeNull();
    expect(parseTaskLine("Meeting (@2026-12-03 10:00)", opts)).toBeNull();
  });

  it("treats in-progress tasks as open and flags recurring ones", () => {
    const hit = parseTaskLine("- [/] Water the plants 🔁 every week 📅 2026-12-14", opts);
    expect(hit?.recurring).toBe(true);
    expect(hit?.title).toBe("Water the plants");
  });

  it("rejects impossible times", () => {
    expect(parseTaskLine("- [ ] Bad (@2026-12-03 25:00)", opts)).toBeNull();
  });
});

describe("several alarms and early warnings", () => {
  const at = (line: string) => parseFile("a.md", line, opts).map((r) => r.fireAt);

  it("makes one reminder for each alarm on a task", () => {
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00 ⏰ 16:00")).toEqual([
      "2026-12-18T09:00:00.000Z",
      "2026-12-18T16:00:00.000Z",
    ]);
    expect(at("- [ ] Pay rent ⏰ 2026-12-14 09:00 ⏰ 2026-12-15 09:00")).toEqual([
      "2026-12-14T09:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
    ]);
  });

  it("reads an early warning before the due date", () => {
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ -1d")).toEqual(["2026-12-17T09:00:00.000Z"]);
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ -1d 18:00")).toEqual(["2026-12-17T18:00:00.000Z"]);
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ -2h")).toEqual(["2026-12-18T07:00:00.000Z"]);
    expect(at("- [ ] Pay rent 📅 2026-12-01 ⏰ -1w")).toEqual(["2026-11-24T09:00:00.000Z"]);
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ -1d ⏰ 16:00")).toEqual([
      "2026-12-17T09:00:00.000Z",
      "2026-12-18T16:00:00.000Z",
    ]);
  });

  it("ignores an early warning without a due date", () => {
    expect(at("- [ ] Pay rent ⏰ -1d")).toEqual([]);
  });

  it("keeps sending an older task the server asked to keep, such as a long snooze", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const base = parseFile("a.md", "- [ ] Pay rent ⏰ 2026-12-18 09:00", opts)[0];
    const old = { ...base, id: "0000000a", fireAt: new Date(now.getTime() - 30 * 3_600_000).toISOString() };
    const opts2 = { hideTitles: false, now, horizonDays: 60, maxReminders: 500 };
    expect(buildPayload([old], opts2)).toEqual([]);
    expect(buildPayload([old], { ...opts2, keepIds: new Set(["0000000a"]) }).map((r) => r.id)).toEqual(["0000000a"]);
  });

  it("fills the cap with future reminders before past ones", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const base = parseFile("a.md", "- [ ] Pay rent ⏰ 2026-12-18 09:00", opts)[0];
    const at = (id: string, h: number) => ({ ...base, id, fireAt: new Date(now.getTime() + h * 3_600_000).toISOString() });
    const ids = buildPayload([at("0000000a", -2), at("0000000b", -1), at("0000000c", 1), at("0000000d", 2)], { hideTitles: false, now, horizonDays: 60, maxReminders: 3 }).map((r) => r.id);
    expect(ids.sort()).toEqual(["0000000b", "0000000c", "0000000d"]);
  });

  it("keeps sending a task for 12 hours after its alert, so phone actions survive a sync", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const at = (h: number) => ({ ...parseFile("a.md", "- [ ] Pay rent ⏰ 2026-12-18 09:00", opts)[0], id: `0000000${h}`, fireAt: new Date(now.getTime() + h * 3_600_000).toISOString() });
    const ids = buildPayload([at(-13), at(-11), at(1)].map((r, i) => ({ ...r, id: `0000000${i}` })), { hideTitles: false, now, horizonDays: 60, maxReminders: 500 }).map((r) => r.id);
    expect(ids.sort()).toEqual(["00000001", "00000002"]);
  });

  it("tags each extra alarm with the first alarm's id, so the phone can group them", () => {
    const [first, second, third] = parseFile("a.md", "- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00 ⏰ 16:00 ⏰ 18:00", opts);
    expect(first.task).toBeUndefined();
    expect(second.task).toBe(first.id);
    expect(third.task).toBe(first.id);
    expect(buildPayload([first, second], { hideTitles: true, now: new Date("2026-12-18T00:00:00Z"), horizonDays: 60, maxReminders: 500 })[1].task).toBe(first.id);
  });

  it("keeps the title clean and the first id unchanged", () => {
    const one = parseFile("a.md", "- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00", opts);
    const two = parseFile("a.md", "- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00 ⏰ -1d 18:00", opts);
    expect(two.map((r) => r.title)).toEqual(["Pay rent", "Pay rent"]);
    expect(two[0].id).toBe(one[0].id);
    expect(two[1].id).toMatch(/^[0-9a-f]{8}$/);
    expect(two[1].id).not.toBe(two[0].id);
    expect(two.every((r) => r.line === 0)).toBe(true);
  });

  it("drops a repeated time on one task", () => {
    expect(at("- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00 ⏰ 09:00")).toHaveLength(1);
  });
});

describe("cleanTitle", () => {
  it("removes block refs and Tasks ids", () => {
    expect(cleanTitle("Write post 🆔 abc123 📅 2026-12-01 ^blk-1")).toBe("Write post");
  });
});

describe("parseFile", () => {
  const content = [
    "# Today",
    "- [ ] Call Mom (@2026-12-13 18:00)",
    "```",
    "- [ ] Not a real task (@2026-12-13 18:00)",
    "```",
    "1. [ ] Numbered task (@2026-12-14)",
    "- [ ] Call Mom (@2026-12-20 18:00)",
  ].join("\n");

  it("finds tasks outside code blocks with line numbers", () => {
    const found = parseFile("Daily/2026-12-13.md", content, opts);
    expect(found.map((r) => r.line)).toEqual([1, 5, 6]);
  });

  it("gives duplicate titles distinct but stable ids", () => {
    const a = parseFile("Daily/2026-12-13.md", content, opts);
    const b = parseFile("Daily/2026-12-13.md", content, opts);
    expect(a[0].id).not.toBe(a[2].id);
    expect(a[2].id).toBe(`${a[0].id}-2`);
    expect(a.map((r) => r.id)).toEqual(b.map((r) => r.id));
  });

  it("keeps the id when only the date changes", () => {
    const before = parseFile("x.md", "- [ ] Fix boat (@2026-12-13 10:00)", opts)[0];
    const after = parseFile("x.md", "- [ ] Fix boat (@2026-12-15 10:00)", opts)[0];
    expect(after.id).toBe(before.id);
  });
});

describe("markLineDone", () => {
  const today = new Date(2026, 11, 13);
  it("ticks a Reminder-format task", () => {
    expect(markLineDone("- [ ] Call Mom (@2026-12-13 18:00)", today)).toBe("- [x] Call Mom (@2026-12-13 18:00)");
  });
  it("adds a Tasks done date, keeping block refs last", () => {
    expect(markLineDone("- [ ] Pay 📅 2026-12-15 ^abc", today)).toBe("- [x] Pay 📅 2026-12-15 ✅ 2026-12-13 ^abc");
  });
  it("leaves recurring and finished tasks alone", () => {
    expect(markLineDone("- [ ] Water 🔁 every week 📅 2026-12-14", today)).toBeNull();
    expect(markLineDone("- [x] Done (@2026-12-13)", today)).toBeNull();
  });
});

describe("buildPayload", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  const reminders = parseFile(
    "a.md",
    [
      "- [ ] Past (@2026-12-12 09:00)",
      "- [ ] Later (@2026-12-20 09:00)",
      "- [ ] Soon (@2026-12-13 15:00)",
      "- [ ] Far away (@2027-06-01 09:00)",
    ].join("\n"),
    opts,
  );

  it("keeps upcoming reminders inside the horizon, soonest first", () => {
    const payload = buildPayload(reminders, { hideTitles: false, now, horizonDays: 60, maxReminders: 500 });
    expect(payload.map((r) => r.title)).toEqual(["Soon", "Later"]);
  });

  it("drops titles when hidden", () => {
    const payload = buildPayload(reminders, { hideTitles: true, now, horizonDays: 60, maxReminders: 500 });
    expect(payload.every((r) => r.title === null)).toBe(true);
  });

  it("sends the note path only when note links are on", () => {
    const on = buildPayload(reminders, { hideTitles: false, sendPaths: true, now, horizonDays: 60, maxReminders: 500 });
    expect(on.map((r) => r.path)).toEqual(["a.md", "a.md"]);
    const off = buildPayload(reminders, { hideTitles: false, now, horizonDays: 60, maxReminders: 500 });
    expect(off.every((r) => !("path" in r))).toBe(true);
  });

  it("sends urgency only when the task has one", () => {
    const marked = parseFile("b.md", "- [ ] Rent ⏫ (@2026-12-13 15:00)\n- [ ] Mail (@2026-12-13 16:00)", opts);
    const payload = buildPayload(marked, { hideTitles: false, now, horizonDays: 60, maxReminders: 500 });
    expect(payload[0].urgency).toBe("high");
    expect("urgency" in payload[1]).toBe(false);
  });

  it("respects the cap", () => {
    const payload = buildPayload(reminders, { hideTitles: false, now, horizonDays: 365, maxReminders: 1 });
    expect(payload).toHaveLength(1);
  });

  // The server rejects the whole sync when any title is longer than MAX_TITLE.
  const titled = (title: string) =>
    buildPayload(parseFile("c.md", `- [ ] ${title} (@2026-12-13 15:00)`, opts), {
      hideTitles: false,
      now,
      horizonDays: 60,
      maxReminders: 500,
    })[0].title;

  it("keeps a title at the limit as it is", () => {
    expect(titled("x".repeat(MAX_TITLE))).toBe("x".repeat(MAX_TITLE));
  });

  it("clips a long title to the limit without splitting an emoji", () => {
    const title = titled("x".repeat(MAX_TITLE - 2) + "🙂 and more words past the limit");
    expect(title).toBe("x".repeat(MAX_TITLE - 2) + "…");
    expect(title!.length).toBeLessThanOrEqual(MAX_TITLE);
  });
});

describe("putReminders", () => {
  const creds = { vaultId: "v1", vaultToken: "t" };
  const send = async (vaultName?: string) => {
    let body: Record<string, unknown> = {};
    const client = new ServerClient("https://x.test", async (req) => {
      body = JSON.parse(req.body ?? "{}");
      return { status: 200, json: { scheduled: 0 } };
    });
    await client.putReminders(creds, [], "UTC", vaultName);
    return body;
  };

  it("sends the vault name when given", async () => {
    expect((await send("My Vault")).vaultName).toBe("My Vault");
  });

  it("leaves the vault name out when not given", async () => {
    expect("vaultName" in (await send())).toBe(false);
  });
});

describe("pairing QR code", () => {
  it("links to the page the iPhone app opens, with the code after #", () => {
    expect(pairLink("K7QM-2XPA")).toBe("https://shasco.dev/vault-reminders/pair#K7QM-2XPA");
  });

  it("draws the dark modules inside a 4-module quiet zone", () => {
    const { size, d } = qrPath(pairLink("K7QM-2XPA"));
    // A QR code is 4 × version + 17 modules wide, plus the quiet zone on each side.
    expect((size - 17 - 8) % 4).toBe(0);
    // The top-left finder pattern starts dark at (4, 4), just inside the quiet zone.
    expect(d).toContain("M4 4h1v1h-1z");
    expect(d).not.toMatch(/M[0-3] |M\d+ [0-3]h/);
  });
});
