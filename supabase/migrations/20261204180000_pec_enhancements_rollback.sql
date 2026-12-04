-- Rollback Script: 20261204180000_pec_enhancements_rollback.sql
-- Purpose: Safely revert ONLY the additive changes introduced by
--          20261204180000_pec_enhancements_additive.sql without touching
--          existing business tables or live historical records.

BEGIN;

-- 1. Remove newly added Email Notification tables (created in 20261204180000)
DROP TABLE IF EXISTS public.email_logs;
DROP TABLE IF EXISTS public.email_queue;
DROP TABLE IF EXISTS public.email_templates;
DROP TABLE IF EXISTS public.org_email_secrets;
DROP TABLE IF EXISTS public.org_email_settings;

-- 2. Drop new helper functions introduced in 20261204180000
DROP FUNCTION IF EXISTS public.fn_is_month_locked_for_date(uuid, date);
DROP FUNCTION IF EXISTS public.fn_resolve_worksite_name(text, text, text, text, text);

-- 3. Drop new 7-arg/8-arg overloaded signatures if reverting to pre-release RPCs
DROP FUNCTION IF EXISTS public.rpc_get_overtime_report(uuid, date, date, uuid, bigint, text, bigint);
DROP FUNCTION IF EXISTS public.rpc_get_late_early_report(uuid, date, date, uuid, bigint, integer, integer, bigint);
DROP FUNCTION IF EXISTS public.rpc_sync_approved_missed_punches(uuid, date, date);

-- 4. Drop additive indexes
DROP INDEX IF EXISTS public.idx_duty_roster_comp_emp_date;
DROP INDEX IF EXISTS public.idx_overtime_req_comp_emp_date;
DROP INDEX IF EXISTS public.idx_missed_punch_comp_emp_date;
DROP INDEX IF EXISTS public.idx_workflow_inst_entity;
DROP INDEX IF EXISTS public.idx_workflow_logs_instance;
DROP INDEX IF EXISTS public.idx_crm_opps_lead_id;
DROP INDEX IF EXISTS public.idx_crm_leads_converted_opp;

-- 5. Remove additive nullable columns added in 20261204180000
ALTER TABLE public.duty_roster DROP COLUMN IF EXISTS worksite_id;
ALTER TABLE public.attendance DROP COLUMN IF EXISTS worksite_id;
ALTER TABLE public.employee_locations DROP COLUMN IF EXISTS location_id;

ALTER TABLE public.overtime_requests
    DROP COLUMN IF EXISTS reviewed_by,
    DROP COLUMN IF EXISTS reviewed_at,
    DROP COLUMN IF EXISTS review_notes,
    DROP COLUMN IF EXISTS returned_reason,
    DROP COLUMN IF EXISTS cancelled_at,
    DROP COLUMN IF EXISTS resubmitted_at,
    DROP COLUMN IF EXISTS attendance_sync_status,
    DROP COLUMN IF EXISTS attendance_sync_note,
    DROP COLUMN IF EXISTS worksite_id;

ALTER TABLE public.missed_punch_requests
    DROP COLUMN IF EXISTS returned_reason,
    DROP COLUMN IF EXISTS cancelled_at,
    DROP COLUMN IF EXISTS resubmitted_at,
    DROP COLUMN IF EXISTS attendance_sync_status,
    DROP COLUMN IF EXISTS attendance_sync_note,
    DROP COLUMN IF EXISTS worksite_id;

ALTER TABLE public.leaves
    DROP COLUMN IF EXISTS returned_reason,
    DROP COLUMN IF EXISTS cancelled_at,
    DROP COLUMN IF EXISTS resubmitted_at,
    DROP COLUMN IF EXISTS attendance_sync_status,
    DROP COLUMN IF EXISTS attendance_sync_note;

ALTER TABLE public.workflow_instances
    DROP COLUMN IF EXISTS current_level_order,
    DROP COLUMN IF EXISTS total_levels,
    DROP COLUMN IF EXISTS returned_reason,
    DROP COLUMN IF EXISTS cancelled_at;

ALTER TABLE public.workflow_action_logs
    DROP COLUMN IF EXISTS step_order,
    DROP COLUMN IF EXISTS action_metadata;

-- 6. Restore original notifications RLS policy if reverting migration
DROP POLICY IF EXISTS "Tenant Select Own Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Insert Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Update Own Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Delete Own Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Isolation" ON public.notifications;

CREATE POLICY "Tenant Isolation" ON public.notifications
    FOR ALL TO authenticated
    USING (company_id = (select public.get_my_company_id()))
    WITH CHECK (company_id = (select public.get_my_company_id()));

COMMIT;
