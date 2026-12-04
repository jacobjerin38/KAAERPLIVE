-- Migration: 20261204180000_pec_enhancements_additive.sql
-- Purpose: KAA ERP Hub — PEC Client Requirements (2 Dec 2026 Release)
--   Req 1: HR Attendance Approval Status separation & multi-level visibility
--   Req 2: Worksite & Overtime in Attendance Reports
--   Req 3: ESSP Application Status Center (Edit/Resubmit & Cancel support)
--   Req 4: ESSP My Attendance Sync & Month Lock / Payroll Snapshot protection
--   Req 5: CRM Opportunity <-> Lead bidirectional linking & indexes
--   Req 6: Email Notification Integration (disabled by default, server-side secrets, queue & logs)
--
-- Safety Guarantees:
--   * 100% additive and idempotent.
--   * Does NOT delete, truncate, drop business tables/columns, recalculate historical attendance,
--     modify approved OT/leaves/payroll snapshots, or bulk-modify CRM/user permissions.
--   * Respects Disk IO budget via selective indexes & InitPlan-wrapped RLS expressions.

BEGIN;

-- ============================================================================
-- 1. ADDITIVE SCHEMA ENHANCEMENTS (WORKSITE, APPROVAL FLOW, SYNC TRACKING)
-- ============================================================================

-- Worksite links (locations.id is bigint)
ALTER TABLE public.duty_roster
    ADD COLUMN IF NOT EXISTS worksite_id bigint REFERENCES public.locations(id) ON DELETE SET NULL;

ALTER TABLE public.attendance
    ADD COLUMN IF NOT EXISTS worksite_id bigint REFERENCES public.locations(id) ON DELETE SET NULL;

ALTER TABLE public.employee_locations
    ADD COLUMN IF NOT EXISTS location_id bigint REFERENCES public.locations(id) ON DELETE SET NULL;

-- Extended approval & sync metadata on request tables
ALTER TABLE public.overtime_requests
    ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.employees(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS review_notes text,
    ADD COLUMN IF NOT EXISTS returned_reason text,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
    ADD COLUMN IF NOT EXISTS resubmitted_at timestamptz,
    ADD COLUMN IF NOT EXISTS attendance_sync_status text DEFAULT 'NOT_REQUIRED',
    ADD COLUMN IF NOT EXISTS attendance_sync_note text,
    ADD COLUMN IF NOT EXISTS worksite_id bigint REFERENCES public.locations(id) ON DELETE SET NULL;

ALTER TABLE public.missed_punch_requests
    ADD COLUMN IF NOT EXISTS returned_reason text,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
    ADD COLUMN IF NOT EXISTS resubmitted_at timestamptz,
    ADD COLUMN IF NOT EXISTS attendance_sync_status text DEFAULT 'PENDING_APPROVAL',
    ADD COLUMN IF NOT EXISTS attendance_sync_note text,
    ADD COLUMN IF NOT EXISTS worksite_id bigint REFERENCES public.locations(id) ON DELETE SET NULL;

ALTER TABLE public.leaves
    ADD COLUMN IF NOT EXISTS returned_reason text,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
    ADD COLUMN IF NOT EXISTS resubmitted_at timestamptz,
    ADD COLUMN IF NOT EXISTS attendance_sync_status text DEFAULT 'PENDING_APPROVAL',
    ADD COLUMN IF NOT EXISTS attendance_sync_note text;

-- Workflow level tracking (additive, avoids breaking current_step_id FK to workflow_steps)
ALTER TABLE public.workflow_instances
    ADD COLUMN IF NOT EXISTS current_level_order integer DEFAULT 1,
    ADD COLUMN IF NOT EXISTS total_levels integer DEFAULT 1,
    ADD COLUMN IF NOT EXISTS returned_reason text,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

ALTER TABLE public.workflow_action_logs
    ADD COLUMN IF NOT EXISTS step_order integer,
    ADD COLUMN IF NOT EXISTS action_metadata jsonb;

-- Extend missed_punch_requests.status CHECK constraint safely to support
-- Returned for Correction & Cancelled while keeping all historical rows valid.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.missed_punch_requests'::regclass
          AND conname = 'missed_punch_requests_status_check'
    ) THEN
        ALTER TABLE public.missed_punch_requests DROP CONSTRAINT missed_punch_requests_status_check;
    END IF;
    ALTER TABLE public.missed_punch_requests
        ADD CONSTRAINT missed_punch_requests_status_check
        CHECK (status = ANY (ARRAY['Pending', 'Approved', 'Rejected', 'Returned for Correction', 'Cancelled']));
EXCEPTION WHEN duplicate_object THEN
    NULL;
END $$;

-- Selective Indexes for low Disk IO lookups
CREATE INDEX IF NOT EXISTS idx_duty_roster_comp_emp_date ON public.duty_roster (company_id, employee_id, date);
CREATE INDEX IF NOT EXISTS idx_overtime_req_comp_emp_date ON public.overtime_requests (company_id, employee_id, request_date);
CREATE INDEX IF NOT EXISTS idx_missed_punch_comp_emp_date ON public.missed_punch_requests (company_id, employee_id, request_date);
CREATE INDEX IF NOT EXISTS idx_workflow_inst_entity ON public.workflow_instances (company_id, trigger_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_workflow_logs_instance ON public.workflow_action_logs (instance_id, created_at);
CREATE INDEX IF NOT EXISTS idx_crm_opps_lead_id ON public.crm_opportunities (company_id, lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_leads_converted_opp ON public.crm_leads (company_id, converted_opportunity_id) WHERE converted_opportunity_id IS NOT NULL;

-- ============================================================================
-- 2. AUTHORITATIVE WORKSITE & LOCK HELPER FUNCTIONS
-- ============================================================================

-- Read-only authoritative worksite resolution for a specific date/record.
-- Never fabricates missing locations: returns 'Not Recorded' when all inputs are blank.
CREATE OR REPLACE FUNCTION public.fn_resolve_worksite_name(
    p_att_worksite_name text,
    p_roster_worksite_name text,
    p_att_notes text,
    p_emp_geofence_name text,
    p_emp_location_name text
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
    SELECT COALESCE(
        NULLIF(TRIM(p_att_worksite_name), ''),
        NULLIF(TRIM(p_roster_worksite_name), ''),
        NULLIF(TRIM(p_att_notes), ''),
        NULLIF(TRIM(p_emp_geofence_name), ''),
        NULLIF(TRIM(p_emp_location_name), ''),
        'Not Recorded'
    );
$function$;

-- Unified lock status checker for ESSP, HRMS, and WorkflowEngine.
CREATE OR REPLACE FUNCTION public.fn_is_month_locked_for_date(
    p_company_id uuid,
    p_target_date date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_att_period RECORD;
    v_month_year text;
    v_payroll RECORD;
    v_att_locked boolean := false;
    v_payroll_finalized boolean := false;
BEGIN
    v_month_year := to_char(p_target_date, 'YYYY-MM');

    SELECT id, name, status
    INTO v_att_period
    FROM public.attendance_periods
    WHERE company_id = p_company_id
      AND p_target_date BETWEEN start_date AND end_date
    ORDER BY (end_date - start_date) ASC, created_at DESC
    LIMIT 1;

    SELECT id, status, month_year
    INTO v_payroll
    FROM public.payroll_runs
    WHERE company_id = p_company_id
      AND (
          month_year = v_month_year
          OR (v_att_period.id IS NOT NULL AND attendance_period_id = v_att_period.id)
      )
    ORDER BY created_at DESC
    LIMIT 1;

    v_att_locked := (v_att_period.status IN ('LOCKED'));
    v_payroll_finalized := (v_payroll.status IN ('FINALIZED', 'LOCKED', 'COMPLETED', 'PAID'));

    RETURN jsonb_build_object(
        'attendance_locked', v_att_locked,
        'payroll_finalized', v_payroll_finalized,
        'is_locked', (v_att_locked OR v_payroll_finalized),
        'period_id', v_att_period.id,
        'period_name', v_att_period.name,
        'period_status', v_att_period.status,
        'payroll_run_id', v_payroll.id,
        'payroll_status', v_payroll.status,
        'month_year', v_month_year
    );
END;
$function$;

-- ============================================================================
-- 3. UPGRADED ATTENDANCE & REPORT RPCS (REQ 1, 2, 4)
-- ============================================================================

-- Fix rpc_sync_approved_missed_punches: remove hardcoded August 2026 window and respect LOCKED periods.
DROP FUNCTION IF EXISTS public.rpc_sync_approved_missed_punches(uuid);

CREATE OR REPLACE FUNCTION public.rpc_sync_approved_missed_punches(
    p_company_id uuid DEFAULT NULL::uuid,
    p_start_date date DEFAULT NULL::date,
    p_end_date date DEFAULT NULL::date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_rec RECORD;
    v_synced_count INT := 0;
    v_skipped_locked INT := 0;
    v_is_locked BOOLEAN;
    v_min_date DATE;
    v_max_date DATE;
BEGIN
    FOR v_rec IN
        SELECT
            mpr.id,
            mpr.company_id,
            mpr.employee_id,
            mpr.request_date,
            LOWER(COALESCE(mpr.punch_type, 'check_in')) AS punch_type,
            mpr.requested_time
        FROM public.missed_punch_requests mpr
        WHERE mpr.status = 'Approved'
          AND (p_company_id IS NULL OR mpr.company_id = p_company_id)
          AND (p_start_date IS NULL OR mpr.request_date >= p_start_date)
          AND (p_end_date IS NULL OR mpr.request_date <= p_end_date)
        ORDER BY mpr.request_date ASC, mpr.created_at ASC
    LOOP
        SELECT EXISTS (
            SELECT 1 FROM public.attendance_periods ap
            WHERE ap.company_id = v_rec.company_id
              AND v_rec.request_date BETWEEN ap.start_date AND ap.end_date
              AND ap.status = 'LOCKED'
        ) INTO v_is_locked;

        IF v_is_locked THEN
            v_skipped_locked := v_skipped_locked + 1;
            CONTINUE;
        END IF;

        IF EXISTS (SELECT 1 FROM public.attendance WHERE employee_id = v_rec.employee_id AND date = v_rec.request_date) THEN
            IF v_rec.punch_type = 'check_in' THEN
                UPDATE public.attendance SET
                    check_in = v_rec.requested_time,
                    source = 'missed_punch_approval',
                    edit_reason = 'Approved Missed Punch'
                WHERE employee_id = v_rec.employee_id
                  AND date = v_rec.request_date
                  AND check_in IS DISTINCT FROM v_rec.requested_time;
            ELSE
                UPDATE public.attendance SET
                    check_out = v_rec.requested_time,
                    source = 'missed_punch_approval',
                    edit_reason = 'Approved Missed Punch'
                WHERE employee_id = v_rec.employee_id
                  AND date = v_rec.request_date
                  AND check_out IS DISTINCT FROM v_rec.requested_time;
            END IF;
        ELSE
            IF v_rec.punch_type = 'check_in' THEN
                INSERT INTO public.attendance (
                    company_id, employee_id, date, check_in, status, source, punch_method, edit_reason
                ) VALUES (
                    v_rec.company_id, v_rec.employee_id, v_rec.request_date, v_rec.requested_time, 'Present', 'missed_punch_approval', 'MANUAL', 'Approved Missed Punch'
                ) ON CONFLICT (employee_id, date) DO UPDATE SET
                    check_in = EXCLUDED.check_in,
                    source = 'missed_punch_approval',
                    edit_reason = 'Approved Missed Punch';
            ELSE
                INSERT INTO public.attendance (
                    company_id, employee_id, date, check_out, status, source, punch_method, edit_reason
                ) VALUES (
                    v_rec.company_id, v_rec.employee_id, v_rec.request_date, v_rec.requested_time, 'Present', 'missed_punch_approval', 'MANUAL', 'Approved Missed Punch'
                ) ON CONFLICT (employee_id, date) DO UPDATE SET
                    check_out = EXCLUDED.check_out,
                    source = 'missed_punch_approval',
                    edit_reason = 'Approved Missed Punch';
            END IF;
        END IF;

        v_synced_count := v_synced_count + 1;
        IF v_min_date IS NULL OR v_rec.request_date < v_min_date THEN v_min_date := v_rec.request_date; END IF;
        IF v_max_date IS NULL OR v_rec.request_date > v_max_date THEN v_max_date := v_rec.request_date; END IF;
    END LOOP;

    IF p_company_id IS NOT NULL AND v_min_date IS NOT NULL AND v_max_date IS NOT NULL THEN
        PERFORM public.rpc_recalculate_attendance_shift_rules(p_company_id, v_min_date, v_max_date);
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'synced_requests', v_synced_count,
        'skipped_locked_count', v_skipped_locked
    );
END;
$function$;

-- Protect finalized payroll runs in rpc_transfer_attendance_to_payroll and rpc_preprocess_salary
CREATE OR REPLACE FUNCTION public.rpc_transfer_attendance_to_payroll(p_company_id uuid, p_attendance_period_id uuid, p_user_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_period RECORD;
    v_month_year_text TEXT;
    v_year INT;
    v_month INT;
    v_days_in_month INT;
    v_run_id UUID;
    v_existing_run_status TEXT;
    v_emp RECORD;
    v_emp_count INT := 0;

    v_cal_days NUMERIC;
    v_work_days NUMERIC;
    v_pres_days NUMERIC;
    v_abs_days NUMERIC;
    v_half_days NUMERIC;
    v_leave_days NUMERIC;
    v_paid_leave NUMERIC;
    v_unpaid_leave NUMERIC;
    v_off_days NUMERIC;
    v_holiday_days NUMERIC;
    v_lop_days NUMERIC;
    v_worked_hrs NUMERIC;
    v_ot_hrs NUMERIC;
    v_approved_ot_hrs NUMERIC;
    v_late_mins INT;
    v_late_cnt INT;
    v_early_mins INT;
    v_early_cnt INT;
    v_miss_cnt INT;
BEGIN
    SELECT * INTO v_period
    FROM public.attendance_periods
    WHERE id = p_attendance_period_id AND company_id = p_company_id;

    IF v_period IS NULL THEN
        RAISE EXCEPTION 'Attendance period not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_period.status NOT IN ('FINALIZED', 'LOCKED', 'PROCESSED', 'REVIEW', 'OPEN') THEN
        RAISE EXCEPTION 'Cannot transfer attendance: Invalid period status %.', v_period.status
            USING ERRCODE = 'P0006';
    END IF;

    v_year := EXTRACT(YEAR FROM v_period.start_date)::INT;
    v_month := EXTRACT(MONTH FROM v_period.start_date)::INT;
    v_month_year_text := to_char(v_period.start_date, 'YYYY-MM');
    v_days_in_month := EXTRACT(DAY FROM v_period.end_date)::INT;

    SELECT id, status INTO v_run_id, v_existing_run_status
    FROM public.payroll_runs
    WHERE company_id = p_company_id
      AND (attendance_period_id = p_attendance_period_id OR month_year = v_month_year_text)
    LIMIT 1;

    IF v_existing_run_status IN ('FINALIZED', 'LOCKED', 'COMPLETED', 'PAID') THEN
        RAISE EXCEPTION 'Cannot overwrite finalized or paid payroll run (%). Reopen is blocked.', v_existing_run_status
            USING ERRCODE = 'P0008';
    END IF;

    IF v_run_id IS NULL THEN
        INSERT INTO public.payroll_runs (
            company_id, name, period_start, period_end, month_year,
            attendance_period_id, status
        ) VALUES (
            p_company_id, to_char(v_period.start_date, 'FMMonth YYYY') || ' Payroll',
            v_period.start_date, v_period.end_date, v_month_year_text,
            p_attendance_period_id, 'ATTENDANCE_IMPORTED'
        )
        RETURNING id INTO v_run_id;
    ELSE
        UPDATE public.payroll_runs SET
            attendance_period_id = p_attendance_period_id,
            status = 'ATTENDANCE_IMPORTED'
        WHERE id = v_run_id;
    END IF;

    FOR v_emp IN
        SELECT id, name, employee_code, join_date
        FROM public.employees
        WHERE company_id = p_company_id
          AND status = 'Active'
          AND (join_date IS NULL OR join_date <= v_period.end_date)
    LOOP
        v_cal_days := v_days_in_month;

        SELECT
            COUNT(*) FILTER (WHERE a.status = 'Present'),
            COUNT(*) FILTER (
                WHERE a.status = 'Absent'
                  AND NOT EXISTS (
                      SELECT 1 FROM public.leaves l
                      WHERE l.employee_id = v_emp.id
                        AND l.status = 'Approved'
                        AND a.date BETWEEN l.start_date AND l.end_date
                  )
            ),
            COUNT(*) FILTER (WHERE a.status = 'Half Day'),
            COUNT(*) FILTER (WHERE a.status IN ('On Leave', 'Leave')),
            COUNT(*) FILTER (WHERE a.status = 'Weekend'),
            COUNT(*) FILTER (WHERE a.status = 'Holiday'),
            COALESCE(SUM(a.total_hours), 0),
            COALESCE(SUM(a.ot_hours), 0),
            COALESCE(SUM(a.late_minutes), 0),
            COUNT(*) FILTER (WHERE a.late_minutes > 0),
            COALESCE(SUM(a.early_minutes), 0),
            COUNT(*) FILTER (WHERE a.early_minutes > 0),
            COUNT(*) FILTER (WHERE a.check_in IS NOT NULL AND a.check_out IS NULL)
        INTO
            v_pres_days, v_abs_days, v_half_days, v_leave_days,
            v_off_days, v_holiday_days, v_worked_hrs, v_ot_hrs,
            v_late_mins, v_late_cnt, v_early_mins, v_early_cnt, v_miss_cnt
        FROM public.attendance a
        WHERE a.company_id = p_company_id
          AND a.employee_id = v_emp.id
          AND a.date BETWEEN v_period.start_date AND v_period.end_date;

        SELECT
            COALESCE(SUM(
                CASE
                    WHEN COALESCE(lt.is_paid, CASE WHEN l.type ILIKE '%without pay%' OR l.type ILIKE '%unpaid%' OR l.type = 'Personal Leave' THEN false ELSE true END) = true
                    THEN (LEAST(l.end_date, v_period.end_date) - GREATEST(l.start_date, v_period.start_date) + 1)
                    ELSE 0
                END
            ), 0),
            COALESCE(SUM(
                CASE
                    WHEN COALESCE(lt.is_paid, CASE WHEN l.type ILIKE '%without pay%' OR l.type ILIKE '%unpaid%' OR l.type = 'Personal Leave' THEN false ELSE true END) = false
                    THEN (LEAST(l.end_date, v_period.end_date) - GREATEST(l.start_date, v_period.start_date) + 1)
                    ELSE 0
                END
            ), 0)
        INTO v_paid_leave, v_unpaid_leave
        FROM public.leaves l
        LEFT JOIN public.org_leave_types lt ON (l.leave_type_id = lt.id OR l.type = lt.name)
        WHERE l.employee_id = v_emp.id
          AND l.status = 'Approved'
          AND l.start_date <= v_period.end_date
          AND l.end_date >= v_period.start_date;

        v_leave_days := v_paid_leave + v_unpaid_leave;

        SELECT COALESCE(SUM(COALESCE(approved_hours, ot_hours, 0)), 0)
        INTO v_approved_ot_hrs
        FROM public.overtime_requests
        WHERE employee_id = v_emp.id
          AND company_id = p_company_id
          AND status = 'Approved'
          AND request_date BETWEEN v_period.start_date AND v_period.end_date;

        v_lop_days := v_abs_days + (v_half_days * 0.5) + v_unpaid_leave;

        IF v_emp.join_date IS NOT NULL AND v_emp.join_date > v_period.start_date THEN
            v_lop_days := v_lop_days + (EXTRACT(DAY FROM v_emp.join_date)::INT - 1);
        END IF;

        v_work_days := GREATEST(0, v_cal_days - v_off_days - v_holiday_days);

        INSERT INTO public.payroll_attendance_snapshots (
            company_id, attendance_period_id, employee_id, year, month, month_year,
            calendar_days, working_days, present_days, absent_days, half_days,
            leave_days, paid_leave_days, unpaid_leave_days, weekly_off_days, holiday_days,
            lop_days, worked_hours, ot_hours, approved_ot_hours,
            late_minutes, late_count, early_minutes, early_count, missing_punch_count,
            created_by
        ) VALUES (
            p_company_id, p_attendance_period_id, v_emp.id, v_year, v_month, v_month_year_text,
            v_cal_days, v_work_days, v_pres_days, v_abs_days, v_half_days,
            v_leave_days, v_paid_leave, v_unpaid_leave, v_off_days, v_holiday_days,
            v_lop_days, v_worked_hrs, v_ot_hrs, v_approved_ot_hrs,
            v_late_mins, v_late_cnt, v_early_mins, v_early_cnt, v_miss_cnt,
            p_user_id
        )
        ON CONFLICT (company_id, attendance_period_id, employee_id)
        DO UPDATE SET
            calendar_days = EXCLUDED.calendar_days,
            working_days = EXCLUDED.working_days,
            present_days = EXCLUDED.present_days,
            absent_days = EXCLUDED.absent_days,
            half_days = EXCLUDED.half_days,
            leave_days = EXCLUDED.leave_days,
            paid_leave_days = EXCLUDED.paid_leave_days,
            unpaid_leave_days = EXCLUDED.unpaid_leave_days,
            weekly_off_days = EXCLUDED.weekly_off_days,
            holiday_days = EXCLUDED.holiday_days,
            lop_days = EXCLUDED.lop_days,
            worked_hours = EXCLUDED.worked_hours,
            ot_hours = EXCLUDED.ot_hours,
            approved_ot_hours = EXCLUDED.approved_ot_hours,
            late_minutes = EXCLUDED.late_minutes,
            late_count = EXCLUDED.late_count,
            early_minutes = EXCLUDED.early_minutes,
            early_count = EXCLUDED.early_count,
            missing_punch_count = EXCLUDED.missing_punch_count;

        v_emp_count := v_emp_count + 1;
    END LOOP;

    UPDATE public.attendance_periods SET
        payroll_transfer_status = 'TRANSFERRED',
        payroll_transfer_date = now()
    WHERE id = p_attendance_period_id;

    INSERT INTO public.payroll_audit_logs (
        company_id, module, period_id, month_year, action,
        previous_status, new_status, metadata, user_id
    ) VALUES (
        p_company_id, 'PAYROLL', v_run_id, v_month_year_text, 'PAYROLL_ATTENDANCE_IMPORTED',
        v_period.status, 'ATTENDANCE_IMPORTED',
        jsonb_build_object('employees_snapshotted', v_emp_count, 'payroll_run_id', v_run_id),
        p_user_id
    );

    RETURN jsonb_build_object(
        'success', true,
        'payroll_run_id', v_run_id,
        'attendance_period_id', p_attendance_period_id,
        'employees_snapshotted', v_emp_count,
        'status', 'ATTENDANCE_IMPORTED'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.rpc_preprocess_salary(p_company_id uuid, p_payroll_run_id uuid, p_user_id uuid DEFAULT auth.uid())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_run RECORD;
    v_snap RECORD;
    v_base_salary NUMERIC;
    v_daily_rate NUMERIC;
    v_payable_days NUMERIC;
    v_lop_deduction NUMERIC;
    v_fixed_allowance NUMERIC;
    v_var_allowance NUMERIC;
    v_var_deduction NUMERIC;
    v_effective_ot_hours NUMERIC;
    v_ot_approval_required BOOLEAN := true;
    v_ot_multiplier NUMERIC := 1.5;
    v_ot_amount NUMERIC;
    v_loan_deduction NUMERIC;
    v_gross_pay NUMERIC;
    v_net_pay NUMERIC;
    v_exceptions JSONB;
    v_has_exception BOOLEAN;
    v_record_id UUID;
    v_tot_processed INT := 0;
    v_tot_exceptions INT := 0;
BEGIN
    SELECT * INTO v_run
    FROM public.payroll_runs
    WHERE id = p_payroll_run_id AND company_id = p_company_id;

    IF v_run IS NULL THEN
        RAISE EXCEPTION 'Payroll run not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_run.status IN ('FINALIZED', 'LOCKED', 'COMPLETED', 'PAID') THEN
        RAISE EXCEPTION 'Cannot preprocess salary: Payroll run is already % and locked.', v_run.status
            USING ERRCODE = 'P0008';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.payroll_attendance_snapshots
        WHERE company_id = p_company_id AND month_year = v_run.month_year
    ) THEN
        RAISE EXCEPTION 'Cannot preprocess salary: Attendance snapshot does not exist. Import locked attendance first.'
            USING ERRCODE = 'P0007';
    END IF;

    SELECT
        COALESCE(ot_approval_required, true),
        COALESCE(ot_multiplier, 1.5)
    INTO v_ot_approval_required, v_ot_multiplier
    FROM public.attendance_settings
    WHERE company_id = p_company_id
    LIMIT 1;

    FOR v_snap IN
        SELECT s.*, e.name, e.employee_code, e.salary_amount, e.bank_name, e.account_number
        FROM public.payroll_attendance_snapshots s
        JOIN public.employees e ON s.employee_id = e.id
        WHERE s.company_id = p_company_id AND s.month_year = v_run.month_year
    LOOP
        v_exceptions := '[]'::jsonb;
        v_has_exception := false;

        v_base_salary := COALESCE(v_snap.salary_amount, 0);
        IF v_base_salary <= 0 THEN
            v_exceptions := v_exceptions || jsonb_build_object('type', 'ZERO_SALARY', 'message', 'Basic salary is 0 or unassigned in employee master');
            v_has_exception := true;
        END IF;

        IF v_snap.account_number IS NULL OR length(trim(v_snap.account_number)) = 0 THEN
            v_exceptions := v_exceptions || jsonb_build_object('type', 'MISSING_BANK', 'message', 'Bank account missing for WPS export');
        END IF;

        v_daily_rate := CASE WHEN v_snap.calendar_days > 0 THEN v_base_salary / v_snap.calendar_days ELSE 0 END;
        v_payable_days := GREATEST(0, v_snap.calendar_days - v_snap.lop_days);
        v_lop_deduction := ROUND((v_daily_rate * v_snap.lop_days)::numeric, 2);

        SELECT COALESCE(SUM(amount), 0) INTO v_fixed_allowance
        FROM public.employee_salary_components
        WHERE employee_id = v_snap.employee_id
          AND company_id = p_company_id
          AND component_type = 'EARNING'
          AND is_active = true;

        SELECT COALESCE(SUM(amount), 0) INTO v_var_allowance
        FROM public.payroll_variable_inputs
        WHERE employee_id = v_snap.employee_id
          AND company_id = p_company_id
          AND month_year = v_run.month_year
          AND input_type = 'ALLOWANCE';

        SELECT COALESCE(SUM(amount), 0) INTO v_var_deduction
        FROM public.payroll_variable_inputs
        WHERE employee_id = v_snap.employee_id
          AND company_id = p_company_id
          AND month_year = v_run.month_year
          AND input_type = 'DEDUCTION';

        -- Respect approved_ot_hours when ot_approval_required is true
        v_effective_ot_hours := CASE
            WHEN v_ot_approval_required THEN COALESCE(v_snap.approved_ot_hours, 0)
            ELSE COALESCE(v_snap.ot_hours, 0)
        END;
        v_ot_amount := ROUND((v_effective_ot_hours * (v_daily_rate / 8.0) * v_ot_multiplier)::numeric, 2);

        SELECT COALESCE(SUM(LEAST(emi_amount, balance)), 0) INTO v_loan_deduction
        FROM public.payroll_loans
        WHERE employee_id = v_snap.employee_id
          AND company_id = p_company_id
          AND status = 'Active'
          AND start_date <= v_run.period_end;

        v_gross_pay := ROUND((v_daily_rate * v_payable_days)::numeric, 2) + v_fixed_allowance + v_var_allowance + v_ot_amount;
        v_net_pay := v_gross_pay - v_var_deduction - v_loan_deduction;

        IF v_net_pay < 0 THEN
            v_exceptions := v_exceptions || jsonb_build_object('type', 'NEGATIVE_NET', 'message', 'Deductions exceed earnings resulting in negative net pay');
            v_has_exception := true;
        END IF;

        SELECT id INTO v_record_id
        FROM public.payroll_records
        WHERE company_id = p_company_id AND employee_id = v_snap.employee_id AND month_year = v_run.month_year
        LIMIT 1;

        IF v_record_id IS NULL THEN
            INSERT INTO public.payroll_records (
                company_id, employee_id, month_year, payroll_run_id, attendance_snapshot_id,
                basic_salary, gross_earning, total_deduction, net_pay,
                status, ot_amount, ot_hours, loan_deduction, payable_days, lop_days,
                fixed_allowance, variable_allowance, variable_deduction, lop_amount,
                working_days, present_days, exceptions, has_exception
            ) VALUES (
                p_company_id, v_snap.employee_id, v_run.month_year, p_payroll_run_id, v_snap.id,
                v_base_salary, v_gross_pay, (v_var_deduction + v_loan_deduction), v_net_pay,
                'PREPROCESSED', v_ot_amount, v_effective_ot_hours, v_loan_deduction, v_payable_days, v_snap.lop_days,
                v_fixed_allowance, v_var_allowance, v_var_deduction, v_lop_deduction,
                v_snap.working_days, v_snap.present_days, v_exceptions, v_has_exception
            );
        ELSE
            UPDATE public.payroll_records SET
                payroll_run_id = p_payroll_run_id,
                attendance_snapshot_id = v_snap.id,
                basic_salary = v_base_salary,
                gross_earning = v_gross_pay,
                total_deduction = (v_var_deduction + v_loan_deduction),
                net_pay = v_net_pay,
                status = 'PREPROCESSED',
                ot_amount = v_ot_amount,
                ot_hours = v_effective_ot_hours,
                loan_deduction = v_loan_deduction,
                payable_days = v_payable_days,
                lop_days = v_snap.lop_days,
                fixed_allowance = v_fixed_allowance,
                variable_allowance = v_var_allowance,
                variable_deduction = v_var_deduction,
                lop_amount = v_lop_deduction,
                working_days = v_snap.working_days,
                present_days = v_snap.present_days,
                exceptions = v_exceptions,
                has_exception = v_has_exception
            WHERE id = v_record_id;
        END IF;

        v_tot_processed := v_tot_processed + 1;
        IF v_has_exception THEN v_tot_exceptions := v_tot_exceptions + 1; END IF;
    END LOOP;

    UPDATE public.payroll_runs SET
        status = 'PREPROCESSING',
        preprocessed_at = now(),
        preprocessed_by = p_user_id,
        total_amount = (SELECT COALESCE(SUM(net_pay), 0) FROM public.payroll_records WHERE payroll_run_id = p_payroll_run_id),
        total_gross = (SELECT COALESCE(SUM(gross_earning), 0) FROM public.payroll_records WHERE payroll_run_id = p_payroll_run_id),
        total_net_pay = (SELECT COALESCE(SUM(net_pay), 0) FROM public.payroll_records WHERE payroll_run_id = p_payroll_run_id)
    WHERE id = p_payroll_run_id;

    INSERT INTO public.payroll_audit_logs (
        company_id, module, period_id, month_year, action,
        previous_status, new_status, metadata, user_id
    ) VALUES (
        p_company_id, 'PAYROLL', p_payroll_run_id, v_run.month_year, 'SALARY_PREPROCESSED',
        v_run.status, 'PREPROCESSING',
        jsonb_build_object('total_employees', v_tot_processed, 'exceptions_count', v_tot_exceptions),
        p_user_id
    );

    RETURN jsonb_build_object(
        'success', true,
        'payroll_run_id', p_payroll_run_id,
        'employees_processed', v_tot_processed,
        'exceptions_count', v_tot_exceptions,
        'status', 'PREPROCESSING'
    );
END;
$function$;

-- Upgrade rpc_get_monthly_attendance_report with Worksite resolution & separated approval visibility
CREATE OR REPLACE FUNCTION public.rpc_get_monthly_attendance_report(
    p_company_id uuid,
    p_start_date date,
    p_end_date date,
    p_department_id bigint DEFAULT NULL::bigint,
    p_location_id bigint DEFAULT NULL::bigint,
    p_employee_id uuid DEFAULT NULL::uuid,
    p_shift_id bigint DEFAULT NULL::bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_result JSONB;
    v_default_off_days TEXT;
    v_standard_hours NUMERIC;
    v_grace_late INT := 15;
    v_grace_early INT := 15;
    v_half_day_hours NUMERIC := 4.0;
BEGIN
    SELECT COALESCE(oas.default_weekly_off_days, '5')
    INTO v_default_off_days
    FROM public.org_attendance_settings oas
    WHERE oas.company_id = p_company_id
    LIMIT 1;

    SELECT
        COALESCE(ast.standard_hours, 8.0),
        COALESCE(ast.grace_minutes_late, 15),
        COALESCE(ast.grace_minutes_early, 15),
        COALESCE(ast.half_day_hours, 4.0)
    INTO v_standard_hours, v_grace_late, v_grace_early, v_half_day_hours
    FROM public.attendance_settings ast
    WHERE ast.company_id = p_company_id
    LIMIT 1;

    IF v_default_off_days IS NULL THEN v_default_off_days := '5'; END IF;
    IF v_standard_hours IS NULL THEN v_standard_hours := 8.0; END IF;

    WITH emp_list AS (
        SELECT
            e.id,
            e.employee_code,
            e.name,
            e.status,
            e.department_id,
            COALESCE(d.name, e.department, 'General') AS department_name,
            COALESCE(e.designation, '') AS designation,
            e.location_id AS emp_location_id,
            COALESCE(loc.name, '') AS location_name,
            emp_geo.location_id AS emp_geofence_location_id,
            COALESCE(emp_geo.location_name, '') AS emp_geofence_name,
            e.manager_id,
            m.name AS manager_name,
            e.salary_amount,
            e.shift_timing_id,
            COALESCE(e.ot_applicable, true) AS ot_applicable,
            COALESCE(e.client_name, '') AS client_name
        FROM public.employees e
        LEFT JOIN public.departments d ON e.department_id = d.id
        LEFT JOIN public.locations loc ON e.location_id = loc.id
        LEFT JOIN LATERAL (
            SELECT el.location_id, el.location_name
            FROM public.employee_locations el
            WHERE el.employee_id = e.id AND COALESCE(el.is_active, true) = true
            ORDER BY COALESCE(el.is_primary, false) DESC, el.created_at ASC
            LIMIT 1
        ) emp_geo ON true
        LEFT JOIN public.employees m ON e.manager_id = m.id
        WHERE e.company_id = p_company_id
          AND (
            e.status = 'Active'
            OR EXISTS (
                SELECT 1 FROM public.attendance a
                WHERE a.employee_id = e.id AND a.date BETWEEN p_start_date AND p_end_date
            )
          )
          AND (p_employee_id IS NULL OR e.id = p_employee_id)
          AND (p_department_id IS NULL OR e.department_id = p_department_id)
          AND (
            p_location_id IS NULL
            OR e.location_id = p_location_id
            OR emp_geo.location_id = p_location_id
            OR EXISTS (
                SELECT 1 FROM public.attendance ax
                LEFT JOIN public.duty_roster drx ON drx.employee_id = ax.employee_id AND drx.date = ax.date AND drx.company_id = ax.company_id
                WHERE ax.employee_id = e.id AND ax.company_id = p_company_id AND ax.date BETWEEN p_start_date AND p_end_date
                  AND (ax.worksite_id = p_location_id OR drx.worksite_id = p_location_id)
            )
          )
    ),
    holidays AS (
        SELECT date, name
        FROM public.org_holidays
        WHERE company_id = p_company_id
          AND date BETWEEN p_start_date AND p_end_date
    ),
    approved_leaves AS (
        SELECT
            l.id AS leave_id,
            l.employee_id,
            l.type,
            l.start_date,
            l.end_date,
            l.reason,
            l.status,
            COALESCE(lt.is_paid, CASE WHEN l.type ILIKE '%without pay%' OR l.type ILIKE '%unpaid%' OR l.type = 'Personal Leave' THEN false ELSE true END) AS is_paid
        FROM public.leaves l
        LEFT JOIN public.org_leave_types lt ON (l.leave_type_id = lt.id OR l.type = lt.name)
        WHERE l.company_id = p_company_id
          AND l.status = 'Approved'
          AND l.start_date <= p_end_date
          AND l.end_date >= p_start_date
    ),
    mp_requests AS (
        SELECT DISTINCT ON (mpr.employee_id, mpr.request_date)
            mpr.id AS mp_id,
            mpr.employee_id,
            mpr.request_date,
            mpr.status AS mp_status,
            mpr.punch_type,
            mpr.reason AS mp_reason,
            wi.id AS wi_id,
            wi.status AS wi_status,
            COALESCE(wi.current_level_order, 1) AS current_level_order,
            wi.total_levels,
            app_emp.name AS pending_approver_name
        FROM public.missed_punch_requests mpr
        LEFT JOIN public.workflow_instances wi ON wi.entity_id = mpr.id AND wi.trigger_type = 'MISSED_PUNCH' AND wi.company_id = mpr.company_id
        LEFT JOIN public.employees app_emp ON wi.assigned_to_user_id = app_emp.id
        WHERE mpr.company_id = p_company_id
          AND mpr.request_date BETWEEN p_start_date AND p_end_date
        ORDER BY mpr.employee_id, mpr.request_date, mpr.created_at DESC
    ),
    ot_requests AS (
        SELECT DISTINCT ON (otr.employee_id, otr.request_date)
            otr.id AS ot_id,
            otr.employee_id,
            otr.request_date,
            otr.ot_hours AS req_ot_hours,
            otr.approved_hours AS req_approved_hours,
            otr.status AS ot_req_status,
            otr.reason AS ot_reason,
            wi.id AS wi_id,
            wi.status AS wi_status,
            COALESCE(wi.current_level_order, 1) AS current_level_order,
            wi.total_levels,
            app_emp.name AS pending_approver_name
        FROM public.overtime_requests otr
        LEFT JOIN public.workflow_instances wi ON wi.entity_id = otr.id AND wi.trigger_type = 'OVERTIME_REQUEST' AND wi.company_id = otr.company_id
        LEFT JOIN public.employees app_emp ON wi.assigned_to_user_id = app_emp.id
        WHERE otr.company_id = p_company_id
          AND otr.request_date BETWEEN p_start_date AND p_end_date
        ORDER BY otr.employee_id, otr.request_date, otr.created_at DESC
    ),
    att_raw AS (
        SELECT
            a.id,
            a.employee_id,
            a.date,
            a.check_in,
            a.check_out,
            COALESCE(a.punch_method, a.source, 'MANUAL') AS source,
            a.edit_reason,
            a.notes,
            a.is_processed,
            COALESCE(a.worksite_id, dr.worksite_id, e.emp_geofence_location_id, e.emp_location_id) AS worksite_id,
            public.fn_resolve_worksite_name(loc_att.name, loc_dr.name, a.notes, e.emp_geofence_name, e.location_name) AS worksite_name,
            COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) AS resolved_shift_id,
            st.name AS shift_name,
            COALESCE(st.start_time, '08:00:00'::time) AS shift_start,
            COALESCE(st.end_time, '16:00:00'::time) AS shift_end,
            COALESCE(st.is_overnight, (st.start_time > st.end_time), false) AS is_overnight,
            COALESCE(st.full_day_hours, v_standard_hours) AS scheduled_hours,
            COALESCE(st.grace_period_minutes, v_grace_late) AS grace_minutes,
            e.ot_applicable,
            (EXTRACT(DOW FROM a.date)::text = ANY(string_to_array(v_default_off_days, ',')) OR EXTRACT(DOW FROM a.date) = 5) AS is_off_day,
            EXISTS(SELECT 1 FROM holidays h WHERE h.date = a.date) AS is_holiday,
            CASE WHEN a.check_in IS NOT NULL THEN (a.check_in AT TIME ZONE 'Asia/Qatar') ELSE NULL END AS check_in_local,
            CASE WHEN a.check_out IS NOT NULL THEN (a.check_out AT TIME ZONE 'Asia/Qatar') ELSE NULL END AS check_out_local
        FROM public.attendance a
        JOIN emp_list e ON a.employee_id = e.id
        LEFT JOIN public.duty_roster dr ON dr.employee_id = a.employee_id AND dr.date = a.date AND dr.company_id = a.company_id
        LEFT JOIN public.locations loc_att ON a.worksite_id = loc_att.id
        LEFT JOIN public.locations loc_dr ON dr.worksite_id = loc_dr.id
        LEFT JOIN public.org_shift_timings st ON COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) = st.id
        WHERE a.company_id = p_company_id
          AND a.date BETWEEN p_start_date AND p_end_date
          AND (p_shift_id IS NULL OR COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) = p_shift_id)
          AND (p_location_id IS NULL OR COALESCE(a.worksite_id, dr.worksite_id, e.emp_geofence_location_id, e.emp_location_id) = p_location_id)
    ),
    att_effective AS (
        SELECT
            r.*,
            CASE
                WHEN r.check_in_local IS NOT NULL AND r.check_out_local IS NOT NULL THEN
                    CASE
                        WHEN r.is_overnight THEN
                            CASE
                                WHEN r.check_out_local <= r.check_in_local THEN r.check_out_local + interval '1 day'
                                WHEN r.check_out_local > (r.check_in_local::date + r.shift_end + interval '1 day 4 hours') THEN (r.check_in_local::date + r.shift_end + interval '1 day 4 hours')
                                ELSE r.check_out_local
                            END
                        ELSE
                            CASE
                                WHEN r.check_out_local::date > r.check_in_local::date THEN (r.check_in_local::date + r.shift_end + interval '4 hours')
                                ELSE r.check_out_local
                            END
                    END
                ELSE NULL
            END AS effective_checkout
        FROM att_raw r
    ),
    att_computed AS (
        SELECT
            r.id,
            r.employee_id,
            r.date,
            r.check_in,
            r.check_out,
            r.source,
            r.edit_reason,
            r.notes,
            r.worksite_id,
            r.worksite_name,
            r.is_processed,
            r.resolved_shift_id AS shift_id,
            r.shift_name,
            r.shift_start,
            r.shift_end,
            r.scheduled_hours,
            r.is_off_day,
            r.is_holiday,
            CASE
                WHEN r.check_in_local IS NOT NULL AND r.effective_checkout IS NOT NULL THEN
                    LEAST(16.0, GREATEST(0.0, ROUND((EXTRACT(EPOCH FROM (r.effective_checkout - r.check_in_local)) / 3600.0)::numeric, 2)))
                ELSE 0.0
            END AS total_hours,
            CASE
                WHEN NOT r.is_off_day AND NOT r.is_holiday AND r.check_in_local IS NOT NULL AND (r.check_in_local::time > (r.shift_start + (r.grace_minutes || ' minutes')::interval))
                THEN GREATEST(0, (EXTRACT(EPOCH FROM (r.check_in_local::time - r.shift_start)) / 60)::int)
                ELSE 0
            END AS late_minutes,
            CASE
                WHEN NOT r.is_off_day AND NOT r.is_holiday AND r.effective_checkout IS NOT NULL THEN
                    CASE
                        WHEN r.is_overnight THEN
                            CASE
                                WHEN r.effective_checkout::time < (r.shift_end - (v_grace_early || ' minutes')::interval) AND r.effective_checkout::time >= '00:00:00'::time
                                THEN GREATEST(0, (EXTRACT(EPOCH FROM (r.shift_end - r.effective_checkout::time)) / 60)::int)
                                ELSE 0
                            END
                        ELSE
                            CASE
                                WHEN r.effective_checkout::time < (r.shift_end - (v_grace_early || ' minutes')::interval)
                                THEN GREATEST(0, (EXTRACT(EPOCH FROM (r.shift_end - r.effective_checkout::time)) / 60)::int)
                                ELSE 0
                            END
                    END
                ELSE 0
            END AS early_minutes,
            CASE
                WHEN r.ot_applicable AND r.check_in_local IS NOT NULL AND r.effective_checkout IS NOT NULL THEN
                    CASE
                        WHEN r.is_off_day OR r.is_holiday THEN
                            LEAST(16.0, GREATEST(0.0, ROUND((EXTRACT(EPOCH FROM (r.effective_checkout - r.check_in_local)) / 3600.0)::numeric, 2)))
                        ELSE
                            GREATEST(0.0, ROUND((LEAST(16.0, (EXTRACT(EPOCH FROM (r.effective_checkout - r.check_in_local)) / 3600.0)::numeric) - r.scheduled_hours), 2))
                    END
                ELSE 0.0
            END AS ot_hours,
            CASE
                WHEN r.check_in IS NULL OR r.check_out IS NULL THEN
                    CASE
                        WHEN EXISTS(SELECT 1 FROM approved_leaves al WHERE al.employee_id = r.employee_id AND r.date BETWEEN al.start_date AND al.end_date)
                        THEN (SELECT al.type FROM approved_leaves al WHERE al.employee_id = r.employee_id AND r.date BETWEEN al.start_date AND al.end_date LIMIT 1)
                        WHEN r.is_off_day THEN 'Weekend'
                        WHEN r.is_holiday THEN 'Holiday'
                        WHEN r.check_in IS NOT NULL AND r.date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Qatar')::date THEN 'Present'
                        ELSE 'Absent'
                    END
                WHEN (
                    LEAST(16.0, GREATEST(0.0, ROUND((EXTRACT(EPOCH FROM (r.effective_checkout - r.check_in_local)) / 3600.0)::numeric, 2)))
                ) < 1.0 THEN
                    CASE
                        WHEN EXISTS(SELECT 1 FROM approved_leaves al WHERE al.employee_id = r.employee_id AND r.date BETWEEN al.start_date AND al.end_date)
                        THEN (SELECT al.type FROM approved_leaves al WHERE al.employee_id = r.employee_id AND r.date BETWEEN al.start_date AND al.end_date LIMIT 1)
                        WHEN r.is_off_day THEN 'Weekend'
                        WHEN r.is_holiday THEN 'Holiday'
                        ELSE 'Absent'
                    END
                WHEN (
                    LEAST(16.0, GREATEST(0.0, ROUND((EXTRACT(EPOCH FROM (r.effective_checkout - r.check_in_local)) / 3600.0)::numeric, 2)))
                ) < v_half_day_hours THEN 'Half Day'
                ELSE 'Present'
            END AS status,
            mp.mp_id,
            CASE
                WHEN mp.mp_id IS NOT NULL THEN
                    CASE
                        WHEN mp.mp_status = 'Pending' AND COALESCE(mp.current_level_order, 1) > 1 THEN 'Partially Approved'
                        WHEN mp.mp_status = 'Pending' THEN 'Pending Approval'
                        ELSE mp.mp_status
                    END
                ELSE 'Not Applicable'
            END AS attendance_application_status,
            mp.pending_approver_name AS mp_pending_approver_name,
            mp.current_level_order AS mp_current_level,
            ot.ot_id,
            ot.req_ot_hours,
            CASE WHEN ot.ot_req_status = 'Approved' THEN COALESCE(ot.req_approved_hours, ot.req_ot_hours, 0) ELSE 0 END AS approved_ot_hours,
            CASE
                WHEN ot.ot_id IS NOT NULL THEN
                    CASE
                        WHEN ot.ot_req_status = 'Pending' AND COALESCE(ot.current_level_order, 1) > 1 THEN 'Partially Approved'
                        WHEN ot.ot_req_status = 'Pending' THEN 'Pending Approval'
                        ELSE ot.ot_req_status
                    END
                ELSE NULL
            END AS raw_ot_approval_status,
            ot.pending_approver_name AS ot_pending_approver_name,
            ot.current_level_order AS ot_current_level
        FROM att_effective r
        LEFT JOIN mp_requests mp ON mp.employee_id = r.employee_id AND mp.request_date = r.date
        LEFT JOIN ot_requests ot ON ot.employee_id = r.employee_id AND ot.request_date = r.date
    ),
    att_enriched AS (
        SELECT
            c.*,
            COALESCE(
                c.raw_ot_approval_status,
                CASE WHEN c.ot_hours > 0 THEN 'Not Applied' ELSE 'No Overtime' END
            ) AS overtime_approval_status
        FROM att_computed c
    ),
    emp_summaries AS (
        SELECT
            e.id AS employee_id,
            e.employee_code,
            e.name AS employee_name,
            e.department_name,
            e.designation,
            e.location_name,
            COALESCE(
                NULLIF(TRIM((ARRAY_AGG(ar.worksite_name ORDER BY ar.date DESC) FILTER (WHERE ar.worksite_name IS NOT NULL AND ar.worksite_name <> 'Not Recorded'))[1]), ''),
                NULLIF(TRIM(e.emp_geofence_name), ''),
                NULLIF(TRIM(e.location_name), ''),
                'Not Recorded'
            ) AS worksite_name,
            e.manager_name,
            e.client_name,
            (p_end_date - p_start_date + 1) AS calendar_days,
            COUNT(CASE WHEN ar.status = 'Present' THEN 1 END) AS present_days,
            COUNT(CASE
                WHEN ar.status = 'Absent'
                 AND NOT EXISTS(SELECT 1 FROM approved_leaves al WHERE al.employee_id = e.id AND ar.date BETWEEN al.start_date AND al.end_date)
                THEN 1
            END) AS absent_days,
            COUNT(CASE WHEN ar.status = 'Half Day' THEN 1 END) AS half_days,
            COUNT(CASE WHEN ar.status IN ('Weekend', 'Off Day', 'Weekly Off') THEN 1 END) AS weekend_days,
            COUNT(CASE WHEN ar.status = 'Holiday' THEN 1 END) AS holiday_days,
            (
                SELECT COALESCE(SUM(LEAST(al.end_date, p_end_date) - GREATEST(al.start_date, p_start_date) + 1), 0)
                FROM approved_leaves al
                WHERE al.employee_id = e.id
            ) AS leave_days,
            COUNT(CASE WHEN ar.late_minutes > 0 THEN 1 END) AS late_days,
            COUNT(CASE WHEN ar.early_minutes > 0 THEN 1 END) AS early_days,
            COUNT(CASE WHEN ar.ot_hours > 0 THEN 1 END) AS ot_days,
            COALESCE(SUM(ar.ot_hours), 0) AS total_ot_hours,
            COALESCE(SUM(ar.approved_ot_hours), 0) AS total_approved_ot_hours,
            COALESCE(SUM(ar.total_hours), 0) AS total_worked_hours,
            COALESCE(AVG(NULLIF(ar.total_hours, 0)), 0) AS avg_worked_hours,
            COUNT(CASE WHEN ar.check_in IS NOT NULL AND ar.check_out IS NULL AND NOT ar.is_off_day AND ar.date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Qatar')::date THEN 1 END) AS missing_punch_days
        FROM emp_list e
        LEFT JOIN att_enriched ar ON e.id = ar.employee_id
        GROUP BY e.id, e.employee_code, e.name, e.department_name, e.designation, e.location_name, e.emp_geofence_name, e.manager_name, e.client_name
    )
    SELECT jsonb_build_object(
        'start_date', p_start_date,
        'end_date', p_end_date,
        'default_off_days', v_default_off_days,
        'standard_hours', v_standard_hours,
        'holidays', (SELECT COALESCE(jsonb_agg(h), '[]'::jsonb) FROM holidays h),
        'leaves', (SELECT COALESCE(jsonb_agg(l), '[]'::jsonb) FROM approved_leaves l),
        'employees', (
            SELECT COALESCE(jsonb_agg(
                jsonb_build_object(
                    'summary', to_jsonb(s),
                    'records', (
                        SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.date), '[]'::jsonb)
                        FROM att_enriched r
                        WHERE r.employee_id = s.employee_id
                    ),
                    'leaves', (
                        SELECT COALESCE(jsonb_agg(to_jsonb(al) ORDER BY al.start_date), '[]'::jsonb)
                        FROM approved_leaves al
                        WHERE al.employee_id = s.employee_id
                    )
                ) ORDER BY s.employee_name
            ), '[]'::jsonb)
            FROM emp_summaries s
        )
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

-- Upgrade rpc_get_overtime_report with worksite_name, accurate OT approval status, multi-level tracking, and p_location_id filter
DROP FUNCTION IF EXISTS public.rpc_get_overtime_report(uuid, date, date, uuid, bigint, text);

CREATE OR REPLACE FUNCTION public.rpc_get_overtime_report(
    p_company_id uuid,
    p_start_date date,
    p_end_date date,
    p_employee_id uuid DEFAULT NULL::uuid,
    p_department_id bigint DEFAULT NULL::bigint,
    p_approval_status text DEFAULT NULL::text,
    p_location_id bigint DEFAULT NULL::bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_result JSONB;
    v_ot_threshold NUMERIC;
    v_ot_multiplier NUMERIC;
    v_weekend_multiplier NUMERIC;
    v_holiday_multiplier NUMERIC;
    v_max_daily_ot NUMERIC;
    v_approval_required BOOLEAN;
    v_default_off_days TEXT;
BEGIN
    SELECT
        COALESCE(s.ot_threshold_hours, 8.0),
        COALESCE(s.ot_multiplier, 1.5),
        COALESCE(s.weekend_ot_multiplier, 2.0),
        COALESCE(s.holiday_ot_multiplier, 2.0),
        COALESCE(s.max_ot_hours_per_day, 4.0),
        COALESCE(s.ot_approval_required, true)
    INTO
        v_ot_threshold, v_ot_multiplier, v_weekend_multiplier,
        v_holiday_multiplier, v_max_daily_ot, v_approval_required
    FROM public.attendance_settings s
    WHERE s.company_id = p_company_id
    LIMIT 1;

    IF v_ot_threshold IS NULL THEN v_ot_threshold := 8.0; END IF;
    IF v_ot_multiplier IS NULL THEN v_ot_multiplier := 1.5; END IF;
    IF v_weekend_multiplier IS NULL THEN v_weekend_multiplier := 2.0; END IF;
    IF v_holiday_multiplier IS NULL THEN v_holiday_multiplier := 2.0; END IF;
    IF v_max_daily_ot IS NULL THEN v_max_daily_ot := 4.0; END IF;
    IF v_approval_required IS NULL THEN v_approval_required := true; END IF;

    SELECT COALESCE(default_weekly_off_days, '5,6')
    INTO v_default_off_days
    FROM public.org_attendance_settings
    WHERE company_id = p_company_id
    LIMIT 1;
    IF v_default_off_days IS NULL THEN v_default_off_days := '5,6'; END IF;

    WITH raw_ot AS (
        SELECT
            a.id,
            a.employee_id,
            e.employee_code,
            e.name AS employee_name,
            COALESCE(d.name, e.department, 'General') AS department_name,
            COALESCE(e.client_name, '') AS client_name,
            COALESCE(a.worksite_id, dr.worksite_id, emp_geo.location_id, e.location_id) AS worksite_id,
            public.fn_resolve_worksite_name(loc_att.name, loc_dr.name, a.notes, emp_geo.location_name, loc_emp.name) AS worksite_name,
            e.salary_amount,
            a.date,
            a.status AS attendance_status,
            a.check_in,
            a.check_out,
            COALESCE(a.total_hours, a.duration, 0) AS total_worked_hours,
            COALESCE(a.is_processed, false) AS is_processed,
            st.name AS shift_name,
            st.start_time AS scheduled_start,
            st.end_time AS scheduled_end,
            COALESCE(st.full_day_hours, v_ot_threshold) AS regular_hours,
            GREATEST(COALESCE(a.ot_hours, 0), GREATEST(COALESCE(a.total_hours, a.duration, 0) - COALESCE(st.full_day_hours, v_ot_threshold), 0)) AS raw_ot_hours,
            (EXISTS (SELECT 1 FROM public.org_holidays h WHERE h.company_id = p_company_id AND h.date = a.date)) AS is_holiday,
            (EXTRACT(DOW FROM a.date)::text = ANY(string_to_array(v_default_off_days, ','))) AS is_weekend,
            otr.id AS ot_request_id,
            otr.status AS req_status,
            otr.ot_hours AS req_ot_hours,
            otr.approved_hours AS req_approved_hours,
            COALESCE(approver.name, wi_app.name, ot_auth_l1.name, mgr.name) AS approver_name,
            wi.id AS workflow_instance_id,
            wi.current_level_order,
            wi.total_levels,
            wi_app.name AS pending_approver_name,
            otr.approved_at,
            otr.reason AS ot_reason
        FROM public.attendance a
        JOIN public.employees e ON a.employee_id = e.id
        LEFT JOIN public.departments d ON e.department_id = d.id
        LEFT JOIN public.employees mgr ON e.manager_id = mgr.id
        LEFT JOIN public.duty_roster dr ON dr.employee_id = a.employee_id AND dr.date = a.date AND dr.company_id = a.company_id
        LEFT JOIN public.locations loc_att ON a.worksite_id = loc_att.id
        LEFT JOIN public.locations loc_dr ON dr.worksite_id = loc_dr.id
        LEFT JOIN public.locations loc_emp ON e.location_id = loc_emp.id
        LEFT JOIN LATERAL (
            SELECT el.location_id, el.location_name
            FROM public.employee_locations el
            WHERE el.employee_id = e.id AND COALESCE(el.is_active, true) = true
            ORDER BY COALESCE(el.is_primary, false) DESC, el.created_at ASC
            LIMIT 1
        ) emp_geo ON true
        LEFT JOIN public.org_shift_timings st ON COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id) = st.id
        LEFT JOIN LATERAL (
            SELECT o.*
            FROM public.overtime_requests o
            WHERE o.company_id = a.company_id
              AND o.employee_id = a.employee_id
              AND o.request_date = a.date
            ORDER BY o.created_at DESC
            LIMIT 1
        ) otr ON true
        LEFT JOIN public.workflow_instances wi ON wi.entity_id = otr.id AND wi.trigger_type = 'OVERTIME_REQUEST' AND wi.company_id = a.company_id
        LEFT JOIN public.employees wi_app ON wi.assigned_to_user_id = wi_app.id
        LEFT JOIN public.employees approver ON otr.approved_by = approver.id
        LEFT JOIN public.employee_ot_authority eoa ON a.employee_id = eoa.employee_id AND eoa.is_active = true
        LEFT JOIN public.employees ot_auth_l1 ON eoa.approver_level_1 = ot_auth_l1.id
        WHERE a.company_id = p_company_id
          AND a.date BETWEEN p_start_date AND p_end_date
          AND (p_employee_id IS NULL OR a.employee_id = p_employee_id)
          AND (p_department_id IS NULL OR e.department_id = p_department_id)
          AND (p_location_id IS NULL OR COALESCE(a.worksite_id, dr.worksite_id, emp_geo.location_id, e.location_id) = p_location_id)
    ),
    calculated_ot AS (
        SELECT
            r.*,
            LEAST(r.raw_ot_hours, v_max_daily_ot) AS eligible_ot_hours,
            CASE
                WHEN r.is_holiday THEN 'Holiday OT'
                WHEN r.is_weekend THEN 'Weekend OT'
                ELSE 'Regular Day OT'
            END AS ot_type,
            CASE
                WHEN r.is_holiday THEN v_holiday_multiplier
                WHEN r.is_weekend THEN v_weekend_multiplier
                ELSE v_ot_multiplier
            END AS multiplier,
            -- Preserve explicit OT request status separately from attendance processing state.
            CASE
                WHEN NOT v_approval_required THEN 'Not Required'
                WHEN r.req_status IS NOT NULL THEN r.req_status
                ELSE 'Not Applied'
            END AS final_approval_status,
            CASE
                WHEN NOT v_approval_required THEN 'Approved'
                WHEN r.req_status = 'Pending' AND COALESCE(r.current_level_order, 1) > 1 THEN 'Partially Approved'
                WHEN r.req_status = 'Pending' THEN 'Pending Approval'
                WHEN r.req_status IS NOT NULL THEN r.req_status
                ELSE 'Not Applied'
            END AS ot_approval_status,
            COALESCE(
                CASE WHEN r.req_status = 'Approved' THEN COALESCE(r.req_approved_hours, r.req_ot_hours, 0) END,
                CASE WHEN NOT v_approval_required THEN LEAST(r.raw_ot_hours, v_max_daily_ot) ELSE 0 END
            ) AS approved_ot_hours_display,
            ROUND(
                (COALESCE(r.salary_amount, 0) / (30.0 * v_ot_threshold)) * LEAST(r.raw_ot_hours, v_max_daily_ot) *
                CASE WHEN r.is_holiday THEN v_holiday_multiplier WHEN r.is_weekend THEN v_weekend_multiplier ELSE v_ot_multiplier END,
                2
            ) AS estimated_ot_amount
        FROM raw_ot r
        WHERE r.raw_ot_hours > 0 OR r.ot_request_id IS NOT NULL
    ),
    filtered_ot AS (
        SELECT *
        FROM calculated_ot
        WHERE (p_approval_status IS NULL OR final_approval_status = p_approval_status OR ot_approval_status = p_approval_status)
    ),
    dept_summaries AS (
        SELECT
            COALESCE(department_name, 'Unassigned') AS department,
            COUNT(DISTINCT employee_id) AS employees_count,
            COUNT(*) AS ot_days,
            ROUND(SUM(eligible_ot_hours), 2) AS total_ot_hours,
            ROUND(SUM(approved_ot_hours_display), 2) AS approved_ot_hours,
            ROUND(SUM(estimated_ot_amount), 2) AS total_ot_cost
        FROM filtered_ot
        GROUP BY department_name
    )
    SELECT jsonb_build_object(
        'start_date', p_start_date,
        'end_date', p_end_date,
        'rules', jsonb_build_object(
            'threshold_hours', v_ot_threshold,
            'standard_multiplier', v_ot_multiplier,
            'weekend_multiplier', v_weekend_multiplier,
            'holiday_multiplier', v_holiday_multiplier,
            'max_daily_cap', v_max_daily_ot,
            'approval_required', v_approval_required
        ),
        'summary', jsonb_build_object(
            'total_employees', (SELECT COUNT(DISTINCT employee_id) FROM filtered_ot),
            'total_ot_days', (SELECT COUNT(*) FROM filtered_ot),
            'total_ot_hours', (SELECT COALESCE(ROUND(SUM(eligible_ot_hours), 2), 0) FROM filtered_ot),
            'approved_ot_hours', (SELECT COALESCE(ROUND(SUM(approved_ot_hours_display), 2), 0) FROM filtered_ot),
            'pending_ot_hours', (SELECT COALESCE(ROUND(SUM(CASE WHEN final_approval_status = 'Pending' THEN eligible_ot_hours ELSE 0 END), 2), 0) FROM filtered_ot),
            'not_applied_ot_hours', (SELECT COALESCE(ROUND(SUM(CASE WHEN final_approval_status = 'Not Applied' THEN eligible_ot_hours ELSE 0 END), 2), 0) FROM filtered_ot),
            'rejected_ot_hours', (SELECT COALESCE(ROUND(SUM(CASE WHEN final_approval_status = 'Rejected' THEN eligible_ot_hours ELSE 0 END), 2), 0) FROM filtered_ot),
            'total_estimated_cost', (SELECT COALESCE(ROUND(SUM(estimated_ot_amount), 2), 0) FROM filtered_ot)
        ),
        'department_summary', (SELECT COALESCE(jsonb_agg(to_jsonb(ds)), '[]'::jsonb) FROM dept_summaries ds),
        'records', (SELECT COALESCE(jsonb_agg(to_jsonb(fo) ORDER BY fo.date DESC, fo.employee_name), '[]'::jsonb) FROM filtered_ot fo)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

-- Upgrade rpc_get_late_early_report with worksite_name, attendance_application_status, and p_location_id filter
DROP FUNCTION IF EXISTS public.rpc_get_late_early_report(uuid, date, date, uuid, bigint, integer, integer);

CREATE OR REPLACE FUNCTION public.rpc_get_late_early_report(
    p_company_id uuid,
    p_start_date date,
    p_end_date date,
    p_employee_id uuid DEFAULT NULL::uuid,
    p_department_id bigint DEFAULT NULL::bigint,
    p_min_late_minutes integer DEFAULT 0,
    p_min_early_minutes integer DEFAULT 0,
    p_location_id bigint DEFAULT NULL::bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
    v_result JSONB;
    v_grace_late INT;
    v_grace_early INT;
BEGIN
    SELECT
        COALESCE(s.grace_minutes_late, 15),
        COALESCE(s.grace_minutes_early, 15)
    INTO v_grace_late, v_grace_early
    FROM public.attendance_settings s
    WHERE s.company_id = p_company_id
    LIMIT 1;

    IF v_grace_late IS NULL THEN v_grace_late := 15; END IF;
    IF v_grace_early IS NULL THEN v_grace_early := 15; END IF;

    WITH base_records AS (
        SELECT
            a.id,
            a.employee_id,
            e.employee_code,
            e.name AS employee_name,
            COALESCE(d.name, e.department, 'General') AS department_name,
            COALESCE(e.client_name, '') AS client_name,
            COALESCE(a.worksite_id, dr.worksite_id, emp_geo.location_id, e.location_id) AS worksite_id,
            public.fn_resolve_worksite_name(loc_att.name, loc_dr.name, a.notes, emp_geo.location_name, loc_emp.name) AS worksite_name,
            a.date,
            a.check_in,
            a.check_out,
            a.status,
            COALESCE(a.total_hours, a.duration, 0) AS total_worked_hours,
            COALESCE(a.punch_method, a.source, 'MANUAL') AS punch_source,
            a.edit_reason,
            st.name AS shift_name,
            st.start_time AS scheduled_start,
            st.end_time AS scheduled_end,
            COALESCE(st.grace_period_minutes, v_grace_late) AS effective_grace_late,
            v_grace_early AS effective_grace_early,
            st.is_overnight,
            COALESCE(a.late_minutes, 0) AS stored_late_minutes,
            COALESCE(a.early_minutes, 0) AS stored_early_minutes,
            COALESCE(mp.status, 'Not Applicable') AS attendance_application_status
        FROM public.attendance a
        JOIN public.employees e ON a.employee_id = e.id
        LEFT JOIN public.departments d ON e.department_id = d.id
        LEFT JOIN public.duty_roster dr ON dr.employee_id = a.employee_id AND dr.date = a.date AND dr.company_id = a.company_id
        LEFT JOIN public.locations loc_att ON a.worksite_id = loc_att.id
        LEFT JOIN public.locations loc_dr ON dr.worksite_id = loc_dr.id
        LEFT JOIN public.locations loc_emp ON e.location_id = loc_emp.id
        LEFT JOIN LATERAL (
            SELECT el.location_id, el.location_name
            FROM public.employee_locations el
            WHERE el.employee_id = e.id AND COALESCE(el.is_active, true) = true
            ORDER BY COALESCE(el.is_primary, false) DESC, el.created_at ASC
            LIMIT 1
        ) emp_geo ON true
        LEFT JOIN public.org_shift_timings st ON COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id) = st.id
        LEFT JOIN LATERAL (
            SELECT mpr.status
            FROM public.missed_punch_requests mpr
            WHERE mpr.company_id = a.company_id AND mpr.employee_id = a.employee_id AND mpr.request_date = a.date
            ORDER BY mpr.created_at DESC
            LIMIT 1
        ) mp ON true
        WHERE a.company_id = p_company_id
          AND a.date BETWEEN p_start_date AND p_end_date
          AND (p_employee_id IS NULL OR a.employee_id = p_employee_id)
          AND (p_department_id IS NULL OR e.department_id = p_department_id)
          AND (p_location_id IS NULL OR COALESCE(a.worksite_id, dr.worksite_id, emp_geo.location_id, e.location_id) = p_location_id)
          AND (a.check_in IS NOT NULL OR a.check_out IS NOT NULL)
    ),
    calculated_incidents AS (
        SELECT
            b.*,
            CASE
                WHEN b.stored_late_minutes > 0 THEN b.stored_late_minutes
                WHEN b.check_in IS NOT NULL AND b.scheduled_start IS NOT NULL THEN
                    GREATEST(
                        0,
                        EXTRACT(EPOCH FROM ((b.check_in AT TIME ZONE 'Asia/Qatar')::time - b.scheduled_start))::int / 60 - b.effective_grace_late
                    )
                ELSE 0
            END AS computed_late_minutes,
            CASE
                WHEN b.stored_early_minutes > 0 THEN b.stored_early_minutes
                WHEN b.check_out IS NOT NULL AND b.scheduled_end IS NOT NULL AND NOT COALESCE(b.is_overnight, false) THEN
                    GREATEST(
                        0,
                        EXTRACT(EPOCH FROM (b.scheduled_end - (b.check_out AT TIME ZONE 'Asia/Qatar')::time))::int / 60 - b.effective_grace_early
                    )
                ELSE 0
            END AS computed_early_minutes
        FROM base_records b
    ),
    filtered_incidents AS (
        SELECT *
        FROM calculated_incidents
        WHERE (computed_late_minutes >= p_min_late_minutes AND computed_late_minutes > 0)
           OR (computed_early_minutes >= p_min_early_minutes AND computed_early_minutes > 0)
    ),
    emp_summary AS (
        SELECT
            employee_id,
            employee_code,
            employee_name,
            department_name,
            MAX(worksite_name) FILTER (WHERE worksite_name IS NOT NULL AND worksite_name <> 'Not Recorded') AS worksite_name,
            COUNT(CASE WHEN computed_late_minutes > 0 THEN 1 END) AS late_occurrences,
            COALESCE(SUM(computed_late_minutes), 0) AS total_late_minutes,
            COUNT(CASE WHEN computed_early_minutes > 0 THEN 1 END) AS early_occurrences,
            COALESCE(SUM(computed_early_minutes), 0) AS total_early_minutes
        FROM filtered_incidents
        GROUP BY employee_id, employee_code, employee_name, department_name
    )
    SELECT jsonb_build_object(
        'start_date', p_start_date,
        'end_date', p_end_date,
        'grace_late', v_grace_late,
        'grace_early', v_grace_early,
        'summary', jsonb_build_object(
            'total_late_employees', (SELECT COUNT(DISTINCT employee_id) FROM filtered_incidents WHERE computed_late_minutes > 0),
            'total_late_occurrences', (SELECT COUNT(*) FROM filtered_incidents WHERE computed_late_minutes > 0),
            'total_late_minutes', (SELECT COALESCE(SUM(computed_late_minutes), 0) FROM filtered_incidents),
            'avg_late_minutes', (SELECT COALESCE(ROUND(AVG(computed_late_minutes), 1), 0) FROM filtered_incidents WHERE computed_late_minutes > 0),
            'total_early_employees', (SELECT COUNT(DISTINCT employee_id) FROM filtered_incidents WHERE computed_early_minutes > 0),
            'total_early_occurrences', (SELECT COUNT(*) FROM filtered_incidents WHERE computed_early_minutes > 0),
            'total_early_minutes', (SELECT COALESCE(SUM(computed_early_minutes), 0) FROM filtered_incidents),
            'avg_early_minutes', (SELECT COALESCE(ROUND(AVG(computed_early_minutes), 1), 0) FROM filtered_incidents WHERE computed_early_minutes > 0)
        ),
        'employee_summary', (SELECT COALESCE(jsonb_agg(to_jsonb(es) ORDER BY es.total_late_minutes DESC, es.total_early_minutes DESC), '[]'::jsonb) FROM emp_summary es),
        'records', (SELECT COALESCE(jsonb_agg(to_jsonb(fi) ORDER BY fi.date DESC, fi.computed_late_minutes DESC), '[]'::jsonb) FROM filtered_incidents fi)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

-- ============================================================================
-- 4. EMAIL NOTIFICATION INFRASTRUCTURE (REQ 6 — DISABLED BY DEFAULT)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.org_email_settings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL UNIQUE REFERENCES public.companies(id) ON DELETE CASCADE,
    is_enabled boolean NOT NULL DEFAULT false,
    provider text NOT NULL DEFAULT 'SMTP' CHECK (provider IN ('SMTP', 'RESEND')),
    smtp_host text,
    smtp_port integer NOT NULL DEFAULT 587,
    smtp_secure boolean NOT NULL DEFAULT false,
    smtp_username text,
    sender_name text,
    sender_email text,
    reply_to_email text,
    daily_limit integer NOT NULL DEFAULT 500,
    has_secret boolean NOT NULL DEFAULT false,
    secret_last4 text,
    last_tested_at timestamptz,
    last_test_status text,
    last_test_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);

-- Strictly server-side secret storage (zero client RLS policies -> service_role only)
CREATE TABLE IF NOT EXISTS public.org_email_secrets (
    company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
    secret_value text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by uuid
);

CREATE TABLE IF NOT EXISTS public.email_templates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    event_type text NOT NULL,
    name text NOT NULL,
    subject_template text NOT NULL,
    body_html_template text NOT NULL,
    body_text_template text,
    available_variables text[] DEFAULT ARRAY['employee_name', 'company_name', 'request_date', 'status', 'approver_name', 'remarks', 'action_url']::text[],
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (company_id, event_type)
);

CREATE TABLE IF NOT EXISTS public.email_queue (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    idempotency_key text UNIQUE,
    event_type text NOT NULL,
    module text,
    entity_type text,
    entity_id uuid,
    recipient_email text NOT NULL,
    recipient_name text,
    recipient_user_id uuid,
    subject text NOT NULL,
    body_html text NOT NULL,
    body_text text,
    payload jsonb,
    status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED_DISABLED', 'CANCELLED')),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 3,
    last_error text,
    scheduled_for timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid
);

CREATE TABLE IF NOT EXISTS public.email_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    queue_id uuid REFERENCES public.email_queue(id) ON DELETE SET NULL,
    event_type text NOT NULL,
    module text,
    entity_type text,
    entity_id uuid,
    recipient_email text NOT NULL,
    recipient_name text,
    subject text NOT NULL,
    provider text,
    status text NOT NULL CHECK (status IN ('SENT', 'FAILED', 'SKIPPED_DISABLED', 'TEST_SENT')),
    provider_message_id text,
    error_message text,
    sent_by uuid,
    sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_email_queue_comp_status ON public.email_queue (company_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS idx_email_logs_comp_sent_at ON public.email_logs (company_id, sent_at DESC);

ALTER TABLE public.org_email_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_email_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;

-- Company-scoped InitPlan RLS policies (org_email_secrets intentionally has zero client policies)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'org_email_settings' AND policyname = 'Tenant Select Email Settings') THEN
        CREATE POLICY "Tenant Select Email Settings" ON public.org_email_settings
            FOR SELECT TO authenticated
            USING (company_id = (select public.get_my_company_id()));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'org_email_settings' AND policyname = 'Tenant Manage Email Settings') THEN
        CREATE POLICY "Tenant Manage Email Settings" ON public.org_email_settings
            FOR ALL TO authenticated
            USING (company_id = (select public.get_my_company_id()))
            WITH CHECK (company_id = (select public.get_my_company_id()));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'email_templates' AND policyname = 'Tenant Access Email Templates') THEN
        CREATE POLICY "Tenant Access Email Templates" ON public.email_templates
            FOR ALL TO authenticated
            USING (company_id = (select public.get_my_company_id()))
            WITH CHECK (company_id = (select public.get_my_company_id()));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'email_queue' AND policyname = 'Tenant Access Email Queue') THEN
        CREATE POLICY "Tenant Access Email Queue" ON public.email_queue
            FOR ALL TO authenticated
            USING (company_id = (select public.get_my_company_id()))
            WITH CHECK (company_id = (select public.get_my_company_id()));
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'email_logs' AND policyname = 'Tenant Access Email Logs') THEN
        CREATE POLICY "Tenant Access Email Logs" ON public.email_logs
            FOR ALL TO authenticated
            USING (company_id = (select public.get_my_company_id()))
            WITH CHECK (company_id = (select public.get_my_company_id()));
    END IF;
END $$;

-- Seed default disabled-by-default settings row only if company has none yet
INSERT INTO public.org_email_settings (company_id, is_enabled, provider, smtp_port, smtp_secure)
SELECT c.id, false, 'SMTP', 587, false
FROM public.companies c
WHERE NOT EXISTS (SELECT 1 FROM public.org_email_settings s WHERE s.company_id = c.id);

-- ============================================================================
-- 5. REPORT SCHEMA REGISTRY ADDITIVE ENTRIES & SECURITY HARDENING
-- ============================================================================

INSERT INTO public.report_schema_registry (module, field_key, field_label, data_type, is_filterable, source_table, is_sortable)
SELECT 'ATTENDANCE', v.field_key, v.field_label, v.data_type, v.is_filterable, v.source_table, v.is_sortable
FROM (VALUES
    ('worksite_id', 'Worksite', 'text', true, 'attendance', true),
    ('notes', 'Site / Remarks', 'text', true, 'attendance', true),
    ('ot_hours', 'Overtime Hours', 'number', true, 'attendance', true),
    ('late_minutes', 'Late Minutes', 'number', true, 'attendance', true),
    ('early_minutes', 'Early Leave Minutes', 'number', true, 'attendance', true)
) AS v(field_key, field_label, data_type, is_filterable, source_table, is_sortable)
WHERE NOT EXISTS (
    SELECT 1 FROM public.report_schema_registry r
    WHERE r.module = 'ATTENDANCE' AND r.field_key = v.field_key AND r.source_table = v.source_table
);

-- Fix is_crm_admin() to verify granted = true
CREATE OR REPLACE FUNCTION public.is_crm_admin(p_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
    SELECT EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = p_user_id
          AND LOWER(COALESCE(p.role, '')) IN ('admin', 'super admin', 'superadmin', 'managing director', 'ceo', 'crm manager')
    )
    OR EXISTS (
        SELECT 1
        FROM public.user_permissions up
        WHERE up.user_id = p_user_id
          AND up.granted = true
          AND up.permission IN ('*', 'crm.*', 'crm.admin')
    );
$function$;

-- Tighten notifications SELECT/UPDATE/DELETE to recipient scope while allowing company-wide INSERT
DROP POLICY IF EXISTS "Tenant Isolation" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Select Own Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Insert Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Update Own Notifications" ON public.notifications;
DROP POLICY IF EXISTS "Tenant Delete Own Notifications" ON public.notifications;

CREATE POLICY "Tenant Select Own Notifications" ON public.notifications
    FOR SELECT TO authenticated
    USING (
        company_id = (select public.get_my_company_id())
        AND (
            user_id IS NULL
            OR user_id = (select auth.uid())
            OR user_id IN (SELECT e.id FROM public.employees e WHERE e.profile_id = (select auth.uid()))
        )
    );

CREATE POLICY "Tenant Insert Notifications" ON public.notifications
    FOR INSERT TO authenticated
    WITH CHECK (company_id = (select public.get_my_company_id()));

CREATE POLICY "Tenant Update Own Notifications" ON public.notifications
    FOR UPDATE TO authenticated
    USING (
        company_id = (select public.get_my_company_id())
        AND (
            user_id IS NULL
            OR user_id = (select auth.uid())
            OR user_id IN (SELECT e.id FROM public.employees e WHERE e.profile_id = (select auth.uid()))
        )
    )
    WITH CHECK (company_id = (select public.get_my_company_id()));

CREATE POLICY "Tenant Delete Own Notifications" ON public.notifications
    FOR DELETE TO authenticated
    USING (
        company_id = (select public.get_my_company_id())
        AND (
            user_id = (select auth.uid())
            OR user_id IN (SELECT e.id FROM public.employees e WHERE e.profile_id = (select auth.uid()))
        )
    );

COMMIT;
