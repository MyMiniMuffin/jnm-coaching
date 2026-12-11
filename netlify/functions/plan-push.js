const {
  runPushWithTimeout,
  sendApnsNotifications,
  sendWebPushNotifications
} = require('./push-delivery');

const SETTLE_MS = 2 * 60 * 1000;
const MAX_WAIT_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 10 * 60 * 1000;

const SETTLE_SECONDS = SETTLE_MS / 1000;
const MAX_WAIT_SECONDS = MAX_WAIT_MS / 1000;
const COOLDOWN_SECONDS = COOLDOWN_MS / 1000;

const PLAN_PUSH_META = {
  diet: {
    tab: 'diet',
    collectionFormat: 'jnm-diet-plans',
    new: {
      title: 'Ny matplan er klar',
      body: 'Trykk for å se den.'
    },
    updated: {
      title: 'Matplanen din er oppdatert',
      body: 'Trykk for å se hva som er nytt.'
    }
  },
  workout: {
    tab: 'workout',
    collectionFormat: 'jnm-workout-plans',
    new: {
      title: 'Treningsplanen din er klar',
      body: 'Trykk for å se den.'
    },
    updated: {
      title: 'Treningsplanen din er oppdatert',
      body: 'Trykk for å se hva som er nytt.'
    }
  }
};

const isPlanContentEmpty = (content) => {
  if (!content || !String(content).trim()) return true;
  try {
    const parsed = JSON.parse(content);
    if (parsed?.format === 'jnm-plan' && Array.isArray(parsed.sections)) {
      return parsed.sections.length === 0;
    }
  } catch {
    // Eldre planer lagret som ren tekst eller Markdown.
  }
  return false;
};

const isStoredPlanEmpty = (raw, planType) => {
  const meta = PLAN_PUSH_META[planType];
  if (!meta) return true;
  if (!raw || !String(raw).trim()) return true;
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.format === meta.collectionFormat && Array.isArray(parsed.plans)) {
      return parsed.plans.every((plan) => isPlanContentEmpty(plan?.content));
    }
  } catch {
    // Enkeltplan eller ren tekst.
  }
  return isPlanContentEmpty(raw);
};

const computeNextQueueState = ({ now, existing = null, wasEmpty = false }) => {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const isPending = existing?.pending_since != null;
  const pendingSinceMs = isPending ? new Date(existing.pending_since).getTime() : nowMs;
  const lastSentMs = existing?.last_sent_at != null ? new Date(existing.last_sent_at).getTime() : -Infinity;
  const settledDue = Math.min(nowMs + SETTLE_MS, pendingSinceMs + MAX_WAIT_MS);
  const dueAtMs = Math.max(settledDue, lastSentMs + COOLDOWN_MS);
  return {
    pending_since: new Date(pendingSinceMs),
    due_at: new Date(dueAtMs),
    is_new: Boolean((isPending ? existing.is_new : false) || wasEmpty)
  };
};

const buildPlanPushPayload = (planType, isNew) => {
  const meta = PLAN_PUSH_META[planType];
  if (!meta) return null;
  const copy = isNew ? meta.new : meta.updated;
  return {
    title: copy.title,
    body: copy.body,
    kind: 'plan-update',
    tab: meta.tab,
    url: `/app/?tab=${meta.tab}`,
    tag: `plan-${planType}`,
    icon: '/icon-192.png',
    badgeIcon: '/icon-192.png'
  };
};

const enqueuePlanPush = async (sql, { userId, planType, wasEmpty = false }) => {
  if (!PLAN_PUSH_META[planType]) return;
  await sql`
    INSERT INTO plan_push_queue (user_id, plan_type, pending_since, due_at, is_new)
    VALUES (
      ${userId},
      ${planType},
      NOW(),
      NOW() + make_interval(secs => ${SETTLE_SECONDS}),
      ${Boolean(wasEmpty)}
    )
    ON CONFLICT (user_id, plan_type)
    DO UPDATE SET
      pending_since = COALESCE(plan_push_queue.pending_since, NOW()),
      due_at = GREATEST(
        LEAST(
          NOW() + make_interval(secs => ${SETTLE_SECONDS}),
          COALESCE(plan_push_queue.pending_since, NOW()) + make_interval(secs => ${MAX_WAIT_SECONDS})
        ),
        COALESCE(plan_push_queue.last_sent_at + make_interval(secs => ${COOLDOWN_SECONDS}), '-infinity'::timestamptz)
      ),
      is_new = (plan_push_queue.pending_since IS NOT NULL AND plan_push_queue.is_new) OR EXCLUDED.is_new
  `;
};

const claimDuePlanPushes = (sql) => sql`
  WITH due AS (
    SELECT user_id, plan_type, is_new
    FROM plan_push_queue
    WHERE due_at <= NOW()
    FOR UPDATE SKIP LOCKED
  )
  UPDATE plan_push_queue q
  SET
    pending_since = NULL,
    due_at = NULL,
    last_sent_at = NOW(),
    is_new = false
  FROM due
  WHERE q.user_id = due.user_id
    AND q.plan_type = due.plan_type
  RETURNING q.user_id, q.plan_type, due.is_new AS "isNew"
`;

const selectActiveAthleteSubscriptions = (sql, userId) => sql`
  SELECT ps.endpoint, ps.p256dh, ps.auth, ps.platform
  FROM push_subscriptions ps
  INNER JOIN users u ON u.id = ps.user_id
  WHERE ps.user_id = ${userId}
    AND u.role = 'athlete'
    AND COALESCE(u.is_archived, false) = false
`;

// Claim-then-send is at-most-once: a crash between claim and send drops that push rather than duplicating it.
const flushDuePlanPushes = async (sql, {
  sendWeb = sendWebPushNotifications,
  sendApns = sendApnsNotifications,
  runWithTimeout = runPushWithTimeout
} = {}) => {
  const claimed = await claimDuePlanPushes(sql);
  if (!claimed.length) return 0;

  let sentCount = 0;
  for (const row of claimed) {
    const payload = buildPlanPushPayload(row.plan_type, Boolean(row.isNew ?? row.is_new));
    if (!payload) continue;
    const subscriptions = await selectActiveAthleteSubscriptions(sql, row.user_id);
    if (!subscriptions.length) continue;

    const webSubscriptions = subscriptions.filter((sub) => (sub.platform || 'web') !== 'ios');
    const iosSubscriptions = subscriptions.filter((sub) => sub.platform === 'ios');

    await runWithTimeout(() => Promise.all([
      sendWeb(sql, webSubscriptions, payload),
      sendApns(sql, iosSubscriptions, payload)
    ]));
    sentCount += 1;
  }

  return sentCount;
};

module.exports = {
  SETTLE_MS,
  MAX_WAIT_MS,
  COOLDOWN_MS,
  PLAN_PUSH_META,
  isStoredPlanEmpty,
  computeNextQueueState,
  buildPlanPushPayload,
  enqueuePlanPush,
  claimDuePlanPushes,
  selectActiveAthleteSubscriptions,
  flushDuePlanPushes
};
