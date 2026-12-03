// Parsing and helper functions for EnvisaLink syslog messages.
// Extracted into a separate module for testability.

/**
 * Ademco Contact ID (CID) event code lookup table.
 * Format: Q-EEE-PP-CCC where Q=qualifier, EEE=event, PP=partition, CCC=user/zone
 * Qualifier: 1 = new event (opening/disarm), 3 = restore (closing/arm)
 *
 * Note: Not all CID codes are confirmed to be sent via syslog by the EVL4.
 * Arm/disarm (401/441) and walk test (607) are confirmed on a Vista panel. Other codes are included for
 * completeness in case they appear, but some (e.g., zone bypass 570) are
 * known NOT to be sent via syslog.
 *
 * Reference: SIA DC-05-1999.09 (Ademco Contact ID Protocol)
 */
const CID_EVENT_CODES = {
  // Alarms
  '100': 'Medical Alarm',
  '110': 'Fire Alarm',
  '115': 'Fire Alarm (pull station)',
  '120': 'Panic Alarm',
  '121': 'Duress Alarm',
  '122': 'Silent Panic',
  '123': 'Audible Panic',
  '130': 'Burglary Alarm',
  '131': 'Perimeter Alarm',
  '132': 'Interior Alarm',
  '133': '24-Hour Burglary Alarm',
  '134': 'Entry/Exit Alarm',
  '135': 'Day/Night Alarm',
  '137': 'Tamper Alarm',
  '140': 'General Alarm',
  '150': '24-Hour Auxiliary Alarm',
  '162': 'Carbon Monoxide Alarm',
  // Supervisory / Trouble
  '200': 'Fire Supervisory',
  '301': 'AC Power Loss',
  '302': 'Low Battery',
  '305': 'System Reset',
  '309': 'Battery Test Failure',
  '311': 'Battery Missing',
  '344': 'RF Jam',
  '350': 'Communication Failure',
  '354': 'Failure to Communicate',
  '373': 'Fire Trouble',
  '374': 'Exit Error Alarm',
  '380': 'Sensor Trouble',
  '381': 'Loss of Supervision',
  '383': 'Sensor Tamper',
  '384': 'RF Low Battery',
  // Bypass
  '570': 'Zone Bypass',
  // Open/Close (arm/disarm)
  '400': 'Open/Close',
  '401': 'Open/Close by User',
  '402': 'Open/Close (exception)',
  '403': 'Open/Close (auto)',
  '404': 'Auto-Armed',
  '405': 'Failed to Arm',
  '406': 'Alarm Cancel',
  '407': 'Remote Arm/Disarm',
  '408': 'Quick Arm',
  '409': 'Keyswitch Arm/Disarm',
  '441': 'Armed Stay/Disarmed',
  '442': 'Armed Away/Disarmed',
  '443': 'Armed Night/Disarmed',
  // Test / programming
  '601': 'Manual Test',
  '602': 'Periodic Test',
  '603': 'Periodic RF Transmission',
  '604': 'Fire Test',
  '605': 'Status Report',
  '606': 'Listen-In',
  '607': 'Walk Test Mode',
  '608': 'Periodic Test (trouble present)',
  '611': 'Point Tested OK',
  '612': 'Point Not Tested',
  '616': 'Service Request',
  '627': 'Program Mode Entry',
  '628': 'Program Mode Exit'
};

/**
 * Arm mode reported by each open/close code when armed (qualifier 3).
 * Honeywell Vista panels report Away/Maximum as 401 and Stay/Night-Stay/Instant
 * as 441, so Night-Stay cannot be distinguished from Stay via CID alone.
 */
const ARM_MODES = {
  '401': 'Away',
  '441': 'Stay',
  '442': 'Away',
  '443': 'Night'
};

/**
 * Codes whose event name depends on the qualifier (1 = start, 3 = end).
 */
const QUALIFIED_EVENTS = {
  '607': { '1': 'Walk Test Started', '3': 'Walk Test Ended' }
};

/**
 * Whether the CCC field of a CID event is a zone (alarms, supervisory, troubles,
 * bypasses, point tests) rather than a user (open/close, programming, walk test).
 */
function isZoneCode(eventCode) {
  const code = parseInt(eventCode, 10);
  if (code === 121) return false;
  return (code >= 100 && code < 400) || (code >= 500 && code < 600)
    || code === 603 || code === 611 || code === 612;
}

/**
 * Parses a CID (Contact ID) event string like "1441010020".
 * @param {string} cidStr - The raw CID numeric string (10 digits)
 * @returns {Object|null} Parsed CID data or null if invalid
 */
function parseCID(cidStr) {
  if (!cidStr || cidStr.length < 9) return null;

  const qualifier = cidStr[0];           // 1 = new event/disarm, 3 = restore/arm
  const eventCode = cidStr.substring(1, 4); // e.g., "441"
  const partition = parseInt(cidStr.substring(4, 6), 10); // e.g., 1
  const zoneOrUser = parseInt(cidStr.substring(6, 9), 10); // e.g., 2

  const codeInfo = CID_EVENT_CODES[eventCode];

  // Determine the friendly event name
  let event;
  const isArm = ['400', '401', '402', '403', '404', '407', '408', '409', '441', '442', '443'].includes(eventCode);
  const isAlarm = (parseInt(eventCode, 10) >= 100 && parseInt(eventCode, 10) < 200)
    || eventCode === '374';
  const isTroubleRestore = qualifier === '3' && parseInt(eventCode, 10) >= 200 && parseInt(eventCode, 10) < 400;

  if (isArm) {
    if (qualifier === '1') {
      event = 'Disarmed';
    } else if (qualifier === '3') {
      event = ARM_MODES[eventCode] ? `Armed ${ARM_MODES[eventCode]}` : 'Armed';
    } else {
      event = codeInfo || `CID ${eventCode}`;
    }
  } else if (isAlarm) {
    event = qualifier === '3' ? 'Alarm Restore' : 'Alarm';
  } else if (QUALIFIED_EVENTS[eventCode] && QUALIFIED_EVENTS[eventCode][qualifier]) {
    event = QUALIFIED_EVENTS[eventCode][qualifier];
  } else if (isTroubleRestore) {
    event = `${codeInfo || `CID ${eventCode}`} Restored`;
  } else {
    event = codeInfo || `CID ${eventCode}`;
  }

  let description = codeInfo || `Unknown (${eventCode})`;
  if (isArm && (qualifier === '1' || qualifier === '3')) {
    const mode = ARM_MODES[eventCode];
    if (qualifier === '3') {
      description = event;
    } else {
      description = mode ? `Disarmed from ${mode}` : 'Disarmed';
    }
  } else if (QUALIFIED_EVENTS[eventCode] && QUALIFIED_EVENTS[eventCode][qualifier]) {
    description = event;
  } else if (isTroubleRestore) {
    description = `${description} Restored`;
  }

  return {
    qualifier,
    eventCode,
    event,
    partition,
    zoneOrUser,
    isZone: isZoneCode(eventCode),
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
 * @returns {Object} Parsed result with event, zone, zoneName, message, raw
 */
function parseSyslogMessage(raw, zones) {
  zones = zones || {};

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
    const cid = parseCID(cidMatch[1]);
    if (cid) {
      result.event = cid.event;
      result.partition = cid.partition;
      let subjectStr = '';
      if (cid.isZone) {
        if (cid.zoneOrUser) {
          result.zone = cid.zoneOrUser;
          result.zoneName = getZoneName(zones, result.zone);
          subjectStr = `, zone ${cid.zoneOrUser}`;
        }
      } else {
        result.user = cid.zoneOrUser;
        subjectStr = cid.zoneOrUser ? `, user ${cid.zoneOrUser}` : '';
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
