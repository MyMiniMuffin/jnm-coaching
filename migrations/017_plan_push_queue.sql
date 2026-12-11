CREATE TABLE IF NOT EXISTS plan_push_queue (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_type TEXT NOT NULL CHECK (plan_type IN ('diet', 'workout')),
  pending_since TIMESTAMPTZ,
  due_at TIMESTAMPTZ,
  is_new BOOLEAN NOT NULL DEFAULT FALSE,
  last_sent_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, plan_type)
);
