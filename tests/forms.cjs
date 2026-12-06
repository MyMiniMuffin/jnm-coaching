const { after, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { Notification } = require('@parse/node-apn');

process.env.NETLIFY_DATABASE_URL = 'mock';
process.env.APNS_PRIVATE_KEY = 'mock';
process.env.APNS_KEY_ID = 'mock';
process.env.APNS_TEAM_ID = 'mock';
process.env.WEB_PUSH_PUBLIC_KEY = 'mock';
process.env.WEB_PUSH_PRIVATE_KEY = 'mock';

const queries = [];
const iosToken = 'a'.repeat(64);
const iosNotifications = [];
const webNotifications = [];
let failedQuery;
let notifyWhenSending;
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === '@neondatabase/serverless') return { neon: () => async (strings, ...values) => {
    const query = strings.join('');
    queries.push({ query, values });
    if (failedQuery && query.includes(failedQuery)) throw new Error('Database unavailable');
    if (query.includes('FROM push_subscriptions')) {
      return [
        { platform: 'ios', endpoint: `apns:${iosToken}` },
        { platform: 'web', endpoint: 'https://push.example.com', p256dh: 'mock', auth: 'mock' }
      ];
    }
    return [];
  } };
  if (name === '@parse/node-apn') return {
    Notification,
    Provider: class {
      async send(note, recipient) {
        iosNotifications.push({ recipient, payload: JSON.parse(note.compile()) });
        if (notifyWhenSending) {
          notifyWhenSending();
          return new Promise(() => {});
        }
        return { failed: [] };
      }
    }
  };
  if (name === 'web-push') return {
    setVapidDetails() {},
    async sendNotification(subscription) { webNotifications.push(subscription); }
  };
  return originalLoad.call(this, name, ...args);
};
const { handler } = require('../netlify/functions/forms');
after(() => { Module._load = originalLoad; });

beforeEach(() => {
  queries.length = 0;
  iosNotifications.length = 0;
  webNotifications.length = 0;
  failedQuery = null;
  notifyWhenSending = null;
});

const post = (fields) => handler({
  httpMethod: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString()
});

const assertMailboxPush = (title) => {
  assert.equal(iosNotifications.length, 1, 'expected one APNs alert');
  assert.deepEqual(iosNotifications[0], {
    recipient: iosToken,
    payload: {
      url: '/app/',
      aps: { sound: 'default', alert: { title, body: 'Åpne Postkasse i appen for å lese den.' } }
    }
  });
  assert.deepEqual(webNotifications, []);
};

test('forms stores a coaching application with only known fields', async () => {
  const result = await post({
    'form-name': 'coaching-application',
    name: 'Ada', email: 'ada@example.com', goal: 'Sterkere', injected: 'nope', 'bot-field': ''
  });
  assert.equal(result.statusCode, 200);
  assert.equal(queries.filter(({ query }) => query.includes('INSERT INTO')).length, 1);
  assert.match(queries[0].query, /INSERT INTO form_submissions/);
  assert.equal(queries[0].values[0], 'coaching-application');
  assert.deepEqual(JSON.parse(queries[0].values[1]), { name: 'Ada', email: 'ada@example.com', goal: 'Sterkere' });
  assertMailboxPush('Ny coachingsøknad');
});

test('forms stores kundeoppstart with photo URLs', async () => {
  const result = await post({
    'form-name': 'kundeoppstart', name: 'Ada', email: 'ada@example.com',
    'front-photo-url': 'https://res.cloudinary.com/x/front.jpg', consent: 'Ja'
  });
  assert.equal(result.statusCode, 200);
  const data = JSON.parse(queries[0].values[1]);
  assert.equal(data['front-photo-url'], 'https://res.cloudinary.com/x/front.jpg');
  assert.equal(data.consent, 'Ja');
  assertMailboxPush('Ny kundeoppstart');
});

test('forms answers bots with success but stores nothing', async () => {
  const result = await post({ 'form-name': 'coaching-application', name: 'Bot', email: 'b@x.no', 'bot-field': 'spam' });
  assert.equal(result.statusCode, 200);
  assert.equal(queries.length, 0);
});

test('forms rejects unknown forms, missing fields and other methods', async () => {
  assert.equal((await post({ 'form-name': 'other', name: 'A', email: 'a@x.no' })).statusCode, 404);
  assert.equal((await post({ 'form-name': 'constructor', name: 'A', email: 'a@x.no' })).statusCode, 404);
  assert.equal((await post({ 'form-name': 'coaching-application', name: 'A' })).statusCode, 400);
  assert.equal((await handler({ httpMethod: 'GET', headers: {} })).statusCode, 405);
  assert.equal(queries.length, 0);
});

test('forms does not notify the coach if saving the form fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  failedQuery = 'INSERT INTO form_submissions';
  const result = await post({ 'form-name': 'coaching-application', name: 'Ada', email: 'ada@example.com' });
  assert.equal(result.statusCode, 500);
  assert.deepEqual(iosNotifications, []);
});

test('forms acknowledges a saved form if notification delivery fails', async (t) => {
  t.mock.method(console, 'error', () => {});
  failedQuery = 'FROM push_subscriptions';
  const result = await post({ 'form-name': 'kundeoppstart', name: 'Ada', email: 'ada@example.com' });
  assert.equal(result.statusCode, 200);
  assert.ok(queries.some(({ query }) => query.includes(failedQuery)));
});

test('forms acknowledges a saved form when APNs stalls', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { promise: sending, resolve } = Promise.withResolvers();
  notifyWhenSending = resolve;
  const response = post({ 'form-name': 'coaching-application', name: 'Ada', email: 'ada@example.com' });
  await sending;
  t.mock.timers.tick(3500);
  assert.equal((await response).statusCode, 200);
});
