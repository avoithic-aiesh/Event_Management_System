-- Run with: npm run db:setup  (safe to run more than once) 

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name     VARCHAR(100) NOT NULL,
  email         VARCHAR(150) NOT NULL UNIQUE,
  password_hash VARCHAR(100) NOT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'MEMBER'
                 CHECK (role IN ('MEMBER', 'ADMIN', 'SUPER_ADMIN')),
  status        VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                 CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       VARCHAR(150) NOT NULL,
  description TEXT         NOT NULL DEFAULT '',
  venue       VARCHAR(200) NOT NULL,
  starts_at   TIMESTAMPTZ  NOT NULL,
  ends_at     TIMESTAMPTZ  NOT NULL,
  capacity    INTEGER      NOT NULL CHECK (capacity > 0),
  status      VARCHAR(20)  NOT NULL DEFAULT 'DRAFT'
              CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED')),
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS registrations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  attended    BOOLEAN     NOT NULL DEFAULT false,
  attended_at TIMESTAMPTZ,
  UNIQUE (event_id, user_id) -- one registration per user per event
);

CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id   UUID REFERENCES events(id) ON DELETE SET NULL,
  message    TEXT NOT NULL,
  is_read    BOOLEAN NOT NULL DEFAULT false,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Speeds up "my notifications, newest first" and unread counting.
CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);

-- Update block: applies to databases created before the DRAFT status and the
-- event metadata columns existed. Every statement is safe to re-run.
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_status_check;
ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED'));

ALTER TABLE events ALTER COLUMN status SET DEFAULT 'DRAFT';

ALTER TABLE events ADD COLUMN IF NOT EXISTS category  VARCHAR(50);
ALTER TABLE events ADD COLUMN IF NOT EXISTS tags      TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE events ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS address   VARCHAR(200);
ALTER TABLE events ADD COLUMN IF NOT EXISTS city      VARCHAR(80);

-- Attendance columns for databases created before attendance tracking existed.
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS attended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS attended_at TIMESTAMPTZ;

-- New tables for Event Planning shared API contract

CREATE INDEX IF NOT EXISTS events_venue_starts_at_idx
  ON events(venue, starts_at);

CREATE TABLE IF NOT EXISTS event_agenda_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title         VARCHAR(150) NOT NULL,
  description   TEXT         NOT NULL DEFAULT '',
  item_type     VARCHAR(20)  NOT NULL DEFAULT 'SESSION'
                CHECK (item_type IN ('SESSION', 'ACTIVITY', 'BREAK')),
  speaker_name  VARCHAR(100),
  location      VARCHAR(150),
  starts_at     TIMESTAMPTZ  NOT NULL,
  ends_at       TIMESTAMPTZ  NOT NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS event_agenda_items_event_id_idx
  ON event_agenda_items(event_id);

CREATE TABLE IF NOT EXISTS event_budgets (
  event_id      UUID PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  total_budget  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_budget >= 0),
  currency      VARCHAR(3)    NOT NULL DEFAULT 'NPR',
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS event_expenses (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  category      VARCHAR(30)   NOT NULL
                CHECK (category IN ('VENUE', 'CATERING', 'MARKETING', 'EQUIPMENT', 'TRANSPORT', 'STAFF', 'PRINTING', 'OTHER')),
  description   VARCHAR(200)  NOT NULL,
  vendor        VARCHAR(120),
  amount        NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  expense_date  DATE          NOT NULL DEFAULT CURRENT_DATE,
  status        VARCHAR(10)   NOT NULL DEFAULT 'PLANNED'
                CHECK (status IN ('PLANNED', 'PAID', 'VOID')),
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_expenses_event_id_idx
  ON event_expenses(event_id);

CREATE TABLE IF NOT EXISTS event_tasks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id      UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title         VARCHAR(150) NOT NULL,
  description   TEXT         NOT NULL DEFAULT '',
  status        VARCHAR(20)  NOT NULL DEFAULT 'BACKLOG'
                CHECK (status IN ('BACKLOG', 'IN_PROGRESS', 'UNDER_REVIEW', 'COMPLETED')),
  priority      VARCHAR(10)  NOT NULL DEFAULT 'MEDIUM'
                CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH')),
  assigned_to   UUID REFERENCES users(id) ON DELETE SET NULL,
  due_date      DATE,
  created_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  completed_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS event_tasks_event_id_idx
  ON event_tasks(event_id);

CREATE INDEX IF NOT EXISTS event_tasks_assigned_to_idx
  ON event_tasks(assigned_to);