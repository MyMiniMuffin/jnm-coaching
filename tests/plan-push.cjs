const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const jwt = require('jsonwebtoken');

process.env.NETLIFY_DATABASE_URL = 'mock';
process.env.JWT_SECRET = 'test-secret-only';

const {
  SETTLE_MS,
  MAX_WAIT_MS,
  COOLDOWN_MS,
  buildPlanPushPayload,
  computeNextQueueState,
  enqueuePlanPush,
  flushDuePlanPushes,
  isStoredPlanEmpty
} = require('../netlify/functions/plan-push');
const { createCoachService } = require('../coach-api/service');
const { createFakeDb } = require('./fixtures/coach-fake-db.cjs');

// --- Fake SQL for data.js trigger tests ---

let dataState;
let dataQueries;

const resetDataState = () => {
  dataQueries = [];
  dataState = {
    users: {
      1: { id: 1, role: 'coach', is_archived: false, password_changed_at: null },
      5: {
        id: 5,
        role: 'athlete',
        name: 'Ada',
        is_archived: false,
        diet_plan: '',
        workout_plan: '',
        step_goal: null,
        total_weeks: 12,
        start_date: null,
        is_paused: false,
        paused_at: null,
        current_period_id: null,
        starting_weight: null,
        password_changed_at: null
      }
    },
    enqueued: []
  };
};
resetDataState();

const dataSql = async (strings, ...values) => {
  const text = strings.join('?');
  dataQueries.push({ strings: [...strings], text, values });

  if (text.includes('SELECT role, is_archived')) {
    const user = dataState.users[values[0]];
    return user ? [user] : [];
  }
  if (text.includes('SELECT password_changed_at FROM users')) {
    const user = dataState.users[values[0]];
    return user ? [{ password_changed_at: user.password_changed_at }] : [];
  }
  if (text.includes('SELECT diet_plan, workout_plan, step_goal')) {
    const user = dataState.users[values[0]];
    return user ? [user] : [];
  }
  if (text.includes('FROM coaching_periods') || text.includes('FROM gallery_images') || text.includes('FROM checkins')) {
    return [];
  }
  if (text.includes('WITH prev AS') && text.includes('UPDATE users SET')) {
    const userId = values[0];
    const [
      ,
      hasDiet, dietVal,
      hasWorkout, workoutVal,
      hasStepGoal, stepGoalVal,
      hasTotalWeeks, totalWeeksVal,
      hasStartDate, startDateVal
    ] = values;
    const user = dataState.users[userId];
    if (!user) return [];
    const prevDietPlan = user.diet_plan;
    const prevWorkoutPlan = user.workout_plan;
    if (hasDiet) user.diet_plan = dietVal;
    if (hasWorkout) user.workout_plan = workoutVal;
    if (hasStepGoal) user.step_goal = stepGoalVal;
    if (hasTotalWeeks) user.total_weeks = totalWeeksVal;
    if (hasStartDate) {
      user.start_date = startDateVal;
      user.is_paused = false;
      user.paused_at = null;
    }
    return [{
      prevDietPlan,
      prevWorkoutPlan,
      dietChanged: prevDietPlan !== user.diet_plan,
      workoutChanged: prevWorkoutPlan !== user.workout_plan
    }];
  }
  if (text.includes('INSERT INTO plan_push_queue')) {
    const [userId, planType, , wasEmpty] = values;
    dataState.enqueued.push({ userId, planType, wasEmpty });
    return [];
  }
  throw new Error(`Unexpected data.js query: ${text}`);
};

const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === '@neondatabase/serverless') return { neon: () => dataSql };
  return originalLoad.call(this, name, ...args);
};
delete require.cache[require.resolve('../netlify/functions/data')];
const { handler: dataHandler } = require('../netlify/functions/data');
Module._load = originalLoad;

beforeEach(resetDataState);

const coachAuth = () => ({
  authorization: `Bearer ${jwt.sign({ userId: 1, role: 'coach' }, process.env.JWT_SECRET)}`
});
const athleteAuth = (id = 5) => ({
  authorization: `Bearer ${jwt.sign({ userId: id, role: 'athlete' }, process.env.JWT_SECRET)}`
});

// --- Trigger tests ---

test('data.js GET returns stepGoalSet false when step_goal is null and true when set', async () => {
  const unsetRes = await dataHandler({
    httpMethod: 'GET',
    queryStringParameters: { id: '5' },
    headers: athleteAuth(5)
  });
  assert.equal(unsetRes.statusCode, 200);
  const unsetBody = JSON.parse(unsetRes.body);
  assert.equal(unsetBody.stepGoal, 10000);
  assert.equal(unsetBody.stepGoalSet, false);

  dataState.users[5].step_goal = 8500;
  const setRes = await dataHandler({
    httpMethod: 'GET',
    queryStringParameters: { id: '5' },
    headers: athleteAuth(5)
  });
  const setBody = JSON.parse(setRes.body);
  assert.equal(setBody.stepGoal, 8500);
  assert.equal(setBody.stepGoalSet, true);
});

test('data.js plan_update enqueues exactly one diet row when diet plan changes', async () => {
  const res = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: 'Frokost: havregryn' } })
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(dataState.enqueued, [{ userId: 5, planType: 'diet', wasEmpty: true }]);
});

test('data.js plan_update with unchanged plan or step-goal-only update enqueues nothing', async () => {
  dataState.users[5].diet_plan = 'Frokost: havregryn';

  const samePlanRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: 'Frokost: havregryn' } })
  });
  assert.equal(samePlanRes.statusCode, 200);
  assert.deepEqual(dataState.enqueued, []);

  const stepGoalRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { stepGoal: 12000, totalWeeks: 16 } })
  });
  assert.equal(stepGoalRes.statusCode, 200);
  assert.deepEqual(dataState.enqueued, []);
});

test('data.js plan_update SQL joins prev via FROM prev with direct prev.* RETURNING columns and handles transitions', async () => {
  // 1. Empty -> non-empty: captures exact SQL and parameters, enqueues with wasEmpty: true.
  const emptyToFilledRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: 'Frokost: havregryn' } })
  });
  assert.equal(emptyToFilledRes.statusCode, 200);

  const updateQuery = dataQueries.find((q) => q.text.includes('UPDATE users SET'));
  assert.ok(updateQuery, 'expected plan_update UPDATE query');
  const sqlText = updateQuery.text;
  const returningIndex = sqlText.search(/\bRETURNING\b/i);
  assert.ok(returningIndex > 0, 'expected RETURNING clause');
  const beforeReturning = sqlText.slice(0, returningIndex);
  const returningClause = sqlText.slice(returningIndex);

  assert.match(
    beforeReturning,
    /WITH\s+prev\s+AS\s*\(\s*SELECT\s+id,\s*diet_plan,\s*workout_plan\s+FROM\s+users\s+WHERE\s+id\s*=\s*\?\s+FOR\s+UPDATE\s*\)/i
  );
  assert.match(beforeReturning, /UPDATE\s+users\s+SET[\s\S]*\bFROM\s+prev\s+WHERE\s+users\.id\s*=\s*prev\.id\s*$/i);
  assert.match(beforeReturning, /diet_plan\s*=\s*CASE\s+WHEN\s+\?\s+THEN\s+\?\s+ELSE\s+users\.diet_plan\s+END/i);
  assert.match(beforeReturning, /workout_plan\s*=\s*CASE\s+WHEN\s+\?\s+THEN\s+\?\s+ELSE\s+users\.workout_plan\s+END/i);

  assert.match(returningClause, /prev\.diet_plan\s+AS\s+"prevDietPlan"/i);
  assert.match(returningClause, /prev\.workout_plan\s+AS\s+"prevWorkoutPlan"/i);
  assert.match(returningClause, /\(prev\.diet_plan\s+IS\s+DISTINCT\s+FROM\s+users\.diet_plan\)\s+AS\s+"dietChanged"/i);
  assert.match(returningClause, /\(prev\.workout_plan\s+IS\s+DISTINCT\s+FROM\s+users\.workout_plan\)\s+AS\s+"workoutChanged"/i);
  assert.doesNotMatch(returningClause, /\bSELECT\b/i);

  assert.deepEqual(updateQuery.values, [
    5,
    true, 'Frokost: havregryn',
    false, null,
    false, null,
    false, null,
    false, null,
    false,
    false
  ]);
  assert.deepEqual(dataState.enqueued, [{ userId: 5, planType: 'diet', wasEmpty: true }]);

  // 2. Unchanged non-empty plan -> no enqueue.
  dataState.enqueued.length = 0;
  const unchangedRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: 'Frokost: havregryn' } })
  });
  assert.equal(unchangedRes.statusCode, 200);
  assert.deepEqual(dataState.enqueued, []);

  // 3. Non-empty -> empty -> enqueue with wasEmpty: false.
  const clearedRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: '' } })
  });
  assert.equal(clearedRes.statusCode, 200);
  assert.deepEqual(dataState.enqueued, [{ userId: 5, planType: 'diet', wasEmpty: false }]);
});

test('coach-api plan write enqueues only when it actually writes a change', async () => {
  const db = createFakeDb();
  const service = createCoachService(db.sql);
  const key = { id: 1, name: 'grok' };

  // No semantic change (same content as fixture) -> nothing enqueued.
  const noChange = await service.updateMealPlan(
    5,
    'replace',
    { plans: [{ id: 'original', name: 'Matplan', text: 'Frokost: havregryn\nLunsj: kylling' }] },
    { key }
  );
  assert.equal(noChange.changed, false);
  assert.equal(noChange.saved, false);
  assert.deepEqual(db.state.planPushQueue, []);

  // dryRun -> nothing enqueued.
  const dry = await service.updateTrainingProgram(
    5,
    'replace',
    { plans: [{ name: 'Treningsplan', sections: [{ title: 'Dag 1', items: ['Knebøy: 4 x 6'] }] }], dryRun: true },
    { key }
  );
  assert.equal(dry.saved, false);
  assert.deepEqual(db.state.planPushQueue, []);

  // Real workout write (was empty) -> enqueues one workout row with wasEmpty: true.
  const written = await service.updateTrainingProgram(
    5,
    'replace',
    { plans: [{ name: 'Treningsplan', sections: [{ title: 'Dag 1', items: ['Knebøy: 4 x 6'] }] }] },
    { key }
  );
  assert.equal(written.saved, true);
  assert.deepEqual(db.state.planPushQueue, [{ userId: 5, planType: 'workout', wasEmpty: true }]);
});

test('data.js plan_update enqueues with wasEmpty false when clearing a non-empty plan, and ignores empty-to-empty', async () => {
  dataState.users[5].diet_plan = 'Frokost: havregryn';
  dataState.users[5].workout_plan = 'Knebøy 4x6';

  const clearDietRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({ userId: 5, type: 'plan_update', data: { dietPlan: '' } })
  });
  assert.equal(clearDietRes.statusCode, 200);

  const clearWorkoutRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({
      userId: 5,
      type: 'plan_update',
      data: {
        workoutPlan: JSON.stringify({
          format: 'jnm-workout-plans',
          version: 1,
          plans: [{ id: 'original', name: 'Treningsplan', content: '' }]
        })
      }
    })
  });
  assert.equal(clearWorkoutRes.statusCode, 200);

  assert.deepEqual(dataState.enqueued, [
    { userId: 5, planType: 'diet', wasEmpty: false },
    { userId: 5, planType: 'workout', wasEmpty: false }
  ]);
  assert.equal(buildPlanPushPayload('diet', false).title, 'Matplanen din er oppdatert');
  assert.equal(buildPlanPushPayload('workout', false).title, 'Treningsplanen din er oppdatert');

  // Empty -> semantically empty wrapper does not enqueue.
  dataState.enqueued.length = 0;
  const emptyToEmptyRes = await dataHandler({
    httpMethod: 'POST',
    headers: coachAuth(),
    body: JSON.stringify({
      userId: 5,
      type: 'plan_update',
      data: {
        dietPlan: JSON.stringify({
          format: 'jnm-diet-plans',
          version: 1,
          plans: [{ id: 'original', name: 'Matplan', content: '' }]
        })
      }
    })
  });
  assert.equal(emptyToEmptyRes.statusCode, 200);
  assert.deepEqual(dataState.enqueued, []);
});

test('coach-api clearing a non-empty plan to empty enqueues with wasEmpty false', async () => {
  const db = createFakeDb();
  const service = createCoachService(db.sql);
  const key = { id: 1, name: 'grok' };

  const cleared = await service.updateMealPlan(
    5,
    'replace',
    { plans: [{ id: 'original', name: 'Matplan', text: '' }] },
    { key }
  );
  assert.equal(cleared.changed, true);
  assert.equal(cleared.saved, true);
  assert.deepEqual(db.state.planPushQueue, [{ userId: 5, planType: 'diet', wasEmpty: false }]);
  assert.equal(buildPlanPushPayload('diet', false).title, 'Matplanen din er oppdatert');
});

// --- Coalescing & delivery tests ---

const createQueueFakeSql = () => {
  let nowMs = Date.parse('2026-12-11T10:00:00.000Z');
  const queue = new Map();
  const users = {
    1: { id: 1, role: 'coach', is_archived: false },
    5: { id: 5, role: 'athlete', is_archived: false },
    6: { id: 6, role: 'athlete', is_archived: true },
    7: { id: 7, role: 'athlete', is_archived: false }
  };
  const subscriptions = [
    { user_id: 1, endpoint: 'https://push.test/coach', p256dh: 'c1', auth: 'c2', platform: 'web' },
    { user_id: 5, endpoint: 'https://push.test/ada-web', p256dh: 'a1', auth: 'a2', platform: 'web' },
    { user_id: 5, endpoint: `apns:${'a'.repeat(64)}`, p256dh: null, auth: null, platform: 'ios' },
    { user_id: 6, endpoint: 'https://push.test/archived', p256dh: 'x1', auth: 'x2', platform: 'web' },
    { user_id: 7, endpoint: 'https://push.test/other', p256dh: 'o1', auth: 'o2', platform: 'web' }
  ];
  const queries = [];

  const sql = async (strings, ...values) => {
    const text = strings.join('?');
    queries.push({ text, values });

    if (text.includes('INSERT INTO plan_push_queue')) {
      const [userId, planType, , wasEmpty] = values;
      const key = `${userId}:${planType}`;
      const existing = queue.get(key) || null;
      const next = computeNextQueueState({ now: nowMs, existing, wasEmpty });
      queue.set(key, {
        user_id: userId,
        plan_type: planType,
        pending_since: next.pending_since,
        due_at: next.due_at,
        is_new: next.is_new,
        last_sent_at: existing?.last_sent_at ?? null
      });
      return [];
    }

    if (text.includes('WITH due AS') && text.includes('UPDATE plan_push_queue')) {
      const claimed = [];
      for (const row of queue.values()) {
        if (row.due_at && row.due_at.getTime() <= nowMs) {
          const oldIsNew = row.is_new;
          row.pending_since = null;
          row.due_at = null;
          row.last_sent_at = new Date(nowMs);
          row.is_new = false;
          claimed.push({ user_id: row.user_id, plan_type: row.plan_type, isNew: oldIsNew });
        }
      }
      return claimed;
    }

    if (text.includes('FROM push_subscriptions ps') && text.includes('WHERE ps.user_id =')) {
      const targetUserId = values[0];
      return subscriptions.filter((sub) => {
        const user = users[sub.user_id];
        return sub.user_id === targetUserId && user?.role === 'athlete' && !user.is_archived;
      });
    }

    throw new Error(`Unexpected queue query: ${text}`);
  };

  return {
    sql,
    queue,
    queries,
    getNow: () => nowMs,
    advanceMs: (ms) => { nowMs += ms; }
  };
};

test('burst of 5 enqueues coalesces into one claimed row and one send; second flush sends nothing', async () => {
  const fake = createQueueFakeSql();
  const webDeliveries = [];
  const apnsDeliveries = [];
  const deps = {
    sendWeb: async (_sql, subs, payload) => { if (subs.length) webDeliveries.push({ subs, payload }); },
    sendApns: async (_sql, subs, payload) => { if (subs.length) apnsDeliveries.push({ subs, payload }); },
    runWithTimeout: async (fn) => fn()
  };

  for (let i = 0; i < 5; i += 1) {
    await enqueuePlanPush(fake.sql, { userId: 5, planType: 'diet', wasEmpty: i === 0 });
    fake.advanceMs(20_000);
  }

  // Before settle finishes: nothing is due yet.
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 0);
  assert.equal(webDeliveries.length, 0);
  assert.equal(apnsDeliveries.length, 0);

  // After settle finishes: one row claimed and delivered only to athlete 5.
  fake.advanceMs(SETTLE_MS);
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 1);
  assert.equal(webDeliveries.length, 1);
  assert.equal(apnsDeliveries.length, 1);
  assert.deepEqual(webDeliveries[0].subs.map((s) => s.endpoint), ['https://push.test/ada-web']);
  assert.deepEqual(apnsDeliveries[0].subs.map((s) => s.endpoint), [`apns:${'a'.repeat(64)}`]);
  assert.equal(webDeliveries[0].payload.title, 'Ny matplan er klar');
  assert.equal(webDeliveries[0].payload.tab, 'diet');

  // Flushing twice in a row sends nothing the second time.
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 0);
  assert.equal(webDeliveries.length, 1);
  assert.equal(apnsDeliveries.length, 1);
});

test('new edit within COOLDOWN is due no earlier than last_sent_at + COOLDOWN', async () => {
  const fake = createQueueFakeSql();
  const sent = [];
  const deps = {
    sendWeb: async (_sql, subs, payload) => { if (subs.length) sent.push(payload); },
    sendApns: async () => {},
    runWithTimeout: async (fn) => fn()
  };

  await enqueuePlanPush(fake.sql, { userId: 5, planType: 'workout', wasEmpty: true });
  fake.advanceMs(SETTLE_MS);
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 1);
  const lastSentAt = fake.getNow();
  assert.equal(sent[0].title, 'Treningsplanen din er klar');

  // Edit 1 minute later -> settle would be +3m, but COOLDOWN holds it until +10m.
  fake.advanceMs(60_000);
  await enqueuePlanPush(fake.sql, { userId: 5, planType: 'workout', wasEmpty: false });
  const row = fake.queue.get('5:workout');
  assert.equal(row.due_at.getTime(), lastSentAt + COOLDOWN_MS);
  assert.equal(row.is_new, false);

  // At +9m from send (still within cooldown): not due.
  fake.advanceMs(8 * 60_000);
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 0);

  // At +10m from send (cooldown elapsed): sends "updated" copy.
  fake.advanceMs(60_000);
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 1);
  assert.equal(sent[1].title, 'Treningsplanen din er oppdatert');
});

test('MAX_WAIT caps the delay during a long editing session', () => {
  const start = Date.parse('2026-12-11T10:00:00.000Z');
  let state = computeNextQueueState({ now: start, existing: null, wasEmpty: true });
  assert.equal(state.due_at.getTime(), start + SETTLE_MS);
  assert.equal(state.is_new, true);

  // Keep editing every 90 seconds past MAX_WAIT.
  for (let elapsed = 90_000; elapsed <= MAX_WAIT_MS; elapsed += 90_000) {
    state = computeNextQueueState({ now: start + elapsed, existing: state, wasEmpty: false });
  }
  assert.equal(state.pending_since.getTime(), start);
  assert.equal(state.due_at.getTime(), start + MAX_WAIT_MS);
  assert.equal(state.is_new, true);
});

test('flush never delivers to archived athletes or coaches', async () => {
  const fake = createQueueFakeSql();
  const sent = [];
  const deps = {
    sendWeb: async (_sql, subs, payload) => { if (subs.length) sent.push({ subs, payload }); },
    sendApns: async (_sql, subs, payload) => { if (subs.length) sent.push({ subs, payload }); },
    runWithTimeout: async (fn) => fn()
  };

  await enqueuePlanPush(fake.sql, { userId: 6, planType: 'diet', wasEmpty: false });
  await enqueuePlanPush(fake.sql, { userId: 1, planType: 'diet', wasEmpty: false });
  fake.advanceMs(SETTLE_MS);
  assert.equal(await flushDuePlanPushes(fake.sql, deps), 0);
  assert.deepEqual(sent, []);
});

test('buildPlanPushPayload covers (diet|workout) x (new|updated) without clientId', () => {
  const cases = [
    ['diet', true, 'Ny matplan er klar', 'Trykk for å se den.', 'diet', '/app/?tab=diet', 'plan-diet'],
    ['diet', false, 'Matplanen din er oppdatert', 'Trykk for å se hva som er nytt.', 'diet', '/app/?tab=diet', 'plan-diet'],
    ['workout', true, 'Treningsplanen din er klar', 'Trykk for å se den.', 'workout', '/app/?tab=workout', 'plan-workout'],
    ['workout', false, 'Treningsplanen din er oppdatert', 'Trykk for å se hva som er nytt.', 'workout', '/app/?tab=workout', 'plan-workout']
  ];
  for (const [planType, isNew, title, body, tab, url, tag] of cases) {
    const payload = buildPlanPushPayload(planType, isNew);
    assert.equal(payload.title, title);
    assert.equal(payload.body, body);
    assert.equal(payload.kind, 'plan-update');
    assert.equal(payload.tab, tab);
    assert.equal(payload.url, url);
    assert.equal(payload.tag, tag);
    assert.equal('clientId' in payload, false);
  }
});

test('claimDuePlanPushes is a single atomic SQL statement and migration 017 is one statement', () => {
  const planPushSource = fs.readFileSync(path.join(__dirname, '../netlify/functions/plan-push.js'), 'utf8');
  assert.match(planPushSource, /FOR UPDATE SKIP LOCKED[\s\S]*UPDATE plan_push_queue[\s\S]*RETURNING/);

  const migration = fs.readFileSync(path.join(__dirname, '../migrations/017_plan_push_queue.sql'), 'utf8');
  const statements = migration.split(';').filter((part) => part.trim());
  assert.equal(statements.length, 1);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS plan_push_queue/);
  assert.match(migration, /PRIMARY KEY \(user_id, plan_type\)/);
});

test('isStoredPlanEmpty matches empty JSON collections and non-empty plans', () => {
  assert.equal(isStoredPlanEmpty('', 'diet'), true);
  assert.equal(isStoredPlanEmpty(null, 'workout'), true);
  assert.equal(isStoredPlanEmpty(JSON.stringify({
    format: 'jnm-diet-plans',
    version: 1,
    plans: [{ id: 'original', name: 'Matplan', content: '' }]
  }), 'diet'), true);
  assert.equal(isStoredPlanEmpty(JSON.stringify({
    format: 'jnm-diet-plans',
    version: 1,
    plans: [{ id: 'original', name: 'Matplan', content: JSON.stringify({ format: 'jnm-plan', version: 3, sections: [] }) }]
  }), 'diet'), true);
  assert.equal(isStoredPlanEmpty(JSON.stringify({
    format: 'jnm-diet-plans',
    version: 1,
    plans: [{ id: 'original', name: 'Matplan', content: JSON.stringify({ format: 'jnm-plan', version: 3, sections: [{ title: 'Frokost', items: [] }] }) }]
  }), 'diet'), false);
});
