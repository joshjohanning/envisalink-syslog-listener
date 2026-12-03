# envisalink-syslog-listener

Syslog listener for the [EyezOn EnvisaLink 4 (EVL4)](https://www.eyezon.com/evl4.html) module. Logs zone events (door open/close, arm/disarm, alarms, CID events) over UDP with friendly zone names, optional [email alerts](https://github.com/joshjohanning/envisalink-syslog-listener#usage) ([Mailgun](https://www.mailgun.com/)), [push notifications](https://github.com/joshjohanning/envisalink-syslog-listener#push-notifications-ntfysh) ([ntfy.sh](https://ntfy.sh)), [Google Sheets logging](https://github.com/joshjohanning/envisalink-syslog-listener#google-sheets-logging), and configurable alert rules.

This uses the EVL4's built-in **syslog sender** (UDP port 514) -- it does **not** use the TPI connection (port 4025), so it won't conflict with Homebridge, Home Assistant, or any other TPI client.

<img width="1674" height="846" alt="envisalink-syslog-listener terminal output" src="https://github.com/user-attachments/assets/c5f98a2f-5710-4cad-ba15-c69c674fd896" />

## EVL4 Configuration

1. Browse to `http://<EVL4-IP>/`
2. Under **Syslog Client**, set:
   - **Server IP Address**: your server's IP (e.g., Raspberry Pi)
   - **Facility**: any value `16`–`23` (e.g., `20`). `00` = OFF.
3. Click **CHANGE**

## Setup

```sh
# Install dependencies
npm install

# Copy the sample zones file and edit with your actual zone numbers and friendly names
cp zones.sample.json zones.json
nano zones.json

# Test it (debug mode, no emails)
sudo node envisalink-syslog-listener.js --debug --dryRun
```

Open a door -- you should see a log entry appear.

## Usage

```sh
# Basic -- just log to file
sudo node envisalink-syslog-listener.js

# With email alerts on alarm events
sudo node envisalink-syslog-listener.js \
  --MAILGUN_API_KEY=your_key \
  --MAILGUN_DOMAIN=your_domain

# Also email on every zone open (e.g., door opens)
sudo node envisalink-syslog-listener.js \
  --MAILGUN_API_KEY=your_key \
  --MAILGUN_DOMAIN=your_domain \
  --emailOnOpen

# Debug mode (verbose console output)
sudo node envisalink-syslog-listener.js --debug --dryRun
```

### Options

| Option | Default | Description |
|---|---|---|
| `--port` | `514` | UDP port to listen on (514 requires `sudo`) |
| `--logPath` | `./envisalink-syslog-listener.log` | Path to the log file |
| `--zonesPath` | `./zones.json` | Path to zone name mappings |
| `--usersPath` | `./users.json` | Path to panel user name mappings (optional) |
| `--debug` | `false` | Enable verbose console output |
| `--dryRun` | `false` | Skip emails, ntfy notifications and Google Sheets posts |
| `--MAILGUN_API_KEY` | env var | Mailgun API key |
| `--MAILGUN_DOMAIN` | env var | Mailgun domain |
| `--emailOnOpen` | `false` | Send email when any zone opens |
| `--emailOnAlarm` | `true` | Send email on alarm events |
| `--ntfyOnAlarm` | `true` | Send ntfy push notification on alarm events |
| `--ntfyOnTrouble` | `true` | Send ntfy push notifications on supervisory, system and sensor trouble events |
| `--ntfyOnLowBattery` | `true` | Send ntfy push notification on system or wireless sensor low battery |
| `--emailFrom` | env var | From address for email alerts (e.g., `"EnvisaLink <alerts@example.com>"`) |
| `--emailTo` | env var | Comma-separated list of email recipients |
| `--GOOGLE_SHEETS_WEBHOOK` | env var | Google Apps Script web app URL for logging to Sheets |
| `--NTFY_TOPIC` | env var | [ntfy.sh](https://ntfy.sh) topic for push notifications |
| `--rulesPath` | `./rules.json` | Path to alert rules config |
| `--heartbeatMinutes` | `0` | Alert if no syslog activity for N minutes (0 = disabled) |
| `--heartbeatChannel` | `all` | Heartbeat alert channel: `all`, `email`, or `ntfy` |
| `--panelType` | `generic` | Alarm panel type for CID labels: `generic`, `honeywell`, or `dsc` (or env `PANEL_TYPE`). See [Contact ID events](#contact-id-events) |
| `--apiPort` | `3000` | HTTP port for the bypass API server |
| `--bypassPath` | `./bypasses.json` | Path to bypass persistence file |

Heartbeat settings use explicit CLI argument > environment variable (`HEARTBEAT_MINUTES`, `HEARTBEAT_CHANNEL`) > default. In particular, `--heartbeatMinutes=0` disables monitoring even when `HEARTBEAT_MINUTES` is set.

> **Note:** Port 514 requires root/`sudo`. Alternatively, use a higher port and redirect with iptables:
>
> ```sh
> sudo iptables -t nat -A PREROUTING -p udp --dport 514 -j REDIRECT --to-port 5514
> node envisalink-syslog-listener.js --port 5514
> ```

## Zone Configuration

Copy `zones.sample.json` to `zones.json` and edit with your actual zone numbers and friendly names:

```sh
cp zones.sample.json zones.json
nano zones.json
```

> **Note:** If `zones.json` doesn't exist on startup, the app automatically creates it from `zones.sample.json` as a fallback.

> **Note:** Existing `zones.json` and `rules.json` files are not overwritten. If you copied an older sample, manually replace the test-zone mapping `"200": "System Test"` with `"999": "Syslog Test Zone"` and update any test rule that refers to zone `200` to use `999` (or remove that test-only entry). The test sender simulates a syslog event only; it does not initiate a panel or system test.

> **Note:** Zone-name changes are detected automatically after saving `zones.json`; restarting the app or service is not required. Invalid or temporarily unavailable files leave the last valid mapping in use.

Numeric keys in both `zones.json` and `users.json` are normalized: `"04"` and `"004"` mean `"4"`. A file containing multiple keys for the same normalized number (e.g., `"04"` and `"4"`) is rejected rather than silently choosing one.

```json
{
  "1": "Front Door",
  "2": "Back Door",
  "3": "Garage Door",
  "4": "Living Room Motion",
  "5": "Master Bedroom Window",
  "999": "Syslog Test Zone"
}
```

## User Configuration

CID events with user identifiers include the panel user number (e.g., `CID Event: 1441010020` is a disarm by user `2`). To log a friendly name with that number, copy `users.sample.json` to `users.json` and map user numbers to names:

```sh
cp users.sample.json users.json
nano users.json
```

```json
{
  "1": "Installer",
  "2": "Master",
  "3": "Partition 1 Master",
  "4": "Josh",
  "5": "Jane",
  "33": "Partition 2 Master"
}
```

> **Note:** User numbering depends on the panel. The sample follows Honeywell VISTA numbering (1 = installer, 2 = master). No master number or quick-arm identity is hardcoded. Identifier `000` parses as `0` and may mean no specific user; it is omitted from the friendly message unless you explicitly map `"0"` (for example, to `"Unspecified user"`). It does not universally mean Quick Arm.

The log entry then reads `Disarmed: CID Event: 1441010020 (Disarmed from Stay, partition 1, user 2 (Master))`. Unmapped users are logged by number only.

For Honeywell CID 401/441 arm/disarm events, friendly descriptions are `Armed Away`, `Disarmed from Away`, `Armed Stay`, and `Disarmed from Stay`, without a redundant `Open/Close by User` suffix. Standard CID definitions remain in the metadata; raw payloads, partition and user details remain in the formatted output. Generic and DSC CID 401 events still leave the arm mode unspecified.

> **Note:** `users.json` is optional and is not created automatically. Use `--usersPath` to point to a different file. Changes are detected automatically after saving; restarting is not required. Invalid updates, duplicate normalized IDs, or a temporarily missing file leave the last valid mapping in use and log a warning.

Startup output and the log file report the configured users path and loaded mapping count, distinguishing an empty mapping (`{}`), a missing file, and an invalid or unreadable file. A blank file is invalid JSON, not an empty mapping. The ntfy startup summary reports each resolved notification toggle and notes when delivery is disabled by a missing topic or skipped in dry-run mode.

The following user-supplied Safewatch Pro 3000/VISTA-20P captures confirm user identification (these are not quick-arm captures):

| CID payload | Observed action | User |
|---|---|---|
| `3401010040` | AWAY armed | 4 (HomeKit) |
| `3441010040` | NIGHT-STAY armed | 4 (HomeKit) |
| `1441010020` | Disarmed | 2 (Master) |
| `1401010020` | Disarmed | 2 (Master) |
| `1607010010` | Walk Test Started | 1 (Installer) |
| `3607010020` | Walk Test Ended | 2 (Master) |

See [Contact ID events](#contact-id-events) for identifier classification and which codes have been observed through EVL4 syslog.

## Alert Rules

You can define rules that trigger email alerts based on zone behavior. Copy the sample file and customize:

```sh
cp rules.sample.json rules.json
nano rules.json
```

> **Note:** Unlike `zones.json`, `rules.json` is **not** auto-created on startup. Rules are optional -- the app works fine without them.

> **Note:** The configured rules file (`--rulesPath`, default `rules.json`) hot-reloads without restarting, including when it is created after startup. Atomic replacements are supported and rapid writes are debounced. Invalid or missing files produce a warning and retain the last valid rules; use `[]` to remove all rules.

Reloads preserve zone open/closed state, bypasses, and unchanged rules' active alerts. Removed or disabled rules lose their timers and pending close notifications. Edited rules use the updated notification channel, including for the final close notification. For already-open zones, new or edited initial timers count from the original opening time; repeat timers count from the last alert attempt (including bypass-suppressed attempts), preserving repeat progress and applying the updated `maxRepeats`. Overdue timers run immediately. Changing only notification settings does not resend an initial alert that already fired. Unchanged rules are matched first regardless of array order; edited rules are matched by zone and condition, in array order if multiple rules share a zone.

Rules must be a JSON array of objects with a numeric zone, `condition: "open_duration"`, and a supported `action`. `minutes` defaults to 20 and must be positive when specified; `repeatInterval` must be nonnegative (`0` disables repeats), and `maxRepeats` must be a nonnegative integer. Timing values are in minutes and must fit Node.js's timer limit (about 35,791 minutes). Disabled rules (`"enabled": false`) are not validated, so incomplete drafts can stay in the file.

### Supported conditions

#### `open_duration`

Send an alert if a zone stays open for longer than a specified number of minutes. The alert is cancelled if the zone closes before the timer expires. If the zone closes **after** an alert has already been sent, a final "now closed" notification is sent via the same channel so you know the zone has been secured.

The `action` field controls how you're notified:

| Action | Description |
|---|---|
| `email` | Send an email via Mailgun |
| `ntfy` | Send a push notification via [ntfy.sh](https://ntfy.sh) |
| `both` | Send both email and push notification |

Optional fields:

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Set to `false` to disable a rule without removing it |
| `repeatInterval` | -- | Minutes between repeat alerts while the zone stays open |
| `maxRepeats` | `0` (unlimited) | Maximum number of repeat alerts (0 = no limit) |

Repeat alerts include "still open" in the message and show the total time the zone has been open. When the zone finally closes, a "now closed" notification is sent with the total duration it was open.

```json
[
  {
    "description": "Push notification if garage doors are left open 20+ minutes, repeat every 30 min",
    "enabled": true,
    "zone": "3",
    "condition": "open_duration",
    "minutes": 20,
    "action": "ntfy",
    "repeatInterval": 30,
    "maxRepeats": 3
  },
  {
    "description": "Email if back door is left open 10+ minutes",
    "enabled": false,
    "zone": "2",
    "condition": "open_duration",
    "minutes": 10,
    "action": "email"
  }
]
```

Requires Mailgun for `email`/`both` actions, and `--NTFY_TOPIC` for `ntfy`/`both` actions.

## Notification Bypass

Temporarily suppress alert notifications for specific zones via an HTTP API. Useful when you intentionally leave a zone open (e.g., airing out the garage) and don't want repeated alerts.

When a zone is bypassed:
- Routine zone-open notifications and open-duration alert rules (email/ntfy) are **suppressed**
- Security alarms and system-health notifications (trouble, tamper and low battery) are **never suppressed** by notification bypass
- Log file entries and Google Sheets logging **continue normally**
- A log entry notes that the alert was suppressed due to bypass

### CLI Options

| Option | Default | Description |
|---|---|---|
| `--apiPort` | `3000` | HTTP port for the bypass API server |
| `--bypassPath` | `./bypasses.json` | Path to bypass persistence file |

### API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/bypasses` | List all active bypasses |
| `POST` | `/bypass/:zone` | Activate bypass for zone (optional `?minutes=N` for auto-expiry) |
| `DELETE` | `/bypass/:zone` | Cancel bypass for zone |
| `GET` | `/bypass/:zone/status` | Check if zone is currently bypassed |
| `POST` | `/bypass/:zone/toggle` | Toggle bypass on/off |

### Examples

```sh
# Bypass zone 3 (indefinite, until manually cancelled)
curl -X POST http://localhost:3000/bypass/3

# Bypass zone 3 for 90 minutes (auto-expires)
curl -X POST "http://localhost:3000/bypass/3?minutes=90"

# Cancel bypass for zone 3
curl -X DELETE http://localhost:3000/bypass/3

# Check if zone 3 is bypassed
curl http://localhost:3000/bypass/3/status

# Toggle bypass on/off
curl -X POST http://localhost:3000/bypass/3/toggle

# List all active bypasses
curl http://localhost:3000/bypasses
```

### Homebridge Integration

Use the [homebridge-cmdtriggerswitch](https://github.com/hans-1/homebridge-cmdtriggerswitch) plugin to expose a bypass toggle as a HomeKit switch:

```json
{
  "accessory": "CmdTriggerSwitch",
  "name": "Bypass Garage Alerts",
  "on_cmd": "curl -s -X POST http://localhost:3000/bypass/3",
  "off_cmd": "curl -s -X DELETE http://localhost:3000/bypass/3",
  "stateful": true
}
```

With `stateful: true`, the switch maintains its on/off state in HomeKit. You can then use HomeKit automations to auto-turn-off after a set time if desired.

Bypasses persist across restarts (saved to `bypasses.json`).

## Heartbeat Monitoring

Optionally alert if the listener hasn't received any syslog messages for a configurable period. This helps detect when the EVL4 goes offline, loses network connectivity, or the syslog client gets misconfigured.

```sh
# Alert if no activity for 24 hours (1440 minutes)
sudo node envisalink-syslog-listener.js --heartbeatMinutes=1440
```

Or set it as an environment variable in the systemd service file:

```ini
Environment=HEARTBEAT_MINUTES=1440
Environment=HEARTBEAT_CHANNEL=ntfy
```

Heartbeat alerts are sent via the configured channel. Use `all` (default) to send via both email and ntfy, or `email`/`ntfy` to use only one. The alert fires once per inactivity period and resets when a new message arrives.

## Push Notifications (ntfy.sh)

[ntfy.sh](https://ntfy.sh) provides free push notifications to your phone with no account required.

### ntfy Setup

1. Install the **ntfy** app on your phone ([iOS](https://apps.apple.com/us/app/ntfy/id1625396347) / [Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy))
2. In the app, subscribe to a topic (e.g., `my-envisalink-alerts`)
3. Enable **Instant delivery** in the ntfy app settings
4. Enable **Background App Refresh** for ntfy in your phone's settings
5. Pass the same topic name to the listener:

```sh
sudo node envisalink-syslog-listener.js --NTFY_TOPIC=my-envisalink-alerts
```

Or set it as an environment variable in the systemd service file:

```ini
Environment=NTFY_TOPIC=my-envisalink-alerts
```

> **Privacy:** Unprotected ntfy topics depend on secrecy of the topic name; use a unique, hard-to-guess name. Authenticated/access-controlled topics can provide stronger protection. This listener currently publishes to ntfy.sh without authentication; it does not configure topic access controls.

### What triggers ntfy

| Event | Priority | Toggle (flag / env var) |
| --- | --- | --- |
| Alarm (burglary, fire, panic, etc.) | max (5) | `--ntfyOnAlarm` / `NTFY_ON_ALARM` |
| Trouble or supervisory -- all CID codes in those categories, including AC power loss (301), siren trouble (321), module faults (333, 341), RF jamming (344), communication faults (351, 353, 354), fire trouble (373), supervision loss (381, 382), sensor trouble/tamper (380, 383), and plain-text `Zone Trouble`/`Zone Tamper` | high (4) | `--ntfyOnTrouble` / `NTFY_ON_TROUBLE` |
| Low battery -- all CID codes in the battery category, including system (302, 309, 311), expansion module (338), and wireless sensor (384) | default (3) | `--ntfyOnLowBattery` / `NTFY_ON_LOW_BATTERY` |

All three default to on when `NTFY_TOPIC` is configured. Each toggle is independent; explicit CLI flags override its environment variable, which overrides the default. For example, `--ntfyOnTrouble=false` disables trouble pushes without disabling alarms or low-battery pushes. Environment values accept `true`/`false`, `1`/`0`, `yes`/`no`, or `on`/`off` (case-insensitive); an invalid value fails startup unless a CLI flag overrides it.

CID alarm, trouble, supervisory, and battery notifications are sent only for new events (qualifier `1`). Restores (qualifier `3`) and still-present reports (qualifier `6`) remain in the event history but do not send notifications or schedule reminders. A new event after a restore notifies normally. These security/system-health alerts still notify for [bypassed](#notification-bypass) zones; notification bypass only mutes routine zone-open and duration alerts.

Availability of CID trouble and low-battery events depends on the alarm panel, reporting configuration, EnvisaLink firmware and syslog support. Not all documented Contact ID events have been verified through EnvisaLink syslog.

Priorities follow the [ntfy publishing API](https://docs.ntfy.sh/publish/). Maximum priority does **not** guarantee iOS Critical Alerts or bypass Focus modes; delivery and sound depend on platform, app settings, permissions and connectivity.

Publishing has a 10-second total timeout. Network errors, interrupted responses and non-2xx HTTP responses are logged as failures, not successes, without stopping syslog processing. Failed notifications are not automatically retried (which could duplicate delivery), and there is no persistent delivery queue. `--dryRun` logs intended sends without publishing. UTF-8 titles and messages are supported.

## Google Sheets Logging

You can log all events to a Google Sheet for easy access from anywhere - no SSH or VPN required.

### Sheets Setup

1. Create a new [Google Sheet](https://sheets.new)
2. Add headers in **Row 1**: `Timestamp` | `Event` | `Zone` | `Zone Name` | `Message`
3. Open **Extensions > Apps Script**
4. Paste the contents of [`google-apps-script.js`](google-apps-script.js) (replacing any existing code)
5. Click **Deploy > New deployment**
6. Set type to **Web app**
7. Set "Who has access" to **Anyone**
8. Click **Deploy** and copy the web app URL
9. Pass the URL to the listener:

```sh
sudo node envisalink-syslog-listener.js \
  --GOOGLE_SHEETS_WEBHOOK=https://script.google.com/macros/s/ABC.../exec
```

Or set it as an environment variable in the systemd service file:

```ini
Environment=GOOGLE_SHEETS_WEBHOOK=https://script.google.com/macros/s/ABC.../exec
```

## Running as a systemd service

A sample service file is included in the repo. Copy it to create your local version and adjust the paths/environment variables as needed:

```sh
# Create your local service file from the sample
cp envisalink-syslog-listener.service.sample envisalink-syslog-listener.service

# Review/edit the service file -- update paths if your repo is not at /home/pi/envisalink-syslog-listener
# Also uncomment the MAILGUN environment lines if you want email alerts
nano envisalink-syslog-listener.service

# Copy to systemd
sudo cp envisalink-syslog-listener.service /etc/systemd/system/

# Reload systemd, enable on boot, and start
sudo systemctl daemon-reload
sudo systemctl enable envisalink-syslog-listener
sudo systemctl start envisalink-syslog-listener
```

### Managing the service

```sh
# Check status
systemctl status envisalink-syslog-listener

# View logs (live)
journalctl -u envisalink-syslog-listener -f

# View recent logs
journalctl -u envisalink-syslog-listener --since "1 hour ago"

# Restart after config changes
sudo systemctl restart envisalink-syslog-listener

# Stop
sudo systemctl stop envisalink-syslog-listener
```

> **Note:** If you edit the `.service` file after copying, re-run the install script:
>
> ```sh
> ./scripts/install-service.sh
> ```

### Log rotation

The log file (`envisalink-syslog-listener.log`) grows indefinitely. A logrotate config is included to rotate it weekly and keep 4 compressed backups. The install script copies it automatically, or you can install it manually:

```sh
sudo cp envisalink-syslog-listener.logrotate /etc/logrotate.d/envisalink-syslog-listener
```

This uses `copytruncate` so the running process continues writing without needing a restart or signal. Logs rotate weekly, keeping 4 weeks of history for local debugging.

> **Note:** `logrotate` is pre-installed on Raspberry Pi OS / Debian. No additional packages are needed.

## Updating

Pull the latest code, install dependencies, and restart the service:

```sh
./scripts/update.sh
```

## Testing

A test script is included to send fake EVL4 syslog messages to the listener without physically triggering a zone:

```sh
# Send a simulated "Zone Open: 999" syslog event to localhost
node send-test-event.js

# Send a custom event
node send-test-event.js "Zone Closed: 4"
node send-test-event.js "Armed Away"
node send-test-event.js "Alarm Activated"

# Send to a remote host (e.g., your Pi)
node send-test-event.js --host 192.168.50.10 "Zone Open: 2"

# Send to a non-default port
node send-test-event.js --port 5514 "Zone Open: 1"
```

This sends a properly formatted simulated syslog packet that the listener processes like a received EVL4 message, including logging to file, Google Sheets, and email alerts. It does not initiate a panel or system test.

To run the unit tests:

```sh
npm test
```

## How it works

The EnvisaLink 4 has a built-in syslog client that sends zone events over UDP. This is completely separate from the TPI (Third Party Interface) on TCP port 4025. The syslog approach:

- **No TPI conflict** -- won't interfere with Homebridge, Home Assistant, or other TPI clients
- **No connection limit** -- UDP is fire-and-forget; any number of listeners can receive
- **Zero impact on panel** -- the EVL4 sends these passively alongside normal operations

Events captured include:

- **Zone events** -- open, close, alarm, trouble, tamper, restore
- **Arm/disarm** -- via CID (Contact ID) events, including which user and partition (e.g., `Armed`, `Armed Away`, `Armed Stay`, `Disarmed`)
- **Walk test** -- CID 607 is logged as `Walk Test Started` / `Walk Test Ended`
- **Alarm events** -- fire, burglary, panic, medical, and more
- **Troubles and low batteries** -- e.g., `Loss of Supervision (RF)`, `RF Sensor Low Battery`, `AC Power Loss`; restores (qualifier 3) are logged as `... Restored`
- **CID events** -- parsed from Ademco Contact ID protocol codes (see below)

### Contact ID events

CID definitions live in [`cid-events.js`](cid-events.js), the single source of truth for each code's description, category (alarm, trouble, battery, arming, test, ...), and identifier type. Descriptions and identifier types follow SIA DC-05 (Ademco Contact ID):

- **Zone** identifiers on sensor events (e.g., alarms, RF supervision 381, RF low battery 384, bypass 570) are shown with the zone's friendly name. An identifier of `000` is never mapped to a zone.
- **Zone** identifiers on system events (e.g., AC loss 301, system battery 302, expansion module 333, periodic test 602) are still zone-type per DC-05, but the number can identify the panel, a module, a receiver, or a communication path rather than a sensor. They are shown as `system zone N` and are never mapped to zone names.
- **User** identifiers are shown as `user N` (e.g., arm/disarm, duress 121, cancel 406, walk test 607).
- **Unknown** codes keep their raw identifier (`identifier N`) without being labeled as a user or zone.

Qualifier `1` is a new event (or a disarm for open/close codes), `3` is a restore (or an arm), and `6` is a previously reported condition that is still present (a status report, per [SIA DC-05-1999.09 section 4.1.2.2](https://voip-sip-sdk.com/attachments/583/contact_id.pdf#page=13)). Still-present alarms, troubles and battery conditions are logged but do not send new notifications.

#### Panel type

Contact ID does not define the arming mode for every open/close code, so `--panelType` (or `PANEL_TYPE`) controls manufacturer-specific interpretations. Generic and DSC currently share the same interpretation.

| Code | Description (DC-05) | `generic` / `dsc` | `honeywell` |
|---|---|---|---|
| 400 | Open/Close | `Armed` / `Disarmed` (DSC special closing, e.g. quick arm, uses identifier `000`) | `Armed` / `Disarmed` |
| 401 | Open/Close by User | `Armed` / `Disarmed` | `Armed Away` / `Disarmed` (VISTA AWAY or MAXIMUM) |
| 403 | Automatic Open/Close | `Armed` / `Disarmed` | `Armed Away` / `Disarmed` (VISTA scheduled AWAY) |
| 408 | Quick Arm | `Armed` / `Disarmed` | `Armed Away` / `Disarmed` (VISTA Quick Arm AWAY) |
| 409 | Keyswitch Open/Close | `Armed` / `Disarmed` | `Armed Away` / `Disarmed` (VISTA keyswitch AWAY) |
| 441 | Armed STAY | `Armed Stay` / `Disarmed` | `Armed Stay` / `Disarmed` (VISTA STAY, INSTANT, or NIGHT-STAY) |
| 442 | Keyswitch Armed STAY | `Armed Stay` / `Disarmed` | `Armed Stay` / `Disarmed` |

> **Note:** Honeywell VISTA panels cannot distinguish AWAY from MAXIMUM, or STAY from INSTANT and NIGHT-STAY, using these Contact ID codes alone. NIGHT-STAY reporting as 441 was verified empirically on a Honeywell Safewatch Pro 3000 (VISTA-20P) through EVL4 syslog; it is not documented as guaranteed on every panel. Code 443 is not defined in SIA DC-05 and is logged as `CID 443`. Late, deferred, and exception open/close codes (404, 405, 450-452, 456) are logged with `(Opening)` / `(Closing)` rather than as arm/disarm events.

#### Which codes reach syslog

Supporting a CID code does not mean the EVL4 will send it via syslog. Availability depends on the alarm panel, its reporting configuration, EnvisaLink firmware, and syslog support.

- **Observed through EVL4 syslog** (Honeywell VISTA-20P): 401 and 441 arm/disarm, 607 walk test start/end, and 123 audible panic.
- **Documented but not yet observed through EVL4 syslog:** all other codes in [`cid-events.js`](cid-events.js). Zone bypass (570) is known not to be sent via syslog.
- **Manufacturer-specific interpretations** are limited to the `honeywell` panel type above and DSC special closing notes, sourced from the [Honeywell VISTA-15P/20P programming guide](https://www.alarmgrid.com/documents/honeywell-vista-15p-vista-20p-program-guide-dated-03-15-rev-b) and [DSC PowerSeries installation manual](https://dscbg.com/wp-content/uploads/2023/10/pc1864-install-manual-en.pdf).

### Duplicate alarm notifications

When an alarm is triggered (e.g., keypad panic), the EVL4 typically sends **multiple syslog messages** for a single event:

1. A CID event (e.g., `CID Event: 1123010990` for audible panic)
2. A plain-text message (e.g., `Alarm Zone: 099`)
3. A CID restore when the alarm clears (e.g., `CID Event: 3123010990`)

The CID restore (qualifier 3) is classified as `Alarm Restore` and does **not** trigger alarm notifications. However, messages 1 and 2 both trigger notifications since they are genuinely separate syslog messages from the EVL4. This means you may receive **2 emails and/or 2 ntfy notifications** for a single alarm event. This is by design -- alarms are rare and critical, so it's better to over-notify than risk missing one.

The same is **potentially** possible for trouble notifications: `Zone Trouble: 011` and `CID Event: 1381010110` would each trigger a trouble push. This pairing has not been confirmed in actual captures. There is no cross-message deduplication: without a shared incident ID, suppressing nearby notifications could hide distinct genuine faults or alarms. Each new-event report remains eligible, including a new incident immediately after a restore.

> **Note:** On Honeywell VISTA panels, keypad emergency keys report as zones 95, 96, and 99. The [Honeywell VISTA programming guide](https://www.alarmgrid.com/documents/honeywell-vista-series-programming-guide/) documents them as emergency keypad zones in `*56`, with their key assignments in `*57`. These are not physical sensor zones, and the alarm type each key sends depends on the zone type programmed for it. DSC PowerSeries panels report keypad Fire/Auxiliary/Panic keys with identifier `000` instead.

See [tpi-vs-syslog.md](tpi-vs-syslog.md) for a detailed comparison of syslog vs. TPI capabilities.
