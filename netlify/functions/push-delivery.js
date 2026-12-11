const APNS_ENDPOINT_PREFIX = 'apns:';
const PUSH_TIMEOUT_MS = 3500;

const runPushWithTimeout = async (task) => {
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(task),
      new Promise((resolve) => { timer = setTimeout(resolve, PUSH_TIMEOUT_MS); })
    ]);
  } catch (error) {
    console.error('Push/badge-synk feilet:', error);
  } finally {
    clearTimeout(timer);
  }
};

const normalizeWebSubscription = (subscription = {}) => {
  const endpoint = typeof subscription.endpoint === 'string' ? subscription.endpoint.trim() : '';
  const keys = subscription.keys || {};
  const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
  const auth = typeof keys.auth === 'string' ? keys.auth.trim() : '';

  if (!endpoint || !p256dh || !auth || endpoint.startsWith(APNS_ENDPOINT_PREFIX)) {
    return null;
  }

  return {
    platform: 'web',
    endpoint,
    p256dh,
    auth
  };
};

const normalizeIosSubscription = (subscription = {}) => {
  const rawToken = typeof subscription.deviceToken === 'string'
    ? subscription.deviceToken
    : (typeof subscription.token === 'string' ? subscription.token : '');
  const deviceToken = rawToken.trim().replace(/\s+/g, '');

  if (!deviceToken || deviceToken.length < 32) {
    return null;
  }

  return {
    platform: 'ios',
    endpoint: `${APNS_ENDPOINT_PREFIX}${deviceToken}`,
    p256dh: null,
    auth: null
  };
};

const normalizeEndpoint = (rawEndpoint) => {
  const endpoint = typeof rawEndpoint === 'string' ? rawEndpoint.trim() : '';
  if (!endpoint) return null;

  if (endpoint.startsWith(APNS_ENDPOINT_PREFIX)) {
    const deviceToken = endpoint.slice(APNS_ENDPOINT_PREFIX.length).trim().replace(/\s+/g, '');
    if (!deviceToken || deviceToken.length < 32) {
      return null;
    }
    return `${APNS_ENDPOINT_PREFIX}${deviceToken}`;
  }

  return endpoint;
};

const normalizeSubscription = (subscription = {}, platformHint) => {
  const platform = typeof platformHint === 'string'
    ? platformHint.trim().toLowerCase()
    : (typeof subscription.platform === 'string' ? subscription.platform.trim().toLowerCase() : '');

  if (platform === 'ios' || subscription.deviceToken || subscription.token) {
    return normalizeIosSubscription(subscription);
  }

  return normalizeWebSubscription(subscription);
};

const buildCoachPushPayload = ({ athleteId, athleteName, unreadCount, unreadTotal }) => {
  const title = 'Ny ukesrapport';
  const body = unreadCount > 1
    ? `${athleteName} har ${unreadCount} uleste ukesrapporter.`
    : `${athleteName} har sendt en ny ukesrapport.`;
  const badge = Math.max(1, Number(unreadTotal) || Number(unreadCount) || 1);

  return {
    title,
    body,
    url: '/app/',
    tag: `coach-checkin-${athleteId}`,
    clientId: athleteId,
    clientName: athleteName,
    icon: '/icon-192.png',
    badgeIcon: '/icon-192.png',
    unreadTotal: badge
  };
};

const getWebPushClient = () => {
  if (!process.env.WEB_PUSH_PUBLIC_KEY || !process.env.WEB_PUSH_PRIVATE_KEY) {
    return null;
  }

  try {
    const webpush = require('web-push');
    webpush.setVapidDetails(
      process.env.WEB_PUSH_SUBJECT || 'mailto:kontakt@perfectmorning.dev',
      process.env.WEB_PUSH_PUBLIC_KEY,
      process.env.WEB_PUSH_PRIVATE_KEY
    );
    return webpush;
  } catch (error) {
    console.error('web-push dependency mangler eller kunne ikke lastes:', error);
    return null;
  }
};

let apnProvider = null;
let apnProviderKey = null;

const getApnProvider = () => {
  const key = process.env.APNS_PRIVATE_KEY;
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  if (!key || !keyId || !teamId) return null;

  const cacheKey = `${keyId}:${teamId}:${process.env.APNS_PRODUCTION !== 'false'}`;
  if (apnProvider && apnProviderKey === cacheKey) return apnProvider;

  try {
    const apn = require('@parse/node-apn');
    apnProvider = new apn.Provider({
      token: {
        key: key.includes('\\n') ? key.replace(/\\n/g, '\n') : key,
        keyId,
        teamId
      },
      production: process.env.APNS_PRODUCTION !== 'false'
    });
    apnProviderKey = cacheKey;
    return apnProvider;
  } catch (error) {
    console.error('APNs-klient kunne ikke lastes:', error);
    return null;
  }
};

const extractApnsDeviceToken = (subscription) => {
  if (typeof subscription?.deviceToken === 'string' && subscription.deviceToken.trim()) {
    return subscription.deviceToken.trim().replace(/\s+/g, '');
  }
  const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint : '';
  if (endpoint.startsWith(APNS_ENDPOINT_PREFIX)) {
    return endpoint.slice(APNS_ENDPOINT_PREFIX.length).replace(/\s+/g, '');
  }
  return '';
};

const sendWebPushNotifications = async (sql, subscriptions, payload) => {
  const webpush = getWebPushClient();
  if (!webpush || !subscriptions.length) return;

  const body = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url,
    tag: payload.tag,
    kind: payload.kind,
    tab: payload.tab,
    clientId: payload.clientId,
    clientName: payload.clientName,
    icon: payload.icon,
    badge: payload.badgeIcon,
    unreadTotal: payload.unreadTotal
  });

  await Promise.allSettled(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth
        }
      }, body);
    } catch (error) {
      const statusCode = error?.statusCode;
      console.error('Web push sending feilet:', statusCode || error?.message || error);
      if (statusCode === 404 || statusCode === 410) {
        await sql`DELETE FROM push_subscriptions WHERE endpoint = ${subscription.endpoint}`;
      }
    }
  }));
};

const sendApnsNotifications = async (sql, subscriptions, payload, { provider = getApnProvider() } = {}) => {
  if (!provider || !subscriptions.length) return;

  const apn = require('@parse/node-apn');
  const topic = process.env.APNS_BUNDLE_ID || 'no.jnmcoaching.app';

  await Promise.allSettled(subscriptions.map(async (subscription) => {
    const deviceToken = extractApnsDeviceToken(subscription);
    if (!deviceToken) return;

    const note = new apn.Notification();
    note.topic = topic;
    note.pushType = 'alert';
    note.priority = 10;
    note.expiry = Math.floor(Date.now() / 1000) + 3600;
    if (payload.unreadTotal !== undefined) note.badge = payload.unreadTotal;
    note.sound = 'default';
    note.alert = {
      title: payload.title,
      body: payload.body
    };
    note.payload = {
      ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
      ...(payload.tab !== undefined ? { tab: payload.tab } : {}),
      ...(payload.clientId !== undefined ? { clientId: payload.clientId } : {}),
      ...(payload.clientName !== undefined ? { clientName: payload.clientName } : {}),
      url: payload.url,
      tag: payload.tag,
      ...(payload.unreadTotal !== undefined ? { unreadTotal: payload.unreadTotal } : {})
    };
    if (payload.tag) note.threadId = payload.tag;
    if (payload.kind === 'plan-update' && payload.tag) note.collapseId = payload.tag;

    try {
      const result = await provider.send(note, deviceToken);
      const failed = result?.failed || [];
      for (const failure of failed) {
        const status = failure?.status;
        const reason = failure?.response?.reason || failure?.error?.message || 'unknown';
        console.error('APNs sending feilet:', status || reason);
        if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
          await sql`DELETE FROM push_subscriptions WHERE endpoint = ${subscription.endpoint}`;
        }
      }
    } catch (error) {
      console.error('APNs sending feilet:', error?.message || error);
    }
  }));
};

const selectActiveCoachSubscriptions = (sql) => sql`
  SELECT ps.endpoint, ps.p256dh, ps.auth, ps.platform
  FROM push_subscriptions ps
  INNER JOIN users u ON u.id = ps.user_id
  WHERE u.role = 'coach' AND COALESCE(u.is_archived, false) = false
`;

const sendCoachApnsAlert = (sql, payload) => runPushWithTimeout(async () => {
  const subscriptions = await selectActiveCoachSubscriptions(sql);
  const iosSubscriptions = subscriptions.filter((row) => row.platform === 'ios');
  await sendApnsNotifications(sql, iosSubscriptions, payload);
});

const sendCoachPushNotifications = async (sql, { athleteId, athleteName, unreadCount, unreadTotal }) => {
  try {
    const subscriptions = await selectActiveCoachSubscriptions(sql);
    if (!subscriptions.length) return;

    const payload = buildCoachPushPayload({ athleteId, athleteName, unreadCount, unreadTotal });
    const webSubscriptions = subscriptions.filter((row) => (row.platform || 'web') !== 'ios');
    const iosSubscriptions = subscriptions.filter((row) => row.platform === 'ios');

    await Promise.all([
      sendWebPushNotifications(sql, webSubscriptions, payload),
      sendApnsNotifications(sql, iosSubscriptions, payload)
    ]);
  } catch (error) {
    console.error('Kunne ikke sende coach-pushvarsler:', error);
  }
};

const buildCoachBadgeSyncPayload = (unreadTotal) => ({
  type: 'badge-sync',
  unreadTotal: Math.max(0, Number(unreadTotal) || 0),
  tag: 'coach-badge-sync'
});

const sendWebBadgeSync = async (sql, subscriptions, unreadTotal) => {
  const webpush = getWebPushClient();
  if (!webpush || !subscriptions.length) return;

  const payload = buildCoachBadgeSyncPayload(unreadTotal);
  const body = JSON.stringify(payload);

  await Promise.allSettled(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        keys: {
          p256dh: subscription.p256dh,
          auth: subscription.auth
        }
      }, body);
    } catch (error) {
      const statusCode = error?.statusCode;
      console.error('Web badge-sync feilet:', statusCode || error?.message || error);
      if (statusCode === 404 || statusCode === 410) {
        await sql`DELETE FROM push_subscriptions WHERE endpoint = ${subscription.endpoint}`;
      }
    }
  }));
};

const sendApnsBadgeSync = async (sql, subscriptions, unreadTotal) => {
  const provider = getApnProvider();
  if (!provider || !subscriptions.length) return;

  const apn = require('@parse/node-apn');
  const topic = process.env.APNS_BUNDLE_ID || 'no.jnmcoaching.app';
  const badge = Math.max(0, Number(unreadTotal) || 0);

  await Promise.allSettled(subscriptions.map(async (subscription) => {
    const deviceToken = extractApnsDeviceToken(subscription);
    if (!deviceToken) return;

    // Badge-only: oppdater app-ikonet uten banner/lyd etter at coach har lest.
    const note = new apn.Notification();
    note.topic = topic;
    note.pushType = 'alert';
    note.priority = 5;
    note.expiry = Math.floor(Date.now() / 1000) + 3600;
    note.badge = badge;
    note.payload = buildCoachBadgeSyncPayload(badge);
    note.contentAvailable = 1;

    try {
      const result = await provider.send(note, deviceToken);
      const failed = result?.failed || [];
      for (const failure of failed) {
        const status = failure?.status;
        const reason = failure?.response?.reason || failure?.error?.message || 'unknown';
        console.error('APNs badge-sync feilet:', status || reason);
        if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
          await sql`DELETE FROM push_subscriptions WHERE endpoint = ${subscription.endpoint}`;
        }
      }
    } catch (error) {
      console.error('APNs badge-sync feilet:', error?.message || error);
    }
  }));
};

const syncCoachAppBadge = async (sql, unreadTotal) => {
  try {
    const subscriptions = await selectActiveCoachSubscriptions(sql);
    if (!subscriptions.length) return;

    const webSubscriptions = subscriptions.filter((row) => (row.platform || 'web') !== 'ios');
    const iosSubscriptions = subscriptions.filter((row) => row.platform === 'ios');

    await Promise.all([
      sendWebBadgeSync(sql, webSubscriptions, unreadTotal),
      sendApnsBadgeSync(sql, iosSubscriptions, unreadTotal)
    ]);
  } catch (error) {
    console.error('Kunne ikke synke coach-app-badge:', error);
  }
};

module.exports = {
  APNS_ENDPOINT_PREFIX,
  normalizeEndpoint,
  normalizeSubscription,
  buildCoachPushPayload,
  buildCoachBadgeSyncPayload,
  extractApnsDeviceToken,
  getWebPushClient,
  runPushWithTimeout,
  sendApnsNotifications,
  sendCoachApnsAlert,
  sendCoachPushNotifications,
  sendWebPushNotifications,
  syncCoachAppBadge
};
