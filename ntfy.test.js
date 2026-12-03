const https = require('https');
const { EventEmitter } = require('events');
const { createNtfyPublisher } = require('./ntfy');

let request;
let response;
let callback;
let log;
let send;

beforeEach(() => {
  jest.useFakeTimers();
  request = new EventEmitter();
  request.end = jest.fn();
  request.destroy = jest.fn(error => request.emit('error', error));
  response = new EventEmitter();
  response.statusCode = 200;
  response.resume = jest.fn();
  jest.spyOn(https, 'request').mockImplementation((options, handler) => {
    callback = handler;
    return request;
  });
  log = jest.fn();
  send = createNtfyPublisher({ topic: 'test topic', debug: true, log });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test('publishes UTF-8 titles and bodies with the requested priority', async () => {
  const pending = send('Trouble: Entrée 🚨', 'Détecteur à vérifier 🪫', 'high');
  const options = https.request.mock.calls[0][0];
  expect(options.path).toBe('/test%20topic');
  const encoded = options.headers.Title.match(/^=\?UTF-8\?B\?(.+)\?=$/)[1];
  expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe('Trouble: Entrée 🚨');
  expect(options.headers.Priority).toBe('high');
  expect(options.headers['Content-Type']).toBe('text/plain; charset=utf-8');
  expect(request.end).toHaveBeenCalledWith('Détecteur à vérifier 🪫', 'utf8');
  callback(response);
  expect(log).not.toHaveBeenCalled();
  response.emit('end');
  await pending;
  expect(log).toHaveBeenCalledWith('Sent ntfy: Trouble: Entrée 🚨');
  expect(jest.getTimerCount()).toBe(0);
});

test.each([400, 401, 403, 429, 500, 503])('logs HTTP %i as failure, not success', async status => {
  const pending = send('Alarm', 'message', 'max');
  response.statusCode = status;
  callback(response);
  response.emit('end');
  await pending;
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(`Failed to send ntfy: ntfy returned HTTP ${status}`);
  expect(jest.getTimerCount()).toBe(0);
});

test('logs network errors without rejecting the caller', async () => {
  const pending = send('Alarm', 'message');
  request.emit('error', new Error('ECONNRESET'));
  await expect(pending).resolves.toBeUndefined();
  expect(log).toHaveBeenCalledWith('Failed to send ntfy: ECONNRESET');
  expect(jest.getTimerCount()).toBe(0);
});

test.each(['connection', 'response'])('bounds a stalled %s with a total timeout', async phase => {
  const pending = send('Alarm', 'message');
  if (phase === 'response') callback(response);
  await jest.advanceTimersByTimeAsync(10000);
  await pending;
  expect(request.destroy).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith('Failed to send ntfy: ntfy publish timed out after 10000ms');
});

test.each(['error', 'aborted'])('logs response %s without claiming delivery', async event => {
  const pending = send('Alarm', 'message');
  callback(response);
  response.emit(event, new Error('response failed'));
  await pending;
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0][0]).toMatch(/^Failed to send ntfy:/);
});

test('logs synchronous request failures', async () => {
  https.request.mockImplementation(() => { throw new Error('invalid header'); });
  await send('Alarm', 'message');
  expect(log).toHaveBeenCalledWith('Failed to send ntfy: invalid header');
});

test('dry-run logs without publishing', async () => {
  send = createNtfyPublisher({ topic: 'test', dryRun: true, log });
  await send('Alarm', 'message');
  expect(https.request).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith('[DRY RUN] Would send ntfy: Alarm');
});

test('no topic disables publishing', async () => {
  send = createNtfyPublisher({ topic: '', log });
  await send('Alarm', 'message');
  expect(https.request).not.toHaveBeenCalled();
  expect(log).not.toHaveBeenCalled();
});
