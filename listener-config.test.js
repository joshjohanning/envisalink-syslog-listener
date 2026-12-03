const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Exercise the real CLI and startup code without opening sockets or leaving watchers/timers.
const startup = `
  const { EventEmitter } = require('events');
  require('dgram').createSocket = () => {
    const socket = new EventEmitter();
    socket.address = () => ({ port: 5514 });
    socket.bind = () => socket.emit('listening');
    return socket;
  };
  require('./zone-config').watchZonesConfig = () => ({ close() {} });
  const bypassModule = require.resolve('./bypass-server');
  require(bypassModule);
  require.cache[bypassModule].exports = class {
    start() {}
  };
  global.setInterval = () => { console.log('Heartbeat interval scheduled'); };
  require('./envisalink-syslog-listener');
`;

function runStartup({ args = [], env = {}, users } = {}, check) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'listener-config-'));
  const usersPath = path.join(directory, 'panel-users.json');
  const zonesPath = path.join(directory, 'zones.json');
  const logPath = path.join(directory, 'listener.log');
  try {
    fs.writeFileSync(zonesPath, '{}');
    if (users !== undefined) fs.writeFileSync(usersPath, users);
    const environment = { ...process.env };
    for (const name of [
      'MAILGUN_API_KEY', 'MAILGUN_DOMAIN', 'EMAIL_FROM', 'EMAIL_TO',
      'GOOGLE_SHEETS_WEBHOOK', 'NTFY_TOPIC', 'NTFY_ON_ALARM', 'NTFY_ON_TROUBLE',
      'NTFY_ON_LOW_BATTERY', 'HEARTBEAT_MINUTES', 'HEARTBEAT_CHANNEL',
      'API_PORT', 'PANEL_TYPE', 'BYPASS_PATH'
    ]) delete environment[name];
    const result = spawnSync(process.execPath, [
      '-e', startup, '--',
      // hideBin expects the script path even when node is invoked with -e.
      'envisalink-syslog-listener.js',
      `--zonesPath=${zonesPath}`, `--usersPath=${usersPath}`, `--logPath=${logPath}`,
      `--rulesPath=${path.join(directory, 'rules.json')}`,
      ...args
    ], {
      cwd: __dirname,
      env: { ...environment, ...env },
      encoding: 'utf8',
      timeout: 5000
    });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    check({
      output: result.stdout,
      log: fs.readFileSync(logPath, 'utf8'),
      usersPath
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test.each([
  [{}, [], 'all'],
  [{ HEARTBEAT_CHANNEL: 'ntfy' }, [], 'ntfy'],
  [{ HEARTBEAT_CHANNEL: 'email' }, [], 'email'],
  [{ HEARTBEAT_CHANNEL: '' }, [], 'all'],
  [{ HEARTBEAT_CHANNEL: 'ntfy' }, ['--heartbeatChannel=all'], 'all'],
  [{ HEARTBEAT_CHANNEL: 'all' }, ['--heartbeatChannel=EMAIL'], 'email']
])('heartbeat channel resolves CLI > environment > default (%j, %j)', (env, args, channel) => {
  runStartup({ env: { HEARTBEAT_MINUTES: '30', ...env }, args }, ({ output }) => {
    expect(output).toContain(`Heartbeat: alert after 30 minutes of inactivity (channel: ${channel})`);
  });
});

test('explicit heartbeat minutes override the environment', () => {
  runStartup({
    env: { HEARTBEAT_MINUTES: '30' }, args: ['--heartbeatMinutes=15']
  }, ({ output }) => {
    expect(output).toContain('Heartbeat: alert after 15 minutes');
  });
});

test.each([
  [{}, []],
  [{ HEARTBEAT_MINUTES: '30' }, ['--heartbeatMinutes=0']]
])('heartbeat remains disabled by default or an explicit zero (%j, %j)', (env, args) => {
  runStartup({ env, args }, ({ output, log }) => {
    expect(output).not.toContain('Heartbeat: alert');
    expect(output).not.toContain('Heartbeat interval scheduled');
    expect(log).not.toContain('Heartbeat monitoring enabled');
  });
});

test.each([false, true])('reports the actual users path and count once on the console (debug=%j)', debug => {
  runStartup({
    args: debug ? ['--debug'] : [],
    users: JSON.stringify({ 1: 'Installer', 2: 'Master', 3: 'Guest', '004': 'HomeKit' })
  }, ({ output, log, usersPath }) => {
    const summary = `Users config: ${usersPath} (4 user(s) loaded)`;
    expect(output.split(summary)).toHaveLength(2);
    expect(log).toContain(summary);
  });
});

test.each([
  [undefined, 'missing; user numbers will be used as-is'],
  ['{}', '0 user(s) loaded; empty mapping'],
  ['', 'invalid or unreadable; user numbers will be used as-is'],
  ['{', 'invalid or unreadable; user numbers will be used as-is'],
  ['{"4":"HomeKit","004":"Duplicate"}', 'invalid or unreadable; user numbers will be used as-is']
])('distinguishes users configuration state for %j', (users, status) => {
  runStartup({ users }, ({ output, log, usersPath }) => {
    const summary = `Users config: ${usersPath} (${status}`;
    expect(output).toContain(summary);
    expect(log).toContain(summary);
    if (status.startsWith('invalid')) expect(log).toContain('Warning: Could not load users file');
  });
});

test.each([
  [{ NTFY_TOPIC: 'test-topic' }, [], 'alarm=enabled, trouble=enabled, low battery=enabled'],
  [{
    NTFY_TOPIC: 'test-topic', NTFY_ON_ALARM: 'false',
    NTFY_ON_TROUBLE: 'off', NTFY_ON_LOW_BATTERY: '0'
  }, ['--ntfyOnTrouble=true'], 'alarm=disabled, trouble=enabled, low battery=disabled'],
  [{}, [], 'alarm=enabled, trouble=enabled, low battery=enabled (delivery disabled: no topic)'],
  [{ NTFY_TOPIC: 'test-topic' }, ['--dryRun'], 'alarm=enabled, trouble=enabled, low battery=enabled (dry-run: delivery skipped)']
])('reports resolved ntfy settings and delivery status (%j, %j)', (env, args, settings) => {
  runStartup({ env, args }, ({ output, log }) => {
    const summary = `ntfy notifications: ${settings}`;
    expect(output).toContain(`${summary}\n`);
    expect(log).toContain(`${summary}\n`);
  });
});

test('other defaulted integration strings still honor environment configuration', () => {
  runStartup({
    env: {
      NTFY_TOPIC: 'env-topic', GOOGLE_SHEETS_WEBHOOK: 'https://sheets.test/events',
      MAILGUN_API_KEY: 'test-key', MAILGUN_DOMAIN: 'mail.test',
      EMAIL_FROM: 'from@mail.test', EMAIL_TO: 'to@mail.test',
      API_PORT: '4321', PANEL_TYPE: 'dsc'
    }
  }, ({ output }) => {
    expect(output).toContain('ntfy: configured (topic: env-topic)');
    expect(output).toContain('Google Sheets: configured');
    expect(output).toContain('Mailgun: configured (from: from@mail.test, to: to@mail.test)');
    expect(output).toContain('Bypass API: http://localhost:4321/bypasses');
    expect(output).toContain('Panel type: dsc');
  });
});

test('explicit integration CLI arguments override environment configuration', () => {
  runStartup({
    env: {
      NTFY_TOPIC: 'env-topic', GOOGLE_SHEETS_WEBHOOK: 'https://sheets.test/events',
      MAILGUN_API_KEY: 'env-key', MAILGUN_DOMAIN: 'env.test',
      EMAIL_FROM: 'from@env.test', EMAIL_TO: 'to@env.test',
      API_PORT: '4321', PANEL_TYPE: 'dsc'
    },
    args: [
      '--NTFY_TOPIC=cli-topic', '--GOOGLE_SHEETS_WEBHOOK=https://cli.test/events',
      '--MAILGUN_API_KEY=cli-key', '--MAILGUN_DOMAIN=cli.test',
      '--emailFrom=from@cli.test', '--emailTo=to@cli.test',
      '--apiPort=4322', '--panelType=honeywell'
    ]
  }, ({ output }) => {
    expect(output).toContain('ntfy: configured (topic: cli-topic)');
    expect(output).toContain('Google Sheets: configured');
    expect(output).toContain('Mailgun: configured (from: from@cli.test, to: to@cli.test)');
    expect(output).toContain('Bypass API: http://localhost:4322/bypasses');
    expect(output).toContain('Panel type: honeywell');
  });
});
