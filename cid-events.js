// Authoritative Contact ID (CID) event metadata.
//
// Reference: SIA DC-05-1999.09 (Ademco Contact ID Protocol),
// https://voip-sip-sdk.com/attachments/583/contact_id.pdf. The standard
// defines the description of each event code and whether its 3-digit
// identifier field (CCC) carries a zone or a user number.
//
// `identifier` is the identifier type DC-05 defines for the code:
//   - 'user'    -- a panel user number
//   - 'zone'    -- a zone number
//   - 'unknown' -- code not in this table; the raw value is kept unlabeled
//
// `zoneKind` refines zone identifiers, because a DC-05 zone number does not
// always identify a physical sensor:
//   - 'sensor'  -- the zone number may map to a configured sensor zone
//   - 'system'  -- the zone number reports the panel, a module, a receiver or
//                  a communication path, so it is never resolved to a zone name
// An identifier of 000 is never resolved to a zone, whatever its kind.
//
// `category` groups codes for notification and logging decisions:
//   alarm, supervisory, trouble, battery, arming, access, bypass, disable,
//   test, programming, log, status
//
// `openClose` codes use qualifier 1 = opening (disarm) and 3 = closing (arm).
// `armState` marks open/close codes that report an actual arm/disarm.
// Everything else uses qualifier 1 = new event, 3 = restore, and 6 = a
// previously reported condition that is still present (status report,
// DC-05 section 4.1.2.2).
//
// `observed` marks codes confirmed through EnvisaLink EVL4 syslog on a
// Honeywell VISTA-20P. Every other code is documented but unverified via
// syslog, and the EVL4 may never forward it.

const PANEL_TYPES = ['generic', 'honeywell', 'dsc'];

function def(description, identifier, category, extra) {
  const meta = Object.assign({ description, identifier, category }, extra || {});
  if (identifier === 'zone' && !meta.zoneKind) meta.zoneKind = 'sensor';
  return meta;
}

const alarm = (d, extra) => def(d, 'zone', 'alarm', extra);
const supervisory = (d) => def(d, 'zone', 'supervisory');
const trouble = (d, extra) => def(d, 'zone', 'trouble', extra);
const sysTrouble = (d) => def(d, 'zone', 'trouble', { zoneKind: 'system' });
const sysBattery = (d) => def(d, 'zone', 'battery', { zoneKind: 'system' });
const openClose = (d, extra) => def(d, 'user', 'arming', Object.assign({ openClose: true }, extra));

const CID_EVENTS = {
  // Alarms (100-199)
  '100': alarm('Medical Alarm'),
  '101': alarm('Personal Emergency Alarm'),
  '102': alarm('Fail to Report In'),
  '110': alarm('Fire Alarm'),
  '111': alarm('Smoke Alarm'),
  '112': alarm('Combustion Alarm'),
  '113': alarm('Water Flow Alarm'),
  '114': alarm('Heat Alarm'),
  '115': alarm('Pull Station Alarm'),
  '116': alarm('Duct Alarm'),
  '117': alarm('Flame Alarm'),
  '118': alarm('Near Alarm (Fire)'),
  '120': alarm('Panic Alarm'),
  '121': def('Duress Alarm', 'user', 'alarm'),
  '122': alarm('Silent Panic'),
  '123': alarm('Audible Panic'),
  '124': alarm('Duress - Access Granted'),
  '125': alarm('Duress - Egress Granted'),
  '130': alarm('Burglary Alarm'),
  '131': alarm('Perimeter Alarm'),
  '132': alarm('Interior Alarm'),
  '133': alarm('24-Hour (Safe) Alarm'),
  '134': alarm('Entry/Exit Alarm'),
  '135': alarm('Day/Night Alarm'),
  '136': alarm('Outdoor Alarm'),
  '137': alarm('Tamper Alarm'),
  '138': alarm('Near Alarm'),
  '139': alarm('Intrusion Verifier'),
  '140': alarm('General Alarm'),
  '141': alarm('Polling Loop Open Alarm'),
  '142': alarm('Polling Loop Short Alarm'),
  '143': alarm('Expansion Module Failure Alarm', { zoneKind: 'system' }),
  '144': alarm('Sensor Tamper Alarm'),
  '145': alarm('Expansion Module Tamper Alarm', { zoneKind: 'system' }),
  '146': alarm('Silent Burglary Alarm'),
  '147': alarm('Sensor Supervision Failure Alarm'),
  '150': alarm('24-Hour Non-Burglary Alarm'),
  '151': alarm('Gas Detected Alarm'),
  '152': alarm('Refrigeration Alarm'),
  '153': alarm('Loss of Heat Alarm'),
  '154': alarm('Water Leakage Alarm'),
  '155': alarm('Foil Break Alarm'),
  '156': alarm('Day Trouble Alarm'),
  '157': alarm('Low Bottled Gas Level Alarm'),
  '158': alarm('High Temperature Alarm'),
  '159': alarm('Low Temperature Alarm'),
  '161': alarm('Loss of Air Flow Alarm'),
  '162': alarm('Carbon Monoxide Alarm'),
  '163': alarm('Tank Level Alarm'),

  // Supervisory (200-299)
  '200': supervisory('Fire Supervisory'),
  '201': supervisory('Low Water Pressure'),
  '202': supervisory('Low CO2'),
  '203': supervisory('Gate Valve Sensor'),
  '204': supervisory('Low Water Level'),
  '205': supervisory('Pump Activated'),
  '206': supervisory('Pump Failure'),

  // System / peripheral / communication troubles (300-369)
  '300': sysTrouble('System Trouble'),
  '301': sysTrouble('AC Power Loss'),
  '302': sysBattery('Low System Battery'),
  '303': sysTrouble('RAM Checksum Bad'),
  '304': sysTrouble('ROM Checksum Bad'),
  '305': def('System Reset', 'zone', 'status', { zoneKind: 'system' }),
  '306': def('Panel Programming Changed', 'zone', 'programming', { zoneKind: 'system' }),
  '307': sysTrouble('Self-Test Failure'),
  '308': sysTrouble('System Shutdown'),
  '309': sysBattery('Battery Test Failure'),
  '310': sysTrouble('Ground Fault'),
  '311': sysBattery('Battery Missing/Dead'),
  '312': sysTrouble('Power Supply Overcurrent'),
  '313': def('Engineer Reset', 'user', 'status'),
  '320': sysTrouble('Sounder/Relay Trouble'),
  '321': sysTrouble('Bell 1 Trouble'),
  '322': sysTrouble('Bell 2 Trouble'),
  '323': sysTrouble('Alarm Relay Trouble'),
  '324': sysTrouble('Trouble Relay Trouble'),
  '325': sysTrouble('Reversing Relay Trouble'),
  '330': sysTrouble('System Peripheral Trouble'),
  '331': sysTrouble('Polling Loop Open'),
  '332': sysTrouble('Polling Loop Short'),
  '333': sysTrouble('Expansion Module Failure'),
  '334': sysTrouble('Repeater Failure'),
  '337': sysTrouble('Expansion Module DC Loss'),
  '338': sysBattery('Expansion Module Low Battery'),
  '339': sysTrouble('Expansion Module Reset'),
  '341': sysTrouble('Expansion Module Tamper'),
  '342': sysTrouble('Expansion Module AC Loss'),
  '343': sysTrouble('Expansion Module Self-Test Failure'),
  '344': sysTrouble('RF Receiver Jam Detected'),
  '350': sysTrouble('Communication Trouble'),
  '351': sysTrouble('Telco 1 Fault'),
  '352': sysTrouble('Telco 2 Fault'),
  '353': sysTrouble('Long Range Radio Transmitter Fault'),
  '354': sysTrouble('Failure to Communicate Event'),
  '355': sysTrouble('Loss of Radio Supervision'),
  '356': sysTrouble('Loss of Central Polling'),

  // Protection loop / sensor troubles (370-399)
  '370': trouble('Protection Loop Trouble'),
  '371': trouble('Protection Loop Open'),
  '372': trouble('Protection Loop Short'),
  '373': trouble('Fire Trouble'),
  // DC-05 lists 374 among troubles, but it reports an exit error alarm.
  '374': alarm('Exit Error Alarm'),
  '375': trouble('Panic Zone Trouble'),
  '376': trouble('Hold-Up Zone Trouble'),
  '377': trouble('Swinger Trouble'),
  '378': trouble('Cross-Zone Trouble'),
  '380': trouble('Sensor Trouble'),
  '381': trouble('Loss of Supervision (RF)'),
  '382': trouble('Loss of Supervision (RPM)'),
  '383': trouble('Sensor Tamper'),
  '384': def('RF Sensor Low Battery', 'zone', 'battery'),
  '385': trouble('Smoke Detector High Sensitivity'),
  '386': trouble('Smoke Detector Low Sensitivity'),
  '389': trouble('Sensor Self-Test Failure'),

  // Open/close (400-469)
  '400': openClose('Open/Close', {
    armState: true,
    panelNotes: { dsc: 'DSC PowerSeries reports special closings (e.g., quick arm) as 400 with identifier 000.' }
  }),
  '401': openClose('Open/Close by User', {
    armState: true,
    armModes: { honeywell: 'Away' },
    panelNotes: { honeywell: 'VISTA reports AWAY and MAXIMUM arming as 401; they cannot be told apart.' }
  }),
  '402': openClose('Group Open/Close', { armState: true }),
  '403': openClose('Automatic Open/Close', {
    armState: true,
    armModes: { honeywell: 'Away' },
    panelNotes: { honeywell: 'VISTA reports scheduled AWAY arming/disarming as 403.' }
  }),
  // DC-05 recommends 453/454 instead of 404, and marks 405 obsolete.
  '404': openClose('Late to Open/Close'),
  '405': openClose('Deferred Open/Close'),
  '406': def('Cancel by User', 'user', 'arming'),
  '407': openClose('Remote Arm/Disarm', { armState: true }),
  '408': openClose('Quick Arm', {
    armState: true,
    armModes: { honeywell: 'Away' },
    panelNotes: { honeywell: 'VISTA reports Quick Arm AWAY as 408; quick STAY is reported as 441.' }
  }),
  '409': openClose('Keyswitch Open/Close', {
    armState: true,
    armModes: { honeywell: 'Away' },
    panelNotes: { honeywell: 'VISTA reports keyswitch AWAY as 409.' }
  }),
  '441': openClose('Armed Stay', {
    armState: true,
    armModes: { generic: 'Stay', honeywell: 'Stay', dsc: 'Stay' },
    observed: true,
    // NIGHT-STAY as 441 is empirically verified on a Safewatch Pro 3000 (VISTA-20P),
    // not documented as guaranteed on every panel.
    panelNotes: { honeywell: 'VISTA reports STAY, INSTANT and NIGHT-STAY as 441; they cannot be told apart.' }
  }),
  '442': openClose('Keyswitch Armed Stay', {
    armState: true,
    armModes: { generic: 'Stay', honeywell: 'Stay', dsc: 'Stay' }
  }),
  '450': openClose('Exception Open/Close'),
  '451': openClose('Early Open/Close'),
  '452': openClose('Late Open/Close'),
  '453': def('Failed to Open', 'user', 'arming'),
  '454': def('Failed to Close', 'user', 'arming'),
  '455': def('Auto-Arm Failed', 'user', 'arming'),
  '456': openClose('Partial Arm'),
  '457': def('Exit Error (User)', 'user', 'arming'),
  '458': def('User on Premises', 'user', 'arming'),
  '459': def('Recent Close', 'user', 'arming'),
  '461': def('Wrong Code Entry', 'zone', 'access', { zoneKind: 'system' }),
  '462': def('Legal Code Entry', 'user', 'access'),
  '463': def('Re-Arm After Alarm', 'user', 'arming'),
  '464': def('Auto-Arm Time Extended', 'user', 'arming'),
  '465': def('Panic Alarm Reset', 'zone', 'status'),

  // Bypasses (570-579)
  '570': def('Zone/Sensor Bypass', 'zone', 'bypass'),
  '571': def('Fire Bypass', 'zone', 'bypass'),
  '572': def('24-Hour Zone Bypass', 'zone', 'bypass'),
  '573': def('Burglary Bypass', 'zone', 'bypass'),
  '574': def('Group Bypass', 'user', 'bypass'),
  '575': def('Swinger Bypass', 'zone', 'bypass'),

  // Test / log / programming (600-699)
  '601': def('Manual Trigger Test Report', 'zone', 'test', { zoneKind: 'system' }),
  '602': def('Periodic Test Report', 'zone', 'test', { zoneKind: 'system' }),
  '603': def('Periodic RF Transmission', 'zone', 'test'),
  '604': def('Fire Test', 'user', 'test'),
  '605': def('Status Report to Follow', 'zone', 'status', { zoneKind: 'system' }),
  '606': def('Listen-In to Follow', 'zone', 'status', { zoneKind: 'system' }),
  '607': def('Walk Test Mode', 'user', 'test', {
    observed: true,
    qualifierEvents: { '1': 'Walk Test Started', '3': 'Walk Test Ended' }
  }),
  '608': def('Periodic Test - System Trouble Present', 'zone', 'test', { zoneKind: 'system' }),
  '609': def('Video Transmitter Active', 'zone', 'status', { zoneKind: 'system' }),
  '611': def('Point Tested OK', 'zone', 'test'),
  '612': def('Point Not Tested', 'zone', 'test'),
  '613': def('Intrusion Zone Walk Tested', 'zone', 'test'),
  '614': def('Fire Zone Walk Tested', 'zone', 'test'),
  '615': def('Panic Zone Walk Tested', 'zone', 'test'),
  '616': def('Service Request', 'zone', 'status', { zoneKind: 'system' }),
  '621': def('Event Log Reset', 'zone', 'log', { zoneKind: 'system' }),
  '622': def('Event Log 50% Full', 'zone', 'log', { zoneKind: 'system' }),
  '623': def('Event Log 90% Full', 'zone', 'log', { zoneKind: 'system' }),
  '624': def('Event Log Overflow', 'zone', 'log', { zoneKind: 'system' }),
  '625': def('Time/Date Reset', 'user', 'programming'),
  '626': def('Time/Date Inaccurate', 'zone', 'trouble', { zoneKind: 'system' }),
  '627': def('Program Mode Entry', 'zone', 'programming', { zoneKind: 'system' }),
  '628': def('Program Mode Exit', 'zone', 'programming', { zoneKind: 'system' })
};

const QUALIFIER_TYPES = { '1': 'new', '3': 'restore', '6': 'repeat' };

function getCidEventMeta(code) {
  return CID_EVENTS[String(code)] || null;
}

function getIdentifierType(code) {
  const meta = getCidEventMeta(code);
  return meta ? meta.identifier : 'unknown';
}

/**
 * 'sensor' or 'system' for zone identifiers, otherwise null.
 */
function getZoneKind(code) {
  const meta = getCidEventMeta(code);
  return meta && meta.zoneKind ? meta.zoneKind : null;
}

function getEventCategory(code) {
  const meta = getCidEventMeta(code);
  return meta ? meta.category : 'unknown';
}

function getQualifierType(qualifier) {
  return QUALIFIER_TYPES[String(qualifier)] || 'unknown';
}

/**
 * Normalizes a panel type setting. Unrecognized values fall back to 'generic'.
 */
function normalizePanelType(panelType) {
  const value = String(panelType || '').trim().toLowerCase();
  return PANEL_TYPES.includes(value) ? value : 'generic';
}

/**
 * Arm mode ('Away' or 'Stay') implied by an arming code on the given panel,
 * or null when the code does not reliably identify the mode.
 */
function getArmMode(code, panelType) {
  const meta = getCidEventMeta(code);
  if (!meta || !meta.armModes) return null;
  return meta.armModes[normalizePanelType(panelType)] || null;
}

// Backward-compatible code -> description map.
const CID_EVENT_CODES = Object.fromEntries(
  Object.entries(CID_EVENTS).map(([code, meta]) => [code, meta.description])
);

module.exports = {
  CID_EVENTS,
  CID_EVENT_CODES,
  PANEL_TYPES,
  getCidEventMeta,
  getIdentifierType,
  getZoneKind,
  getEventCategory,
  getQualifierType,
  getArmMode,
  normalizePanelType
};
