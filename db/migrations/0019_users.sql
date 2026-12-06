-- =============================================================================
--  0019 · Users (auth)
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username        citext NOT NULL UNIQUE,
  password_hash   text NOT NULL,
  role            text NOT NULL DEFAULT 'staff',
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz
);

