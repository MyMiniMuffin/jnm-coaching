const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

process.env.NETLIFY_DATABASE_URL = 'mock';
process.env.JWT_SECRET = 'test-secret-only';

let state;
let queries;

const resetState = () => {
  queries = [];
  state = {
    users: {
      1: { id: 1, role: 'coach', is_archived: false },
      5: { id: 5, role: 'athlete', is_archived: false },
      6: { id: 6, role: 'athlete', is_archived: true }
    },
    subscriptions: []
  };
};
resetState();

const fakeSql = async (strings, ...values) => {
  const text = strings.join('?');
  queries.push({ text, values });

  if (text.includes('SELECT role, is_archived')) {
    const user = state.users[values[0]];
    return user ? [user] : [];
  }

  if (text.includes('INSERT INTO push_subscriptions')) {
    const [userId, endpoint, p256dh, auth, platform, userAgent] = values;
    state.subscriptions = state.subscriptions.filter((sub) => sub.endpoint !== endpoint);
    state.subscriptions.push({ user_id: userId, endpoint, p256dh, auth, platform, user_agent: userAgent });
    return [];
  }

  if (text.includes('DELETE FROM push_subscriptions')) {
    if (text.includes('WHERE user_id =')) {
      const [userId, endpoint] = values;
      state.subscriptions = state.subscriptions.filter(
        (sub) => !(sub.user_id === userId && sub.endpoint === endpoint)
      );
      return [];
    }
    const [endpoint] = values;
    state.subscriptions = state.subscriptions.filter((sub) => sub.endpoint !== endpoint);
    return [];
  }

  throw new Error(`Unexpected query: ${text}`);
};

const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === '@neondatabase/serverless') return { neon: () => fakeSql };
  return originalLoad.call(this, name, ...args);
};
const { createHandler } = require('../netlify/functions/push-subscriptions');
Module._load = originalLoad;

const handler = createHandler(fakeSql);
beforeEach(resetState);

const authHeader = (userId, role) => ({
  authorization: `Bearer ${jwt.sign({ userId, role }, process.env.JWT_SECRET)}`,
  'user-agent': 'test-agent'
});

const webSub = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/athlete-1',
  keys: { p256dh: 'key-p256', auth: 'key-auth' }
};

test('active athlete can POST and DELETE own push subscription', async () => {
  const postRes = await handler({
    httpMethod: 'POST',
    headers: authHeader(5, 'athlete'),
    body: JSON.stringify({ subscription: webSub })
  });
  assert.equal(postRes.statusCode, 200);
  assert.equal(JSON.parse(postRes.body).platform, 'web');
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.subscriptions[0].user_id, 5);
  assert.equal(state.subscriptions[0].endpoint, webSub.endpoint);

  // Another user's subscription must not be affected when athlete deletes own endpoint.
  state.subscriptions.push({ user_id: 1, endpoint: 'https://fcm.googleapis.com/fcm/send/coach-1', platform: 'web' });

  const delRes = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(5, 'athlete'),
    body: JSON.stringify({ endpoint: webSub.endpoint })
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.subscriptions[0].user_id, 1);
});

test('active athlete can POST iOS APNs device token', async () => {
  const token = 'b'.repeat(64);
  const res = await handler({
    httpMethod: 'POST',
    headers: authHeader(5, 'athlete'),
    body: JSON.stringify({ platform: 'ios', deviceToken: token })
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).platform, 'ios');
  assert.equal(state.subscriptions[0].endpoint, `apns:${token}`);
});

test('archived athlete gets 403 on POST and does not write a subscription', async () => {
  const res = await handler({
    httpMethod: 'POST',
    headers: authHeader(6, 'athlete'),
    body: JSON.stringify({ subscription: webSub })
  });
  assert.equal(res.statusCode, 403);
  assert.equal(state.subscriptions.length, 0);
});

test('coach can still POST and DELETE subscriptions', async () => {
  const coachEndpoint = 'https://fcm.googleapis.com/fcm/send/coach-device';
  const postRes = await handler({
    httpMethod: 'POST',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({
      subscription: { endpoint: coachEndpoint, keys: { p256dh: 'p', auth: 'a' } }
    })
  });
  assert.equal(postRes.statusCode, 200);
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.subscriptions[0].user_id, 1);

  const delRes = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({ endpoint: coachEndpoint })
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(state.subscriptions.length, 0);
});

test('own-row DELETE does not remove another user subscription with the same endpoint', async () => {
  state.subscriptions.push({ user_id: 5, endpoint: webSub.endpoint, platform: 'web' });

  const delRes = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({ endpoint: webSub.endpoint })
  });
  assert.equal(delRes.statusCode, 200);
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.subscriptions[0].user_id, 5);
});

test('release DELETE removes another user subscription for coach, athlete, and archived athlete', async () => {
  const otherEndpoint = 'https://fcm.googleapis.com/fcm/send/other-device';
  const apnsToken = 'c'.repeat(64);
  const apnsEndpoint = `apns:${apnsToken}`;

  state.subscriptions.push(
    { user_id: 5, endpoint: webSub.endpoint, platform: 'web' },
    { user_id: 5, endpoint: apnsEndpoint, platform: 'ios' },
    { user_id: 1, endpoint: otherEndpoint, platform: 'web' }
  );

  // Coach releases athlete A's web endpoint.
  const coachRelease = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({ endpoint: webSub.endpoint, release: true })
  });
  assert.equal(coachRelease.statusCode, 200);
  assert.equal(state.subscriptions.some((s) => s.endpoint === webSub.endpoint), false);
  assert.equal(state.subscriptions.some((s) => s.endpoint === otherEndpoint), true);

  // Archived athlete releases athlete A's APNs endpoint (normalizing whitespace).
  const archivedRelease = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(6, 'athlete'),
    body: JSON.stringify({ endpoint: `apns: ${'c'.repeat(32)} ${'c'.repeat(32)}`, release: true })
  });
  assert.equal(archivedRelease.statusCode, 200);
  assert.equal(state.subscriptions.some((s) => s.endpoint === apnsEndpoint), false);
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.subscriptions[0].endpoint, otherEndpoint);
});

test('release DELETE rejects missing or invalid endpoints with 400 and unauthenticated with 401', async () => {
  state.subscriptions.push({ user_id: 5, endpoint: webSub.endpoint, platform: 'web' });

  const missingRes = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({ release: true })
  });
  assert.equal(missingRes.statusCode, 400);

  const shortApnsRes = await handler({
    httpMethod: 'DELETE',
    headers: authHeader(1, 'coach'),
    body: JSON.stringify({ endpoint: 'apns:short', release: true })
  });
  assert.equal(shortApnsRes.statusCode, 400);

  const unauthRes = await handler({
    httpMethod: 'DELETE',
    headers: {},
    body: JSON.stringify({ endpoint: webSub.endpoint, release: true })
  });
  assert.equal(unauthRes.statusCode, 401);
  assert.equal(state.subscriptions.length, 1);
});
