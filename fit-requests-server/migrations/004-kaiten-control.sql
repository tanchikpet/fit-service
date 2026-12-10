BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE TABLE IF NOT EXISTS kaiten_control_snapshots (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 space_id bigint NOT NULL,
 actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 title text NOT NULL,
 reason text NOT NULL,
 comment text NOT NULL,
 content jsonb NOT NULL,
 UNIQUE(space_id,id)
);
CREATE TABLE IF NOT EXISTS kaiten_control_plans (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 space_id bigint NOT NULL,
 snapshot_id bigint NOT NULL,
 actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
 entries jsonb NOT NULL,
 approved_at timestamptz,
 UNIQUE(space_id,id),
 FOREIGN KEY(space_id,snapshot_id) REFERENCES kaiten_control_snapshots(space_id,id)
);
CREATE TABLE IF NOT EXISTS kaiten_control_actions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 space_id bigint NOT NULL,
 card_id bigint NOT NULL,
 actor text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
 kind text NOT NULL CHECK(kind IN ('test','move')),
 enabled boolean NOT NULL,
 event_id bigint,
 plan_id bigint,
 CHECK ((kind='test' AND event_id IS NULL AND plan_id IS NULL)
     OR (kind='move' AND event_id IS NOT NULL AND plan_id IS NOT NULL)),
 FOREIGN KEY(space_id,plan_id) REFERENCES kaiten_control_plans(space_id,id)
);
CREATE INDEX IF NOT EXISTS kaiten_control_actions_lookup
 ON kaiten_control_actions(space_id,kind,card_id,event_id,id DESC);
COMMIT;
