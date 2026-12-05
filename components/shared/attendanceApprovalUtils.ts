export type AttendanceApplicationApprovalStatus =
    | 'Not Applicable'
    | 'Pending Approval'
    | 'Partially Approved'
    | 'Approved'
    | 'Rejected'
    | 'Returned for Correction'
    | 'Cancelled';

export type OvertimeApprovalStatus =
    | 'No Overtime'
    | 'Not Applied'
    | 'Pending Approval'
    | 'Partially Approved'
    | 'Approved'
    | 'Rejected'
    | 'Returned for Correction'
    | 'Cancelled';

export const resolveClientWorksite = (opts: {
    attWorksiteName?: string | null;
    rosterWorksiteName?: string | null;
    notes?: string | null;
    geofenceName?: string | null;
    empLocationName?: string | null;
}): string => {
    const candidates = [
        opts.attWorksiteName,
        opts.rosterWorksiteName,
        opts.notes,
        opts.geofenceName,
        opts.empLocationName,
    ];
    for (const c of candidates) {
        if (typeof c === 'string' && c.trim().length > 0 && c.trim() !== 'Not Recorded') {
            return c.trim();
        }
    }
    return 'Not Recorded';
};

export const mapAttendanceApplicationStatus = (
    mpReq?: any | null,
    workflowInst?: any | null
): AttendanceApplicationApprovalStatus => {
    if (!mpReq) return 'Not Applicable';
    const raw = String(mpReq.status || '').trim();
    if (raw === 'Approved') return 'Approved';
    if (raw === 'Rejected') return 'Rejected';
    if (raw === 'Cancelled') return 'Cancelled';
    if (raw === 'Returned for Correction') return 'Returned for Correction';
    if (raw === 'Pending') {
        const levelOrder = Number(workflowInst?.current_level_order || 1);
        if (levelOrder > 1) return 'Partially Approved';
        return 'Pending Approval';
    }
    return 'Pending Approval';
};

export const mapOvertimeApprovalStatus = (
    otReq?: any | null,
    rawOtHours?: number | null,
    workflowInst?: any | null
): OvertimeApprovalStatus => {
    if (!otReq) {
        return Number(rawOtHours || 0) > 0 ? 'Not Applied' : 'No Overtime';
    }
    const raw = String(otReq.status || '').trim();
    if (raw === 'Approved') return 'Approved';
    if (raw === 'Rejected') return 'Rejected';
    if (raw === 'Cancelled') return 'Cancelled';
    if (raw === 'Returned for Correction') return 'Returned for Correction';
    if (raw === 'Pending') {
        const levelOrder = Number(workflowInst?.current_level_order || 1);
        if (levelOrder > 1) return 'Partially Approved';
        return 'Pending Approval';
    }
    return 'Pending Approval';
};

export const approvalBadgeClass = (status: string): string => {
    switch (status) {
        case 'Approved':
            return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800';
        case 'Partially Approved':
            return 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-800';
        case 'Pending Approval':
        case 'Pending':
            return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800';
        case 'Returned for Correction':
            return 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-800';
        case 'Rejected':
            return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/30 dark:text-rose-300 dark:border-rose-800';
        case 'Cancelled':
            return 'bg-slate-100 text-slate-600 border-slate-300 dark:bg-zinc-800 dark:text-slate-400 dark:border-zinc-700';
        case 'Not Applied':
            return 'bg-indigo-50 text-indigo-600 border-indigo-200 dark:bg-indigo-900/20 dark:text-indigo-300 dark:border-indigo-800';
        default:
            return 'bg-slate-50 text-slate-400 border-slate-200 dark:bg-zinc-800/60 dark:text-slate-500 dark:border-zinc-800';
    }
};

export const formatRefNumber = (type: string, id?: string | null): string => {
    if (!id) return '—';
    const prefix =
        type === 'MISSED_PUNCH'
            ? 'MP'
            : type === 'OVERTIME_REQUEST'
            ? 'OT'
            : type === 'LEAVE_REQUEST'
            ? 'LV'
            : 'WF';
    return `${prefix}-${id.slice(0, 8).toUpperCase()}`;
};

export interface LevelMatrixRow {
    levelOrder: number;
    levelLabel: string;
    approverId?: string | null;
    approverName: string;
    status: 'Approved' | 'Rejected' | 'Returned for Correction' | 'Pending' | 'Not Reached' | 'Cancelled';
    actedAt?: string | null;
    remarks?: string | null;
    comment?: string | null;
}

const parseHmsSeconds = (hms?: string | null, fallback = '08:00:00'): number => {
    const raw = (hms || fallback).trim().slice(0, 8);
    const parts = raw.split(':').map((n) => parseInt(n, 10) || 0);
    const h = parts[0] || 0;
    const m = parts[1] || 0;
    const s = parts[2] || 0;
    return h * 3600 + m * 60 + s;
};

const getQatarSecondsOfDay = (isoOrTime?: string | null): number | null => {
    if (!isoOrTime) return null;
    try {
        const dt = new Date(isoOrTime);
        if (!isNaN(dt.getTime())) {
            const qatarHms = new Intl.DateTimeFormat('en-GB', {
                timeZone: 'Asia/Qatar',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
            }).format(dt);
            return parseHmsSeconds(qatarHms);
        }
        if (isoOrTime.includes(':')) {
            return parseHmsSeconds(isoOrTime);
        }
    } catch {
        // ignore parse errors
    }
    return null;
};

export const formatQatarTimeShort = (isoOrTime?: string | null): string => {
    if (!isoOrTime) return '';
    try {
        const dt = new Date(isoOrTime);
        if (!isNaN(dt.getTime())) {
            return dt.toLocaleTimeString('en-US', {
                timeZone: 'Asia/Qatar',
                hour: '2-digit',
                minute: '2-digit',
            });
        }
    } catch {
        // ignore
    }
    return '';
};

export interface EffectiveAttendanceState {
    status: string;
    checkIn: string | null;
    checkOut: string | null;
    lateMinutes: number;
    clearedByApproval: boolean;
    isSaturdayShortDay: boolean;
    approvedDetailText: string | null;
}

/**
 * Synchronizes raw attendance state with approved missed-punch requests,
 * Saturday short-day schedule (e.g. 09:00-13:00), and company grace minutes.
 */
export const resolveEffectiveAttendanceState = (opts: {
    record?: any | null;
    mpReq?: any | null;
    dateStr: string;
    isOffDay?: boolean;
    isHoliday?: boolean;
    isLeaveDay?: boolean;
    shiftStartTime?: string | null;
    graceMinutes?: number | null;
    isOvernight?: boolean;
    saturdayShortDayEnabled?: boolean;
    saturdayStartTime?: string | null;
}): EffectiveAttendanceState => {
    const rec = opts.record || null;
    const mpReq = opts.mpReq || null;
    const mpApproved = mpReq?.status === 'Approved';
    const mpType = String(mpReq?.punch_type || '').toLowerCase();

    const checkIn = rec?.check_in || (mpApproved && mpType === 'check_in' ? mpReq?.requested_time || null : null);
    const checkOut = rec?.check_out || (mpApproved && mpType === 'check_out' ? mpReq?.requested_time || null : null);

    let status = rec?.status || (checkIn && !checkOut ? 'Missing Punch' : 'Absent');
    const lowerStatus = String(status).toLowerCase();

    if (
        mpApproved &&
        !opts.isLeaveDay &&
        (lowerStatus === 'absent' ||
            lowerStatus === 'missing punch' ||
            lowerStatus === 'no punch logged' ||
            lowerStatus === 'not marked' ||
            lowerStatus === '')
    ) {
        status = 'Present';
    }

    const dow = new Date(`${opts.dateStr}T12:00:00Z`).getUTCDay();
    const isSaturdayShortDay = Boolean(
        opts.saturdayShortDayEnabled &&
            dow === 6 &&
            !opts.isOffDay &&
            !opts.isHoliday &&
            !opts.isLeaveDay &&
            !opts.isOvernight
    );

    let lateMinutes = Number(rec?.late_minutes || 0);
    if (mpApproved || opts.isOffDay || opts.isHoliday || opts.isLeaveDay) {
        lateMinutes = 0;
    } else if (checkIn) {
        const checkInSec = getQatarSecondsOfDay(checkIn);
        const startHms = isSaturdayShortDay
            ? opts.saturdayStartTime || '09:00:00'
            : opts.shiftStartTime || '08:00:00';
        const startSec = parseHmsSeconds(startHms);
        const graceSec = (Number(opts.graceMinutes) > 0 ? Number(opts.graceMinutes) : 15) * 60;
        if (checkInSec !== null) {
            lateMinutes = checkInSec > startSec + graceSec ? Math.max(0, Math.floor((checkInSec - startSec) / 60)) : 0;
        }
    }

    let approvedDetailText: string | null = null;
    if (mpApproved) {
        const label = mpType === 'check_out' ? 'Out' : 'In';
        const t = formatQatarTimeShort(mpReq?.requested_time);
        approvedDetailText = t ? `${label} ${t}` : `${label} Approved`;
    }

    return {
        status,
        checkIn,
        checkOut,
        lateMinutes,
        clearedByApproval: mpApproved,
        isSaturdayShortDay,
        approvedDetailText,
    };
};
