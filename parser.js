// Parsing and helper functions for EnvisaLink syslog messages.
// Extracted into a separate module for testability.

const {
  CID_EVENT_CODES,
  getCidEventMeta,
  getQualifierType,
  getArmMode,
  normalizePanelType
} = require('./cid-events');

function describeCidEvent(eventCode, qualifier, meta, panelType) {
  const qualifierType = getQualifierType(qualifier);
  if (!meta) {
    return { event: `CID ${eventCode}`, description: `Unknown (${eventCode})`, armMode: null };
  }

  const base = meta.description;
  if (meta.armState && (qualifierType === 'new' || qualifierType === 'restore')) {
    const mode = getArmMode(eventCode, panelType);
    const event = qualifierType === 'restore'
      ? (mode ? `Armed ${mode}` : 'Armed')
      : 'Disarmed';
    const label = qualifierType === 'restore' ? event : (mode ? `Disarmed from ${mode}` : 'Disarmed');
    const description = eventCode === '401' || base === `Armed ${mode}` ? label : `${label} - ${base}`;
    return { event, description, armMode: mode };
  }

  if (meta.qualifierEvents && meta.qualifierEvents[qualifier]) {
    const event = meta.qualifierEvents[qualifier];
    return { event, description: event, armMode: null };
  }

  if (meta.openClose && (qualifierType === 'new' || qualifierType === 'restore')) {
    const event = `${base} (${qualifierType === 'new' ? 'Opening' : 'Closing'})`;
    return { event, description: event, armMode: null };
  }

  if (qualifierType === 'repeat') {
    const event = meta.category === 'alarm' ? 'Alarm (Still Present)' : `${base} (Still Present)`;
    return { event, description: `${base} (Still Present)`, armMode: null };
  }

  if (meta.category === 'alarm') {
    return qualifierType === 'restore'
      ? { event: 'Alarm Restore', description: `${base} Restored`, armMode: null }
      : { event: 'Alarm', description: base, armMode: null };
  }

  if (qualifierType === 'restore') {
    return { event: `${base} Restored`, description: `${base} Restored`, armMode: null };
  }
  return { event: base, description: base, armMode: null };
}

/**
 * Parses a CID (Contact ID) event string like "1441010020".
 * Format: Q-EEE-PP-CCC where Q=qualifier, EEE=event code, PP=partition,
 * CCC=identifier (zone or user, depending on the code).
 * @param {string} cidStr - The raw CID numeric string (10 digits)
 * @param {Object} [options]
 * @param {string} [options.panelType] - 'generic' (default), 'honeywell' or 'dsc'
 * @returns {Object|null} Parsed CID data or null if invalid
 */
function parseCID(cidStr, options) {
  if (!cidStr || cidStr.length < 9) return null;
  const panelType = normalizePanelType(options && options.panelType);

  const qualifier = cidStr[0];
  const eventCode = cidStr.substring(1, 4);
  const partition = parseInt(cidStr.substring(4, 6), 10);
  const identifier = parseInt(cidStr.substring(6, 9), 10);

  const meta = getCidEventMeta(eventCode);
  const { event, description, armMode } = describeCidEvent(eventCode, qualifier, meta, panelType);
  const identifierType = meta ? meta.identifier : 'unknown';

  return {
    qualifier,
    qualifierType: getQualifierType(qualifier),
    eventCode,
    event,
    category: meta ? meta.category : 'unknown',
    partition,
    identifier,
    identifierType,
    zoneKind: meta && meta.zoneKind ? meta.zoneKind : null,
    zoneOrUser: identifier,
    isZone: identifierType === 'zone',
    armMode,
    description
  };
}

/**
 * Returns a friendly zone name from a zones dictionary.
 * @param {Object} zones - Map of zone number (string) to friendly name
 * @param {number|string} zoneNumber - The zone number to look up
 * @returns {string} Friendly name like "Front Door (zone 3)" or "zone 3" if not found
 */
function getZoneName(zones, zoneNumber) {
  const key = String(zoneNumber);
  if (zones[key]) {
    return zones[key];
  }
  return `Zone ${key}`;
}

/**
 * Parses a raw syslog message from the EnvisaLink 4.
 *
 * Syslog messages from the EVL4 look roughly like:
 *   <priority>timestamp hostname ENVISALINK[pid]: message content
 *
 * Common messages include:
 *   Zone Open: 003       (zone 3 opened)
 *   Zone Close: 003      (zone 3 closed/restored)
 *   Alarm: ...           (alarm triggered)
 *   Armed: ...           (system armed)
 *   Disarmed: ...        (system disarmed)
 *
 * @param {string} raw - The raw syslog message string
 * @param {Object} zones - Map of zone number (string) to friendly name
 * @param {Object} [options] - Panel options, or a map of user numbers to names
 * @param {string} [options.panelType] - 'generic' (default), 'honeywell' or 'dsc'
 * @param {Object} [options.users] - Map of panel user number (string) to friendly name
 * @returns {Object} Parsed result with event, zone, zoneName, user, userName, message, raw
 */
function parseSyslogMessage(raw, zones, options) {
  zones = zones || {};
  const users = options?.users ?? options ?? {};

  const result = {
    raw: raw.trim(),
    timestamp: new Date(),
    event: null,
    zone: null,
    zoneName: null,
    message: null
  };

  // Strip syslog header - find the content after "]: " or after the app name
  let content = raw;

  // Try to extract content after "]: "
  const bracketIdx = raw.indexOf(']: ');
  if (bracketIdx >= 0) {
    content = raw.substring(bracketIdx + 3).trim();
  } else {
    // Try to find content after "ENVISALINK" or similar marker
    const markers = ['ENVISALINK', 'envisalink', 'EVL4', 'evl4'];
    for (const marker of markers) {
      const idx = raw.indexOf(marker);
      if (idx >= 0) {
        content = raw.substring(idx + marker.length).trim();
        // Strip leading colon or brackets
        content = content.replace(/^[\[:\]\s]+/, '').trim();
        break;
      }
    }
  }

  result.message = content;

  // Parse zone events: "Zone Open: 003", "Zone Closed: 003", "Zone Close: 003"
  const zoneMatch = content.match(/Zone\s+(Open(?:ed)?|Close[d]?|Alarm|Trouble|Tamper|Restore[d]?):\s*(\d+)/i);
  if (zoneMatch) {
    // Normalize: "Closed" -> "Close", "Opened" -> "Open", "Restored" -> "Restore"
    let action = zoneMatch[1].replace(/ed$/i, 'e').replace(/ee$/i, 'e');
    // Handle "Opene" -> "Open" (from "Opened" -> "Opene")
    if (action.toLowerCase() === 'opene') action = 'Open';
    result.event = `Zone ${action}`;
    result.zone = parseInt(zoneMatch[2], 10);
    result.zoneName = getZoneName(zones, result.zone);
    return result;
  }

  // Parse "Alarm Zone: NNN" format (EVL4 sends this for keypad panic, etc.)
  const alarmZoneMatch = content.match(/Alarm\s+Zone:\s*(\d+)/i);
  if (alarmZoneMatch) {
    result.event = 'Alarm';
    result.zone = parseInt(alarmZoneMatch[1], 10);
    result.zoneName = getZoneName(zones, result.zone);
    return result;
  }

  // Parse alarm events (check before arm/disarm since "alarm" contains "arm")
  if (/alarm/i.test(content)) {
    result.event = 'Alarm';
    return result;
  }

  // Parse arm/disarm events
  if (/arm/i.test(content)) {
    if (/disarm/i.test(content)) {
      result.event = 'Disarmed';
    } else if (/stay/i.test(content)) {
      result.event = 'Armed Stay';
    } else if (/away/i.test(content)) {
      result.event = 'Armed Away';
    } else if (/night|instant/i.test(content)) {
      result.event = 'Armed Night';
    } else {
      result.event = 'Armed';
    }
    return result;
  }

  // Parse CID (Contact ID) events: "CID Event: 1441010020"
  const cidMatch = content.match(/CID\s+Event:\s*(\d{9,10})/i);
  if (cidMatch) {
    const cid = parseCID(cidMatch[1], options);
    if (cid) {
      result.event = cid.event;
      result.partition = cid.partition;
      result.eventCode = cid.eventCode;
      result.category = cid.category;
      result.qualifierType = cid.qualifierType;
      result.identifierType = cid.identifierType;
      result.identifier = cid.identifier;
      if (cid.zoneKind) result.zoneKind = cid.zoneKind;
      if (cid.armMode) result.armMode = cid.armMode;
      let subjectStr = '';
      if (cid.identifierType === 'zone') {
        // Zone 000 and system-kind zones (panel, module, receiver) are never
        // resolved to a physical sensor name.
        if (cid.identifier && cid.zoneKind === 'system') {
          subjectStr = `, system zone ${cid.identifier}`;
        } else if (cid.identifier) {
          result.zone = cid.identifier;
          result.zoneName = getZoneName(zones, result.zone);
          subjectStr = `, zone ${cid.identifier}`;
        }
      } else if (cid.identifierType === 'user') {
        result.user = cid.identifier;
        const userName = users[String(cid.identifier)];
        if (userName) result.userName = userName;
        if (cid.identifier || userName) {
          subjectStr = `, user ${cid.identifier}${userName ? ` (${userName})` : ''}`;
        }
      } else if (cid.identifier) {
        subjectStr = `, identifier ${cid.identifier}`;
      }
      const partStr = cid.partition ? `partition ${cid.partition}` : '';
      result.message = `${content} (${cid.description}${partStr ? ', ' + partStr : ''}${subjectStr})`;
      return result;
    }
  }

  // Catch-all - still log it
  result.event = 'Other';
  return result;
}

module.exports = { parseSyslogMessage, getZoneName, parseCID, CID_EVENT_CODES };
