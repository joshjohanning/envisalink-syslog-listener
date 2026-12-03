const { spawn, spawnSync } = require('child_process');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { CID_EVENTS } = require('./cid-events');

const mockHttps = `
  const https = require('https');
  const fs = require('fs');
  const { EventEmitter } = require('events');
  https.request = (options, callback) => {
    const request = new EventEmitter();
    let payload = '';
    request.write = chunk => { payload += chunk; };
    request.end = chunk => {
      if (chunk) payload += chunk;
      fs.appendFileSync(process.env.TEST_REQUEST_LOG, JSON.stringify({
        hostname: options.hostname, title: options.headers.Title, priority: options.headers.Priority, payload
      }) + '\\n');
      const response = new EventEmitter();
      response.statusCode = Number(process.env.TEST_RESPONSE_STATUS || 200);
      response.headers = {};
      response.resume = () => response.emit('end');
      setTimeout(() => callback(response),
        Number(process.env.TEST_RESPONSE_DELAY || 0));
    };
    return request;
  };
  require(process.argv[1]);
`;

test('reloads zone and user names, retaining valid mappings and alert/bypass state', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'listener-reload-'));
  const zonesPath = path.join(directory, 'zones.json');
  const logPath = path.join(directory, 'listener.log');
  const requestsPath = path.join(directory, 'requests.jsonl');
  const rulesPath = path.join(directory, 'rules.json');
  const usersPath = path.join(directory, 'users.json');
  let listener;
  let output = '';

  const writeZones = (zones) => {
    const temporaryPath = path.join(directory, 'zones.tmp');
    fs.writeFileSync(temporaryPath, JSON.stringify(zones));
    fs.renameSync(temporaryPath, zonesPath);
  };
  const writeUsers = value => {
    const temporaryPath = path.join(directory, 'users.tmp');
    fs.writeFileSync(temporaryPath, typeof value === 'string' ? value : JSON.stringify(value));
    fs.renameSync(temporaryPath, usersPath);
  };
  const log = () => fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const requests = () => fs.existsSync(requestsPath)
    ? fs.readFileSync(requestsPath, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
  const sheetsEvent = (event, name) => requests().some(request => {
    if (request.hostname !== 'sheets.test') return false;
    const payload = JSON.parse(request.payload);
    return payload.event === event && payload.zoneName === name;
  });
  const ntfyRequest = (title) => requests().find(request =>
    request.hostname === 'ntfy.sh' && decodeTitle(request.title).includes(title)
  );
  const waitFor = async (condition, description) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (listener && listener.exitCode !== null) throw new Error(`Listener exited early: ${output}`);
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${description}: ${output}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };

  try {
    writeZones({ '2': 'Back Door', '3': 'Garage Door' });
    writeUsers({ '04': 'HomeKit' });
    fs.writeFileSync(rulesPath, JSON.stringify([{
      zone: '2', condition: 'open_duration', minutes: 0.05,
      action: 'ntfy', repeatInterval: 0.04, maxRepeats: 1
    }]));
    const apiPort = await freePort();
    listener = spawn(process.execPath, [
      '-e', mockHttps, path.join(__dirname, 'envisalink-syslog-listener.js'),
      '--port=0', `--apiPort=${apiPort}`, `--zonesPath=${zonesPath}`,
      `--rulesPath=${rulesPath}`, `--usersPath=${usersPath}`, `--logPath=${logPath}`,
      `--bypassPath=${path.join(directory, 'bypasses.json')}`, '--panelType=honeywell', '--debug'
    ], {
      env: {
        ...process.env,
        MAILGUN_API_KEY: '', MAILGUN_DOMAIN: '', EMAIL_FROM: '', EMAIL_TO: '',
        NTFY_TOPIC: 'zone-reload-test', NTFY_ON_ALARM: 'true',
        NTFY_ON_TROUBLE: 'true', NTFY_ON_LOW_BATTERY: 'true', HEARTBEAT_MINUTES: '0',
        GOOGLE_SHEETS_WEBHOOK: 'https://sheets.test/events', TEST_REQUEST_LOG: requestsPath
      }
    });
    listener.stdout.on('data', chunk => { output += chunk; });
    listener.stderr.on('data', chunk => { output += chunk; });

    await waitFor(() => /listener started on UDP port \d+/.test(output)
      && output.includes('Bypass API server listening'), 'listener startup');
    const udpPort = Number(output.match(/listener started on UDP port (\d+)/)[1]);
    const bypass = await request(apiPort, 'POST', '/bypass/3');

    const assertUser = async (cid, event, user, name) => {
      const requestOffset = requests().length;
      const logOffset = log().length;
      await sendMessage(udpPort, `CID Event: ${cid}`);
      await waitFor(() => requests().slice(requestOffset).some(entry => {
        if (entry.hostname !== 'sheets.test') return false;
        const payload = JSON.parse(entry.payload);
        return payload.raw.includes(cid) && payload.event === event
          && payload.message.includes(`user ${user} (${name})`);
      }) && log().slice(logOffset).includes(`user ${user} (${name})`), `user mapping ${name}`);
    };
    // User-supplied VISTA capture: Away armed by HomeKit (user 4).
    const assertArm = name => assertUser('3401010040', 'Armed Away', 4, name);
    await assertArm('HomeKit');
    writeUsers({ '4': 'Automation' });
    await waitFor(() => log().includes('Reloaded 1 user(s)'), 'user reload');
    await assertArm('Automation');
    for (const invalid of ['{', '{"4":null}', '{"04":"First","4":"Second"}']) {
      const before = (log().match(/Retaining the last valid user mapping/g) || []).length;
      writeUsers(invalid);
      await waitFor(() => (log().match(/Retaining the last valid user mapping/g) || []).length > before,
        'invalid user mapping warning');
      await assertArm('Automation');
    }
    fs.unlinkSync(usersPath);
    await waitFor(() => log().includes('ENOENT'), 'missing user mapping warning');
    await assertArm('Automation');
    writeUsers({ '4': 'HomeKit Restored' });
    await waitFor(() => (log().match(/Reloaded 1 user\(s\)/g) || []).length === 2, 'user reload recovery');
    await assertArm('HomeKit Restored');

    writeUsers({ '1': 'Installer', '2': 'Master', '4': 'HomeKit Restored' });
    await waitFor(() => log().includes('Reloaded 3 user(s)'), 'walk-test user reload');
    // User-supplied VISTA captures: walk test started by user 1, ended by user 2.
    await assertUser('1607010010', 'Walk Test Started', 1, 'Installer');
    await assertUser('3607010020', 'Walk Test Ended', 2, 'Master');

    await sendMessage(udpPort, 'Zone Open: 2');
    await waitFor(() => log().includes('Timer set: Back Door') && sheetsEvent('Zone Open', 'Back Door'), 'initial open');

    writeZones({ '2': 'Kitchen Back Door', '3': 'New Garage Door' });
    await waitFor(() => log().includes('Reloaded 2 zone(s)'), 'first reload');
    const active = await request(apiPort, 'GET', '/bypasses');
    expect(active['3']).toMatchObject({
      zoneName: 'New Garage Door', activatedAt: bypass.activatedAt, expiresAt: bypass.expiresAt
    });
    expect(await request(apiPort, 'GET', '/bypass/3/status')).toMatchObject({
      bypassed: true, zoneName: 'New Garage Door'
    });

    await sendMessage(udpPort, 'Alarm Zone: 2');
    await waitFor(() => sheetsEvent('Alarm', 'Kitchen Back Door')
      && ntfyRequest('Alarm: Kitchen Back Door'), 'updated alarm');
    await sendMessage(udpPort, 'CID Event: 1381010020');
    await sendMessage(udpPort, 'CID Event: 1384010030');
    await sendMessage(udpPort, 'CID Event: 1302010000');
    await waitFor(() => ntfyRequest('Trouble: Kitchen Back Door')
      && ntfyRequest('Low Battery: System')
      && ntfyRequest('Low Battery: New Garage Door'),
    'trouble and low battery notifications');
    expect(ntfyRequest('Low Battery: New Garage Door').priority).toBe('default');

    await sendMessage(udpPort, 'Alarm Zone: 3');
    await waitFor(() => ntfyRequest('Alarm: New Garage Door'), 'plain alarm on bypassed zone still alerts');

    await sendMessage(udpPort, 'CID Event: 1130010030');
    await waitFor(() => requests().some(request => request.hostname === 'ntfy.sh'
      && decodeTitle(request.title).includes('Alarm: New Garage Door')
      && JSON.stringify(request).includes('1130010030')), 'CID alarm on bypassed zone still alerts');
    await waitFor(() => log().includes('Alert rule triggered: Kitchen Back Door has been open')
      && ntfyRequest('Kitchen Back Door open'), 'duration alert');

    writeZones({ '2': 'Garden Back Door', '3': 'New Garage Door' });
    await waitFor(() => (log().match(/Reloaded 2 zone\(s\)/g) || []).length === 2, 'second reload');
    await waitFor(() => /Alert rule triggered: Garden Back Door still open.*\(repeat 1\)/.test(log())
      && ntfyRequest('Garden Back Door still open'), 'repeat alert');

    await sendMessage(udpPort, 'Zone Close: 2');
    await waitFor(() => sheetsEvent('Zone Close', 'Garden Back Door')
      && ntfyRequest('Garden Back Door now closed'), 'close notification');
    expect(ntfyRequest('Garden Back Door now closed').payload).toContain('was open since');
    expect(log()).toContain('Zone Open: Back Door');
    expect(sheetsEvent('Zone Open', 'Back Door')).toBe(true);
    expect((await request(apiPort, 'GET', '/bypass/3/status')).bypassed).toBe(true);
  } finally {
    if (listener && listener.exitCode === null && listener.signalCode === null) {
      await new Promise(resolve => {
        listener.once('exit', resolve);
        listener.kill();
      });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

function decodeTitle(title) {
  const encoded = /^=\?UTF-8\?B\?(.+)\?=$/.exec(title);
  return encoded ? Buffer.from(encoded[1], 'base64').toString('utf8') : title;
}

const durationRule = (zone, settings = {}) => ({
  zone: String(zone), condition: 'open_duration', minutes: 0.002, action: 'ntfy', ...settings
});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function withRulesListener(initialRules, run, {
  dryRun = false, responseDelay = 0, responseStatus = 200, env = {}, args = [], users
} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-reload-'));
  const zonesPath = path.join(directory, 'zones.json');
  const usersPath = path.join(directory, 'users.json');
  const rulesPath = path.join(directory, 'rules.json');
  const logPath = path.join(directory, 'listener.log');
  const requestsPath = path.join(directory, 'requests.jsonl');
  let listener;
  let output = '';
  const log = () => fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const waitFor = async (condition, description) => {
    const deadline = Date.now() + 10000;
    while (!condition()) {
      if (listener.exitCode !== null || Date.now() > deadline) {
        throw new Error(`Failed waiting for ${description}: ${output}`);
      }
      await pause(20);
    }
  };
  const write = value => {
    const temporaryPath = path.join(directory, 'rules.tmp');
    fs.writeFileSync(temporaryPath, typeof value === 'string' ? value : JSON.stringify(value));
    fs.renameSync(temporaryPath, rulesPath);
  };
  try {
    fs.writeFileSync(zonesPath, JSON.stringify({ 2: 'Back Door', 3: 'Front Door', 4: 'Garage Door' }));
    if (users !== undefined) fs.writeFileSync(usersPath, JSON.stringify(users));
    if (initialRules !== undefined) write(initialRules);
    const apiPort = await freePort();
    listener = spawn(process.execPath, [
      '-e', mockHttps, path.join(__dirname, 'envisalink-syslog-listener.js'),
      '--port=0', `--apiPort=${apiPort}`, `--zonesPath=${zonesPath}`,
      `--usersPath=${usersPath}`, `--rulesPath=${rulesPath}`, `--logPath=${logPath}`,
      `--bypassPath=${path.join(directory, 'bypasses.json')}`, '--debug', `--dryRun=${dryRun}`,
      ...args
    ], {
      env: {
        ...process.env, MAILGUN_API_KEY: '', MAILGUN_DOMAIN: '', EMAIL_FROM: '', EMAIL_TO: '',
        NTFY_TOPIC: 'rules-reload-test', HEARTBEAT_MINUTES: '0', GOOGLE_SHEETS_WEBHOOK: '',
        NTFY_ON_ALARM: 'true', NTFY_ON_TROUBLE: 'true', NTFY_ON_LOW_BATTERY: 'true',
        TEST_REQUEST_LOG: requestsPath, TEST_RESPONSE_DELAY: String(responseDelay),
        TEST_RESPONSE_STATUS: String(responseStatus), ...env
      }
    });
    listener.stdout.on('data', chunk => { output += chunk; });
    listener.stderr.on('data', chunk => { output += chunk; });
    await waitFor(() => /listener started on UDP port \d+/.test(output)
      && output.includes('Bypass API server listening'), 'startup');
    const udpPort = Number(output.match(/listener started on UDP port (\d+)/)[1]);
    await run({
      log, waitFor, write, rulesPath,
      requests: () => (fs.existsSync(requestsPath) ? fs.readFileSync(requestsPath, 'utf8') : '')
        .trim().split('\n').filter(Boolean).map(JSON.parse),
      send: message => sendMessage(udpPort, message),
      api: (method, route) => request(apiPort, method, route),
      reload: async value => {
        const before = (log().match(/Reloaded .* alert rule/g) || []).length;
        write(value);
        await waitFor(() => (log().match(/Reloaded .* alert rule/g) || []).length > before, 'rules reload');
      }
    });
  } finally {
    if (listener && listener.exitCode === null && listener.signalCode === null) {
      await new Promise(resolve => {
        listener.once('exit', resolve);
        listener.kill();
      });
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test('notification bypass suppresses routine alerts but never alarms or health alerts', async () => {
  await withRulesListener([durationRule(2), durationRule(3)], async ({ send, log, waitFor, api, requests }) => {
    await api('POST', '/bypass/2');
    await send('Zone Open: 2');
    await send('Zone Trouble: 2');
    await send('Zone Tamper: 2');
    await send('CID Event: 1381010020');
    await send('CID Event: 1384010020');
    await send('CID Event: 1302010000');
    await send('Alarm Zone: 2');
    await send('Zone Alarm: 2');
    await send('Zone Open: 3');
    await waitFor(() => log().includes('Alert rule triggered: Front Door'), 'unbypassed duration alert');
    await waitFor(() => requests().filter(item => item.priority === 'high'
      && decodeTitle(item.title).includes('Trouble:')).length === 3
      && requests().filter(item => item.priority === 'max').length === 2
      && requests().filter(item => item.priority === 'default').length === 2, 'critical alerts');
    const titles = requests().map(item => decodeTitle(item.title));
    expect(titles.filter(title => title.includes('Trouble: Back Door'))).toHaveLength(3);
    for (const message of ['Zone Trouble: 2', 'Zone Tamper: 2', 'CID Event: 1381010020']) {
      expect(requests().some(item => item.priority === 'high' && item.payload.includes(message))).toBe(true);
    }
    expect(titles.some(title => title.includes('Low Battery: Back Door'))).toBe(true);
    expect(titles.some(title => title.includes('Low Battery: System'))).toBe(true);
    expect(titles.filter(title => title.includes('Alarm: Back Door'))).toHaveLength(2);
    expect(titles.some(title => title.includes('Back Door open'))).toBe(false);
    expect(log()).toContain('Alert suppressed (bypass active): Back Door rule');
    expect(log()).toContain('Alert suppressed (bypass active): Zone Open for Back Door');
    expect(log()).not.toContain('skipping email: 🚪 Zone Opened: Back Door');
    expect(log()).toContain('skipping email: 🚪 Zone Opened: Front Door');
  }, { args: ['--emailOnOpen=true'] });
});

  test('routes every shared CID trouble, supervisory and battery category', async () => {
    const cases = Object.entries(CID_EVENTS).filter(([, meta]) =>
      ['trouble', 'supervisory', 'battery'].includes(meta.category));

    await withRulesListener([], async ({ send, requests, waitFor }) => {
      for (const [code, meta] of cases) {
        const cid = `1${code}010020`;
        await send(`CID Event: ${cid}`);
        await waitFor(() => requests().some(item => item.payload.includes(cid)), `CID ${code} notification`);
        const notification = requests().find(item => item.payload.includes(cid));
        const battery = meta.category === 'battery';
        const subject = meta.zoneKind === 'system'
          ? (battery ? 'System' : meta.description)
          : 'Back Door';
        expect(notification.priority).toBe(battery ? 'default' : 'high');
        expect(decodeTitle(notification.title)).toContain(`${battery ? 'Low Battery' : 'Trouble'}: ${subject}`);
        expect(notification.payload).toContain(meta.description);
        if (meta.zoneKind === 'system') {
          expect(notification.payload).toContain('system zone 2');
          expect(notification.payload).not.toContain('Back Door');
        } else {
          expect(notification.payload).toContain('zone 2');
        }
      }
      expect(requests()).toHaveLength(cases.length);

      await send('CID Event: 1384010000');
      await waitFor(() => requests().some(item => item.payload.includes('1384010000')), 'unidentified sensor battery');
      const unknownSensor = requests().find(item => item.payload.includes('1384010000'));
      expect(decodeTitle(unknownSensor.title)).toContain('Low Battery: RF Sensor Low Battery');
      expect(unknownSensor.payload).toContain('Zone: N/A');

      await send('CID Event: 1121010020');
      await waitFor(() => requests().some(item => item.payload.includes('1121010020')), 'mapped duress alarm');
      const duress = requests().find(item => item.payload.includes('1121010020'));
      expect(duress.priority).toBe('max');
      expect(duress.payload).toContain('user 2 (Master)');
      expect(duress.payload).not.toContain('Back Door');
    }, { users: { 2: 'Master' } });
  }, 20000);

  test('logs CID restores and still-present reports without notifying, then alerts on new faults', async () => {
    const messages = [
      '1130010020', '3130010020', '6130010020', '2130010020', '1130010020',
      '1110010020', '1120010020', '1374010020', '1143010020',
      '1381010020', '3381010020', '6381010020', '2381010020', '1381010020',
      '1384010020', '3384010020', '6384010020', '2384010020', '1384010020',
      '3200010020', '6200010020', '1607010020', '3607010020'
    ];
    const expected = {
      '1130010020': 2, '1110010020': 1, '1120010020': 1, '1374010020': 1,
      '1143010020': 1, '1381010020': 2, '1384010020': 2
    };

    await withRulesListener([], async ({ send, log, requests, waitFor }) => {
      for (const cid of messages) await send(`CID Event: ${cid}`);
      await waitFor(() => log().includes('Walk Test Ended: CID Event: 3607010020')
        && requests().length >= 10, 'CID event history and notifications');
      await pause(100);

      expect(requests()).toHaveLength(10);
      for (const [cid, count] of Object.entries(expected)) {
        expect(requests().filter(item => item.payload.includes(cid))).toHaveLength(count);
      }
      for (const cid of messages.filter(value => !Object.hasOwn(expected, value))) {
        expect(requests().some(item => item.payload.includes(cid))).toBe(false);
      }
      expect(requests().filter(item => item.priority === 'max')).toHaveLength(6);
      expect(requests().filter(item => item.priority === 'high')).toHaveLength(2);
      expect(requests().filter(item => item.priority === 'default')).toHaveLength(2);
      const moduleAlarm = requests().find(item => item.payload.includes('1143010020'));
      expect(decodeTitle(moduleAlarm.title)).toContain('Alarm: System');
      expect(moduleAlarm.payload).toContain('system zone 2');
      expect(moduleAlarm.payload).not.toContain('Back Door');
      expect(log()).toContain('Alarm Restore: Back Door -- CID Event: 3130010020');
      expect(log()).toContain('Alarm (Still Present): Back Door -- CID Event: 6130010020');
      expect(log()).toContain('Loss of Supervision (RF) Restored: Back Door -- CID Event: 3381010020');
      expect(log()).toContain('Loss of Supervision (RF) (Still Present): Back Door -- CID Event: 6381010020');
      expect(log()).toContain('RF Sensor Low Battery Restored: Back Door -- CID Event: 3384010020');
      expect(log()).toContain('RF Sensor Low Battery (Still Present): Back Door -- CID Event: 6384010020');
      expect(log()).toContain('Fire Supervisory (Still Present): Back Door -- CID Event: 6200010020');
      expect(log()).toContain('Walk Test Started, partition 1, user 2 (Master)');
      expect(log()).toContain('Walk Test Ended, partition 1, user 2 (Master)');
    }, { users: { 2: 'Master' } });
  }, 15000);

test.each([
  ['Alarm', 'NTFY_ON_ALARM', 'ntfyOnAlarm'],
  ['Trouble', 'NTFY_ON_TROUBLE', 'ntfyOnTrouble'],
  ['Low Battery', 'NTFY_ON_LOW_BATTERY', 'ntfyOnLowBattery']
])('the %s toggle is independent and CLI overrides its environment value', async (disabled, name, flag) => {
  const check = async (envValue, args, expectedDisabled) => {
    await withRulesListener([], async ({ send, log, waitFor }) => {
      await send('Alarm Zone: 2');
      await send('Zone Trouble: 2');
      await send('CID Event: 1301010020');
      await send('CID Event: 1384010020');
      await send('CID Event: 1302010020');
      await send('Zone Close: 3');
      const cases = [
        ['Alarm', 'Alarm: Back Door'],
        ['Trouble', 'Trouble: Back Door'],
        ['Trouble', 'Trouble: AC Power Loss'],
        ['Low Battery', 'Low Battery: Back Door'],
        ['Low Battery', 'Low Battery: System']
      ];
      await waitFor(() => log().includes('Zone Close: Front Door') && cases
        .filter(([kind]) => kind !== expectedDisabled)
        .every(([, title]) => log().includes(title)), 'all messages processed');
      for (const [kind, title] of cases) {
        const pattern = new RegExp(`Would send ntfy: .*${title}`);
        if (kind === expectedDisabled) expect(log()).not.toMatch(pattern);
        else expect(log()).toMatch(pattern);
      }
    }, { dryRun: true, env: { [name]: envValue }, args });
  };
  await check('false', [], disabled);
  await check('false', [`--${flag}=true`], null);
  await check('true', [`--${flag}=false`], disabled);
  await check('maybe', [`--${flag}=true`], null);
});

test('a failed ntfy publish is logged and subsequent syslog events are still processed', async () => {
  await withRulesListener([], async ({ send, log, waitFor, requests }) => {
    await send('Zone Trouble: 2');
    await waitFor(() => log().includes('Failed to send ntfy: ntfy returned HTTP 503'), 'publish failure');
    await send('Alarm Zone: 3');
    await waitFor(() => requests().some(item => item.priority === 'max'), 'subsequent alarm publish');
    await send('Zone Close: 3');
    await waitFor(() => log().includes('Zone Close: Front Door'), 'continued syslog processing');
    expect(log()).not.toContain('Sent ntfy:');
  }, { responseStatus: 503 });
});

test('all notification categories default on when no toggle environment or flags are supplied', async () => {
  await withRulesListener([], async ({ send, log, waitFor }) => {
    await send('Alarm Zone: 2');
    await send('Zone Trouble: 2');
    await send('CID Event: 1384010020');
    await waitFor(() => ['Alarm', 'Trouble', 'Low Battery'].every(kind =>
      new RegExp(`Would send ntfy: .*${kind}: Back Door`).test(log())), 'default notifications');
  }, {
    dryRun: true,
    env: { NTFY_ON_ALARM: undefined, NTFY_ON_TROUBLE: undefined, NTFY_ON_LOW_BATTERY: undefined }
  });
});

test.each(['NTFY_ON_ALARM', 'NTFY_ON_TROUBLE', 'NTFY_ON_LOW_BATTERY'])(
  'an invalid %s value reports a configuration error', name => {
    const result = spawnSync(process.execPath, [path.join(__dirname, 'envisalink-syslog-listener.js')], {
      env: {
        ...process.env, NTFY_ON_ALARM: 'true', NTFY_ON_TROUBLE: 'true',
        NTFY_ON_LOW_BATTERY: 'true', [name]: 'maybe'
      },
      encoding: 'utf8',
      timeout: 5000
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(`${name} must be true/false`);
  }
);

test('creates optional rules after startup, debounces writes, and retains valid rules on errors', async () => {
  await withRulesListener(undefined, async ({ send, log, waitFor, write, reload, rulesPath }) => {
    await send('Zone Open: 2');
    await send('Zone Open: 3');
    await waitFor(() => log().includes('Zone Open: Front Door'), 'open zones without rules');
    await send('Zone Close: 3');
    await waitFor(() => log().includes('Zone Close: Front Door'), 'closed zone');
    write('[');
    write([durationRule(2), durationRule(3)]);
    await waitFor(() => log().includes('Reloaded 2 alert rule(s)'), 'created file');
    await waitFor(() => log().includes('Alert rule triggered: Back Door'), 'already-open alert');
    expect(log()).not.toContain('Alert rule triggered: Front Door');
    expect(log()).not.toContain('Could not reload rules');
    expect((log().match(/Reloaded 2 alert rule/g) || []).length).toBe(1);
    for (const invalid of ['[', '{}', [{ ...durationRule(2), minutes: -1 }]]) {
      const before = (log().match(/Retaining the last valid rules/g) || []).length;
      write(invalid);
      await waitFor(() => (log().match(/Retaining the last valid rules/g) || []).length > before, 'invalid rules warning');
    }
    fs.unlinkSync(rulesPath);
    await waitFor(() => log().includes('ENOENT'), 'missing rules warning');
    await send('Zone Close: 2');
    await waitFor(() => log().includes('Zone closed notification: Back Door'), 'retained active alert');
    await reload([]);
    expect(log()).toContain('(0 enabled, 0 disabled)');
    await send('Zone Open: 2');
    await pause(200);
    expect((log().match(/Alert rule triggered: Back Door/g) || []).length).toBe(1);
  });
}, 15000);

test('edits pending timing, disables/removes timers, and preserves unrelated bypass state', async () => {
  const garage = durationRule(4, { repeatInterval: 0.004 });
  await withRulesListener([durationRule(2, { minutes: 0.008 }), durationRule(3, { minutes: 0.008 }), garage],
    async ({ send, log, waitFor, reload, api }) => {
      const bypass = await api('POST', '/bypass/4');
      for (const zone of [2, 3, 4]) await send(`Zone Open: ${zone}`);
      await waitFor(() => log().includes('Timer set: Garage Door'), 'initial timers');
      await reload([garage, durationRule(2, { minutes: 0.08, action: 'email' }),
        durationRule(3, { enabled: false })]);
      expect(log()).toContain('(2 enabled, 1 disabled)');
      await pause(650);
      expect(log()).not.toContain('Alert rule triggered: Back Door');
      expect(log()).not.toContain('Alert rule triggered: Front Door');
      expect(log()).toContain('Alert suppressed (bypass active): Garage Door');
      expect((await api('GET', '/bypasses'))['4']).toMatchObject({
        activatedAt: bypass.activatedAt, expiresAt: bypass.expiresAt
      });
      await reload([garage, durationRule(2, { repeatInterval: 0.01 })]);
      await waitFor(() => log().includes('Alert rule triggered: Back Door'), 'shortened overdue timer');
      await reload([garage]);
      await send('Zone Close: 2');
      await send('Zone Close: 3');
      await pause(700);
      expect((log().match(/Alert rule triggered: Back Door/g) || []).length).toBe(1);
      expect(log()).not.toContain('Zone closed notification: Back Door');
      await api('DELETE', '/bypass/4');
      await waitFor(() => log().includes('Alert rule triggered: Garage Door still open'), 'preserved bypass repeat');
      await send('Zone Close: 4');
      await waitFor(() => log().includes('Zone closed notification: Garage Door'), 'unrelated close notification');
    });
}, 15000);

test('updates repeat timing, limits, and notification settings without losing fired state', async () => {
  await withRulesListener([durationRule(2, { repeatInterval: 0.02 })],
    async ({ send, log, waitFor, reload }) => {
      await send('Zone Open: 2');
      await waitFor(() => log().includes('Would send ntfy: Back Door open'), 'initial notification');
      const updated = durationRule(2, { minutes: 0.05, repeatInterval: 0.003, maxRepeats: 1, action: 'email' });
      await reload([updated]);
      await waitFor(() => /Back Door still open.*repeat 1/.test(log())
        && log().includes('Would send email: ⚠️ Back Door still open'), 'updated repeat interval');
      await reload([durationRule(3), updated]);
      await pause(400);
      expect((log().match(/Alert rule triggered: Back Door/g) || []).length).toBe(2);
      expect(log()).not.toContain('Would send ntfy: Back Door still open');
      await send('Zone Close: 2');
      await waitFor(() => log().includes('Would send email: ✅ Back Door is now closed'), 'updated close channel');
      expect(log()).not.toContain('Would send ntfy: ✅ Back Door');
    }, { dryRun: true });
}, 15000);

test('removal during an in-flight notification cannot resurrect stale repeat timers', async () => {
  await withRulesListener([durationRule(2, { repeatInterval: 0.002 })],
    async ({ send, log, waitFor, reload }) => {
      await send('Zone Open: 2');
      await waitFor(() => log().includes('Alert rule triggered: Back Door'), 'in-flight alert');
      await reload([]);
      await pause(700);
      expect((log().match(/Alert rule triggered: Back Door/g) || []).length).toBe(1);
      await send('Zone Close: 2');
      await pause(100);
      expect(log()).not.toContain('Zone closed notification: Back Door');
    }, { responseDelay: 350 });
}, 15000);

test('removal during delayed close delivery skips remaining close notifications', async () => {
  const rules = [durationRule(2, { description: 'First' }), durationRule(2, { description: 'Second' })];
  await withRulesListener(rules, async ({ send, log, waitFor, reload }) => {
    await send('Zone Open: 2');
    await waitFor(() => (log().match(/Alert rule triggered: Back Door/g) || []).length === 2, 'both alerts');
    await pause(400);
    await send('Zone Close: 2');
    await waitFor(() => log().includes('Zone closed notification: Back Door'), 'first close notification');
    await reload([]);
    await pause(700);
    expect((log().match(/Zone closed notification: Back Door/g) || []).length).toBe(1);
  }, { responseDelay: 350 });
}, 15000);

test('enables already-open zones and disables active alerts without stale close notifications', async () => {
  await withRulesListener([durationRule(2, { enabled: false }), durationRule(3)],
    async ({ send, log, waitFor, reload }) => {
      await send('Zone Open: 2');
      await send('Zone Open: 3');
      await waitFor(() => log().includes('Alert rule triggered: Front Door'), 'unrelated active alert');
      expect(log()).not.toContain('Alert rule triggered: Back Door');
      await reload([durationRule(2), durationRule(3, { enabled: false })]);
      await waitFor(() => log().includes('Alert rule triggered: Back Door'), 'enabled already-open rule');
      await send('Zone Close: 3');
      await waitFor(() => log().includes('zone 3 closed'), 'disabled zone closed');
      expect(log()).not.toContain('Zone closed notification: Front Door');
      await reload([durationRule(2, { enabled: false })]);
      await reload([durationRule(2)]);
      await waitFor(() => (log().match(/Alert rule triggered: Back Door/g) || []).length === 2, 're-enabled open zone');
      await send('Zone Close: 2');
      await waitFor(() => log().includes('Zone closed notification: Back Door'), 'enabled close notification');
    });
}, 15000);

test('reordering same-zone rules and JSON fields preserves the correct active alert', async () => {
  const first = durationRule(2, { description: 'Short push alert' });
  const second = durationRule(2, { minutes: 0.08, action: 'email', description: 'Long email alert' });
  await withRulesListener([first, second], async ({ send, log, waitFor, reload }) => {
    await send('Zone Open: 2');
    await waitFor(() => log().includes('Would send ntfy: Back Door open'), 'short alert');
    const reverseFields = rule => Object.fromEntries(Object.entries(rule).reverse());
    await reload([reverseFields(second), reverseFields(first)]);
    await pause(200);
    expect((log().match(/Alert rule triggered: Back Door/g) || []).length).toBe(1);
    await send('Zone Close: 2');
    await waitFor(() => log().includes('Would send ntfy: ✅ Back Door'), 'preserved close channel');
    expect(log()).not.toContain('Would send email: ✅ Back Door');
  }, { dryRun: true });
}, 15000);

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

function request(port, method, requestPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: requestPath }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end();
  });
}

function sendMessage(port, message) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.send(message, port, '127.0.0.1', err => {
      socket.close();
      if (err) reject(err);
      else resolve();
    });
  });
}
