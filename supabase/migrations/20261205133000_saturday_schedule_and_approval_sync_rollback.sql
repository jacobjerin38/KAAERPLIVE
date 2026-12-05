-- Rollback: 20261205133000_saturday_schedule_and_approval_sync_rollback.sql
BEGIN;

ALTER TABLE public.org_attendance_settings
    DROP COLUMN IF EXISTS saturday_short_day_enabled,
    DROP COLUMN IF EXISTS saturday_start_time,
    DROP COLUMN IF EXISTS saturday_end_time,
    DROP COLUMN IF EXISTS saturday_working_hours;

COMMIT;
