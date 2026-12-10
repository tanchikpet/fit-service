CREATE TABLE IF NOT EXISTS fit_migration_attempts (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 version text NOT NULL,
 hash text NOT NULL,
 actor text NOT NULL,
 state text NOT NULL CHECK (state IN ('started','applied','failed','interrupted')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 finished_at timestamptz,
 error_code text
);
CREATE UNIQUE INDEX IF NOT EXISTS fit_migration_applied_version
 ON fit_migration_attempts(version) WHERE state='applied';
