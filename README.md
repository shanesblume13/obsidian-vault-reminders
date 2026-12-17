# Vault Reminders

Get reminders for your Obsidian tasks on your iPhone as real push notifications, even when Obsidian is closed.

Obsidian on iPhone cannot alert you when it is not running. This plugin reads the open tasks in your vault that have a time, and sends them to the Vault Reminders server. The server sends a push notification to the Vault Reminders iPhone app at that time. From the notification, you can mark the task done or snooze it.

You need the [Vault Reminders iPhone app](https://apps.apple.com/us/app/vault-reminders/id6846571701) to get notifications. The iPhone app is free for up to 3 alerts a day. Pro, an in-app purchase, sends every alert with no daily limit and can repeat an alert until you check off the task, for $9.99 a year or $24.99 once in the US. One purchase covers every vault you pair with an iPhone signed in to the Apple ID that bought it. The plugin itself is free, and neither needs an account. When the free plan leaves reminders out, the plugin shows a notice that points to Pro in the iPhone app.

## Write a reminder

Add a time to any open task. The plugin reads these formats:

| Format | Example |
| --- | --- |
| Reminder plugin | `- [ ] Call Mom (@2026-12-13 18:00)` |
| Kanban | `- [ ] Call the marina @{2026-12-20} @@{14:30}` |
| Tasks plugin alarm | `- [ ] Renew license ⏰ 2027-03-01 08:15` or `📅 2026-12-18 ⏰ 16:00` |
| Several alarms on one task | `- [ ] Pay rent 📅 2026-12-18 ⏰ 09:00 ⏰ 16:00` |
| Early warning before the 📅 date | `⏰ -1d` (the day before, at the default time), `⏰ -1d 18:00`, `⏰ -1w`, or `⏰ -2h` (2 hours before the default time) |
| Tasks due date (optional) | `- [ ] Pay the tax 📅 2026-12-15` uses the default time |

The Tasks plugin priority sets how the notification arrives:

- ⏫ or 🔺: time-sensitive, so it can break through a Focus if you allow it.
- 🔽 or ⏬: passive, with no sound.
- Any other priority, or none: a normal notification.

Recurring tasks (🔁) get reminders. Done from the phone does not check them off, because the Tasks plugin must create the next occurrence.

## Pair your iPhone

1. Install the plugin and turn it on.
2. In **Settings > Vault Reminders**, select **Show code**.
3. In the iPhone app, enter the code. The code works once and expires after 10 minutes.

## Settings

- **Server address:** the push server. Keep the default unless you run your own server.
- **Default time:** the time for a task that has a date but no time.
- **Remind me of due dates:** also make reminders from Tasks due dates (📅) that have no ⏰.
- **Hide titles:** send no task titles. Notifications then read "Reminder from your vault".
- **Open notes from notifications:** also send each task's note path and your vault's name, so tapping a notification opens the note. It's off by default, and off while **Hide titles** is on.
- **Unpair:** delete this vault's reminders and paired phones from the server.

## What the plugin sends

This plugin uses the network. It sends data only to the server address in its settings, by default `https://vault-reminders.vault-reminders-server.workers.dev`.

For each open task with a reminder in the next 60 days, and each one whose reminder went off in the last 12 hours or that you snoozed (500 at most), the plugin sends:

- The task title, with the dates and Tasks fields removed. With **Hide titles** on, it sends no title.
- The reminder time.
- A hashed ID made from the note's path and the task title.
- For a task with more than one ⏰ alarm, each of its other alarms also carries the ID of its first alarm, so the phone shows the task once and Done checks it off once.
- The priority, as high or low, when the task has a priority mark.
- Your device's time zone.

With **Open notes from notifications** turned on, the plugin also sends each note's path and the vault name, so that tapping an alert opens the note. It is off by default, and **Hide titles** turns it off.

The plugin sends no other note content and no account details. It has no accounts and no telemetry. It syncs when you change a note, and every 10 minutes while Obsidian is open.

When you mark a reminder done on the phone, the plugin checks off that task in your note at its next sync, unless the task repeats. That is usually within 10 minutes while Obsidian is open (on iPhone, on screen), or when Obsidian next starts. To sync sooner, run **Sync reminders now** from the command palette.

Privacy policy: [Vault Reminders privacy policy](https://shasco.dev/vault-reminders/privacy.html).

## Build

```bash
npm install
npm test
npm run build
```

The build writes `main.js`. To try it, copy `main.js`, `manifest.json`, and `styles.css` into `<your vault>/.obsidian/plugins/vault-reminders/`.

## License

MIT
