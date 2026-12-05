-- Migration: 20261205133000_saturday_schedule_and_approval_sync.sql
-- Purpose:
--   1. Add configurable Saturday short-day schedule (09:00 - 13:00, 4 working hours)
--      on org_attendance_settings and configure PEC's company settings as requested.
--   2. Update rpc_recalculate_attendance_shift_rules, rpc_get_monthly_attendance_report,
--      and rpc_get_late_early_report to:
--        * Evaluate Saturdays using saturday_start_time / saturday_end_time / saturday_working_hours
--        * Respect company grace_minutes_late when shift grace is 0/unset
--        * Prevent Day-shift evening punches or approved missed punches from stealing next-day check-in
--        * Treat dates with Approved missed_punch_requests as Present (0 absent, 0 late)
--   3. Safe & additive: Does NOT delete/modify historical attendance or payroll snapshots.

BEGIN;

ALTER TABLE public.org_attendance_settings
    ADD COLUMN IF NOT EXISTS saturday_short_day_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS saturday_start_time time NOT NULL DEFAULT '09:00:00'::time,
    ADD COLUMN IF NOT EXISTS saturday_end_time time NOT NULL DEFAULT '13:00:00'::time,
    ADD COLUMN IF NOT EXISTS saturday_working_hours numeric NOT NULL DEFAULT 4.0;

-- Configure PEC Saturday 9:00 AM - 1:00 PM (4h) rule as explicitly requested by client
UPDATE public.org_attendance_settings
SET
    saturday_short_day_enabled = true,
    saturday_start_time = '09:00:00'::time,
    saturday_end_time = '13:00:00'::time,
    saturday_working_hours = 4.0,
    updated_at = now()
WHERE company_id = '0c0b0d78-4531-412e-8fa3-bbc74b7145ae';

CREATE OR REPLACE FUNCTION public.rpc_recalculate_attendance_shift_rules(
    p_company_id uuid,
    p_start_date date,
    p_end_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_updated_count INT := 0;
    v_grace_late INT := 15;
    v_grace_early INT := 15;
    v_standard_hours NUMERIC := 8.0;
    v_half_day_hours NUMERIC := 4.0;
    v_default_off_days TEXT := '5';
    v_sat_enabled BOOLEAN := false;
    v_sat_start TIME := '09:00:00'::time;
    v_sat_end TIME := '13:00:00'::time;
    v_sat_hours NUMERIC := 4.0;
    v_rec RECORD;
    v_pair RECORD;
    v_shift_start TIME;
    v_shift_end TIME;
    v_shift_hours NUMERIC;
    v_is_overnight BOOLEAN;
    v_checkin_local TIMESTAMP;
    v_checkout_local TIMESTAMP;
    v_effective_checkout TIMESTAMP;
    v_worked_hours NUMERIC;
    v_late_mins INT;
    v_early_mins INT;
    v_ot_hrs NUMERIC;
    v_status TEXT;
    v_effective_shift_id BIGINT;
    v_eff_grace_late INT;
    v_is_off_day BOOLEAN;
    v_is_holiday BOOLEAN;
    v_is_sat_short BOOLEAN;
    v_has_approved_mp BOOLEAN;
BEGIN
    SELECT
        COALESCE(grace_minutes_late, 15),
        COALESCE(grace_minutes_early, 15),
        COALESCE(standard_hours, 8.0),
        COALESCE(half_day_hours, 4.0)
    INTO v_grace_late, v_grace_early, v_standard_hours, v_half_day_hours
    FROM public.attendance_settings
    WHERE company_id = p_company_id
    LIMIT 1;

    SELECT
        COALESCE(default_weekly_off_days, '5'),
        COALESCE(saturday_short_day_enabled, false),
        COALESCE(saturday_start_time, '09:00:00'::time),
        COALESCE(saturday_end_time, '13:00:00'::time),
        COALESCE(saturday_working_hours, 4.0)
    INTO v_default_off_days, v_sat_enabled, v_sat_start, v_sat_end, v_sat_hours
    FROM public.org_attendance_settings
    WHERE company_id = p_company_id
    LIMIT 1;

    IF v_default_off_days IS NULL THEN v_default_off_days := '5'; END IF;

    -- Safe Night-Shift Pairing: Only pair rows belonging to explicit overnight shifts,
    -- and NEVER steal a check-in from a missed_punch_approval day or overwrite another missed punch day.
    FOR v_pair IN (
        SELECT
            prev.id AS prev_id,
            curr.id AS curr_id,
            COALESCE(curr.check_out, curr.check_in) AS checkout_ts,
            COALESCE(curr.check_out_location, curr.check_in_location) AS checkout_loc,
            COALESCE(curr.check_out_lat, curr.check_in_lat) AS checkout_lat,
            COALESCE(curr.check_out_lng, curr.check_in_lng) AS checkout_lng
        FROM public.attendance prev
        JOIN public.attendance curr ON prev.company_id = curr.company_id
                                   AND prev.employee_id = curr.employee_id
                                   AND curr.date = prev.date + interval '1 day'
        WHERE prev.company_id = p_company_id
          AND prev.date BETWEEN (p_start_date - interval '1 day') AND p_end_date
          AND prev.check_in IS NOT NULL
          AND COALESCE(prev.source, '') <> 'missed_punch_approval'
          AND COALESCE(curr.source, '') <> 'missed_punch_approval'
          AND (prev.check_in AT TIME ZONE 'Asia/Qatar')::time >= '17:00:00'::time
          AND curr.check_in IS NOT NULL
          AND (curr.check_in AT TIME ZONE 'Asia/Qatar')::time <= '11:00:00'::time
          AND (curr.total_hours < 1.0 OR curr.check_in = curr.check_out OR prev.check_out IS NULL)
          AND (
              EXISTS (
                  SELECT 1 FROM public.duty_roster dr
                  JOIN public.org_shift_timings st ON dr.shift_id = st.id
                  WHERE dr.employee_id = prev.employee_id AND dr.date = prev.date
                    AND (st.is_overnight = true OR st.start_time > st.end_time OR st.start_time >= '17:00:00'::time)
              )
              OR EXISTS (
                  SELECT 1 FROM public.employees e
                  JOIN public.org_shift_timings st ON e.shift_timing_id = st.id
                  WHERE e.id = prev.employee_id
                    AND (st.is_overnight = true OR st.start_time > st.end_time OR st.start_time >= '17:00:00'::time)
              )
          )
    ) LOOP
        UPDATE public.attendance SET
            check_out = v_pair.checkout_ts,
            check_out_location = COALESCE(check_out_location, v_pair.checkout_loc),
            check_out_lat = COALESCE(check_out_lat, v_pair.checkout_lat),
            check_out_lng = COALESCE(check_out_lng, v_pair.checkout_lng)
        WHERE id = v_pair.prev_id
          AND (
              check_out IS DISTINCT FROM v_pair.checkout_ts
              OR check_out_location IS DISTINCT FROM COALESCE(check_out_location, v_pair.checkout_loc)
              OR check_out_lat IS DISTINCT FROM COALESCE(check_out_lat, v_pair.checkout_lat)
              OR check_out_lng IS DISTINCT FROM COALESCE(check_out_lng, v_pair.checkout_lng)
          );

        UPDATE public.attendance SET
            check_in = NULL,
            check_out = NULL,
            total_hours = 0,
            duration = 0,
            status = CASE
                WHEN (EXTRACT(DOW FROM date)::text = ANY(string_to_array(v_default_off_days, ',')) OR EXTRACT(DOW FROM date) = 5) THEN 'Weekend'
                ELSE 'Absent'
            END
        WHERE id = v_pair.curr_id
          AND (check_in IS NOT NULL OR check_out IS NOT NULL OR total_hours IS DISTINCT FROM 0);
    END LOOP;

    FOR v_rec IN
        SELECT
            a.id,
            a.employee_id,
            a.date,
            a.check_in,
            a.check_out,
            a.source,
            COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) AS resolved_shift_id,
            COALESCE(e.ot_applicable, true) as ot_applicable,
            st.name AS shift_name,
            st.start_time,
            st.end_time,
            COALESCE(st.is_overnight, (st.start_time > st.end_time), false) AS is_overnight,
            COALESCE(st.full_day_hours, 8.0) as full_day_hours,
            NULLIF(st.grace_period_minutes, 0) as shift_grace,
            dr.shift_id AS roster_shift_id
        FROM public.attendance a
        JOIN public.employees e ON a.employee_id = e.id
        LEFT JOIN public.duty_roster dr ON dr.employee_id = a.employee_id AND dr.date = a.date AND dr.company_id = a.company_id
        LEFT JOIN public.org_shift_timings st ON COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) = st.id
        WHERE a.company_id = p_company_id
        AND a.date BETWEEN p_start_date AND p_end_date
    LOOP
        v_effective_shift_id := v_rec.resolved_shift_id;
        v_is_off_day := (EXTRACT(DOW FROM v_rec.date)::text = ANY(string_to_array(v_default_off_days, ',')) OR EXTRACT(DOW FROM v_rec.date) = 5);
        v_is_holiday := EXISTS(SELECT 1 FROM public.org_holidays h WHERE h.company_id = p_company_id AND h.date = v_rec.date);
        v_is_sat_short := (v_sat_enabled AND EXTRACT(DOW FROM v_rec.date) = 6 AND NOT v_is_off_day AND NOT v_is_holiday);

        IF v_is_sat_short AND NOT COALESCE(v_rec.is_overnight, false) THEN
            v_shift_start := v_sat_start;
            v_shift_end := v_sat_end;
            v_is_overnight := false;
            v_shift_hours := v_sat_hours;
        ELSE
            v_shift_start := COALESCE(v_rec.start_time, '08:00:00'::time);
            v_shift_end := COALESCE(v_rec.end_time, '16:00:00'::time);
            v_is_overnight := COALESCE(v_rec.is_overnight, (v_shift_start > v_shift_end), false);
            v_shift_hours := COALESCE(v_rec.full_day_hours, 8.0);
        END IF;

        v_eff_grace_late := COALESCE(v_rec.shift_grace, v_grace_late, 15);

        SELECT EXISTS (
            SELECT 1 FROM public.missed_punch_requests mp
            WHERE mp.company_id = p_company_id
              AND mp.employee_id = v_rec.employee_id
              AND mp.request_date = v_rec.date
              AND mp.status = 'Approved'
        ) INTO v_has_approved_mp;

        v_late_mins := 0;
        v_early_mins := 0;
        v_worked_hours := 0;
        v_ot_hrs := 0;

        IF v_rec.check_in IS NOT NULL THEN
            v_checkin_local := v_rec.check_in AT TIME ZONE 'Asia/Qatar';

            IF NOT v_has_approved_mp AND NOT v_is_off_day AND NOT v_is_holiday AND v_checkin_local::time > (v_shift_start + (v_eff_grace_late || ' minutes')::interval) THEN
                v_late_mins := EXTRACT(EPOCH FROM (v_checkin_local::time - v_shift_start)) / 60;
                IF v_late_mins < 0 THEN v_late_mins := 0; END IF;
            ELSE
                v_late_mins := 0;
            END IF;

            IF v_rec.check_out IS NOT NULL THEN
                v_checkout_local := v_rec.check_out AT TIME ZONE 'Asia/Qatar';
                v_effective_checkout := v_checkout_local;

                IF v_is_overnight THEN
                    IF v_effective_checkout <= v_checkin_local THEN
                        v_effective_checkout := v_effective_checkout + interval '1 day';
                    ELSIF v_effective_checkout > (v_checkin_local::date + v_shift_end + interval '1 day 4 hours') THEN
                        v_effective_checkout := (v_checkin_local::date + v_shift_end + interval '1 day 4 hours');
                    END IF;
                ELSE
                    IF v_effective_checkout::date = v_checkin_local::date THEN
                        v_effective_checkout := v_checkout_local;
                    ELSE
                        IF v_checkin_local::time >= '17:00:00'::time THEN
                            v_effective_checkout := v_checkout_local;
                        ELSE
                            v_effective_checkout := (v_checkin_local::date + v_shift_end + interval '4 hours');
                        END IF;
                    END IF;
                END IF;

                v_worked_hours := ROUND((EXTRACT(EPOCH FROM (v_effective_checkout - v_checkin_local)) / 3600.0)::numeric, 2);
                IF v_worked_hours < 0 THEN v_worked_hours := 0; END IF;
                IF v_worked_hours > 16.0 THEN v_worked_hours := 16.0; END IF;

                IF NOT v_has_approved_mp AND NOT v_is_off_day AND NOT v_is_holiday THEN
                    IF v_is_overnight THEN
                        IF v_effective_checkout::time < (v_shift_end - (v_grace_early || ' minutes')::interval) AND v_effective_checkout::time >= '00:00:00'::time THEN
                            v_early_mins := EXTRACT(EPOCH FROM (v_shift_end - v_effective_checkout::time)) / 60;
                            IF v_early_mins < 0 THEN v_early_mins := 0; END IF;
                        ELSE
                            v_early_mins := 0;
                        END IF;
                    ELSE
                        IF v_effective_checkout::time < (v_shift_end - (v_grace_early || ' minutes')::interval) THEN
                            v_early_mins := EXTRACT(EPOCH FROM (v_shift_end - v_effective_checkout::time)) / 60;
                            IF v_early_mins < 0 THEN v_early_mins := 0; END IF;
                        ELSE
                            v_early_mins := 0;
                        END IF;
                    END IF;
                END IF;

                IF v_rec.ot_applicable THEN
                    IF v_is_off_day OR v_is_holiday THEN
                        v_ot_hrs := v_worked_hours;
                    ELSIF v_worked_hours > v_shift_hours THEN
                        v_ot_hrs := ROUND((v_worked_hours - v_shift_hours)::numeric, 2);
                    ELSE
                        v_ot_hrs := 0;
                    END IF;
                ELSE
                    v_ot_hrs := 0;
                END IF;

                IF v_has_approved_mp THEN
                    v_status := 'Present';
                ELSIF v_worked_hours < 1.0 THEN
                    IF v_is_off_day THEN
                        v_status := 'Weekend';
                    ELSIF v_is_holiday THEN
                        v_status := 'Holiday';
                    ELSE
                        v_status := 'Absent';
                    END IF;
                ELSIF NOT v_is_sat_short AND v_worked_hours < v_half_day_hours THEN
                    v_status := 'Half Day';
                ELSIF v_is_sat_short AND v_worked_hours < LEAST(2.0, v_half_day_hours) THEN
                    v_status := 'Half Day';
                ELSE
                    v_status := 'Present';
                END IF;
            ELSE
                IF v_has_approved_mp THEN
                    v_status := 'Present';
                ELSIF v_is_off_day THEN
                    v_status := 'Weekend';
                ELSIF v_is_holiday THEN
                    v_status := 'Holiday';
                ELSIF v_rec.date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Qatar')::date THEN
                    v_status := 'Present';
                ELSE
                    v_worked_hours := 0;
                    v_status := 'Absent';
                END IF;
            END IF;
        ELSE
            v_worked_hours := 0;
            IF v_has_approved_mp THEN
                v_status := 'Present';
            ELSIF v_is_off_day THEN
                v_status := 'Weekend';
            ELSIF v_is_holiday THEN
                v_status := 'Holiday';
            ELSE
                v_status := 'Absent';
            END IF;
        END IF;

        UPDATE public.attendance SET
            total_hours = v_worked_hours,
            duration = v_worked_hours,
            late_minutes = v_late_mins,
            early_minutes = v_early_mins,
            ot_hours = v_ot_hrs,
            status = v_status,
            shift_id = v_effective_shift_id
        WHERE id = v_rec.id
          AND (
              total_hours IS DISTINCT FROM v_worked_hours
              OR duration IS DISTINCT FROM v_worked_hours
              OR late_minutes IS DISTINCT FROM v_late_mins
              OR early_minutes IS DISTINCT FROM v_early_mins
              OR ot_hours IS DISTINCT FROM v_ot_hrs
              OR status IS DISTINCT FROM v_status
              OR shift_id IS DISTINCT FROM v_effective_shift_id
          );

        IF FOUND THEN
            v_updated_count := v_updated_count + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', true,
        'updated_records', v_updated_count,
        'start_date', p_start_date,
        'end_date', p_end_date
    );
END;
$function$;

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
    v_sat_enabled BOOLEAN := false;
    v_sat_start TIME := '09:00:00'::time;
    v_sat_end TIME := '13:00:00'::time;
    v_sat_hours NUMERIC := 4.0;
BEGIN
    SELECT
        COALESCE(oas.default_weekly_off_days, '5'),
        COALESCE(oas.saturday_short_day_enabled, false),
        COALESCE(oas.saturday_start_time, '09:00:00'::time),
        COALESCE(oas.saturday_end_time, '13:00:00'::time),
        COALESCE(oas.saturday_working_hours, 4.0)
    INTO v_default_off_days, v_sat_enabled, v_sat_start, v_sat_end, v_sat_hours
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
            (EXTRACT(DOW FROM a.date)::text = ANY(string_to_array(v_default_off_days, ',')) OR EXTRACT(DOW FROM a.date) = 5) AS is_off_day,
            EXISTS(SELECT 1 FROM holidays h WHERE h.date = a.date) AS is_holiday,
            (v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT (EXTRACT(DOW FROM a.date)::text = ANY(string_to_array(v_default_off_days, ',')) OR EXTRACT(DOW FROM a.date) = 5) AND NOT EXISTS(SELECT 1 FROM holidays h WHERE h.date = a.date) AND NOT COALESCE(st.is_overnight, (st.start_time > st.end_time), false)) AS is_sat_short,
            CASE
                WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, (st.start_time > st.end_time), false) THEN v_sat_start
                ELSE COALESCE(st.start_time, '08:00:00'::time)
            END AS shift_start,
            CASE
                WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, (st.start_time > st.end_time), false) THEN v_sat_end
                ELSE COALESCE(st.end_time, '16:00:00'::time)
            END AS shift_end,
            COALESCE(st.is_overnight, (st.start_time > st.end_time), false) AS is_overnight,
            CASE
                WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, (st.start_time > st.end_time), false) THEN v_sat_hours
                ELSE COALESCE(st.full_day_hours, v_standard_hours)
            END AS scheduled_hours,
            COALESCE(NULLIF(st.grace_period_minutes, 0), v_grace_late) AS grace_minutes,
            e.ot_applicable,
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
            CASE WHEN r.is_sat_short THEN 'Saturday (09:00-13:00)' ELSE r.shift_name END AS shift_name,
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
                WHEN COALESCE(mp.mp_status, '') = 'Approved' THEN 0
                WHEN NOT r.is_off_day AND NOT r.is_holiday AND r.check_in_local IS NOT NULL AND (r.check_in_local::time > (r.shift_start + (r.grace_minutes || ' minutes')::interval))
                THEN GREATEST(0, (EXTRACT(EPOCH FROM (r.check_in_local::time - r.shift_start)) / 60)::int)
                ELSE 0
            END AS late_minutes,
            CASE
                WHEN COALESCE(mp.mp_status, '') = 'Approved' THEN 0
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
                WHEN COALESCE(mp.mp_status, '') = 'Approved' THEN 'Present'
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
                WHEN NOT r.is_sat_short AND (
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
            COUNT(CASE WHEN ar.check_in IS NOT NULL AND ar.check_out IS NULL AND NOT ar.is_off_day AND ar.attendance_application_status <> 'Approved' AND ar.date < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Qatar')::date THEN 1 END) AS missing_punch_days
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
    v_sat_enabled BOOLEAN := false;
    v_sat_start TIME := '09:00:00'::time;
    v_sat_end TIME := '13:00:00'::time;
BEGIN
    SELECT
        COALESCE(s.grace_minutes_late, 15),
        COALESCE(s.grace_minutes_early, 15)
    INTO v_grace_late, v_grace_early
    FROM public.attendance_settings s
    WHERE s.company_id = p_company_id
    LIMIT 1;

    SELECT
        COALESCE(oas.saturday_short_day_enabled, false),
        COALESCE(oas.saturday_start_time, '09:00:00'::time),
        COALESCE(oas.saturday_end_time, '13:00:00'::time)
    INTO v_sat_enabled, v_sat_start, v_sat_end
    FROM public.org_attendance_settings oas
    WHERE oas.company_id = p_company_id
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
            CASE WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, false) THEN 'Saturday (09:00-13:00)' ELSE st.name END AS shift_name,
            CASE WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, false) THEN v_sat_start ELSE COALESCE(st.start_time, '08:00:00'::time) END AS scheduled_start,
            CASE WHEN v_sat_enabled AND EXTRACT(DOW FROM a.date) = 6 AND NOT COALESCE(st.is_overnight, false) THEN v_sat_end ELSE COALESCE(st.end_time, '16:00:00'::time) END AS scheduled_end,
            COALESCE(NULLIF(st.grace_period_minutes, 0), v_grace_late) AS effective_grace_late,
            v_grace_early AS effective_grace_early,
            st.is_overnight,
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
        LEFT JOIN public.org_shift_timings st ON COALESCE(dr.shift_id, a.shift_id, e.shift_timing_id, 1) = st.id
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
                WHEN b.attendance_application_status = 'Approved' THEN 0
                WHEN b.check_in IS NOT NULL AND b.scheduled_start IS NOT NULL AND (b.check_in AT TIME ZONE 'Asia/Qatar')::time > (b.scheduled_start + (b.effective_grace_late || ' minutes')::interval) THEN
                    GREATEST(0, (EXTRACT(EPOCH FROM ((b.check_in AT TIME ZONE 'Asia/Qatar')::time - b.scheduled_start)) / 60)::int)
                ELSE 0
            END AS computed_late_minutes,
            CASE
                WHEN b.attendance_application_status = 'Approved' THEN 0
                WHEN b.check_out IS NOT NULL AND b.scheduled_end IS NOT NULL AND NOT COALESCE(b.is_overnight, false) AND (b.check_out AT TIME ZONE 'Asia/Qatar')::time < (b.scheduled_end - (b.effective_grace_early || ' minutes')::interval) THEN
                    GREATEST(0, (EXTRACT(EPOCH FROM (b.scheduled_end - (b.check_out AT TIME ZONE 'Asia/Qatar')::time)) / 60)::int)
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

COMMIT;
