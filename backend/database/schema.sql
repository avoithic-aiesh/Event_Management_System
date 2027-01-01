-- Run with: npm run db:setup  (safe to run more than once)

CREATE TABLE IF NOT EXISTS organizations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       VARCHAR(150) NOT NULL,
  slug       VARCHAR(120) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS organization_settings (
  organization_id UUID PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  timezone        VARCHAR(64) NOT NULL DEFAULT 'Asia/Kathmandu',
  contact_email   VARCHAR(150),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
  full_name       VARCHAR(100) NOT NULL,
  email           VARCHAR(150) NOT NULL UNIQUE,
  password_hash   VARCHAR(100) NOT NULL,
  role            VARCHAR(20)  NOT NULL DEFAULT 'MEMBER'
                   CHECK (role IN ('MEMBER', 'EMPLOYEE', 'ADMIN', 'SUPER_ADMIN')),
  status          VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                   CHECK (status IN ('ACTIVE', 'SUSPENDED')),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
  title           VARCHAR(150) NOT NULL,
  description     TEXT         NOT NULL DEFAULT '',
  venue           VARCHAR(200) NOT NULL,
  starts_at       TIMESTAMPTZ  NOT NULL,
  ends_at         TIMESTAMPTZ  NOT NULL,
  capacity        INTEGER      NOT NULL CHECK (capacity > 0),
  status          VARCHAR(20)  NOT NULL DEFAULT 'DRAFT'
                  CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED')),
  category        VARCHAR(50),
  tags            TEXT[]       NOT NULL DEFAULT '{}',
  image_url       TEXT,
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

-- Update block: applies to databases created before the DRAFT status and the
-- event/organization metadata columns existed. Every statement is safe to re-run.
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_status_check;
ALTER TABLE events ADD CONSTRAINT events_status_check
  CHECK (status IN ('DRAFT', 'PUBLISHED', 'CANCELLED'));
ALTER TABLE events ALTER COLUMN status SET DEFAULT 'DRAFT';
ALTER TABLE events ADD COLUMN IF NOT EXISTS category        VARCHAR(50);
ALTER TABLE events ADD COLUMN IF NOT EXISTS tags            TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE events ADD COLUMN IF NOT EXISTS image_url       TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE CASCADE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS address         VARCHAR(200);
ALTER TABLE events ADD COLUMN IF NOT EXISTS city            VARCHAR(80);

-- Preserve legitimate pre-existing admin users and events by linking any un-assigned
-- admin/event rows to a default organization when migrating an older database.
DO $$
DECLARE
  default_org_id UUID;
BEGIN
  IF EXISTS (
    SELECT 1 FROM users WHERE role = 'ADMIN' AND organization_id IS NULL
  ) OR EXISTS (
    SELECT 1 FROM events WHERE organization_id IS NULL
  ) THEN
    SELECT id INTO default_org_id FROM organizations WHERE slug = 'eventra-default' LIMIT 1;
    IF default_org_id IS NULL THEN
      INSERT INTO organizations (name, slug)
      VALUES ('Eventra Organization', 'eventra-default')
      RETURNING id INTO default_org_id;
    END IF;

    INSERT INTO organization_settings (organization_id)
    VALUES (default_org_id)
    ON CONFLICT (organization_id) DO NOTHING;

    UPDATE users
    SET organization_id = default_org_id
    WHERE role = 'ADMIN' AND organization_id IS NULL;

    UPDATE events e
    SET organization_id = COALESCE(
      (SELECT u.organization_id FROM users u WHERE u.id = e.created_by),
      default_org_id
    )
    WHERE e.organization_id IS NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS events_organization_id_idx
  ON events(organization_id);

CREATE INDEX IF NOT EXISTS users_organization_id_idx
  ON users(organization_id);

-- Organization verification ------------------------------------------------
-- New organizations start as PENDING and cannot make events public until a
-- platform SUPER_ADMIN verifies them. Organizations that existed before this
-- column was introduced are treated as VERIFIED: the column is added with that
-- default, then the default for new rows is switched to PENDING. Safe to re-run.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS verification_status VARCHAR(20) NOT NULL DEFAULT 'VERIFIED';
ALTER TABLE organizations ALTER COLUMN verification_status SET DEFAULT 'PENDING';
ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_verification_status_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_verification_status_check
  CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'));
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS verification_note TEXT;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS organizations_verification_status_idx
  ON organizations(verification_status);

-- Roles and organization owners ---------------------------------------------
-- SUPER_ADMIN is a platform role (system operators) and never belongs to an
-- organization. Earlier databases used it as an organization role, so those
-- accounts become ADMIN of their organization.
UPDATE users SET role = 'ADMIN'
WHERE role = 'SUPER_ADMIN' AND organization_id IS NOT NULL;
-- users_role_organization_check (below) keeps SUPER_ADMIN out of organizations.

-- Each organization has exactly one owner: the admin who registered it. The
-- owner cannot be demoted or suspended by other admins of the organization.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT false;

-- Organizations without an owner get their earliest admin (active first).
UPDATE users SET is_owner = true
WHERE id IN (
  SELECT DISTINCT ON (organization_id) id
  FROM users
  WHERE role = 'ADMIN' AND organization_id IS NOT NULL
  ORDER BY organization_id, (status = 'ACTIVE') DESC, created_at ASC
)
AND NOT EXISTS (
  SELECT 1 FROM users owner
  WHERE owner.organization_id = users.organization_id AND owner.is_owner
);

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_owner_is_org_admin_check;
ALTER TABLE users ADD CONSTRAINT users_owner_is_org_admin_check
  CHECK (NOT is_owner OR (role = 'ADMIN' AND organization_id IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner_per_organization_idx
  ON users(organization_id) WHERE is_owner;

-- Audit log -----------------------------------------------------------------
-- Append-only record of platform actions (verification decisions, account
-- suspensions). Rows are never updated or deleted by the application.
CREATE TABLE IF NOT EXISTS audit_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id    UUID         REFERENCES users(id) ON DELETE SET NULL,
  action      VARCHAR(60)  NOT NULL,
  target_type VARCHAR(30)  NOT NULL,
  target_id   UUID         NOT NULL,
  details     JSONB        NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_target_idx
  ON audit_log(target_type, target_id, created_at DESC);

-- Employees ------------------------------------------------------------------
-- EMPLOYEE is organization staff (works on assigned tasks). MEMBER is reserved
-- for attendees, so organization-bound members from earlier databases become
-- employees. Safe to re-run.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('MEMBER', 'EMPLOYEE', 'ADMIN', 'SUPER_ADMIN'));

UPDATE users SET role = 'EMPLOYEE'
WHERE role = 'MEMBER' AND organization_id IS NOT NULL;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_organization_check;
ALTER TABLE users ADD CONSTRAINT users_role_organization_check
  CHECK (
    (role = 'MEMBER' AND organization_id IS NULL) OR
    (role = 'SUPER_ADMIN' AND organization_id IS NULL) OR
    (role IN ('EMPLOYEE', 'ADMIN') AND organization_id IS NOT NULL)
  );
-- Earlier, narrower version of the rule above.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_super_admin_platform_check;

-- Verification application ---------------------------------------------------
-- Details the owner submits for review. verification_submitted_at is set when
-- the owner submits and cleared when an application is rejected.
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS organization_type   VARCHAR(30);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS registration_number VARCHAR(60);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS pan_number          VARCHAR(20);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS contact_phone       VARCHAR(30);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS address             VARCHAR(200);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS website             VARCHAR(200);
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS verification_submitted_at TIMESTAMPTZ;

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_type_check;
ALTER TABLE organizations ADD CONSTRAINT organizations_type_check
  CHECK (organization_type IS NULL OR organization_type IN
    ('COMPANY', 'NGO', 'EDUCATIONAL', 'CLUB', 'GOVERNMENT', 'INDIVIDUAL', 'OTHER'));

-- Supporting documents. Files live in private server storage (never under a
-- public folder) and are streamed only to the owner and platform super admins.
CREATE TABLE IF NOT EXISTS organization_documents (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  document_type   VARCHAR(40)  NOT NULL
                  CHECK (document_type IN ('REGISTRATION_CERTIFICATE', 'PAN_VAT_CERTIFICATE',
                                           'AUTHORIZATION_LETTER', 'IDENTITY_DOCUMENT', 'OTHER')),
  original_name   VARCHAR(200) NOT NULL,
  mime_type       VARCHAR(60)  NOT NULL,
  size_bytes      INTEGER      NOT NULL CHECK (size_bytes > 0),
  storage_key     VARCHAR(255) NOT NULL UNIQUE,
  uploaded_by     UUID         REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS organization_documents_org_idx
  ON organization_documents(organization_id, created_at);

-- Public images (event photos, media library) uploaded by organization admins.
-- Files live in private storage (STORAGE_DIR); they are served by id, and the
-- storage key is never exposed.
CREATE TABLE IF NOT EXISTS uploaded_images (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID         NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  mime_type       VARCHAR(60)  NOT NULL,
  size_bytes      INTEGER      NOT NULL CHECK (size_bytes > 0),
  storage_key     VARCHAR(255) NOT NULL UNIQUE,
  uploaded_by     UUID         REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS uploaded_images_org_idx
  ON uploaded_images(organization_id, created_at);

CREATE TABLE IF NOT EXISTS registrations (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  attended    BOOLEAN     NOT NULL DEFAULT false,
  attended_at TIMESTAMPTZ,
  UNIQUE (event_id, user_id)
);

ALTER TABLE registrations ADD COLUMN IF NOT EXISTS attended BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS attended_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS notifications (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id   UUID REFERENCES events(id) ON DELETE SET NULL,
  message    TEXT NOT NULL,
  is_read    BOOLEAN NOT NULL DEFAULT false,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);

-- Event Planning tables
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

-- Review workflow: the assignee submits (UNDER_REVIEW); an admin approves
-- (COMPLETED) or requests changes (back to IN_PROGRESS) with a note.
-- The latest review is kept so the assignee can see what to fix.
ALTER TABLE event_tasks ADD COLUMN IF NOT EXISTS review_note TEXT;
ALTER TABLE event_tasks ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE event_tasks ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

-- Task collaboration: comments, attachments and an activity history per task.
-- Visible to the assignee and the organization's admins.
CREATE TABLE IF NOT EXISTS task_comments (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id    UUID        NOT NULL REFERENCES event_tasks(id) ON DELETE CASCADE,
  author_id  UUID        REFERENCES users(id) ON DELETE SET NULL,
  body       TEXT        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS task_comments_task_idx
  ON task_comments(task_id, created_at);

-- Files live in private storage (STORAGE_DIR); storage_key is never exposed.
CREATE TABLE IF NOT EXISTS task_attachments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id       UUID         NOT NULL REFERENCES event_tasks(id) ON DELETE CASCADE,
  original_name VARCHAR(200) NOT NULL,
  mime_type     VARCHAR(60)  NOT NULL,
  size_bytes    INTEGER      NOT NULL CHECK (size_bytes > 0),
  storage_key   VARCHAR(255) NOT NULL UNIQUE,
  uploaded_by   UUID         REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS task_attachments_task_idx
  ON task_attachments(task_id, created_at);

CREATE TABLE IF NOT EXISTS task_activity (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id    UUID        NOT NULL REFERENCES event_tasks(id) ON DELETE CASCADE,
  actor_id   UUID        REFERENCES users(id) ON DELETE SET NULL,
  action     VARCHAR(40) NOT NULL
             CHECK (action IN ('CREATED', 'ASSIGNED', 'STATUS_CHANGED', 'UPDATED',
                               'REVIEW_APPROVED', 'CHANGES_REQUESTED',
                               'ATTACHMENT_ADDED', 'ATTACHMENT_REMOVED')),
  details    JSONB       NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS task_activity_task_idx
  ON task_activity(task_id, created_at);

-- Due-date reminders already sent. The key includes the due date, so a task
-- gets each reminder once per due date, and again if the due date changes.
CREATE TABLE IF NOT EXISTS task_reminders_sent (
  task_id  UUID        NOT NULL REFERENCES event_tasks(id) ON DELETE CASCADE,
  kind     VARCHAR(20) NOT NULL CHECK (kind IN ('DUE_SOON', 'OVERDUE')),
  due_date DATE        NOT NULL,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, kind, due_date)
);

-- Participant & Guest Management tables
CREATE TABLE IF NOT EXISTS event_guests (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  full_name      VARCHAR(150) NOT NULL,
  email          VARCHAR(150) NOT NULL,
  phone          VARCHAR(40),
  category       VARCHAR(40)  NOT NULL DEFAULT 'General',
  rsvp_status    VARCHAR(20)  NOT NULL DEFAULT 'INVITED'
                 CHECK (rsvp_status IN ('INVITED', 'CONFIRMED', 'PENDING', 'DECLINED', 'WAITLISTED')),
  plus_one_count INTEGER      NOT NULL DEFAULT 0 CHECK (plus_one_count >= 0),
  dietary        VARCHAR(200),
  notes          TEXT         NOT NULL DEFAULT '',
  attended       BOOLEAN      NOT NULL DEFAULT false,
  attended_at    TIMESTAMPTZ,
  source         VARCHAR(30)  NOT NULL DEFAULT 'vip-manual',
  custom_answers JSONB        NOT NULL DEFAULT '{}'::jsonb,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_guests_event_id_idx
  ON event_guests(event_id);

CREATE TABLE IF NOT EXISTS event_registration_forms (
  event_id             UUID PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  enabled              BOOLEAN NOT NULL DEFAULT true,
  require_confirmation BOOLEAN NOT NULL DEFAULT true,
  collect_dietary      BOOLEAN NOT NULL DEFAULT true,
  allow_plus_one       BOOLEAN NOT NULL DEFAULT true,
  confirmation_message TEXT    NOT NULL DEFAULT 'Namaste! Your registration is confirmed.',
  fields               JSONB   NOT NULL DEFAULT '[]'::jsonb,
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS participant_submissions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id       UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id        UUID REFERENCES users(id) ON DELETE CASCADE,
  email          VARCHAR(150) NOT NULL,
  phone          VARCHAR(40),
  dietary        VARCHAR(200),
  plus_one_name  VARCHAR(150),
  notes          TEXT,
  custom_answers JSONB        NOT NULL DEFAULT '{}'::jsonb,
  rsvp_status    VARCHAR(20)  NOT NULL DEFAULT 'CONFIRMED',
  category       VARCHAR(40)  NOT NULL DEFAULT 'General',
  submitted_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (event_id, email)
);

CREATE TABLE IF NOT EXISTS event_invitations (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  recipient_name  VARCHAR(150) NOT NULL,
  recipient_email VARCHAR(150) NOT NULL,
  category        VARCHAR(40)  NOT NULL DEFAULT 'General',
  channel         VARCHAR(40)  NOT NULL DEFAULT 'Email',
  subject         VARCHAR(200) NOT NULL,
  message         TEXT         NOT NULL,
  status          VARCHAR(30)  NOT NULL DEFAULT 'Sent',
  rsvp_code       VARCHAR(30)  NOT NULL,
  sent_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_at         TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_invitations_event_id_idx
  ON event_invitations(event_id);

CREATE TABLE IF NOT EXISTS event_reminders (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  title           VARCHAR(180) NOT NULL,
  timing          VARCHAR(40)  NOT NULL DEFAULT 'custom',
  timing_label    VARCHAR(80)  NOT NULL,
  channel         VARCHAR(40)  NOT NULL DEFAULT 'In-App',
  audience        VARCHAR(40)  NOT NULL DEFAULT 'All Confirmed',
  message_preview TEXT         NOT NULL,
  enabled         BOOLEAN      NOT NULL DEFAULT true,
  last_sent_at    TIMESTAMPTZ,
  sent_count      INTEGER      NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS event_reminders_event_id_idx
  ON event_reminders(event_id);

-- Content Organization, Promo Copy, Ideas & Meta Social Integration
CREATE TABLE IF NOT EXISTS media_assets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id        UUID REFERENCES events(id) ON DELETE SET NULL,
  title           VARCHAR(180) NOT NULL,
  type            VARCHAR(20)  NOT NULL CHECK (type IN ('poster', 'photo', 'video')),
  url             TEXT         NOT NULL,
  size_label      VARCHAR(40),
  dimensions      VARCHAR(60),
  duration        VARCHAR(30),
  tags            TEXT[]       NOT NULL DEFAULT '{}',
  featured_poster BOOLEAN      NOT NULL DEFAULT false,
  uploaded_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS media_assets_org_idx
  ON media_assets(organization_id);

CREATE TABLE IF NOT EXISTS event_promo_copies (
  event_id          UUID PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  headline          VARCHAR(200) NOT NULL DEFAULT '',
  short_teaser      TEXT NOT NULL DEFAULT '',
  full_description  TEXT NOT NULL DEFAULT '',
  instagram_caption TEXT NOT NULL DEFAULT '',
  facebook_post     TEXT NOT NULL DEFAULT '',
  call_to_action    VARCHAR(180) NOT NULL DEFAULT '',
  hashtags          TEXT[] NOT NULL DEFAULT '{}',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS social_accounts (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  platform            VARCHAR(20) NOT NULL CHECK (platform IN ('facebook', 'instagram')),
  external_account_id VARCHAR(120),
  account_name        VARCHAR(150),
  username            VARCHAR(150),
  access_token        TEXT,
  permissions         TEXT[]      NOT NULL DEFAULT '{}',
  status              VARCHAR(30) NOT NULL DEFAULT 'DISCONNECTED'
                      CHECK (status IN ('CONNECTED', 'DISCONNECTED', 'TOKEN_EXPIRED', 'MISSING_PERMISSIONS')),
  last_synced_at      TIMESTAMPTZ,
  sync_error          TEXT,
  connected_by        UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, platform)
);

CREATE TABLE IF NOT EXISTS social_posts (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id          UUID REFERENCES events(id) ON DELETE SET NULL,
  title             VARCHAR(180) NOT NULL,
  caption           TEXT         NOT NULL,
  hashtags          TEXT[]       NOT NULL DEFAULT '{}',
  platforms         TEXT[]       NOT NULL DEFAULT '{}',
  format            VARCHAR(40)  NOT NULL DEFAULT 'Post',
  media_asset_id    UUID REFERENCES media_assets(id) ON DELETE SET NULL,
  media_url         TEXT,
  media_type        VARCHAR(20),
  scheduled_at      TIMESTAMPTZ  NOT NULL,
  status            VARCHAR(30)  NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'PUBLISHED', 'FAILED')),
  author_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  published_at      TIMESTAMPTZ,
  external_post_ids JSONB        NOT NULL DEFAULT '{}'::jsonb,
  error_reason      TEXT,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS social_posts_org_sched_idx
  ON social_posts(organization_id, scheduled_at ASC);

CREATE TABLE IF NOT EXISTS social_post_metrics (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  social_post_id  UUID NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  platform        VARCHAR(20) NOT NULL,
  reach           INTEGER,
  impressions     INTEGER,
  likes           INTEGER,
  comments        INTEGER,
  shares          INTEGER,
  clicks          INTEGER,
  synced_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (social_post_id, platform)
);

CREATE TABLE IF NOT EXISTS content_ideas (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id        UUID REFERENCES events(id) ON DELETE SET NULL,
  title           VARCHAR(180) NOT NULL,
  notes           TEXT         NOT NULL DEFAULT '',
  status          VARCHAR(20)  NOT NULL DEFAULT 'IDEA'
                  CHECK (status IN ('IDEA', 'IN_REVIEW', 'APPROVED')),
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- Phase 5: automatic post publishing, automatic event reminders, profile photo and phone.

-- Set while a post is being published so it is never published twice.
-- Cleared whenever the post's status changes.
ALTER TABLE social_posts ADD COLUMN IF NOT EXISTS publish_claimed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS social_posts_due_idx
  ON social_posts(scheduled_at) WHERE status = 'SCHEDULED';

-- The event start time an automatic reminder was last sent for. A rescheduled
-- event gets its reminders again for the new time.
ALTER TABLE event_reminders ADD COLUMN IF NOT EXISTS auto_sent_for_start TIMESTAMPTZ;

-- Profile photos are uploaded images that belong to a person, not an organization.
ALTER TABLE uploaded_images ALTER COLUMN organization_id DROP NOT NULL;
ALTER TABLE uploaded_images ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'GENERAL';
ALTER TABLE uploaded_images DROP CONSTRAINT IF EXISTS uploaded_images_kind_check;
ALTER TABLE uploaded_images ADD CONSTRAINT uploaded_images_kind_check
  CHECK (kind IN ('GENERAL', 'AVATAR'));
CREATE INDEX IF NOT EXISTS uploaded_images_uploader_idx
  ON uploaded_images(uploaded_by, created_at);

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(20);
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_image_id UUID
  REFERENCES uploaded_images(id) ON DELETE SET NULL;

-- Phase 6: email delivery and password reset.

-- People can turn off non-essential email (reminders, updates). Security
-- emails (password reset, password changed) are always sent.
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_notifications BOOLEAN NOT NULL DEFAULT true;
-- Sessions carry this number; changing the password increments it, which
-- signs out every session issued before the change.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- Outgoing email, sent by a background job with retries. Bodies of sensitive
-- messages (reset links) are blanked once the message is sent or given up.
CREATE TABLE IF NOT EXISTS email_outbox (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email     VARCHAR(150) NOT NULL,
  subject      VARCHAR(200) NOT NULL,
  body_text    TEXT         NOT NULL,
  body_html    TEXT         NOT NULL,
  kind         VARCHAR(40)  NOT NULL,
  sensitive    BOOLEAN      NOT NULL DEFAULT false,
  status       VARCHAR(10)  NOT NULL DEFAULT 'PENDING'
               CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  attempts     INTEGER      NOT NULL DEFAULT 0,
  last_error   TEXT,
  send_after   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  claimed_at   TIMESTAMPTZ,
  sent_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS email_outbox_pending_idx
  ON email_outbox(send_after) WHERE status = 'PENDING';

-- Only a SHA-256 hash of each reset token is stored; the token itself is only
-- in the emailed link. Single use, short-lived.
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  CHAR(64)    NOT NULL UNIQUE,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS password_reset_tokens_user_idx
  ON password_reset_tokens(user_id, created_at);
