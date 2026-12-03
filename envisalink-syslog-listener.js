// EnvisaLink 4 Syslog Listener
//
// Listens for syslog messages (UDP port 514) from an EnvisaLink 4 module and
// logs zone events (door open/close, motion, faults, arm/disarm, etc.) to a
// file with timestamps and friendly zone names.
//
// Prerequisites:
//   1. In the EVL4 web interface (http://<EVL4-IP>/), set the Syslog Client:
//      - Server IP Address: your Raspberry Pi's IP
//      - Facility: any value 16-23 (e.g., 20) -- 00 means OFF
//   2. Configure zones.json with your zone numbers and names
//
// Usage:
//   sudo node envisalink-syslog-listener.js [options]
//
//   Options:
//     --port              UDP port to listen on (default: 514, requires sudo)
//     --logPath           Path to the log file (default: ./envisalink-syslog-listener.log)
//     --zonesPath         Path to zones.json (default: ./zones.json)
//     --usersPath         Path to users.json (default: ./users.json)
//     --debug             Enable debug logging to console (default: false)
//     --dryRun            Skip emails, ntfy notifications and Google Sheets posts (default: false)
//     --MAILGUN_API_KEY   Mailgun API key (or set env var)
//     --MAILGUN_DOMAIN    Mailgun domain (or set env var)
//     --emailOnOpen       Send email when a zone opens (default: false)
//     --emailOnAlarm      Send email on alarm events (default: true)
//     --ntfyOnAlarm       Send ntfy on alarm events (default: true)
//     --ntfyOnTrouble     Send ntfy on trouble events, e.g. RF supervision loss (default: true)
//     --ntfyOnLowBattery  Send ntfy on system or sensor low battery (default: true)
//     --emailFrom         From address for email alerts (or set env var EMAIL_FROM)
//     --emailTo           Comma-separated recipient list (or set env var EMAIL_TO)
//     --GOOGLE_SHEETS_WEBHOOK  Google Apps Script URL for logging to Sheets
//     --NTFY_TOPIC        ntfy.sh topic for push notifications
//     --rulesPath         Path to alert rules config (default: ./rules.json)
//     --heartbeatMinutes  Alert if no syslog activity for N minutes (0 = disabled)
//     --heartbeatChannel  Heartbeat alert channel: all, email, ntfy (default: all)
//     --panelType         Panel type for CID labels: generic, honeywell, dsc (or env PANEL_TYPE)
//
// Note: Port 514 requires root/sudo. Alternatively, use a higher port and
//       redirect with iptables:
//       sudo iptables -t nat -A PREROUTING -p udp --dport 514 -j REDIRECT --to-port 5514
//
// This does NOT use the TPI connection (port 4025) -- it uses the EVL4's
// built-in syslog sender over UDP, so it will not conflict with Homebridge
// or any other TPI client.

const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const { parseSyslogMessage, getZoneName } = require('./parser');
const { PANEL_TYPES } = require('./cid-events');
const { parseZonesConfig, parseUsersConfig, watchZonesConfig } = require('./zone-config');
const { parseRulesConfig } = require('./rules-config');
const { createNtfyPublisher } = require('./ntfy');
const BypassServer = require('./bypass-server');

const argv = yargs(hideBin(process.argv))
  .option('port', { type: 'number', default: 514, describe: 'UDP port to listen on' })
  .option('logPath', { type: 'string', default: path.join(__dirname, 'envisalink-syslog-listener.log'), describe: 'Log file path' })
  .option('zonesPath', { type: 'string', default: path.join(__dirname, 'zones.json'), describe: 'Path to zones.json' })
  .option('usersPath', { type: 'string', default: path.join(__dirname, 'users.json'), describe: 'Path to users.json (panel user number to name)' })
  .option('debug', { type: 'boolean', default: false, describe: 'Enable debug output' })
  .option('dryRun', { type: 'boolean', default: false, describe: 'Skip emails, ntfy notifications and Google Sheets posts' })
  .option('MAILGUN_API_KEY', { type: 'string', default: '', describe: 'Mailgun API key' })
  .option('MAILGUN_DOMAIN', { type: 'string', default: '', describe: 'Mailgun domain' })
  .option('emailOnOpen', { type: 'boolean', default: false, describe: 'Send email when a zone opens' })
  .option('emailOnAlarm', { type: 'boolean', default: true, describe: 'Send email on alarm events' })
  .option('ntfyOnAlarm', { type: 'boolean', describe: 'Send ntfy push notification on alarm events (default: true)' })
  .option('ntfyOnTrouble', { type: 'boolean', describe: 'Send ntfy push notification on trouble events (default: true)' })
  .option('ntfyOnLowBattery', { type: 'boolean', describe: 'Send ntfy push notification on system or sensor low battery (default: true)' })
  .option('GOOGLE_SHEETS_WEBHOOK', { type: 'string', default: '', describe: 'Google Apps Script web app URL for logging to Google Sheets' })
  .option('NTFY_TOPIC', { type: 'string', default: '', describe: 'ntfy.sh topic for push notifications (e.g., my-envisalink-alerts)' })
  .option('emailFrom', { type: 'string', default: '', describe: 'From address for email alerts (e.g., "EnvisaLink <alerts@example.com>")' })
  .option('emailTo', { type: 'string', default: '', describe: 'Comma-separated list of email recipients' })
  .option('rulesPath', { type: 'string', default: path.join(__dirname, 'rules.json'), describe: 'Path to alert rules config' })
  .option('heartbeatMinutes', { type: 'number', describe: 'Alert if no syslog activity for this many minutes (default: 0 = disabled)' })
  .option('heartbeatChannel', { type: 'string', describe: 'Heartbeat alert channel: all, email, ntfy (default: all)' })
  .option('apiPort', { type: 'number', describe: 'HTTP port for the bypass API server (default: 3000)' })
  .option('panelType', { type: 'string', describe: 'Alarm panel type for CID labels: generic, honeywell, dsc (default: generic)' })
  .option('bypassPath', { type: 'string', describe: 'Path to bypass persistence file (default: ./bypasses.json)' })
  .argv;

// Resolve config
const PORT = argv.port;
const LOG_PATH = argv.logPath;
const ZONES_PATH = argv.zonesPath;
const USERS_PATH = argv.usersPath;
const DEBUG = argv.debug;
const DRY_RUN = argv.dryRun;
const MAILGUN_API_KEY = argv.MAILGUN_API_KEY || process.env.MAILGUN_API_KEY || '';
const MAILGUN_DOMAIN = argv.MAILGUN_DOMAIN || process.env.MAILGUN_DOMAIN || '';
const EMAIL_ON_OPEN = argv.emailOnOpen;
const EMAIL_ON_ALARM = argv.emailOnAlarm;
const envFlag = name => {
  if (process.env[name] === undefined) return true;
  const value = process.env[name].trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  throw new Error(`${name} must be true/false, 1/0, yes/no or on/off`);
};
const NTFY_ON_ALARM = argv.ntfyOnAlarm ?? envFlag('NTFY_ON_ALARM');
const NTFY_ON_TROUBLE = argv.ntfyOnTrouble ?? envFlag('NTFY_ON_TROUBLE');
const NTFY_ON_LOW_BATTERY = argv.ntfyOnLowBattery ?? envFlag('NTFY_ON_LOW_BATTERY');
const GOOGLE_SHEETS_WEBHOOK = argv.GOOGLE_SHEETS_WEBHOOK || process.env.GOOGLE_SHEETS_WEBHOOK || '';
const NTFY_TOPIC = argv.NTFY_TOPIC || process.env.NTFY_TOPIC || '';
const EMAIL_FROM = argv.emailFrom || process.env.EMAIL_FROM || '';
const EMAIL_TO = (argv.emailTo || process.env.EMAIL_TO || '').split(',').map(s => s.trim()).filter(Boolean);
const RULES_PATH = argv.rulesPath;
const HEARTBEAT_MINUTES = argv.heartbeatMinutes ?? (parseInt(process.env.HEARTBEAT_MINUTES, 10) || 0);
const HEARTBEAT_CHANNEL = (argv.heartbeatChannel ?? process.env.HEARTBEAT_CHANNEL ?? 'all').toLowerCase();
const API_PORT = argv.apiPort || parseInt(process.env.API_PORT, 10) || 3000;
const PANEL_TYPE_SETTING = String(argv.panelType || process.env.PANEL_TYPE || 'generic').trim().toLowerCase();
const PANEL_TYPE = PANEL_TYPES.includes(PANEL_TYPE_SETTING) ? PANEL_TYPE_SETTING : 'generic';
const BYPASS_PATH = argv.bypassPath || process.env.BYPASS_PATH || path.join(__dirname, 'bypasses.json');
const sendNtfy = createNtfyPublisher({
  topic: NTFY_TOPIC, dryRun: DRY_RUN, debug: DEBUG, log: logToFile
});

// Optional mailgun setup -- only require if we need it
let mg = null;
if (!DRY_RUN && MAILGUN_API_KEY && MAILGUN_DOMAIN) {
  const Mailgun = require('mailgun.js');
  const formData = require('form-data');
  const mailgun = new Mailgun(formData);
  mg = mailgun.client({ username: 'api', key: MAILGUN_API_KEY });
}

// Load zone names -- auto-create zones.json from sample if it doesn't exist
const ZONES_SAMPLE_PATH = path.join(__dirname, 'zones.sample.json');
let zones = {};
if (!fs.existsSync(ZONES_PATH) && fs.existsSync(ZONES_SAMPLE_PATH)) {
  fs.copyFileSync(ZONES_SAMPLE_PATH, ZONES_PATH);
  logToFile(`Created ${ZONES_PATH} from ${ZONES_SAMPLE_PATH} -- edit it with your actual zone names`);
}
try {
  const raw = fs.readFileSync(ZONES_PATH, 'utf8');
  zones = parseZonesConfig(raw);
  logToFile(`Loaded ${Object.keys(zones).length} zone(s) from ${ZONES_PATH}`);
} catch (err) {
  logToFile(`Warning: Could not load zones file (${ZONES_PATH}): ${err.message}. Zone numbers will be used as-is.`);
}

// Load user names (optional - no auto-create; user numbers are used as-is if missing)
let users = {};
let usersConfigStatus = 'missing; user numbers will be used as-is';
if (fs.existsSync(USERS_PATH)) {
  try {
    users = parseUsersConfig(fs.readFileSync(USERS_PATH, 'utf8'));
    usersConfigStatus = `${Object.keys(users).length} user(s) loaded${Object.keys(users).length === 0 ? '; empty mapping' : ''}`;
    logToFile(`Loaded ${Object.keys(users).length} user(s) from ${USERS_PATH}`);
  } catch (err) {
    usersConfigStatus = `invalid or unreadable; user numbers will be used as-is: ${err.message}`;
    logToFile(`Warning: Could not load users file (${USERS_PATH}): ${err.message}. User numbers will be used as-is.`);
  }
}

try {
  watchZonesConfig(USERS_PATH, {
    parseConfig: parseUsersConfig,
    onReload: (updatedUsers) => {
      users = updatedUsers;
      logToFile(`Reloaded ${Object.keys(users).length} user(s) from ${USERS_PATH}`);
    },
    onError: (err) => {
      logToFile(`Warning: Could not reload users file (${USERS_PATH}): ${err.message}. Retaining the last valid user mapping.`);
    }
  });
} catch (err) {
  logToFile(`Warning: Could not watch users file (${USERS_PATH}): ${err.message}. Hot reload is unavailable.`);
}

// Load alert rules (optional - no auto-create)
let rules = [];
if (fs.existsSync(RULES_PATH)) {
  try {
    const raw = fs.readFileSync(RULES_PATH, 'utf8');
    const allRules = parseRulesConfig(raw);
    rules = allRules.filter(r => r.enabled !== false);
    const skipped = allRules.length - rules.length;
    logToFile(`Loaded ${rules.length} alert rule(s) from ${RULES_PATH}${skipped > 0 ? ` (${skipped} disabled)` : ''}`);
  } catch (err) {
    logToFile(`Warning: Could not load rules file (${RULES_PATH}): ${err.message}`);
  }
}

// Bypass server instance
const bypassServer = new BypassServer({
  port: API_PORT,
  bypassPath: BYPASS_PATH,
  debug: DEBUG,
  logFn: logToFile,
  ntfyFn: sendNtfy,
  zones
});

try {
  watchZonesConfig(ZONES_PATH, {
    onReload: (updatedZones) => {
      zones = updatedZones;
      bypassServer.zones = zones;
      logToFile(`Reloaded ${Object.keys(zones).length} zone(s) from ${ZONES_PATH}`);
    },
    onError: (err) => {
      logToFile(`Warning: Could not reload zones file (${ZONES_PATH}): ${err.message}. Retaining the last valid zone mapping.`);
    }
  });
} catch (err) {
  logToFile(`Warning: Could not watch zones file (${ZONES_PATH}): ${err.message}. Hot reload is unavailable.`);
}

// Zone state tracking for duration-based rules
const zoneOpenTimers = {};    // "zone:ruleIndex" -> setTimeout ID
const zoneOpenTimes = {};     // zone -> Date when opened
const zoneRepeatCounts = {};  // "zone:ruleIndex" -> number of repeat alerts sent
const zoneAlertFired = {};    // "zone:ruleIndex" -> rule object (set when first alert fires)
const zoneRuleAttempts = {};  // "zone:ruleIndex" -> last attempt time and repeat count
const ruleIds = new WeakMap();
let nextRuleId = 0;
for (const rule of rules) ruleIds.set(rule, nextRuleId++);

try {
  watchZonesConfig(RULES_PATH, {
    parseConfig: parseRulesConfig,
    onReload: (allRules) => {
      reloadRules(allRules.filter(rule => rule.enabled !== false));
      logToFile(`Reloaded ${rules.length} alert rule(s) from ${RULES_PATH} (${rules.length} enabled, ${allRules.length - rules.length} disabled)`);
    },
    onError: (err) => {
      logToFile(`Warning: Could not reload rules file (${RULES_PATH}): ${err.message}. Retaining the last valid rules.`);
    }
  });
} catch (err) {
  logToFile(`Warning: Could not watch rules file (${RULES_PATH}): ${err.message}. Hot reload is unavailable.`);
}

// ---- Helpers ----

function formatLocalTime(date) {
  return date.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short'
  });
}

function logToFile(message) {
  const line = `${formatLocalTime(new Date())} - ${message}\n`;
  fs.appendFileSync(LOG_PATH, line);
  if (DEBUG) console.log(line.trim());
}

function getZoneNameLocal(zoneNumber) {
  return getZoneName(zones, zoneNumber);
}

// ---- Syslog message parsing ----

function parseMessage(raw) {
  return parseSyslogMessage(raw, zones, { panelType: PANEL_TYPE, users });
}

// ---- Email ----

async function sendAlert(subject, text) {
  if (DRY_RUN) {
    logToFile(`[DRY RUN] Would send email: ${subject}`);
    return;
  }
  if (!mg) {
    if (DEBUG) logToFile(`Mailgun not configured, skipping email: ${subject}`);
    return;
  }
  if (!EMAIL_FROM || EMAIL_TO.length === 0) {
    logToFile(`Email skipped (no --emailFrom/--emailTo configured): ${subject}`);
    return;
  }

  try {
    const result = await mg.messages.create(MAILGUN_DOMAIN, {
      from: EMAIL_FROM,
      to: EMAIL_TO,
      subject: subject,
      text: text
    });
    logToFile(`Email sent: ${subject} | Response: ${JSON.stringify(result)}`);
  } catch (err) {
    logToFile(`Failed to send email: ${err.message}`);
  }
}

// ---- Google Sheets webhook ----

async function postToGoogleSheets(parsed) {
  if (!GOOGLE_SHEETS_WEBHOOK) return;
  if (DRY_RUN) {
    logToFile(`[DRY RUN] Would post to Google Sheets: ${parsed.event}`);
    return;
  }

  const payload = JSON.stringify({
    timestamp: formatLocalTime(parsed.timestamp),
    event: parsed.event,
    zone: parsed.zone,
    zoneName: parsed.zoneName || '',
    message: parsed.message,
    raw: parsed.raw
  });

  try {
    const url = new URL(GOOGLE_SHEETS_WEBHOOK);
    const https = require('https');
    await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
      }, (res) => {
        // Google Apps Script redirects (302) on success - follow it
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          https.get(res.headers.location, (r) => { r.resume(); resolve(); });
        } else {
          res.resume();
          resolve();
        }
      });
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    if (DEBUG) logToFile('Posted to Google Sheets');
  } catch (err) {
    logToFile(`Failed to post to Google Sheets: ${err.message}`);
  }
}

// ---- Alert rules engine ----

function reloadRules(updatedRules) {
  const remaining = new Set(rules);
  // Match unchanged rules first so reordering/removing entries preserves their state.
  const replacements = updatedRules.map(rule => {
    const previous = [...remaining].find(old => isDeepStrictEqual(old, rule));
    if (previous) remaining.delete(previous);
    return { rule, previous };
  });
  for (const replacement of replacements) {
    if (replacement.previous) continue;
    replacement.previous = [...remaining].find(old =>
      String(old.zone) === String(replacement.rule.zone) && old.condition === replacement.rule.condition);
    if (replacement.previous) remaining.delete(replacement.previous);
  }
  const oldRules = rules;
  rules = replacements.map(({ rule, previous }) => {
    if (previous && isDeepStrictEqual(previous, rule)) return previous;
    ruleIds.set(rule, previous ? ruleIds.get(previous) : nextRuleId++);
    return rule;
  });

  for (const old of oldRules) {
    if (rules.includes(old)) continue;
    const key = `${old.zone}:${ruleIds.get(old)}`;
    clearTimeout(zoneOpenTimers[key]);
    delete zoneOpenTimers[key];
    const replacement = rules.find(rule => ruleIds.get(rule) === ruleIds.get(old));
    if (replacement) {
      if (zoneAlertFired[key]) zoneAlertFired[key] = replacement;
    } else {
      delete zoneAlertFired[key];
      delete zoneRepeatCounts[key];
      delete zoneRuleAttempts[key];
    }
  }
  for (const rule of rules) {
    if (oldRules.includes(rule)) continue;
    const zoneKey = String(rule.zone);
    const openedAt = zoneOpenTimes[zoneKey];
    if (!openedAt) continue;
    const key = `${zoneKey}:${ruleIds.get(rule)}`;
    const attempt = zoneRuleAttempts[key];
    const repeatCount = attempt ? attempt.repeatCount + 1 : 0;
    if (attempt && (!rule.repeatInterval || (rule.maxRepeats && repeatCount > rule.maxRepeats))) continue;
    const dueAt = attempt
      ? attempt.at + rule.repeatInterval * 60000
      : openedAt.getTime() + (rule.minutes || 20) * 60000;
    startRuleTimer(zoneKey, rule, ruleIds.get(rule), Math.max(0, dueAt - Date.now()), repeatCount);
  }
}

function startRuleTimer(zoneKey, rule, ruleIndex, delayMs, repeatCount) {
  const timerKey = `${zoneKey}:${ruleIndex}`;
  const openedAt = zoneOpenTimes[zoneKey];
  const isCurrent = () => rules.includes(rule) && zoneOpenTimers[timerKey] === timer
    && zoneOpenTimes[zoneKey] === openedAt;

  const timer = setTimeout(async () => {
    // Guard: zone may have closed (or re-opened) while we were waiting
    if (!openedAt || !isCurrent()) return;
    zoneRuleAttempts[timerKey] = { at: Date.now(), repeatCount };

    const zoneName = getZoneNameLocal(zoneKey);

    // Check if zone is currently bypassed
    if (bypassServer.isBypassed(zoneKey)) {
      logToFile(`Alert suppressed (bypass active): ${zoneName} rule ${ruleIndex}`);
      // Still schedule repeat so alert fires if bypass is lifted while zone is still open
      const repeatIntervalMs = (rule.repeatInterval || 0) * 60 * 1000;
      const nextRepeat = repeatCount + 1;
      const maxRepeats = rule.maxRepeats || 0;
      if (repeatIntervalMs > 0 && (maxRepeats === 0 || nextRepeat <= maxRepeats)
          && zoneOpenTimes[zoneKey] === openedAt) {
        zoneRepeatCounts[timerKey] = nextRepeat;
        startRuleTimer(zoneKey, rule, ruleIndex, repeatIntervalMs, nextRepeat);
      } else {
        delete zoneOpenTimers[timerKey];
        delete zoneRepeatCounts[timerKey];
      }
      return;
    }

    const totalMs = Date.now() - openedAt.getTime();
    const totalMinutes = Math.round(totalMs / (60 * 1000));
    const isRepeat = repeatCount > 0;
    const label = isRepeat ? 'still open' : 'has been open';

    logToFile(`Alert rule triggered: ${zoneName} ${label} for ${totalMinutes}+ minutes${isRepeat ? ` (repeat ${repeatCount})` : ''}`);

    // Track that at least one alert was sent (used for "now closed" notification)
    zoneAlertFired[timerKey] = rule;

    if (rule.action === 'email' || rule.action === 'both') {
      await sendAlert(
        `⚠️ ${zoneName} ${isRepeat ? 'still ' : ''}open for ${totalMinutes}+ minutes`,
        `${zoneName} ${label} since ${formatLocalTime(openedAt)}.\n\nRule: ${rule.description || 'Open duration alert'}\nZone: ${zoneKey}\nDuration: ${totalMinutes}+ minutes${isRepeat ? `\nRepeat: ${repeatCount}` : ''}`
      );
    }
    if (rule.action === 'ntfy' || rule.action === 'both') {
      if (!isCurrent()) return;
      await sendNtfy(
        `${zoneName} ${isRepeat ? 'still ' : ''}open ${totalMinutes}+ min`,
        `${isRepeat ? 'Still open' : 'Open'} since ${formatLocalTime(openedAt)}`,
        'high'
      );
    }

    // Schedule repeat alert if configured; re-check zone is still open after awaits
    const repeatIntervalMs = (rule.repeatInterval || 0) * 60 * 1000;
    const nextRepeat = repeatCount + 1;
    const maxRepeats = rule.maxRepeats || 0;  // 0 = unlimited

    if (!isCurrent()) return;
    if (repeatIntervalMs > 0 && (maxRepeats === 0 || nextRepeat <= maxRepeats)
        && zoneOpenTimes[zoneKey] === openedAt) {
      zoneRepeatCounts[timerKey] = nextRepeat;
      startRuleTimer(zoneKey, rule, ruleIndex, repeatIntervalMs, nextRepeat);
      if (DEBUG) logToFile(`Repeat timer set: ${zoneName} (rule ${ruleIndex}) will alert again in ${rule.repeatInterval} min`);
    } else {
      delete zoneOpenTimers[timerKey];
      delete zoneRepeatCounts[timerKey];
    }
  }, delayMs);
  zoneOpenTimers[timerKey] = timer;
}

async function evaluateRules(parsed) {
  if (parsed.zone === null) return;

  const zoneKey = String(parsed.zone);

  if (parsed.event === 'Zone Open') {
    // Find any open_duration rules for this zone
    const matchingRules = rules.filter(r => r.condition === 'open_duration' && String(r.zone) === zoneKey);

    zoneOpenTimes[zoneKey] = new Date();

    for (let i = 0; i < matchingRules.length; i++) {
      const rule = matchingRules[i];
      const ruleIndex = ruleIds.get(rule);
      const timerKey = `${zoneKey}:${ruleIndex}`;
      const delayMs = (rule.minutes || 20) * 60 * 1000;

      // Clear any existing timer and repeat count for this specific rule
      if (zoneOpenTimers[timerKey]) {
        clearTimeout(zoneOpenTimers[timerKey]);
      }
      delete zoneRepeatCounts[timerKey];
      delete zoneAlertFired[timerKey];
      delete zoneRuleAttempts[timerKey];

      startRuleTimer(zoneKey, rule, ruleIndex, delayMs, 0);

      if (DEBUG) logToFile(`Timer set: ${getZoneNameLocal(zoneKey)} (rule ${ruleIndex}) will alert in ${rule.minutes} min if not closed`);
    }
  }

  if (parsed.event === 'Zone Close') {
    const zoneName = getZoneNameLocal(zoneKey);
    const openedAt = zoneOpenTimes[zoneKey];
    const closedAt = new Date();

    // Snapshot rules that fired alerts for this zone before clearing state
    const firedRules = [];
    for (const key of Object.keys(zoneAlertFired)) {
      if (key.startsWith(`${zoneKey}:`)) {
        firedRules.push(zoneAlertFired[key]);
      }
    }

    // Synchronously clear ALL per-zone state before any async work
    for (const key of Object.keys(zoneOpenTimers)) {
      if (key.startsWith(`${zoneKey}:`)) {
        clearTimeout(zoneOpenTimers[key]);
        delete zoneOpenTimers[key];
        delete zoneRepeatCounts[key];
        delete zoneAlertFired[key];
      }
    }
    for (const key of Object.keys(zoneAlertFired)) {
      if (key.startsWith(`${zoneKey}:`)) {
        delete zoneAlertFired[key];
      }
    }
    delete zoneOpenTimes[zoneKey];
    for (const key of Object.keys(zoneRuleAttempts)) {
      if (key.startsWith(`${zoneKey}:`)) delete zoneRuleAttempts[key];
    }

    if (DEBUG) logToFile(`Timer(s) cleared: zone ${zoneKey} closed${firedRules.length > 0 ? ' (close notification sent)' : ' before alert'}`);

    // Resolve each fired rule by stable ID before every send so reloads during delivery
    // skip removed/disabled rules and apply edited channels.
    const currentRule = (ruleId) => rules.find(rule => ruleIds.get(rule) === ruleId);
    for (const ruleId of firedRules.map(rule => ruleIds.get(rule))) {
      let rule = currentRule(ruleId);
      if (!rule) continue;
      const totalMs = openedAt ? closedAt.getTime() - openedAt.getTime() : 0;
      const totalMinutes = Math.round(totalMs / (60 * 1000));
      const durationText = openedAt ? ` after ${totalMinutes} minutes` : '';

      logToFile(`Zone closed notification: ${zoneName} is now closed${durationText}`);

      if (rule.action === 'email' || rule.action === 'both') {
        await sendAlert(
          `✅ ${zoneName} is now closed`,
          `${zoneName} has been closed${durationText}.\n\nOpened at: ${openedAt ? formatLocalTime(openedAt) : 'unknown'}\nClosed at: ${formatLocalTime(closedAt)}\nRule: ${rule.description || 'Open duration alert'}\nZone: ${zoneKey}`
        );
        rule = currentRule(ruleId);
        if (!rule) continue;
      }
      if (rule.action === 'ntfy' || rule.action === 'both') {
        await sendNtfy(
          `✅ ${zoneName} now closed${durationText}`,
          `Closed at ${formatLocalTime(closedAt)}${openedAt ? `, was open since ${formatLocalTime(openedAt)}` : ''}`,
          'default'
        );
      }
    }
  }
}

// ---- Heartbeat monitoring ----

let lastMessageTime = Date.now();
let heartbeatAlertSent = false;

function startHeartbeat() {
  if (HEARTBEAT_MINUTES <= 0) return;

  const checkIntervalMs = 60 * 1000;  // Check every minute
  const thresholdMs = HEARTBEAT_MINUTES * 60 * 1000;

  setInterval(async () => {
    const elapsed = Date.now() - lastMessageTime;
    if (elapsed >= thresholdMs && !heartbeatAlertSent) {
      const hours = Math.round(elapsed / (60 * 60 * 1000) * 10) / 10;
      logToFile(`Heartbeat alert: no syslog activity for ${hours} hours`);

      if (HEARTBEAT_CHANNEL === 'all' || HEARTBEAT_CHANNEL === 'email') {
        await sendAlert(
          '\uD83D\uDC93 EnvisaLink heartbeat -- no activity',
          `No syslog messages received for ${hours} hours (threshold: ${HEARTBEAT_MINUTES} minutes).\n\nThis could indicate:\n- The EVL4 is offline or unreachable\n- The syslog client is misconfigured\n- Network issues between the EVL4 and this server\n\nLast message received: ${formatLocalTime(new Date(lastMessageTime))}`
        );
      }

      if (HEARTBEAT_CHANNEL === 'all' || HEARTBEAT_CHANNEL === 'ntfy') {
        await sendNtfy(
          `No EVL4 activity for ${hours}h`,
          `No syslog messages since ${formatLocalTime(new Date(lastMessageTime))}`,
          'default'
        );
      }

      heartbeatAlertSent = true;
    }
  }, checkIntervalMs);

  logToFile(`Heartbeat monitoring enabled: alert after ${HEARTBEAT_MINUTES} minutes of inactivity`);
}

// ---- Main UDP server ----

const server = dgram.createSocket('udp4');

server.on('error', (err) => {
  logToFile(`Server error: ${err.message}`);
  if (err.code === 'EACCES') {
    logToFile('Permission denied -- port 514 requires sudo. Try: sudo node envisalink-syslog-listener.js');
    logToFile('Or use a higher port with --port 5514 and redirect with iptables.');
  }
  server.close();
  process.exit(1);
});

server.on('message', async (msg, rinfo) => {
  const raw = msg.toString('utf8');

  if (DEBUG) {
    logToFile(`[RAW] from ${rinfo.address}:${rinfo.port} -- ${raw.trim()}`);
  }

  const parsed = parseMessage(raw);

  // Reset heartbeat tracker
  lastMessageTime = Date.now();
  heartbeatAlertSent = false;

  // Build a friendly log line
  let logLine;
  if (parsed.zone !== null) {
    logLine = `${parsed.event}: ${parsed.zoneName} -- ${parsed.message}`;
  } else {
    logLine = `${parsed.event}: ${parsed.message}`;
  }

  logToFile(logLine);

  // Start the Google Sheets post, but update rule state before awaiting the
  // webhook so a slow response cannot reorder overlapping zone events.
  const sheetsPost = postToGoogleSheets(parsed);

  // Evaluate alert rules (e.g., zone open too long)
  await evaluateRules(parsed);

  await sheetsPost;

  // Bypasses only quiet zone-open notifications; alarms always alert.
  const zoneBypassedForAlerts = parsed.zone !== null && bypassServer.isBypassed(String(parsed.zone));
  if (zoneBypassedForAlerts && EMAIL_ON_OPEN && parsed.event === 'Zone Open') {
    logToFile(`Alert suppressed (bypass active): ${parsed.event} for ${parsed.zoneName}`);
  }

  const isNewCidEvent = parsed.qualifierType === 'new';
  const isAlarm = parsed.event === 'Alarm' || /^Zone Alarm$/i.test(parsed.event);
  if (isAlarm && (!parsed.eventCode || isNewCidEvent)) {
    if (EMAIL_ON_ALARM) {
      await sendAlert(
        `🚨 EnvisaLink Alarm: ${parsed.zoneName || 'System'}`,
        `An alarm event was detected.\n\nDetails:\n- Event: ${parsed.event}\n- Zone: ${parsed.zoneName || 'N/A'}\n- Raw message: ${parsed.message}\n- Time: ${formatLocalTime(parsed.timestamp)}`
      );
    }
    if (NTFY_ON_ALARM) {
      await sendNtfy(
        `🚨 Alarm: ${parsed.zoneName || 'System'}`,
        `Event: ${parsed.event}\nZone: ${parsed.zoneName || 'N/A'}\nMessage: ${parsed.message}\nTime: ${formatLocalTime(parsed.timestamp)}`,
        'max'
      );
    }
  }

  const details = `Event: ${parsed.event}\nZone: ${parsed.zoneName || 'N/A'}\nMessage: ${parsed.message}\nTime: ${formatLocalTime(parsed.timestamp)}`;
  const isTrouble = /^Zone (Trouble|Tamper)$/i.test(parsed.event)
    || (isNewCidEvent && (parsed.category === 'trouble' || parsed.category === 'supervisory'));
  if (isTrouble && NTFY_ON_TROUBLE) {
    await sendNtfy(`⚠️ Trouble: ${parsed.zoneName || parsed.event}`, details, 'high');
  } else if (isNewCidEvent && parsed.category === 'battery' && NTFY_ON_LOW_BATTERY) {
    const subject = parsed.zoneName || (parsed.zoneKind === 'system' ? 'System' : parsed.event);
    await sendNtfy(`🪫 Low Battery: ${subject}`, details, 'default');
  }

  if (EMAIL_ON_OPEN && parsed.event === 'Zone Open' && !zoneBypassedForAlerts) {
    await sendAlert(
      `🚪 Zone Opened: ${parsed.zoneName}`,
      `A zone was opened.\n\nDetails:\n- Zone: ${parsed.zoneName}\n- Time: ${formatLocalTime(parsed.timestamp)}\n- Raw message: ${parsed.message}`
    );
  }
});

server.on('listening', () => {
  const addr = server.address();
  logToFile(`EnvisaLink syslog listener started on UDP port ${addr.port}`);
  console.log(`EnvisaLink syslog listener started on UDP port ${addr.port}`);
  console.log(`Logging to: ${LOG_PATH}`);
  console.log(`Zones config: ${ZONES_PATH} (${Object.keys(zones).length} zone(s) loaded)`);
  const usersConfigSummary = `Users config: ${USERS_PATH} (${usersConfigStatus})`;
  logToFile(usersConfigSummary);
  if (!DEBUG) console.log(usersConfigSummary);
  if (PANEL_TYPE !== PANEL_TYPE_SETTING) {
    logToFile(`Unknown panel type "${PANEL_TYPE_SETTING}" -- using generic CID labels (valid: ${PANEL_TYPES.join(', ')})`);
  }
  console.log(`Panel type: ${PANEL_TYPE}`);
  if (mg) {
    if (EMAIL_FROM && EMAIL_TO.length > 0) {
      console.log(`Mailgun: configured (from: ${EMAIL_FROM}, to: ${EMAIL_TO.join(', ')})`);
    } else {
      console.log('Mailgun: API key set but no --emailFrom/--emailTo configured -- email alerts disabled');
    }
  } else if (DRY_RUN) {
    console.log('Mailgun: dry-run mode (emails will be skipped)');
  } else {
    console.log('Mailgun: not configured (no API key/domain -- email alerts disabled)');
  }
  if (GOOGLE_SHEETS_WEBHOOK) {
    console.log('Google Sheets: configured');
  } else {
    console.log('Google Sheets: not configured (no webhook URL)');
  }
  if (NTFY_TOPIC) {
    console.log(`ntfy: configured (topic: ${NTFY_TOPIC})`);
  } else {
    console.log('ntfy: not configured (no topic)');
  }
  const ntfyStatus = enabled => enabled ? 'enabled' : 'disabled';
  const ntfyDeliveryStatus = !NTFY_TOPIC ? ' (delivery disabled: no topic)' : DRY_RUN ? ' (dry-run: delivery skipped)' : '';
  const ntfyConfigSummary = `ntfy notifications: alarm=${ntfyStatus(NTFY_ON_ALARM)}, trouble=${ntfyStatus(NTFY_ON_TROUBLE)}, low battery=${ntfyStatus(NTFY_ON_LOW_BATTERY)}${ntfyDeliveryStatus}`;
  logToFile(ntfyConfigSummary);
  if (!DEBUG) console.log(ntfyConfigSummary);
  if (rules.length > 0) {
    console.log(`Alert rules: ${rules.length} rule(s) loaded from ${RULES_PATH}`);
  } else {
    console.log('Alert rules: none loaded');
  }
  if (HEARTBEAT_MINUTES > 0) {
    console.log(`Heartbeat: alert after ${HEARTBEAT_MINUTES} minutes of inactivity (channel: ${HEARTBEAT_CHANNEL})`);
  }

  startHeartbeat();
  bypassServer.start();
  console.log(`Bypass API: http://localhost:${API_PORT}/bypasses`);
});

server.bind(PORT);
