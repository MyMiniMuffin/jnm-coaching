const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { neon } = require('@neondatabase/serverless');

async function main() {
  if (process.env.CONTEXT !== 'production') {
    console.log('Database migration: skipped outside production deployment.');
    return;
  }
  if (!process.env.NETLIFY_DATABASE_URL) throw new Error('Missing database configuration');
  const sql = neon(process.env.NETLIFY_DATABASE_URL);
  const migration = readFileSync(join(__dirname, '../migrations/003_require_password_change.sql'), 'utf8');
  await sql.query(migration);
  const columns = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users'
      AND column_name = 'must_change_password' AND data_type = 'boolean'
      AND is_nullable = 'NO'
  `;
  if (columns.length !== 1) throw new Error('Password-change column verification failed');
  console.log('Database migration 003: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/004_add_last_active.sql'), 'utf8'));
  const activityColumns = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users'
      AND column_name = 'last_active_at' AND data_type = 'timestamp with time zone'
  `;
  if (activityColumns.length !== 1) throw new Error('Activity column verification failed');
  console.log('Database migration 004: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/005_account_deletion_requests.sql'), 'utf8'));
  // Neon HTTP executes one SQL statement per request. Keep the index separate.
  await sql.query(readFileSync(join(__dirname, '../migrations/006_account_deletion_pending_index.sql'), 'utf8'));
  const requestColumns = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'account_deletion_requests'
      AND column_name IN ('user_id', 'contact_email', 'requested_at', 'completed_at')
  `;
  if (requestColumns.length !== 4) throw new Error('Account deletion request table verification failed');
  console.log('Database migrations 005/006: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/007_push_subscriptions_platform.sql'), 'utf8'));
  await sql.query(readFileSync(join(__dirname, '../migrations/008_push_subscriptions_p256dh_nullable.sql'), 'utf8'));
  await sql.query(readFileSync(join(__dirname, '../migrations/009_push_subscriptions_auth_nullable.sql'), 'utf8'));
  const pushColumns = await sql`
    SELECT column_name, is_nullable FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'push_subscriptions'
      AND column_name IN ('platform', 'p256dh', 'auth')
  `;
  const byName = Object.fromEntries(pushColumns.map((row) => [row.column_name, row]));
  if (!byName.platform) throw new Error('Push platform column verification failed');
  if (byName.p256dh?.is_nullable !== 'YES' || byName.auth?.is_nullable !== 'YES') {
    throw new Error('Push key nullability verification failed');
  }
  console.log('Database migrations 007/008/009: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/010_form_submissions.sql'), 'utf8'));
  const formColumns = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'form_submissions'
      AND column_name IN ('form_name', 'data', 'created_at')
  `;
  if (formColumns.length !== 3) throw new Error('Form submissions table verification failed');
  console.log('Database migration 010: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/011_form_submissions_handled.sql'), 'utf8'));
  const handledColumn = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'form_submissions' AND column_name = 'handled_at'
  `;
  if (handledColumn.length !== 1) throw new Error('Form submissions handled_at verification failed');
  console.log('Database migration 011: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/012_coach_api_keys.sql'), 'utf8'));
  await sql.query(readFileSync(join(__dirname, '../migrations/013_coach_api_audit_log.sql'), 'utf8'));
  const coachApiColumns = await sql`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND ((table_name = 'coach_api_keys' AND column_name IN ('prefix', 'key_hash', 'scope', 'coach_user_id', 'revoked_at'))
        OR (table_name = 'coach_api_audit_log' AND column_name IN ('key_id', 'action', 'athlete_id', 'before_value', 'after_value')))
  `;
  if (coachApiColumns.length !== 10) throw new Error('Coach API tables verification failed');
  console.log('Database migrations 012/013: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/014_checkins_idempotency_key.sql'), 'utf8'));
  await sql.query(readFileSync(join(__dirname, '../migrations/015_checkins_idempotency_index.sql'), 'utf8'));
  await sql.query(readFileSync(join(__dirname, '../migrations/016_users_password_changed_at.sql'), 'utf8'));
  const idempotencyColumn = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'checkins' AND column_name = 'idempotency_key'
  `;
  if (idempotencyColumn.length !== 1) throw new Error('Checkin idempotency_key verification failed');
  const passwordChangedColumn = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'password_changed_at'
  `;
  if (passwordChangedColumn.length !== 1) throw new Error('Users password_changed_at verification failed');
  console.log('Database migrations 014/015/016: applied and verified.');
  await sql.query(readFileSync(join(__dirname, '../migrations/017_plan_push_queue.sql'), 'utf8'));
  const planPushColumns = await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'plan_push_queue'
      AND column_name IN ('user_id', 'plan_type', 'pending_since', 'due_at', 'is_new', 'last_sent_at')
  `;
  if (planPushColumns.length !== 6) throw new Error('Plan push queue table verification failed');
  console.log('Database migration 017: applied and verified.');
}
main().catch((error) => {
  console.error('Database migration failed; deployment stopped. Check database configuration and migrations 003–017. SQLSTATE:', error.code || 'unknown');
  process.exitCode = 1;
});
