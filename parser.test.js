const { parseSyslogMessage, getZoneName, parseCID, CID_EVENT_CODES } = require('./parser');
const { getIdentifierType, getZoneKind, getEventCategory } = require('./cid-events');

// Sample zones config for testing
const testZones = {
  '1': 'Front Door',
  '2': 'Back Door',
  '3': 'Garage Door',
  '4': 'Living Room Motion',
  '9': 'Master Bedroom Window'
};

// ---- getZoneName ----

describe('getZoneName', () => {
  test('returns friendly name for a known zone', () => {
    expect(getZoneName(testZones, 1)).toBe('Front Door');
    expect(getZoneName(testZones, 3)).toBe('Garage Door');
  });

  test('returns friendly name when zone number is a string', () => {
    expect(getZoneName(testZones, '9')).toBe('Master Bedroom Window');
  });

  test('returns generic name for an unknown zone', () => {
    expect(getZoneName(testZones, 42)).toBe('Zone 42');
  });

  test('returns generic name when zones dictionary is empty', () => {
    expect(getZoneName({}, 1)).toBe('Zone 1');
  });
});

// ---- parseSyslogMessage: zone events ----

describe('parseSyslogMessage - zone events', () => {
  test('parses Zone Open with syslog header', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 003';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(3);
    expect(result.zoneName).toBe('Garage Door');
  });

  test('parses Zone Close with syslog header', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Close: 001';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Close');
    expect(result.zone).toBe(1);
    expect(result.zoneName).toBe('Front Door');
  });

  test('parses Zone Open without syslog header', () => {
    const raw = 'Zone Open: 002';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(2);
    expect(result.zoneName).toBe('Back Door');
  });

  test('parses Zone Closed (with trailing d) as Zone Close', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  Zone Closed: 9';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Close');
    expect(result.zone).toBe(9);
    expect(result.zoneName).toBe('Master Bedroom Window');
  });

  test('parses real EVL4 Zone Open message', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  Zone Open: 9';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(9);
    expect(result.zoneName).toBe('Master Bedroom Window');
  });

  test('parses zone with leading zeros', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 009';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.zone).toBe(9);
    expect(result.zoneName).toBe('Master Bedroom Window');
  });

  test('parses unknown zone number gracefully', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 042';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(42);
    expect(result.zoneName).toBe('Zone 42');
  });

  test('parses Zone Alarm', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Alarm: 001';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Alarm');
    expect(result.zone).toBe(1);
  });

  test('parses Zone Trouble', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Trouble: 004';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Trouble');
    expect(result.zone).toBe(4);
  });

  test('parses Zone Restore', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Restore: 002';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Restore');
    expect(result.zone).toBe(2);
  });
});

// ---- parseSyslogMessage: arm/disarm events ----

describe('parseSyslogMessage - arm/disarm events', () => {
  test('parses Armed Away', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Armed Away';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Armed Away');
    expect(result.zone).toBeNull();
  });

  test('parses Armed Stay', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Armed Stay';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Armed Stay');
  });

  test('parses Armed Night / Instant', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Armed Instant';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Armed Night');
  });

  test('parses Disarmed', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Disarmed';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Disarmed');
  });

  test('parses generic Armed', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Armed';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Armed');
  });
});

// ---- parseSyslogMessage: alarm events ----

describe('parseSyslogMessage - alarm events', () => {
  test('parses generic Alarm', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Alarm Activated';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Alarm');
  });
});

// ---- parseSyslogMessage: syslog header stripping ----

describe('parseSyslogMessage - header stripping', () => {
  test('strips syslog header with bracket format', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 001';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.message).toBe('Zone Open: 001');
  });

  test('strips ENVISALINK marker without brackets', () => {
    const raw = 'ENVISALINK: Zone Close: 002';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.message).toBe('Zone Close: 002');
    expect(result.event).toBe('Zone Close');
  });

  test('strips EVL4 marker', () => {
    const raw = 'EVL4: Zone Open: 003';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(3);
  });

  test('handles raw message with no recognizable header', () => {
    const raw = 'Zone Open: 001';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(1);
  });
});

// ---- parseSyslogMessage: edge cases ----

describe('parseSyslogMessage - edge cases', () => {
  test('handles empty string', () => {
    const result = parseSyslogMessage('', testZones);
    expect(result.event).toBe('Other');
    expect(result.zone).toBeNull();
  });

  test('handles unknown message content', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Something unexpected happened';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Other');
    expect(result.message).toBe('Something unexpected happened');
  });

  test('handles message with no zones config', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 001';
    const result = parseSyslogMessage(raw, {});
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(1);
    expect(result.zoneName).toBe('Zone 1');
  });

  test('handles message with null zones config', () => {
    const raw = 'Zone Open: 005';
    const result = parseSyslogMessage(raw, null);
    expect(result.event).toBe('Zone Open');
    expect(result.zone).toBe(5);
    expect(result.zoneName).toBe('Zone 5');
  });

  test('preserves raw message', () => {
    const raw = '<134>Jan  1 12:00:00 evl4 ENVISALINK[1234]: Zone Open: 001';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.raw).toBe(raw.trim());
  });

  test('includes a timestamp', () => {
    const before = new Date();
    const result = parseSyslogMessage('Zone Open: 001', testZones);
    const after = new Date();
    expect(result.timestamp.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(result.timestamp.getTime()).toBeLessThanOrEqual(after.getTime());
  });
});

// ---- parseCID ----

const HONEYWELL = { panelType: 'honeywell' };
const DSC = { panelType: 'dsc' };
const evl = (cid, zones, options) => parseSyslogMessage(`<166>ENVISALINK[001C2A02BB1F]:  CID Event: ${cid}`, zones || testZones, options);

describe('parseCID', () => {
  test('parses fields and classification metadata', () => {
    const cid = parseCID('3441010020');
    expect(cid).toMatchObject({
      qualifier: '3',
      qualifierType: 'restore',
      eventCode: '441',
      event: 'Armed Stay',
      category: 'arming',
      partition: 1,
      identifier: 2,
      identifierType: 'user',
      zoneOrUser: 2,
      isZone: false,
      armMode: 'Stay'
    });
  });

  test('parses fire alarm (code 110)', () => {
    const cid = parseCID('1110010050');
    expect(cid.event).toBe('Alarm');
    expect(cid.category).toBe('alarm');
    expect(cid.description).toBe('Fire Alarm');
  });

  test('parses AC power loss (code 301) as a system-kind zone trouble', () => {
    const cid = parseCID('1301010000');
    expect(cid.event).toBe('AC Power Loss');
    expect(cid.category).toBe('trouble');
    expect(cid.identifierType).toBe('zone');
    expect(cid.zoneKind).toBe('system');
  });

  test('returns null for short strings', () => {
    expect(parseCID('1234')).toBeNull();
    expect(parseCID('')).toBeNull();
    expect(parseCID(null)).toBeNull();
  });

  test('leaves unknown event codes unclassified', () => {
    const cid = parseCID('1999010010');
    expect(cid.event).toBe('CID 999');
    expect(cid.description).toBe('Unknown (999)');
    expect(cid.category).toBe('unknown');
    expect(cid.identifierType).toBe('unknown');
  });

  test('does not label undocumented code 443 as an arming mode', () => {
    const cid = parseCID('3443010010', HONEYWELL);
    expect(cid.event).toBe('CID 443');
    expect(cid.armMode).toBeNull();
  });
});

describe('cid-events metadata', () => {
  test('uses the SIA DC-05 identifier type per code', () => {
    const users = ['121', '313', '406', '574', '604', '607', '625'];
    const sensorZones = ['381', '384', '570', '603', '611'];
    const systemZones = ['301', '302', '333', '461', '601', '602', '608', '616', '627', '628'];
    users.forEach(code => {
      expect([code, getIdentifierType(code)]).toEqual([code, 'user']);
      expect(getZoneKind(code)).toBeNull();
    });
    sensorZones.forEach(code => expect([code, getIdentifierType(code), getZoneKind(code)]).toEqual([code, 'zone', 'sensor']));
    systemZones.forEach(code => expect([code, getIdentifierType(code), getZoneKind(code)]).toEqual([code, 'zone', 'system']));
    expect(getIdentifierType('999')).toBe('unknown');
    expect(getZoneKind('999')).toBeNull();
  });

  test('categorizes alarms, troubles and batteries', () => {
    expect(getEventCategory('374')).toBe('alarm');
    expect(getEventCategory('381')).toBe('trouble');
    expect(getEventCategory('384')).toBe('battery');
    expect(getEventCategory('302')).toBe('battery');
    expect(getEventCategory('200')).toBe('supervisory');
    expect(getEventCategory('999')).toBe('unknown');
  });

  test('keeps CID_EVENT_CODES as a derived description map', () => {
    expect(CID_EVENT_CODES['401']).toBe('Open/Close by User');
    expect(CID_EVENT_CODES['442']).toBe('Keyswitch Armed Stay');
    expect(CID_EVENT_CODES['443']).toBeUndefined();
  });
});

// ---- parseSyslogMessage: CID events ----

describe('parseSyslogMessage - actual VISTA-20P captures', () => {
  test('3401010040: armed by User 4 is Away only on Honeywell', () => {
    const honeywell = evl('3401010040', null, HONEYWELL);
    expect(honeywell.event).toBe('Armed Away');
    expect(honeywell.armMode).toBe('Away');
    expect(honeywell.user).toBe(4);
    expect(honeywell.message).toBe('CID Event: 3401010040 (Armed Away, partition 1, user 4)');

    const generic = evl('3401010040');
    expect(generic.event).toBe('Armed');
    expect(generic.armMode).toBeUndefined();
    expect(generic.message).toBe('CID Event: 3401010040 (Armed, partition 1, user 4)');
  });

  test('3441010040: STAY-family arming (captured as NIGHT-STAY) by User 4', () => {
    const result = evl('3441010040', null, HONEYWELL);
    expect(result.event).toBe('Armed Stay');
    expect(result.user).toBe(4);
    expect(result.message).toBe('CID Event: 3441010040 (Armed Stay, partition 1, user 4)');
  });

  test('1441010020 and 1401010020: disarmed by User 2', () => {
    const stay = evl('1441010020', null, HONEYWELL);
    expect(stay.event).toBe('Disarmed');
    expect(stay.qualifierType).toBe('new');
    expect(stay.user).toBe(2);
    expect(stay.message).toBe('CID Event: 1441010020 (Disarmed from Stay, partition 1, user 2)');

    expect(evl('1401010020', null, HONEYWELL).message)
      .toBe('CID Event: 1401010020 (Disarmed from Away, partition 1, user 2)');
    const generic = evl('1401010020');
    expect(generic.event).toBe('Disarmed');
    expect(generic.message).toBe('CID Event: 1401010020 (Disarmed, partition 1, user 2)');
  });

  test('1607010010 and 3607010020: walk test started by User 1, ended by User 2', () => {
    const started = evl('1607010010');
    expect(started.event).toBe('Walk Test Started');
    expect(started.category).toBe('test');
    expect(started.user).toBe(1);
    expect(started.message).toBe('CID Event: 1607010010 (Walk Test Started, partition 1, user 1)');

    const ended = evl('3607010020');
    expect(ended.event).toBe('Walk Test Ended');
    expect(ended.user).toBe(2);
    expect(ended.message).toBe('CID Event: 3607010020 (Walk Test Ended, partition 1, user 2)');
  });

  test.each([
    ['3401010040', 'Armed Away', 'Armed Away', 4, 'HomeKit'],
    ['3441010040', 'Armed Stay', 'Armed Stay', 4, 'HomeKit'],
    ['1401010040', 'Disarmed', 'Disarmed from Away', 4, 'HomeKit'],
    ['1441010040', 'Disarmed', 'Disarmed from Stay', 4, 'HomeKit'],
    ['1441010020', 'Disarmed', 'Disarmed from Stay', 2, 'Master'],
    ['1401010020', 'Disarmed', 'Disarmed from Away', 2, 'Master'],
    ['1607010010', 'Walk Test Started', 'Walk Test Started', 1, 'Installer'],
    ['3607010020', 'Walk Test Ended', 'Walk Test Ended', 2, 'Master']
  ])('maps user on supplied Safewatch Pro 3000/VISTA-20P capture %s', (cid, event, description, user, name) => {
    const raw = `CID Event: ${cid}`;
    const result = parseSyslogMessage(raw, testZones, {
      panelType: 'honeywell',
      users: { '1': 'Installer', '2': 'Master', '4': 'HomeKit' }
    });
    expect(result).toMatchObject({ raw, event, partition: 1, identifierType: 'user', user, userName: name });
    expect(result.message).toBe(`${raw} (${description}, partition 1, user ${user} (${name}))`);
  });
});

describe('parseSyslogMessage - synthetic CID protocol cases', () => {
  test('3401010400: generic user arming leaves the mode unspecified', () => {
    const result = evl('3401010400', null, DSC);
    expect(result.event).toBe('Armed');
    expect(result.user).toBe(40);
    expect(result.armMode).toBeUndefined();
  });

  test('3400010000: special closing with no specific user', () => {
    const result = evl('3400010000', null, DSC);
    expect(result.event).toBe('Armed');
    expect(result.user).toBe(0);
    expect(result.zone).toBeNull();
    expect(result.message).toBe('CID Event: 3400010000 (Armed - Open/Close, partition 1)');
  });

  test('3442010000: keyswitch STAY', () => {
    const result = evl('3442010000', null, HONEYWELL);
    expect(result.event).toBe('Armed Stay');
    expect(result.message).toBe('CID Event: 3442010000 (Armed Stay - Keyswitch Armed Stay, partition 1)');
  });

  test('1381010110 and 3381010110: RF supervision trouble and restore on zone 11', () => {
    const lost = evl('1381010110', { 11: 'Garage Motion' });
    expect(lost.event).toBe('Loss of Supervision (RF)');
    expect(lost.category).toBe('trouble');
    expect(lost.qualifierType).toBe('new');
    expect(lost.zone).toBe(11);
    expect(lost.zoneName).toBe('Garage Motion');
    expect(lost.user).toBeUndefined();
    expect(lost.message).toBe('CID Event: 1381010110 (Loss of Supervision (RF), partition 1, zone 11)');

    const restored = evl('3381010110', { 11: 'Garage Motion' });
    expect(restored.event).toBe('Loss of Supervision (RF) Restored');
    expect(restored.qualifierType).toBe('restore');
  });

  test('1384010110: RF sensor low battery on zone 11', () => {
    const result = evl('1384010110', { 11: 'Garage Motion' });
    expect(result.event).toBe('RF Sensor Low Battery');
    expect(result.category).toBe('battery');
    expect(result.zoneName).toBe('Garage Motion');
  });

  test('1302000000: system battery trouble never resolves to a zone', () => {
    const result = evl('1302000000', { 0: 'Should Not Be Used' });
    expect(result.event).toBe('Low System Battery');
    expect(result.category).toBe('battery');
    expect(result.identifierType).toBe('zone');
    expect(result.zoneKind).toBe('system');
    expect(result.zone).toBeNull();
    expect(result.zoneName).toBeNull();
    expect(result.message).toBe('CID Event: 1302000000 (Low System Battery)');
  });

  test('system-kind zone identifiers are never resolved to a sensor name', () => {
    const module = evl('1333010030');
    expect(module.zone).toBeNull();
    expect(module.zoneName).toBeNull();
    expect(module.message).toBe('CID Event: 1333010030 (Expansion Module Failure, partition 1, system zone 3)');

    const acLoss = evl('1301010030');
    expect(acLoss.identifierType).toBe('zone');
    expect(acLoss.zoneName).toBeNull();
    expect(acLoss.message).toBe('CID Event: 1301010030 (AC Power Loss, partition 1, system zone 3)');
  });

  test('1130010110, 3130010110 and 6130010110: burglary alarm, restore and still present', () => {
    const alarm = evl('1130010110');
    expect(alarm.event).toBe('Alarm');
    expect(alarm.zone).toBe(11);
    expect(alarm.message).toBe('CID Event: 1130010110 (Burglary Alarm, partition 1, zone 11)');

    const restored = evl('3130010110');
    expect(restored.event).toBe('Alarm Restore');
    expect(restored.message).toBe('CID Event: 3130010110 (Burglary Alarm Restored, partition 1, zone 11)');

    const stillPresent = evl('6130010110');
    expect(stillPresent.event).toBe('Alarm (Still Present)');
    expect(stillPresent.qualifierType).toBe('repeat');
    expect(stillPresent.message).toBe('CID Event: 6130010110 (Burglary Alarm (Still Present), partition 1, zone 11)');
  });

  test('CID 374 restore is an alarm restore, not a trouble restore', () => {
    expect(evl('1374010030').event).toBe('Alarm');
    const restored = evl('3374010030');
    expect(restored.event).toBe('Alarm Restore');
    expect(restored.message).toBe('CID Event: 3374010030 (Exit Error Alarm Restored, partition 1, zone 3)');
  });

  test('supervisory restores keep their own label', () => {
    expect(evl('3200010030').event).toBe('Fire Supervisory Restored');
  });

  test('late open/close is not reported as an arm or disarm', () => {
    expect(evl('3404010020', null, HONEYWELL).event).toBe('Late to Open/Close (Closing)');
  });

  test('121 duress and 406 cancel report users; 603 reports a zone', () => {
    const duress = evl('1121010030');
    expect(duress.zone).toBeNull();
    expect(duress.user).toBe(3);
    expect(duress.message).toBe('CID Event: 1121010030 (Duress Alarm, partition 1, user 3)');

    expect(evl('1406010020').user).toBe(2);

    const rf = evl('1603010030');
    expect(rf.zone).toBe(3);
    expect(rf.user).toBeUndefined();
  });

  test('keeps unknown identifiers raw without labeling them as a user or zone', () => {
    const result = evl('1999010010');
    expect(result.event).toBe('CID 999');
    expect(result.zone).toBeNull();
    expect(result.user).toBeUndefined();
    expect(result.identifier).toBe(1);
    expect(result.message).toBe('CID Event: 1999010010 (Unknown (999), partition 1, identifier 1)');
  });

  test('treats unrecognized panel types as generic', () => {
    expect(evl('3401010040', null, { panelType: 'bogus' }).event).toBe('Armed');
  });

  test('adds mapped user name to arm/disarm events', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  CID Event: 1441010020';
    const result = parseSyslogMessage(raw, testZones, { '2': 'Josh' });
    expect(result.user).toBe(2);
    expect(result.userName).toBe('Josh');
    expect(result.message).toBe('CID Event: 1441010020 (Disarmed from Stay, partition 1, user 2 (Josh))');
  });

  test('supports an explicit zero label on a synthetic CID 401 event, without inferring quick arm', () => {
    const result = parseSyslogMessage('CID Event: 3401010000', testZones, { '0': 'Unspecified user' });
    expect(result.userName).toBe('Unspecified user');
    expect(result.message).toContain('user 0 (Unspecified user)');
    expect(result.message).not.toContain('Quick');
  });

  test('does not infer an identity for an unmapped zero identifier (synthetic CID 401)', () => {
    const result = parseSyslogMessage('CID Event: 3401010000', testZones, { '2': 'Master' });
    expect(result.userName).toBeUndefined();
    expect(result.message).not.toContain('user 0');
    expect(result.message).not.toContain('Master');
  });

  test('leaves unmapped users as numbers', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  CID Event: 3442010030';
    const result = parseSyslogMessage(raw, testZones, { '2': 'Josh' });
    expect(result.userName).toBeUndefined();
    expect(result.message).toContain('user 3)');
  });

  test.each([
    ['1121010030', 'Duress Alarm', 3, 'Partition Master'],
    ['1406010020', 'Cancel by User', 2, 'Master']
  ])('maps the user for synthetic CID event %s', (cid, description, user, name) => {
    const result = evl(cid, testZones, {
      users: { '2': 'Master', '3': 'Partition Master' }
    });
    expect(result).toMatchObject({ identifierType: 'user', user, userName: name });
    expect(result.zone).toBeNull();
    expect(result.message).toBe(`CID Event: ${cid} (${description}, partition 1, user ${user} (${name}))`);
  });

  test.each([
    ['1130010020', 'zone', 'zone 2'],
    ['1301010020', 'zone', 'system zone 2'],
    ['1999010020', 'unknown', 'identifier 2']
  ])('does not map user names for synthetic CID event %s', (cid, identifierType, subject) => {
    const result = evl(cid, testZones, { users: { '2': 'Josh' } });
    expect(result.identifierType).toBe(identifierType);
    expect(result.user).toBeUndefined();
    expect(result.userName).toBeUndefined();
    expect(result.message).not.toContain('Josh');
    expect(result.message).toContain(subject);
  });
});

// ---- parseCID: alarm restore ----

describe('parseCID - alarm restore', () => {
  test('qualifier 3 with alarm code returns Alarm Restore', () => {
    const cid = parseCID('3130010030');
    expect(cid.event).toBe('Alarm Restore');
    expect(cid.description).toBe('Burglary Alarm Restored');
  });

  test('qualifier 1 with alarm code returns Alarm', () => {
    const cid = parseCID('1130010030');
    expect(cid.event).toBe('Alarm');
  });

  test('qualifier 3 audible panic restore returns Alarm Restore', () => {
    const cid = parseCID('3123010990');
    expect(cid.event).toBe('Alarm Restore');
    expect(cid.description).toBe('Audible Panic Restored');
    expect(cid.zoneOrUser).toBe(99);
  });

  test('qualifier 3 fire alarm restore returns Alarm Restore', () => {
    const cid = parseCID('3110010000');
    expect(cid.event).toBe('Alarm Restore');
    expect(cid.description).toBe('Fire Alarm Restored');
  });
});

// ---- parseCID: panic codes ----

describe('parseCID - panic codes', () => {
  test('parses audible panic (code 123)', () => {
    const cid = parseCID('1123010990');
    expect(cid.event).toBe('Alarm');
    expect(cid.description).toBe('Audible Panic');
    expect(cid.zoneOrUser).toBe(99);
  });

  test('parses silent panic (code 122)', () => {
    const cid = parseCID('1122010990');
    expect(cid.event).toBe('Alarm');
    expect(cid.description).toBe('Silent Panic');
  });

  test('parses panic alarm (code 120)', () => {
    const cid = parseCID('1120010990');
    expect(cid.event).toBe('Alarm');
    expect(cid.description).toBe('Panic Alarm');
  });
});

// ---- parseSyslogMessage: CID alarm restore ----

describe('parseSyslogMessage - CID alarm restore', () => {
  test('CID alarm restore is not classified as Alarm', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  CID Event: 3123010990';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Alarm Restore');
    expect(result.message).toContain('Audible Panic');
  });

  test('CID new alarm is still classified as Alarm', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  CID Event: 1123010990';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Alarm');
    expect(result.message).toContain('Audible Panic');
  });
});

// ---- parseSyslogMessage: zone 99 keypad panic ----

describe('parseSyslogMessage - keypad panic zone 99', () => {
  test('Alarm Zone 099 is parsed as alarm event with zone', () => {
    const raw = '<166>ENVISALINK[001C2A02BB1F]:  Alarm Zone: 099';
    const result = parseSyslogMessage(raw, testZones);
    expect(result.event).toBe('Alarm');
    expect(result.zone).toBe(99);
  });
});

// ---- getZoneName: arbitrary unknown zone ----

describe('getZoneName - arbitrary zones', () => {
  test('returns generic name for zone 200 (completely arbitrary)', () => {
    expect(getZoneName(testZones, 200)).toBe('Zone 200');
  });

  test('returns generic name for zone 999', () => {
    expect(getZoneName(testZones, 999)).toBe('Zone 999');
  });
});
