import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
    Edit3, Clock, Users, User, Building2, Filter, TrendingUp, AlertTriangle, Check, X, Plus, Download,
    ChevronLeft, ChevronRight, Calendar, Save, Loader2, Eye, Search, BarChart3,
    Lock, Unlock, ShieldCheck, RefreshCcw, AlertCircle, Layers, ClipboardList, MapPin,
    Upload, ExternalLink, FileSpreadsheet, CheckCircle2, XCircle, Globe, Settings, FileText, SlidersHorizontal
} from 'lucide-react';
import { Employee } from '../../hrms/types';
import { supabase } from '../../../lib/supabase';
import { AttendanceSettings } from './AttendanceSettings';
import { AttendanceReportsSuite } from './reports/AttendanceReportsSuite';
import { useAuth } from '../../../contexts/AuthContext';
import { WorkflowEngine } from '../../../lib/WorkflowEngine';
import { ApprovalDetailsDrawer, ApprovalDetailsTarget } from '../../shared/ApprovalDetailsDrawer';
import {
    approvalBadgeClass,
    mapAttendanceApplicationStatus,
    mapOvertimeApprovalStatus,
    resolveClientWorksite,
    resolveEffectiveAttendanceState,
} from '../../shared/attendanceApprovalUtils';

type SubTab = 'OVERVIEW' | 'DAILY' | 'MONTHLY' | 'MISSED_PUNCH' | 'SHIFTS' | 'DUTY_ROSTER' | 'LOCATION_MAPPING' | 'OUTDOOR_REPORT' | 'SETTINGS' | 'REPORTS';

interface AttendanceModuleProps {
    employees: Employee[];
}

// ─── Helpers ────────────────────────────────────────────────────────────
const todayStr = () => new Date().toISOString().split('T')[0];

const formatTime = (isoStr: string | null): string => {
    if (!isoStr) return '--:--';
    try {
        return new Date(isoStr).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    } catch {
        if (isoStr.includes(':')) {
            const [h, m] = isoStr.split(':');
            const hour = parseInt(h);
            const ampm = hour >= 12 ? 'PM' : 'AM';
            return `${hour % 12 || 12}:${m} ${ampm}`;
        }
        return isoStr;
    }
};

const calcDuration = (checkIn: string | null, checkOut: string | null): number => {
    if (!checkIn || !checkOut) return 0;
    try {
        const d1 = new Date(checkIn);
        const d2 = new Date(checkOut);
        if (isNaN(d1.getTime()) || isNaN(d2.getTime())) return 0;
        return Math.max(0, parseFloat(((d2.getTime() - d1.getTime()) / (1000 * 60 * 60)).toFixed(2)));
    } catch {
        return 0;
    }
};

const isOffDay = (date: Date, offDays: number[]): boolean => {
    return offDays.includes(date.getDay());
};

const isFutureDate = (dateStr: string): boolean => dateStr > todayStr();

const statusColor = (status: string) => {
    switch (status) {
        case 'Present': return 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400 dark:border-emerald-800';
        case 'Absent': return 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-900/30 dark:text-rose-400 dark:border-rose-800';
        case 'Half Day': return 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-800';
        case 'On Leave': return 'bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400 dark:border-blue-800';
        case 'Weekend': return 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-zinc-800 dark:text-zinc-500 dark:border-zinc-700';
        default: return 'bg-slate-50 text-slate-400 border-slate-200 dark:bg-zinc-800/50 dark:text-zinc-500 dark:border-zinc-700';
    }
};

const statusDot = (status: string) => {
    switch (status) {
        case 'Present': return 'bg-emerald-500';
        case 'Absent': return 'bg-rose-500';
        case 'Half Day': return 'bg-amber-500';
        case 'On Leave': return 'bg-blue-500';
        case 'Weekend': return 'bg-slate-400';
        default: return 'bg-slate-300';
    }
};

const processingStatusBadge = (status: string) => {
    switch (status) {
        case 'FINALIZED':
        case 'PROCESSED': return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-700';
        case 'LOCKED': return 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400 border border-rose-300 dark:border-rose-700';
        case 'REVIEW': return 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 border border-amber-300 dark:border-amber-700';
        case 'PROCESSING': return 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400 border border-purple-300 dark:border-purple-700';
        case 'REOPENED': return 'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400 border border-orange-300 dark:border-orange-700';
        default: return 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400 border border-blue-300 dark:border-blue-700';
    }
};

// ─── Main Component ─────────────────────────────────────────────────────
export const AttendanceModule: React.FC<AttendanceModuleProps> = ({ employees }) => {
    const { currentCompanyId } = useAuth();
    const companyId = currentCompanyId || '';
    const [subTab, setSubTab] = useState<SubTab>('OVERVIEW');
    const [companyOffDays, setCompanyOffDays] = useState<number[]>([5, 6]);

    useEffect(() => {
        if (!companyId) return;
        const fetchOffDays = async () => {
            const { data } = await (supabase as any).from('attendance_settings')
                .select('*').eq('company_id', companyId).maybeSingle();
            if ((data as any)?.default_weekly_off_days) {
                setCompanyOffDays((data as any).default_weekly_off_days.split(',').map(Number).filter((n: number) => !isNaN(n)));
            }
        };
        fetchOffDays();
    }, [companyId]);

    const activeEmployees = useMemo(() =>
        employees.filter(e => e.status === 'Active'), [employees]);

    const tabs: { id: SubTab; label: string; icon: any }[] = [
        { id: 'OVERVIEW', label: 'Overview', icon: BarChart3 },
        { id: 'DAILY', label: 'Daily', icon: Clock },
        { id: 'MONTHLY', label: 'Monthly', icon: Calendar },
        { id: 'MISSED_PUNCH', label: 'Missed Punch Applications', icon: AlertTriangle },
        { id: 'SHIFTS', label: 'Shifts', icon: Layers },
        { id: 'DUTY_ROSTER', label: 'Duty Roster', icon: ClipboardList },
        { id: 'LOCATION_MAPPING', label: 'Location Mapping', icon: MapPin },
        { id: 'OUTDOOR_REPORT', label: 'Outdoor Report', icon: ClipboardList },
        { id: 'SETTINGS', label: 'OT & Attendance Settings', icon: Settings },
        { id: 'REPORTS', label: 'Reports', icon: FileText },
    ];

    return (
        <div className="p-8 h-full flex flex-col animate-page-enter">
            <header className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 shrink-0 gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-slate-900 dark:text-white tracking-tight">Attendance</h2>
                    <p className="text-slate-500 dark:text-slate-400 text-sm font-medium mt-1">
                        Manage and monitor employee attendance, shifts & rules
                    </p>
                </div>
                <div className="bg-slate-100 dark:bg-zinc-800 p-1 rounded-2xl flex gap-1 overflow-x-auto">
                    {tabs.map(t => (
                        <button
                            key={t.id}
                            onClick={() => setSubTab(t.id)}
                            className={`px-4 py-2 rounded-xl text-sm font-bold transition-all flex items-center gap-2 whitespace-nowrap ${subTab === t.id
                                ? 'bg-white dark:bg-zinc-700 text-indigo-600 dark:text-white shadow-sm'
                                : 'text-slate-500 dark:bg-zinc-800 dark:text-slate-400 hover:text-indigo-500'
                                }`}
                        >
                            <t.icon className="w-4 h-4" /> {t.label}
                        </button>
                    ))}
                </div>
            </header>

            <div className="flex-1 overflow-hidden">
                {subTab === 'OVERVIEW' && <OverviewTab employees={activeEmployees} companyId={companyId} />}
                {subTab === 'DAILY' && <DailyTab employees={activeEmployees} companyId={companyId} />}
                {subTab === 'MONTHLY' && <MonthlyTab employees={activeEmployees} companyId={companyId} companyOffDays={companyOffDays} />}
                {subTab === 'MISSED_PUNCH' && <MissedPunchTab employees={activeEmployees} companyId={companyId} />}
                {subTab === 'SHIFTS' && <ShiftsTab companyId={companyId} />}
                {subTab === 'DUTY_ROSTER' && <DutyRosterTab employees={activeEmployees} companyId={companyId} companyOffDays={companyOffDays} />}
                {subTab === 'LOCATION_MAPPING' && <LocationMappingTab employees={activeEmployees} companyId={companyId} />}
                {subTab === 'OUTDOOR_REPORT' && <OutdoorReportTab employees={activeEmployees} companyId={companyId} />}
                {subTab === 'SETTINGS' && <AttendanceSettings />}
                {subTab === 'REPORTS' && <AttendanceReportsSuite />}
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 1: OVERVIEW
// ═══════════════════════════════════════════════════════════════════════
export const OverviewTab: React.FC<{ employees: Employee[]; companyId: string }> = ({ employees, companyId }) => {
    const [records, setRecords] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const today = todayStr();

    useEffect(() => {
        if (companyId) fetchToday();
    }, [companyId]);

    const fetchToday = async () => {
        setLoading(true);
        const { data } = await supabase.from('attendance')
            .select('*')
            .eq('company_id', companyId)
            .eq('date', today);
        setRecords(data || []);
        setLoading(false);
    };

    const stats = useMemo(() => {
        const present = records.filter(r => r.status === 'Present').length;
        const absent = records.filter(r => r.status === 'Absent').length;
        const half = records.filter(r => r.status === 'Half Day').length;
        const leave = records.filter(r => r.status === 'On Leave').length;
        const notMarked = employees.length - records.length;
        const avgHours = records.length > 0
            ? (records.reduce((sum, r) => sum + (r.total_hours || 0), 0) / records.length).toFixed(1)
            : '0.0';
        return { present, absent, half, leave, notMarked, avgHours, total: employees.length };
    }, [records, employees]);

    const merged = useMemo(() => {
        return employees.map(emp => {
            const rec = records.find(r => r.employee_id === emp.id);
            return { ...emp, attendance: rec || null, currentStatus: rec?.status || 'Not Marked' };
        });
    }, [employees, records]);

    return (
        <div className="h-full overflow-y-auto space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                {[
                    { label: 'Total', value: stats.total, color: 'text-slate-700 dark:text-white', bg: 'bg-white dark:bg-zinc-900/70', icon: Users },
                    { label: 'Present', value: stats.present, color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-900/20', icon: Check },
                    { label: 'Absent', value: stats.absent, color: 'text-rose-600', bg: 'bg-rose-50 dark:bg-rose-900/20', icon: X },
                    { label: 'Half Day', value: stats.half, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/20', icon: Clock },
                    { label: 'On Leave', value: stats.leave, color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/20', icon: Calendar },
                    { label: 'Not Marked', value: stats.notMarked, color: 'text-slate-500', bg: 'bg-slate-50 dark:bg-zinc-800', icon: AlertTriangle },
                ].map((card, i) => (
                    <div key={i} className={`${card.bg} rounded-2xl p-5 border border-white/60 dark:border-zinc-800 shadow-sm`}>
                        <div className="flex items-center justify-between mb-3">
                            <card.icon className={`w-5 h-5 ${card.color} opacity-60`} />
                        </div>
                        <p className={`text-3xl font-black ${card.color}`}>{card.value}</p>
                        <p className="text-xs font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider mt-1">{card.label}</p>
                    </div>
                ))}
            </div>

            <div className="bg-gradient-to-r from-indigo-500 to-purple-600 rounded-2xl p-6 text-white flex items-center justify-between">
                <div>
                    <p className="text-sm font-bold uppercase tracking-wider opacity-80">Avg. Working Hours Today</p>
                    <p className="text-4xl font-black mt-1">{stats.avgHours} <span className="text-lg opacity-70">hrs</span></p>
                </div>
                <TrendingUp className="w-10 h-10 opacity-30" />
            </div>

            <div className="bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 dark:border-zinc-800">
                    <h3 className="font-bold text-slate-800 dark:text-white">Today's Status — {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
                </div>
                <div className="overflow-y-auto max-h-[400px]">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/80 dark:bg-zinc-800/80 sticky top-0 z-10">
                            <tr>
                                <th className="px-6 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Employee</th>
                                <th className="px-6 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Status</th>
                                <th className="px-6 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Check In</th>
                                <th className="px-6 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Check Out</th>
                                <th className="px-6 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Hours</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/50 dark:divide-zinc-800/50">
                            {loading ? (
                                <tr><td colSpan={5} className="text-center py-10 text-slate-400"><Loader2 className="w-5 h-5 mx-auto animate-spin" /></td></tr>
                            ) : merged.map(emp => (
                                <tr key={emp.id} className="hover:bg-indigo-50/30 dark:hover:bg-indigo-900/10 transition-colors">
                                    <td className="px-6 py-3">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-zinc-700 flex items-center justify-center text-xs font-bold text-slate-600 dark:text-slate-300 ring-2 ring-white dark:ring-zinc-800 overflow-hidden">
                                                {emp.avatar && !emp.avatar.includes('ui-avatars') ?
                                                    <img src={emp.avatar} className="w-full h-full object-cover" /> :
                                                    emp.name?.charAt(0) || '?'}
                                            </div>
                                            <div>
                                                <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{emp.name}</span>
                                                <p className="text-[10px] text-slate-400">{emp.employee_code || ''}</p>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-6 py-3">
                                        <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${statusColor(emp.currentStatus)}`}>
                                            {emp.currentStatus}
                                        </span>
                                    </td>
                                    <td className="px-6 py-3 text-sm font-mono text-slate-600 dark:text-slate-400">{formatTime(emp.attendance?.check_in)}</td>
                                    <td className="px-6 py-3 text-sm font-mono text-slate-600 dark:text-slate-400">{formatTime(emp.attendance?.check_out)}</td>
                                    <td className="px-6 py-3 text-sm font-bold text-slate-800 dark:text-white">{emp.attendance?.total_hours ? `${emp.attendance.total_hours}h` : '-'}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 2: DAILY ATTENDANCE
// ═══════════════════════════════════════════════════════════════════════
const DAILY_COLUMN_DEFS = [
    { key: 'employeeCode', label: 'Employee Code', defaultVisible: false },
    { key: 'department', label: 'Department', defaultVisible: false },
    { key: 'date', label: 'Date', defaultVisible: false },
    { key: 'worksite', label: 'Worksite', defaultVisible: true },
    { key: 'shift', label: 'Assigned Shift', defaultVisible: true },
    { key: 'scheduledTimes', label: 'Scheduled In / Out', defaultVisible: false },
    { key: 'actualIn', label: 'Actual Check-in', defaultVisible: true },
    { key: 'actualOut', label: 'Actual Check-out', defaultVisible: true },
    { key: 'workedHours', label: 'Worked Hours', defaultVisible: true },
    { key: 'attendanceStatus', label: 'Attendance Status', defaultVisible: true },
    { key: 'appApproval', label: 'Attendance App Status', defaultVisible: true },
    { key: 'otHours', label: 'OT Hours', defaultVisible: true },
    { key: 'approvedOtHours', label: 'Approved OT Hrs', defaultVisible: false },
    { key: 'otApproval', label: 'OT Approval Status', defaultVisible: true },
    { key: 'approvalLevel', label: 'Current Level', defaultVisible: false },
    { key: 'pendingApprover', label: 'Pending Approver', defaultVisible: true },
    { key: 'remarks', label: 'Remarks', defaultVisible: false },
] as const;

type DailyColKey = typeof DAILY_COLUMN_DEFS[number]['key'];

export const DailyTab: React.FC<{ employees: Employee[]; companyId: string }> = ({ employees, companyId }) => {
    const { canEdit } = useAuth();
    const [selectedDate, setSelectedDate] = useState(todayStr());
    const [records, setRecords] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [worksiteFilter, setWorksiteFilter] = useState('ALL');
    const [dayProcessed, setDayProcessed] = useState(false);
    const [processingDay, setProcessingDay] = useState(false);

    // Column Visibility Config
    const [showColMenu, setShowColMenu] = useState(false);
    const [visibleCols, setVisibleCols] = useState<Record<DailyColKey, boolean>>(() => {
        try {
            const saved = localStorage.getItem('kaa.attendance.daily.cols');
            if (saved) return JSON.parse(saved);
        } catch {
            // fallback to defaults
        }
        const defaults: any = {};
        DAILY_COLUMN_DEFS.forEach((c) => {
            defaults[c.key] = c.defaultVisible;
        });
        return defaults;
    });

    const toggleCol = (key: DailyColKey) => {
        setVisibleCols((prev) => {
            const next = { ...prev, [key]: !prev[key] };
            try {
                localStorage.setItem('kaa.attendance.daily.cols', JSON.stringify(next));
            } catch {
                // ignore storage quota errors
            }
            return next;
        });
    };

    // Punch Modal
    const [showPunchModal, setShowPunchModal] = useState(false);
    const [punchTarget, setPunchTarget] = useState<any>(null);
    const [punchForm, setPunchForm] = useState({ checkIn: '', checkOut: '', status: 'Present', reason: '', isOvernight: false, worksiteId: '' });
    const [saving, setSaving] = useState(false);

    // Roster, Worksite, Request & Workflow data
    const [rosterMap, setRosterMap] = useState<Record<string, any>>({});
    const [locationsList, setLocationsList] = useState<any[]>([]);
    const [empGeofenceMap, setEmpGeofenceMap] = useState<Record<string, string>>({});
    const [mpMap, setMpMap] = useState<Record<string, any>>({});
    const [otMap, setOtMap] = useState<Record<string, any>>({});
    const [workflowMap, setWorkflowMap] = useState<Record<string, any>>({});
    const [empNameMap, setEmpNameMap] = useState<Record<string, string>>({});
    const [drawerTarget, setDrawerTarget] = useState<ApprovalDetailsTarget | null>(null);
    const [attPolicyConfig, setAttPolicyConfig] = useState<{
        satEnabled: boolean;
        satStart: string;
        satEnd: string;
        graceMins: number;
    }>({ satEnabled: false, satStart: '09:00:00', satEnd: '13:00:00', graceMins: 15 });

    const fetchDaily = useCallback(async () => {
        if (!companyId) return;
        setLoading(true);

        const [attRes, rosterRes, locRes, geoRes, mpRes, otRes, orgAttRes, attSetRes] = await Promise.all([
            supabase.from('attendance').select('*').eq('company_id', companyId).eq('date', selectedDate),
            supabase
                .from('duty_roster')
                .select('*, shift:org_shift_timings(name, start_time, end_time, grace_period_minutes, is_overnight), worksite:locations!worksite_id(id, name)')
                .eq('company_id', companyId)
                .eq('date', selectedDate),
            supabase.from('locations').select('id, name').eq('company_id', companyId).order('name'),
            (supabase as any)
                .from('employee_locations')
                .select('employee_id, location_name, is_primary, is_active')
                .eq('company_id', companyId),
            (supabase as any)
                .from('missed_punch_requests')
                .select('*')
                .eq('company_id', companyId)
                .eq('request_date', selectedDate)
                .order('created_at', { ascending: false }),
            (supabase as any)
                .from('overtime_requests')
                .select('*')
                .eq('company_id', companyId)
                .eq('request_date', selectedDate)
                .order('created_at', { ascending: false }),
            (supabase as any)
                .from('org_attendance_settings')
                .select('saturday_short_day_enabled, saturday_start_time, saturday_end_time')
                .eq('company_id', companyId)
                .maybeSingle(),
            (supabase as any)
                .from('attendance_settings')
                .select('grace_minutes_late')
                .eq('company_id', companyId)
                .maybeSingle(),
        ]);

        setAttPolicyConfig({
            satEnabled: Boolean(orgAttRes.data?.saturday_short_day_enabled),
            satStart: orgAttRes.data?.saturday_start_time || '09:00:00',
            satEnd: orgAttRes.data?.saturday_end_time || '13:00:00',
            graceMins: Number(attSetRes.data?.grace_minutes_late ?? 15),
        });

        const recs = attRes.data || [];
        setRecords(recs);
        setDayProcessed(recs.length > 0 && recs.every((r: any) => r.is_processed));
        setLocationsList(locRes.data || []);

        const rm: Record<string, any> = {};
        (rosterRes.data || []).forEach((r: any) => {
            rm[r.employee_id] = r;
        });
        setRosterMap(rm);

        const gm: Record<string, string> = {};
        (geoRes.data || []).forEach((g: any) => {
            if (g.is_active === false) return;
            if (!gm[g.employee_id] || g.is_primary) gm[g.employee_id] = g.location_name;
        });
        setEmpGeofenceMap(gm);

        const mpm: Record<string, any> = {};
        const reqEntityIds: string[] = [];
        (mpRes.data || []).forEach((m: any) => {
            if (!mpm[m.employee_id]) mpm[m.employee_id] = m;
            if (m.id) reqEntityIds.push(m.id);
        });
        setMpMap(mpm);

        const otm: Record<string, any> = {};
        (otRes.data || []).forEach((o: any) => {
            if (!otm[o.employee_id]) otm[o.employee_id] = o;
            if (o.id) reqEntityIds.push(o.id);
        });
        setOtMap(otm);

        const wm: Record<string, any> = {};
        if (reqEntityIds.length > 0) {
            const { data: wfRows } = await (supabase as any)
                .from('workflow_instances')
                .select('*')
                .eq('company_id', companyId)
                .in('entity_id', reqEntityIds);
            (wfRows || []).forEach((w: any) => {
                wm[`${w.trigger_type}:${w.entity_id}`] = w;
            });
        }
        setWorkflowMap(wm);

        const names: Record<string, string> = {};
        employees.forEach((e) => {
            names[e.id] = e.name;
        });
        setEmpNameMap(names);

        setLoading(false);
    }, [companyId, selectedDate, employees]);

    useEffect(() => {
        fetchDaily();
    }, [fetchDaily]);

    const locNameById = useMemo(() => {
        const m: Record<string, string> = {};
        locationsList.forEach((l) => {
            m[String(l.id)] = l.name;
        });
        return m;
    }, [locationsList]);

    const merged = useMemo(() => {
        const filtered = search
            ? employees.filter(
                  (e) =>
                      e.name.toLowerCase().includes(search.toLowerCase()) ||
                      (e.employee_code || '').toLowerCase().includes(search.toLowerCase()) ||
                      (e.department || '').toLowerCase().includes(search.toLowerCase())
              )
            : employees;

        return filtered
            .map((emp) => {
                const rec = records.find((r) => r.employee_id === emp.id);
                const roster = rosterMap[emp.id];
                const mpReq = mpMap[emp.id] || null;
                const otReq = otMap[emp.id] || null;
                const mpWf = mpReq ? workflowMap[`MISSED_PUNCH:${mpReq.id}`] : null;
                const otWf = otReq ? workflowMap[`OVERTIME_REQUEST:${otReq.id}`] : null;

                const worksite = resolveClientWorksite({
                    attWorksiteName: rec?.worksite_id ? locNameById[String(rec.worksite_id)] : null,
                    rosterWorksiteName: roster?.worksite?.name || (roster?.worksite_id ? locNameById[String(roster.worksite_id)] : null),
                    notes: rec?.notes,
                    geofenceName: empGeofenceMap[emp.id],
                    empLocationName: emp.location_id ? locNameById[String(emp.location_id)] : null,
                });

                const appApprovalStatus = mapAttendanceApplicationStatus(mpReq, mpWf);
                const rawOtHrs = Number(rec?.ot_hours || otReq?.ot_hours || 0);
                const approvedOtHrs =
                    otReq?.status === 'Approved'
                        ? Number(otReq.approved_hours ?? otReq.ot_hours ?? 0)
                        : 0;
                const otApprovalStatus = mapOvertimeApprovalStatus(otReq, rawOtHrs, otWf);

                const activeWf = otWf?.status === 'PENDING' ? otWf : mpWf?.status === 'PENDING' ? mpWf : otWf || mpWf;
                const currentLevelLabel = activeWf
                    ? `L${activeWf.current_level_order || 1}/${activeWf.total_levels || 1}`
                    : '—';
                const pendingApprover =
                    activeWf?.status === 'PENDING' && activeWf?.assigned_to_user_id
                        ? empNameMap[activeWf.assigned_to_user_id] || 'Assigned Approver'
                        : '—';

                const rawAttendanceStatus =
                    rec?.status ||
                    (rec?.check_in && !rec?.check_out ? 'Missing Punch' : 'Not Marked');

                const resolvedDaily = resolveEffectiveAttendanceState({
                    record: rec ? { ...rec, status: rawAttendanceStatus } : { status: rawAttendanceStatus },
                    mpReq,
                    dateStr: selectedDate,
                    shiftStartTime: roster?.shift?.start_time || '08:00:00',
                    graceMinutes: Number(roster?.shift?.grace_period_minutes || 0) || attPolicyConfig.graceMins,
                    isOvernight: Boolean(roster?.shift?.is_overnight),
                    saturdayShortDayEnabled: attPolicyConfig.satEnabled,
                    saturdayStartTime: attPolicyConfig.satStart,
                });

                const effectiveRec = rec
                    ? {
                          ...rec,
                          check_in: resolvedDaily.checkIn,
                          check_out: resolvedDaily.checkOut,
                          late_minutes: resolvedDaily.lateMinutes,
                      }
                    : resolvedDaily.checkIn || resolvedDaily.checkOut
                    ? {
                          check_in: resolvedDaily.checkIn,
                          check_out: resolvedDaily.checkOut,
                          late_minutes: resolvedDaily.lateMinutes,
                          total_hours: 0,
                      }
                    : null;

                return {
                    ...emp,
                    attendance: effectiveRec,
                    currentStatus: resolvedDaily.status,
                    approvedDetailText: resolvedDaily.approvedDetailText,
                    isSaturdayShortDay: resolvedDaily.isSaturdayShortDay,
                    roster,
                    worksite,
                    mpReq,
                    otReq,
                    mpWf,
                    otWf,
                    appApprovalStatus,
                    rawOtHrs,
                    approvedOtHrs,
                    otApprovalStatus,
                    currentLevelLabel,
                    pendingApprover,
                };
            })
            .filter((row) => worksiteFilter === 'ALL' || row.worksite === worksiteFilter);
    }, [employees, records, search, worksiteFilter, rosterMap, locNameById, empGeofenceMap, mpMap, otMap, workflowMap, empNameMap, selectedDate, attPolicyConfig]);

    const worksiteOptions = useMemo(() => {
        const set = new Set<string>();
        locationsList.forEach((l) => l.name && set.add(l.name));
        records.forEach((r) => {
            if (r.notes && r.notes.trim()) set.add(r.notes.trim());
        });
        set.add('Not Recorded');
        return Array.from(set).sort();
    }, [locationsList, records]);

    const openPunchModal = (emp: any) => {
        if (!canEdit) {
            alert('View-only access: You do not have permission to edit attendance records.');
            return;
        }
        if (isFutureDate(selectedDate)) {
            alert('Cannot add/edit attendance for a future date.');
            return;
        }
        if (emp.attendance?.is_processed) {
            alert('This day is processed. Unprocess the day first to edit records.');
            return;
        }
        const isOvernight =
            emp.attendance?.check_in && emp.attendance?.check_out
                ? new Date(emp.attendance.check_out).getTime() < new Date(emp.attendance.check_in).getTime() ||
                  new Date(emp.attendance.check_out).getDate() !== new Date(emp.attendance.check_in).getDate()
                : false;
        setPunchTarget(emp);
        setPunchForm({
            checkIn: emp.attendance?.check_in ? new Date(emp.attendance.check_in).toTimeString().slice(0, 5) : '',
            checkOut: emp.attendance?.check_out ? new Date(emp.attendance.check_out).toTimeString().slice(0, 5) : '',
            status: emp.attendance?.status || 'Present',
            reason: '',
            isOvernight,
            worksiteId: emp.attendance?.worksite_id ? String(emp.attendance.worksite_id) : emp.roster?.worksite_id ? String(emp.roster.worksite_id) : '',
        });
        setShowPunchModal(true);
    };

    const handleSavePunch = async () => {
        if (!canEdit || !punchTarget || !companyId) return;
        if (isFutureDate(selectedDate)) {
            alert('Cannot save attendance for a future date.');
            return;
        }
        setSaving(true);

        const checkInTs = punchForm.checkIn ? new Date(`${selectedDate}T${punchForm.checkIn}:00`).toISOString() : null;
        let checkOutDate = selectedDate;
        if (punchForm.isOvernight) {
            const nextD = new Date(`${selectedDate}T00:00:00`);
            nextD.setDate(nextD.getDate() + 1);
            checkOutDate = nextD.toISOString().split('T')[0];
        }
        const checkOutTs = punchForm.checkOut ? new Date(`${checkOutDate}T${punchForm.checkOut}:00`).toISOString() : null;

        if (checkInTs && checkOutTs && checkOutTs < checkInTs) {
            const [outH, outM] = punchForm.checkOut.split(':').map(Number);
            let suggestion = '';
            if (outH < 12) {
                const pmH = outH + 12;
                suggestion = `\n\nDid you mean ${String(pmH).padStart(2, '0')}:${String(outM).padStart(2, '0')} (${outH}:${String(outM).padStart(2, '0')} PM)? Please use 24-hour format.`;
            } else {
                suggestion = '\n\nIf this was an overnight shift that ended the next morning, please check "Overnight shift (checkout is next day)".';
            }
            alert(`Check-out time (${punchForm.checkOut}) cannot be earlier than check-in time (${punchForm.checkIn}).${suggestion}`);
            setSaving(false);
            return;
        }

        let duration = 0;
        if (checkInTs && checkOutTs) {
            const diffMs = new Date(checkOutTs).getTime() - new Date(checkInTs).getTime();
            duration = Math.max(0, parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2)));
        }

        const { data: { user } } = await supabase.auth.getUser();
        const rosterShift = rosterMap[punchTarget.id]?.shift_id || null;
        const parsedWorksiteId = punchForm.worksiteId ? parseInt(punchForm.worksiteId, 10) : null;

        if (punchTarget.attendance) {
            const { error } = await (supabase as any).from('attendance').update({
                check_in: checkInTs,
                check_out: checkOutTs,
                status: punchForm.status,
                total_hours: duration,
                edited_by: user?.id,
                edited_at: new Date().toISOString(),
                edit_reason: punchForm.reason || 'Manual edit',
                source: 'manual',
                shift_id: rosterShift,
                worksite_id: parsedWorksiteId,
            }).eq('id', punchTarget.attendance.id);
            if (error) alert('Error: ' + error.message);
        } else {
            const { error } = await (supabase as any).from('attendance').upsert([{
                company_id: companyId,
                employee_id: punchTarget.id,
                date: selectedDate,
                check_in: checkInTs,
                check_out: checkOutTs,
                status: punchForm.status,
                total_hours: duration,
                source: 'manual',
                notes: punchForm.reason || null,
                shift_id: rosterShift,
                worksite_id: parsedWorksiteId,
            }], { onConflict: 'employee_id,date' });
            if (error) alert('Error: ' + error.message);
        }

        setShowPunchModal(false);
        setSaving(false);
        fetchDaily();
    };

    const handleMarkAllPresent = async () => {
        if (!canEdit) return;
        if (isFutureDate(selectedDate)) {
            alert('Cannot mark attendance for a future date.');
            return;
        }
        if (!companyId || !confirm('Mark all employees as Present for ' + selectedDate + '?')) return;
        const unmarked = employees.filter((emp) => !records.find((r) => r.employee_id === emp.id));
        if (unmarked.length === 0) {
            alert('All employees already have records.');
            return;
        }

        const inserts = unmarked.map((emp) => ({
            company_id: companyId,
            employee_id: emp.id,
            date: selectedDate,
            status: 'Present',
            total_hours: 0,
            source: 'manual',
            shift_id: rosterMap[emp.id]?.shift_id || null,
            worksite_id: rosterMap[emp.id]?.worksite_id || null,
        }));

        const { error } = await (supabase as any).from('attendance').upsert(inserts, { onConflict: 'employee_id,date' });
        if (error) alert('Error: ' + error.message);
        else fetchDaily();
    };

    const handleProcessDay = async () => {
        if (!canEdit) return;
        if (isFutureDate(selectedDate)) {
            alert('Cannot process a future date.');
            return;
        }
        if (records.length === 0) {
            alert('No attendance records to process for this date.');
            return;
        }
        if (!confirm(`Process and lock all ${records.length} records for ${selectedDate}?`)) return;
        setProcessingDay(true);

        const ids = records.map((r) => r.id);
        const { error } = await supabase.from('attendance').update({ is_processed: true }).in('id', ids);

        if (error) alert('Error processing: ' + error.message);
        else {
            setDayProcessed(true);
            fetchDaily();
        }
        setProcessingDay(false);
    };

    const handleUnprocessDay = async () => {
        if (!canEdit) return;
        if (!confirm(`Unprocess and unlock all records for ${selectedDate}? This allows editing.`)) return;
        setProcessingDay(true);

        const ids = records.map((r) => r.id);
        const { error } = await supabase.from('attendance').update({ is_processed: false }).in('id', ids);

        if (error) alert('Error: ' + error.message);
        else {
            setDayProcessed(false);
            fetchDaily();
        }
        setProcessingDay(false);
    };

    const handleExportCSV = () => {
        const headers = [
            'Employee Code',
            'Employee Name',
            'Department',
            'Date',
            'Worksite',
            'Assigned Shift',
            'Scheduled Check-in',
            'Scheduled Check-out',
            'Actual Check-in',
            'Actual Check-out',
            'Total Worked Hours',
            'Attendance Status',
            'Attendance Application Status',
            'Overtime Hours',
            'Approved Overtime Hours',
            'Overtime Approval Status',
            'Current Approval Level',
            'Pending Approver',
            'Remarks',
        ];
        const rows = merged.map((m) =>
            [
                `"${m.employee_code || ''}"`,
                `"${m.name || ''}"`,
                `"${m.department || ''}"`,
                selectedDate,
                `"${m.worksite || 'Not Recorded'}"`,
                `"${m.roster?.shift?.name || '—'}"`,
                m.roster?.shift?.start_time ? m.roster.shift.start_time.slice(0, 5) : '—',
                m.roster?.shift?.end_time ? m.roster.shift.end_time.slice(0, 5) : '—',
                formatTime(m.attendance?.check_in),
                formatTime(m.attendance?.check_out),
                m.attendance?.total_hours || 0,
                `"${m.currentStatus}"`,
                `"${m.appApprovalStatus}"`,
                m.rawOtHrs || 0,
                m.approvedOtHrs || 0,
                `"${m.otApprovalStatus}"`,
                `"${m.currentLevelLabel}"`,
                `"${m.pendingApprover}"`,
                `"${String(m.attendance?.edit_reason || m.attendance?.notes || '').replace(/"/g, '""')}"`,
            ].join(',')
        );
        const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows].join('\n');
        const link = document.createElement('a');
        link.setAttribute('href', encodeURI(csvContent));
        link.setAttribute('download', `attendance_${selectedDate}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    const selectedIsFuture = isFutureDate(selectedDate);
    const activeColCount = 2 + DAILY_COLUMN_DEFS.filter((c) => visibleCols[c.key]).length;

    return (
        <div className="h-full flex flex-col">
            {/* Controls Bar */}
            <div className="flex flex-wrap items-center gap-3 mb-5 shrink-0">
                <input
                    type="date"
                    value={selectedDate}
                    max={todayStr()}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-600 dark:text-slate-300 shadow-sm outline-none focus:ring-2 focus:ring-indigo-500/20"
                />

                {dayProcessed && (
                    <span className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 flex items-center gap-1.5">
                        <ShieldCheck className="w-3.5 h-3.5" /> Processed
                    </span>
                )}
                {selectedIsFuture && (
                    <span className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400 flex items-center gap-1.5">
                        <AlertCircle className="w-3.5 h-3.5" /> Future Date — Read Only
                    </span>
                )}

                <div className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search employee or dept..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-300"
                    />
                </div>

                <select
                    value={worksiteFilter}
                    onChange={(e) => setWorksiteFilter(e.target.value)}
                    className="px-3.5 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-xs font-bold text-slate-600 dark:text-slate-300 shadow-sm outline-none"
                >
                    <option value="ALL">All Worksites</option>
                    {worksiteOptions.map((ws) => (
                        <option key={ws} value={ws}>{ws}</option>
                    ))}
                </select>

                {/* Configurable Column Visibility Menu */}
                <div className="relative">
                    <button
                        type="button"
                        onClick={() => setShowColMenu((prev) => !prev)}
                        className="px-3.5 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-xs font-bold text-slate-600 dark:text-slate-300 shadow-sm hover:border-indigo-300 flex items-center gap-1.5"
                    >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-500" /> Columns
                    </button>
                    {showColMenu && (
                        <div className="absolute right-0 mt-2 w-64 bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-2xl p-3 z-40 max-h-80 overflow-y-auto">
                            <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-100 dark:border-zinc-800">
                                <span className="text-[11px] font-bold uppercase text-slate-400">Visible Columns</span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        const all: any = {};
                                        DAILY_COLUMN_DEFS.forEach((c) => { all[c.key] = true; });
                                        setVisibleCols(all);
                                        localStorage.setItem('kaa.attendance.daily.cols', JSON.stringify(all));
                                    }}
                                    className="text-[10px] font-bold text-indigo-600 hover:underline"
                                >
                                    Show All
                                </button>
                            </div>
                            <div className="space-y-1">
                                {DAILY_COLUMN_DEFS.map((col) => (
                                    <label key={col.key} className="flex items-center gap-2 px-2 py-1 rounded-lg hover:bg-slate-50 dark:hover:bg-zinc-800 cursor-pointer text-xs text-slate-700 dark:text-slate-200">
                                        <input
                                            type="checkbox"
                                            checked={Boolean(visibleCols[col.key])}
                                            onChange={() => toggleCol(col.key)}
                                            className="rounded text-indigo-600"
                                        />
                                        <span>{col.label}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    )}
                </div>

                <div className="ml-auto flex gap-2">
                    <button onClick={handleExportCSV} className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-600 dark:text-slate-300 shadow-sm hover:border-indigo-300 hover:text-indigo-600 transition-all flex items-center gap-2">
                        <Download className="w-4 h-4" /> Export
                    </button>
                    {canEdit && !selectedIsFuture && !dayProcessed && (
                        <button onClick={handleMarkAllPresent} className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-600 dark:text-slate-300 shadow-sm hover:border-emerald-300 hover:text-emerald-600 transition-all flex items-center gap-2">
                            <Check className="w-4 h-4" /> Mark All Present
                        </button>
                    )}
                    {canEdit && !selectedIsFuture && !dayProcessed && records.length > 0 && (
                        <button onClick={handleProcessDay} disabled={processingDay} className="px-4 py-2.5 bg-indigo-600 text-white rounded-2xl text-sm font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 transition-all flex items-center gap-2 disabled:opacity-70">
                            {processingDay ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />} Process Day
                        </button>
                    )}
                    {canEdit && dayProcessed && (
                        <button onClick={handleUnprocessDay} disabled={processingDay} className="px-4 py-2.5 bg-amber-500 text-white rounded-2xl text-sm font-bold shadow-lg shadow-amber-500/30 hover:bg-amber-600 transition-all flex items-center gap-2 disabled:opacity-70">
                            {processingDay ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />} Unprocess
                        </button>
                    )}
                </div>
            </div>

            {/* Table */}
            <div className="flex-1 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-hidden flex flex-col">
                <div className="flex-1 overflow-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/80 dark:bg-zinc-800/80 sticky top-0 backdrop-blur-sm z-10 border-b border-slate-200/60 dark:border-zinc-700">
                            <tr>
                                {visibleCols.employeeCode && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Code</th>}
                                <th className="px-5 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Employee</th>
                                {visibleCols.department && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Department</th>}
                                {visibleCols.date && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Date</th>}
                                {visibleCols.worksite && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Worksite</th>}
                                {visibleCols.shift && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Shift</th>}
                                {visibleCols.scheduledTimes && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Scheduled</th>}
                                {visibleCols.actualIn && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Actual In</th>}
                                {visibleCols.actualOut && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Actual Out</th>}
                                {visibleCols.workedHours && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Hours</th>}
                                {visibleCols.attendanceStatus && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Attendance Status</th>}
                                {visibleCols.appApproval && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">App Approval</th>}
                                {visibleCols.otHours && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">OT Hrs</th>}
                                {visibleCols.approvedOtHours && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Approved OT</th>}
                                {visibleCols.otApproval && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">OT Approval</th>}
                                {visibleCols.approvalLevel && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Level</th>}
                                {visibleCols.pendingApprover && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Pending Approver</th>}
                                {visibleCols.remarks && <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider whitespace-nowrap">Remarks</th>}
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-right whitespace-nowrap">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/50 dark:divide-zinc-800/50">
                            {loading ? (
                                <tr><td colSpan={activeColCount} className="text-center py-10"><Loader2 className="w-5 h-5 mx-auto animate-spin text-slate-400" /></td></tr>
                            ) : merged.length === 0 ? (
                                <tr><td colSpan={activeColCount} className="text-center py-10 text-xs text-slate-400">No matching employee attendance records.</td></tr>
                            ) : merged.map((emp) => (
                                <tr key={emp.id} className="hover:bg-indigo-50/30 dark:hover:bg-indigo-900/10 transition-colors">
                                    {visibleCols.employeeCode && (
                                        <td className="px-3 py-3 text-xs font-mono text-slate-500 whitespace-nowrap">{emp.employee_code || '—'}</td>
                                    )}
                                    <td className="px-5 py-3 whitespace-nowrap">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-zinc-700 flex items-center justify-center text-xs font-bold text-slate-600 dark:text-slate-300 ring-2 ring-white dark:ring-zinc-800 overflow-hidden">
                                                {emp.avatar && !emp.avatar.includes('ui-avatars') ?
                                                    <img src={emp.avatar} className="w-full h-full object-cover" /> :
                                                    emp.name?.charAt(0)}
                                            </div>
                                            <div>
                                                <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{emp.name}</span>
                                                <p className="text-[10px] text-slate-400">{emp.employee_code || ''} {emp.department ? `• ${emp.department}` : ''}</p>
                                            </div>
                                        </div>
                                    </td>
                                    {visibleCols.department && (
                                        <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">{emp.department || '—'}</td>
                                    )}
                                    {visibleCols.date && (
                                        <td className="px-3 py-3 text-xs font-mono text-slate-500 whitespace-nowrap">{selectedDate}</td>
                                    )}
                                    {visibleCols.worksite && (
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold ${
                                                emp.worksite === 'Not Recorded'
                                                    ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500'
                                                    : 'bg-amber-50 text-amber-700 border border-amber-200/60 dark:bg-amber-900/20 dark:text-amber-300 dark:border-amber-800/40'
                                            }`}>
                                                <MapPin className="w-3 h-3 shrink-0" />
                                                {emp.worksite}
                                            </span>
                                        </td>
                                    )}
                                    {visibleCols.shift && (
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            {emp.roster?.shift ? (
                                                <span className="text-xs font-bold text-violet-600 dark:text-violet-400 bg-violet-50 dark:bg-violet-900/20 px-2 py-1 rounded-lg">
                                                    {emp.roster.shift.name}
                                                </span>
                                            ) : <span className="text-xs text-slate-400">—</span>}
                                        </td>
                                    )}
                                    {visibleCols.scheduledTimes && (
                                        <td className="px-3 py-3 text-xs font-mono text-slate-500 whitespace-nowrap">
                                            {emp.isSaturdayShortDay
                                                ? `${attPolicyConfig.satStart.slice(0, 5)} - ${attPolicyConfig.satEnd.slice(0, 5)}`
                                                : emp.roster?.shift
                                                ? `${emp.roster.shift.start_time?.slice(0, 5)} - ${emp.roster.shift.end_time?.slice(0, 5)}`
                                                : '—'}
                                        </td>
                                    )}
                                    {visibleCols.actualIn && (
                                        <td className="px-3 py-3 text-xs font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                            <div className="flex items-center gap-1">
                                                {formatTime(emp.attendance?.check_in)}
                                                {emp.attendance?.check_in_location && (
                                                    <span title={`Location: ${emp.attendance.check_in_location}`}><MapPin className="w-3 h-3 text-indigo-500" /></span>
                                                )}
                                            </div>
                                        </td>
                                    )}
                                    {visibleCols.actualOut && (
                                        <td className="px-3 py-3 text-xs font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                            <div className="flex items-center gap-1">
                                                {formatTime(emp.attendance?.check_out)}
                                                {emp.attendance?.check_out_location && (
                                                    <span title={`Location: ${emp.attendance.check_out_location}`}><MapPin className="w-3 h-3 text-indigo-500" /></span>
                                                )}
                                            </div>
                                        </td>
                                    )}
                                    {visibleCols.workedHours && (
                                        <td className="px-3 py-3 text-xs font-bold text-slate-800 dark:text-white whitespace-nowrap">
                                            {emp.attendance?.total_hours ? `${emp.attendance.total_hours}h` : '—'}
                                        </td>
                                    )}
                                    {visibleCols.attendanceStatus && (
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${statusColor(emp.currentStatus)}`}>
                                                {emp.currentStatus}
                                            </span>
                                        </td>
                                    )}
                                    {visibleCols.appApproval && (
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            {emp.mpReq ? (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setDrawerTarget({
                                                            entityType: 'MISSED_PUNCH',
                                                            entityId: emp.mpReq.id,
                                                            employeeId: emp.id,
                                                            employeeName: emp.name,
                                                            employeeCode: emp.employee_code,
                                                            requestDate: selectedDate,
                                                            rawEntity: emp.mpReq,
                                                        })
                                                    }
                                                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border hover:opacity-80 transition-opacity cursor-pointer inline-flex flex-col items-start gap-0.5 ${approvalBadgeClass(emp.appApprovalStatus)}`}
                                                    title="Click to view application & workflow details"
                                                >
                                                    <span>{emp.appApprovalStatus}</span>
                                                    {emp.approvedDetailText && (
                                                        <span className="text-[9px] font-medium opacity-85">{emp.approvedDetailText}</span>
                                                    )}
                                                </button>
                                            ) : (
                                                <span className="px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-slate-50 text-slate-400 border border-slate-200 dark:bg-zinc-800/40 dark:border-zinc-800">
                                                    Not Applicable
                                                </span>
                                            )}
                                        </td>
                                    )}
                                    {visibleCols.otHours && (
                                        <td className="px-3 py-3 text-xs font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                                            {emp.rawOtHrs > 0 ? `${emp.rawOtHrs}h` : '—'}
                                        </td>
                                    )}
                                    {visibleCols.approvedOtHours && (
                                        <td className="px-3 py-3 text-xs font-mono font-bold text-emerald-600 whitespace-nowrap">
                                            {emp.approvedOtHrs > 0 ? `${emp.approvedOtHrs}h` : '—'}
                                        </td>
                                    )}
                                    {visibleCols.otApproval && (
                                        <td className="px-3 py-3 whitespace-nowrap">
                                            {emp.otReq ? (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        setDrawerTarget({
                                                            entityType: 'OVERTIME_REQUEST',
                                                            entityId: emp.otReq.id,
                                                            employeeId: emp.id,
                                                            employeeName: emp.name,
                                                            employeeCode: emp.employee_code,
                                                            requestDate: selectedDate,
                                                            rawEntity: emp.otReq,
                                                        })
                                                    }
                                                    className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border hover:opacity-80 transition-opacity cursor-pointer ${approvalBadgeClass(emp.otApprovalStatus)}`}
                                                    title="Click to view overtime workflow details"
                                                >
                                                    {emp.otApprovalStatus}
                                                </button>
                                            ) : (
                                                <span className={`px-2 py-0.5 rounded-lg text-[10px] font-semibold border ${approvalBadgeClass(emp.otApprovalStatus)}`}>
                                                    {emp.otApprovalStatus}
                                                </span>
                                            )}
                                        </td>
                                    )}
                                    {visibleCols.approvalLevel && (
                                        <td className="px-3 py-3 text-xs font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">{emp.currentLevelLabel}</td>
                                    )}
                                    {visibleCols.pendingApprover && (
                                        <td className="px-3 py-3 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">{emp.pendingApprover}</td>
                                    )}
                                    {visibleCols.remarks && (
                                        <td className="px-3 py-3 text-xs text-slate-500 max-w-[160px] truncate" title={emp.attendance?.edit_reason || emp.attendance?.notes || ''}>
                                            {emp.attendance?.edit_reason || emp.attendance?.notes || '—'}
                                        </td>
                                    )}
                                    <td className="px-4 py-3 text-right whitespace-nowrap">
                                        {canEdit ? (
                                            <button
                                                onClick={() => openPunchModal(emp)}
                                                disabled={selectedIsFuture}
                                                className={`p-2 rounded-xl transition-all ${emp.attendance?.is_processed
                                                    ? 'text-slate-300 dark:text-zinc-600 cursor-not-allowed'
                                                    : selectedIsFuture
                                                        ? 'text-slate-300 dark:text-zinc-600 cursor-not-allowed'
                                                        : 'text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-900/20'
                                                    }`}
                                                title={emp.attendance?.is_processed ? 'Day processed — locked' : emp.attendance ? 'Edit Punch' : 'Add Punch'}
                                            >
                                                {emp.attendance?.is_processed ? <Lock className="w-4 h-4" /> : emp.attendance ? <Edit3 className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                                            </button>
                                        ) : (
                                            <span className="text-[10px] font-bold text-slate-400 px-2">View Only</span>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            <ApprovalDetailsDrawer
                target={drawerTarget}
                companyId={companyId}
                onClose={() => setDrawerTarget(null)}
            />

            {/* Add/Edit Punch Modal */}
            {showPunchModal && punchTarget && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/30 backdrop-blur-md animate-fade-in" onClick={() => setShowPunchModal(false)}>
                    <div className="bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl w-full max-w-md rounded-[2rem] shadow-2xl overflow-hidden border border-white/50 dark:border-zinc-800 animate-slide-up" onClick={e => e.stopPropagation()}>
                        <div className="p-6 border-b border-slate-100 dark:border-zinc-800 flex justify-between items-center">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                                    {punchTarget.attendance ? 'Edit' : 'Add'} Attendance
                                </h3>
                                <p className="text-sm text-slate-500 mt-1">{punchTarget.name} — {selectedDate}</p>
                                {punchTarget.roster?.shift && (
                                    <p className="text-xs text-violet-600 dark:text-violet-400 mt-1 font-bold">
                                        Shift: {punchTarget.roster.shift.name} ({punchTarget.roster.shift.start_time} - {punchTarget.roster.shift.end_time})
                                    </p>
                                )}
                            </div>
                            <button onClick={() => setShowPunchModal(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl">
                                <X className="w-5 h-5 text-slate-500" />
                            </button>
                        </div>
                        <div className="p-6 space-y-5">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Check In</label>
                                    <input type="time" value={punchForm.checkIn} onChange={e => setPunchForm({ ...punchForm, checkIn: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl font-mono text-sm focus:ring-2 focus:ring-indigo-500/20 outline-none text-slate-900 dark:text-white" />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Check Out</label>
                                    <input type="time" value={punchForm.checkOut} onChange={e => setPunchForm({ ...punchForm, checkOut: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl font-mono text-sm focus:ring-2 focus:ring-indigo-500/20 outline-none text-slate-900 dark:text-white" />
                                </div>
                            </div>

                            {punchForm.checkIn && punchForm.checkOut && !punchForm.isOvernight && punchForm.checkOut < punchForm.checkIn && (
                                <div className="p-3.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl flex flex-col gap-2 text-xs text-amber-900 dark:text-amber-200">
                                    <div className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-400">
                                        <AlertTriangle className="w-4 h-4 shrink-0" />
                                        <span>Check-out ({punchForm.checkOut}) is earlier than Check-in ({punchForm.checkIn})</span>
                                    </div>
                                    {parseInt(punchForm.checkOut.split(':')[0]) < 12 && (
                                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200 dark:border-amber-800/50">
                                            <span>Did you mean <strong>{String(parseInt(punchForm.checkOut.split(':')[0]) + 12).padStart(2, '0')}:{punchForm.checkOut.split(':')[1]} ({parseInt(punchForm.checkOut.split(':')[0])}:{punchForm.checkOut.split(':')[1]} PM)</strong>?</span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const h = parseInt(punchForm.checkOut.split(':')[0]) + 12;
                                                    const m = punchForm.checkOut.split(':')[1];
                                                    setPunchForm({ ...punchForm, checkOut: `${String(h).padStart(2, '0')}:${m}` });
                                                }}
                                                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-[11px] shadow-sm shrink-0"
                                            >
                                                Set {String(parseInt(punchForm.checkOut.split(':')[0]) + 12).padStart(2, '0')}:{punchForm.checkOut.split(':')[1]}
                                            </button>
                                        </div>
                                    )}
                                    <label className="flex items-center gap-2 mt-1 cursor-pointer select-none text-[11px] font-medium text-amber-800 dark:text-amber-300">
                                        <input
                                            type="checkbox"
                                            checked={punchForm.isOvernight}
                                            onChange={e => setPunchForm({ ...punchForm, isOvernight: e.target.checked })}
                                            className="rounded border-amber-400 text-indigo-600"
                                        />
                                        <span>Overnight shift (Check-out ends next morning)</span>
                                    </label>
                                </div>
                            )}

                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Status</label>
                                    <select value={punchForm.status} onChange={e => setPunchForm({ ...punchForm, status: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20 outline-none text-slate-900 dark:text-white">
                                        <option value="Present">Present</option>
                                        <option value="Absent">Absent</option>
                                        <option value="Half Day">Half Day</option>
                                        <option value="On Leave">On Leave</option>
                                    </select>
                                </div>
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Worksite</label>
                                    <select value={punchForm.worksiteId} onChange={e => setPunchForm({ ...punchForm, worksiteId: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20 outline-none text-slate-900 dark:text-white">
                                        <option value="">Default / Unspecified</option>
                                        {locationsList.map(l => (
                                            <option key={l.id} value={l.id}>{l.name}</option>
                                        ))}
                                    </select>
                                </div>
                            </div>
                            {punchTarget.attendance && (
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Edit Reason</label>
                                    <textarea value={punchForm.reason} onChange={e => setPunchForm({ ...punchForm, reason: e.target.value })}
                                        placeholder="Why are you editing this record?"
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20 outline-none h-20 resize-none text-slate-900 dark:text-white" />
                                </div>
                            )}
                            <button onClick={handleSavePunch} disabled={saving}
                                className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-70">
                                {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Save className="w-5 h-5" /> Save Record</>}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 3: MONTHLY CALENDAR
// ═══════════════════════════════════════════════════════════════════════
export const MonthlyTab: React.FC<{ employees: Employee[]; companyId: string; companyOffDays: number[] }> = ({ employees, companyId, companyOffDays }) => {
    const [selectedEmpId, setSelectedEmpId] = useState<string>(employees[0]?.id || '');
    const [currentMonth, setCurrentMonth] = useState(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });
    const [yearNum, monthNum] = currentMonth.split('-').map(Number);
    const monthName = new Date(yearNum, monthNum - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const [records, setRecords] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [period, setPeriod] = useState<any>(null);
    const [processingMonth, setProcessingMonth] = useState(false);
    const [showReopenModal, setShowReopenModal] = useState(false);
    const [reopenReason, setReopenReason] = useState('');

    // Edit Modal
    const [editDay, setEditDay] = useState<number | null>(null);
    const [editForm, setEditForm] = useState({ checkIn: '', checkOut: '', status: 'Present', reason: '', isOvernight: false });
    const [saving, setSaving] = useState(false);

    // Separated Approval Visibility State
    const [mpByDate, setMpByDate] = useState<Record<string, any>>({});
    const [otByDate, setOtByDate] = useState<Record<string, any>>({});
    const [wfByEntityId, setWfByEntityId] = useState<Record<string, any>>({});
    const [empLocName, setEmpLocName] = useState<string>('Not Recorded');
    const [monthlyDrawerTarget, setMonthlyDrawerTarget] = useState<ApprovalDetailsTarget | null>(null);

    const fetchMonth = useCallback(async () => {
        if (!companyId || !selectedEmpId) return;
        setLoading(true);
        const [year, month] = currentMonth.split('-').map(Number);
        const startDate = `${currentMonth}-01`;
        const lastDay = new Date(year, month, 0).getDate();
        const endDate = `${currentMonth}-${String(lastDay).padStart(2, '0')}`;

        const [attRes, periodRes, rosterRes, mpRes, otRes, empGeoRes] = await Promise.all([
            supabase
                .from('attendance')
                .select('*')
                .eq('company_id', companyId)
                .eq('employee_id', selectedEmpId)
                .gte('date', startDate)
                .lte('date', endDate)
                .order('date'),
            supabase
                .from('attendance_periods')
                .select('*')
                .eq('company_id', companyId)
                .lte('start_date', endDate)
                .gte('end_date', startDate)
                .maybeSingle(),
            supabase
                .from('duty_roster')
                .select('date, shift:org_shift_timings(name, weekly_off_days), worksite:locations!worksite_id(name)')
                .eq('company_id', companyId)
                .eq('employee_id', selectedEmpId)
                .gte('date', startDate)
                .lte('date', endDate),
            (supabase as any)
                .from('missed_punch_requests')
                .select('*')
                .eq('company_id', companyId)
                .eq('employee_id', selectedEmpId)
                .gte('request_date', startDate)
                .lte('request_date', endDate)
                .order('created_at', { ascending: false }),
            (supabase as any)
                .from('overtime_requests')
                .select('*')
                .eq('company_id', companyId)
                .eq('employee_id', selectedEmpId)
                .gte('request_date', startDate)
                .lte('request_date', endDate)
                .order('created_at', { ascending: false }),
            (supabase as any)
                .from('employee_locations')
                .select('location_name, is_primary, is_active')
                .eq('employee_id', selectedEmpId)
                .limit(5),
        ]);

        setRecords(attRes.data || []);
        setPeriod(periodRes.data);

        const rosterData = rosterRes.data || [];
        if (rosterData.length > 0 && (rosterData[0] as any)?.shift?.weekly_off_days) {
            const shiftOff = (rosterData[0] as any).shift.weekly_off_days.split(',').map(Number).filter((n: number) => !isNaN(n));
            setEffectiveOffDays(shiftOff);
        } else {
            setEffectiveOffDays(companyOffDays);
        }

        const mpm: Record<string, any> = {};
        const entityIds: string[] = [];
        (mpRes.data || []).forEach((m: any) => {
            if (!mpm[m.request_date]) mpm[m.request_date] = m;
            if (m.id) entityIds.push(m.id);
        });
        setMpByDate(mpm);

        const otm: Record<string, any> = {};
        (otRes.data || []).forEach((o: any) => {
            if (!otm[o.request_date]) otm[o.request_date] = o;
            if (o.id) entityIds.push(o.id);
        });
        setOtByDate(otm);

        if (entityIds.length > 0) {
            const { data: wfRows } = await (supabase as any)
                .from('workflow_instances')
                .select('*')
                .eq('company_id', companyId)
                .in('entity_id', entityIds);
            const wfm: Record<string, any> = {};
            (wfRows || []).forEach((w: any) => {
                wfm[w.entity_id] = w;
            });
            setWfByEntityId(wfm);
        } else {
            setWfByEntityId({});
        }

        const primaryGeo = (empGeoRes.data || []).find((g: any) => g.is_active !== false && g.is_primary) || (empGeoRes.data || []).find((g: any) => g.is_active !== false);
        setEmpLocName(primaryGeo?.location_name || 'Not Recorded');

        setLoading(false);
    }, [companyId, selectedEmpId, currentMonth, companyOffDays]);

    useEffect(() => { fetchMonth(); }, [fetchMonth]);

    const selectedEmp = employees.find(e => e.id === selectedEmpId);

    // Effective off days: shift-level > company default
    const [effectiveOffDays, setEffectiveOffDays] = useState<number[]>(companyOffDays);

    const calendarData = useMemo(() => {
        const [year, month] = currentMonth.split('-').map(Number);
        const daysInMonth = new Date(year, month, 0).getDate();
        const firstDayOfWeek = new Date(year, month - 1, 1).getDay();
        const startOffset = (firstDayOfWeek + 6) % 7;

        const days: { day: number; date: Date; record: any; isOffDay: boolean }[] = [];
        for (let d = 1; d <= daysInMonth; d++) {
            const date = new Date(year, month - 1, d);
            const dateStr = `${currentMonth}-${String(d).padStart(2, '0')}`;
            const record = records.find(r => r.date === dateStr);
            days.push({ day: d, date, record: record || null, isOffDay: isOffDay(date, effectiveOffDays) });
        }
        return { days, startOffset, daysInMonth };
    }, [currentMonth, records, effectiveOffDays]);

    const monthStats = useMemo(() => {
        const resolvedRows = records.map((r) => {
            const mp = mpByDate[r.date];
            if (mp?.status === 'Approved' && (r.status === 'Absent' || r.status === 'Missing Punch')) {
                return { ...r, status: 'Present' };
            }
            return r;
        });
        const extraApprovedDates = Object.keys(mpByDate).filter(
            (dt) => mpByDate[dt]?.status === 'Approved' && !records.some((r) => r.date === dt)
        ).length;
        const present = resolvedRows.filter(r => r.status === 'Present').length + extraApprovedDates;
        const absent = resolvedRows.filter(r => r.status === 'Absent').length;
        const half = resolvedRows.filter(r => r.status === 'Half Day').length;
        const leave = resolvedRows.filter(r => r.status === 'On Leave').length;
        const totalHours = resolvedRows.reduce((sum, r) => sum + (r.total_hours || 0), 0);
        const processed = resolvedRows.filter(r => r.is_processed).length;
        return { present, absent, half, leave, totalHours: totalHours.toFixed(1), processed, total: resolvedRows.length + extraApprovedDates };
    }, [records, mpByDate]);

    const prevMonth = () => {
        const [y, m] = currentMonth.split('-').map(Number);
        const d = new Date(y, m - 2, 1);
        setCurrentMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    };

    const nextMonth = () => {
        const [y, m] = currentMonth.split('-').map(Number);
        const d = new Date(y, m, 1);
        setCurrentMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    };

    const isMonthLocked = period?.status === 'LOCKED';

    const openEditDay = (dayData: any) => {
        if (isMonthLocked) {
            alert('Attendance for this month is locked and cannot be modified.');
            return;
        }
        const dateStr = `${currentMonth}-${String(dayData.day).padStart(2, '0')}`;
        if (isFutureDate(dateStr)) { alert('Cannot edit future dates.'); return; }
        if (dayData.record?.is_processed) { alert('This record is processed. Unprocess the day first.'); return; }
        const isOvernight = dayData.record?.check_in && dayData.record?.check_out
            ? new Date(dayData.record.check_out).getTime() < new Date(dayData.record.check_in).getTime() ||
              new Date(dayData.record.check_out).getDate() !== new Date(dayData.record.check_in).getDate()
            : false;
        setEditDay(dayData.day);
        setEditForm({
            checkIn: dayData.record?.check_in ? new Date(dayData.record.check_in).toTimeString().slice(0, 5) : '',
            checkOut: dayData.record?.check_out ? new Date(dayData.record.check_out).toTimeString().slice(0, 5) : '',
            status: dayData.record?.status || (dayData.isOffDay ? 'Weekend' : 'Present'),
            reason: '',
            isOvernight
        });
    };

    const handleSaveDay = async () => {
        if (isMonthLocked) {
            alert('Attendance for this month is locked and cannot be modified.');
            return;
        }
        if (editDay === null || !companyId || !selectedEmpId) return;
        setSaving(true);

        const dateStr = `${currentMonth}-${String(editDay).padStart(2, '0')}`;
        const checkInTs = editForm.checkIn ? new Date(`${dateStr}T${editForm.checkIn}:00`).toISOString() : null;
        let checkOutDate = dateStr;
        if (editForm.isOvernight) {
            const nextD = new Date(`${dateStr}T00:00:00`);
            nextD.setDate(nextD.getDate() + 1);
            checkOutDate = nextD.toISOString().split('T')[0];
        }
        const checkOutTs = editForm.checkOut ? new Date(`${checkOutDate}T${editForm.checkOut}:00`).toISOString() : null;

        // Validation against invalid chronology
        if (checkInTs && checkOutTs && checkOutTs < checkInTs) {
            const [outH, outM] = editForm.checkOut.split(':').map(Number);
            let suggestion = '';
            if (outH < 12) {
                const pmH = outH + 12;
                suggestion = `\n\nDid you mean ${String(pmH).padStart(2, '0')}:${String(outM).padStart(2, '0')} (${outH}:${String(outM).padStart(2, '0')} PM)? Please use 24-hour format.`;
            } else {
                suggestion = '\n\nIf this was an overnight shift that ended the next morning, please check "Overnight shift (checkout is next day)".';
            }
            alert(`Check-out time (${editForm.checkOut}) cannot be earlier than check-in time (${editForm.checkIn}).${suggestion}`);
            setSaving(false);
            return;
        }

        let duration = 0;
        if (checkInTs && checkOutTs) {
            const diffMs = new Date(checkOutTs).getTime() - new Date(checkInTs).getTime();
            duration = Math.max(0, parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2)));
        }

        const { data: { user } } = await supabase.auth.getUser();

        const existing = records.find(r => r.date === dateStr);

        try {
            if (existing) {
                const { error: updateErr } = await supabase.from('attendance').update({
                    check_in: checkInTs,
                    check_out: checkOutTs,
                    status: editForm.status,
                    total_hours: duration,
                    edited_by: user?.id,
                    edited_at: new Date().toISOString(),
                    edit_reason: editForm.reason || 'Calendar edit',
                    source: 'manual'
                }).eq('id', existing.id);

                if (updateErr) throw updateErr;

                // Log correction in audit table
                await supabase.from('attendance_corrections_log').insert([{
                    company_id: companyId,
                    attendance_id: existing.id,
                    attendance_period_id: period?.id || null,
                    employee_id: selectedEmpId,
                    date: dateStr,
                    field_name: 'manual_day_edit',
                    old_value: `in:${existing.check_in || ''},out:${existing.check_out || ''},status:${existing.status}`,
                    new_value: `in:${checkInTs || ''},out:${checkOutTs || ''},status:${editForm.status}`,
                    correction_reason: editForm.reason || 'Manual calendar adjustment',
                    changed_by: user?.id
                }]);
            } else {
                const { error: insertErr } = await (supabase as any).from('attendance').upsert([{
                    company_id: companyId,
                    employee_id: selectedEmpId,
                    date: dateStr,
                    check_in: checkInTs,
                    check_out: checkOutTs,
                    status: editForm.status,
                    total_hours: duration,
                    source: 'manual',
                    notes: editForm.reason || null
                }], { onConflict: 'employee_id,date' });

                if (insertErr) throw insertErr;
            }

            setEditDay(null);
            fetchMonth();
        } catch (err: any) {
            alert('Save error: ' + (err.message || err));
        } finally {
            setSaving(false);
        }
    };

    // Lifecycle Actions
    const handleProcessMonth = async () => {
        if (!companyId) return;
        setProcessingMonth(true);
        try {
            const { data, error } = await (supabase.rpc as any)('rpc_execute_attendance_processing', {
                p_company_id: companyId,
                p_month_year: currentMonth
            });
            if (error) throw error;
            alert('Attendance calculation completed! Period moved to REVIEW.');
            fetchMonth();
        } catch (err: any) {
            alert('Error processing attendance: ' + (err.message || err));
        } finally {
            setProcessingMonth(false);
        }
    };

    const handleFinalizeAttendance = async () => {
        if (!companyId || !period?.id) return;
        if (!confirm(`Finalize attendance for ${monthName}? This will verify all records and prepare the month for locking.`)) return;
        setProcessingMonth(true);
        try {
            const { data, error } = await (supabase.rpc as any)('rpc_finalize_attendance_period', {
                p_company_id: companyId,
                p_period_id: period.id
            });
            if (error) throw error;
            alert('Attendance FINALIZED successfully! You can now lock the month for Payroll.');
            fetchMonth();
        } catch (err: any) {
            alert('Error finalizing attendance: ' + (err.message || err));
        } finally {
            setProcessingMonth(false);
        }
    };

    const handleLockMonth = async () => {
        if (!companyId || !period?.id) return;
        if (!confirm(`Are you sure you want to LOCK attendance for ${monthName}?\n\nOnce locked, all attendance records are strictly read-only and database triggers prevent any modification. Payroll will consume this locked data.`)) return;
        setProcessingMonth(true);
        try {
            const { data, error } = await (supabase.rpc as any)('rpc_lock_attendance_period', {
                p_company_id: companyId,
                p_period_id: period.id,
                p_lock_reason: 'HR Month-End Executive Lock'
            });
            if (error) throw error;
            alert('Attendance month is now LOCKED! Protected by database trigger.');
            fetchMonth();
        } catch (err: any) {
            alert('Error locking attendance: ' + (err.message || err));
        } finally {
            setProcessingMonth(false);
        }
    };

    const handleReopenMonth = async () => {
        if (!companyId || !period?.id) return;
        if (!reopenReason.trim() || reopenReason.trim().length < 5) {
            alert('Please provide a mandatory reason for reopening (minimum 5 characters).');
            return;
        }
        setProcessingMonth(true);
        try {
            const { data, error } = await (supabase.rpc as any)('rpc_reopen_attendance_period', {
                p_company_id: companyId,
                p_period_id: period.id,
                p_reopen_reason: reopenReason.trim()
            });
            if (error) throw error;
            alert('Attendance period REOPENED for corrections.');
            setShowReopenModal(false);
            setReopenReason('');
            fetchMonth();
        } catch (err: any) {
            alert('Error reopening attendance: ' + (err.message || err));
        } finally {
            setProcessingMonth(false);
        }
    };

    const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

    return (
        <div className="h-full flex flex-col overflow-hidden">
            {/* Executive Locked Banner */}
            {isMonthLocked && (
                <div className="mb-4 p-4 bg-gradient-to-r from-rose-500/10 via-rose-500/5 to-transparent border border-rose-200 dark:border-rose-900/50 rounded-2xl flex flex-wrap items-center justify-between gap-3 shrink-0 animate-fade-in">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center font-bold shadow-md shadow-rose-600/30">
                            <Lock className="w-5 h-5" />
                        </div>
                        <div>
                            <h4 className="text-sm font-bold text-rose-950 dark:text-rose-200 flex items-center gap-2">
                                🔒 Attendance Month is LOCKED ({monthName})
                                <span className="text-[11px] font-semibold px-2 py-0.5 bg-rose-100 dark:bg-rose-900/50 text-rose-700 dark:text-rose-300 rounded-lg">Read Only</span>
                            </h4>
                            <p className="text-xs text-rose-700 dark:text-rose-400 mt-0.5">
                                All attendance records are locked and protected against modifications by database triggers. Payroll receives this frozen snapshot.
                            </p>
                        </div>
                    </div>
                    <button
                        onClick={() => setShowReopenModal(true)}
                        className="px-3.5 py-2 bg-white dark:bg-zinc-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800 text-xs font-bold rounded-xl shadow-sm hover:border-rose-300 transition-all flex items-center gap-1.5"
                    >
                        <Unlock className="w-3.5 h-3.5" /> Reopen Month
                    </button>
                </div>
            )}

            {/* Controls */}
            <div className="flex flex-wrap items-center gap-4 mb-5 shrink-0">
                <select
                    value={selectedEmpId}
                    onChange={e => setSelectedEmpId(e.target.value)}
                    className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-700 dark:text-slate-300 shadow-sm outline-none focus:ring-2 focus:ring-indigo-500/20 max-w-xs"
                >
                    {employees.map(emp => (
                        <option key={emp.id} value={emp.id}>{emp.name} {emp.employee_code ? `(${emp.employee_code})` : ''}</option>
                    ))}
                </select>

                {/* Period Status Badge */}
                {period && (
                    <span className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm ${processingStatusBadge(period.status)}`}>
                        {period.status === 'LOCKED' ? <Lock className="w-3.5 h-3.5" /> : period.status === 'FINALIZED' || period.status === 'PROCESSED' ? <ShieldCheck className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                        Period: {period.status}
                    </span>
                )}

                {/* Lifecycle Action Buttons */}
                <div className="flex items-center gap-2">
                    {(!period?.status || period.status === 'OPEN' || period.status === 'DRAFT') && (
                        <button
                            onClick={handleProcessMonth}
                            disabled={processingMonth || records.length === 0}
                            className="px-4 py-2.5 bg-indigo-600 text-white rounded-2xl text-xs font-bold shadow-md shadow-indigo-500/20 hover:bg-indigo-700 transition-all flex items-center gap-1.5 disabled:opacity-50"
                        >
                            {processingMonth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />} Process Month
                        </button>
                    )}

                    {(period?.status === 'PROCESSING' || period?.status === 'REVIEW' || period?.status === 'REOPENED') && (
                        <>
                            <button
                                onClick={handleProcessMonth}
                                disabled={processingMonth}
                                className="px-3.5 py-2 bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-zinc-700 rounded-2xl text-xs font-bold hover:bg-slate-200 dark:hover:bg-zinc-700 transition-all flex items-center gap-1.5 disabled:opacity-50"
                            >
                                {processingMonth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCcw className="w-3.5 h-3.5" />} Re-Process
                            </button>
                            <button
                                onClick={handleFinalizeAttendance}
                                disabled={processingMonth}
                                className="px-3.5 py-2 bg-emerald-600 text-white rounded-2xl text-xs font-bold shadow-md shadow-emerald-500/20 hover:bg-emerald-700 transition-all flex items-center gap-1.5 disabled:opacity-50"
                            >
                                {processingMonth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />} Finalize Attendance
                            </button>
                        </>
                    )}

                    {(period?.status === 'FINALIZED' || period?.status === 'PROCESSED') && (
                        <button
                            onClick={handleLockMonth}
                            disabled={processingMonth}
                            className="px-4 py-2 bg-rose-600 text-white rounded-2xl text-xs font-bold shadow-md shadow-rose-500/30 hover:bg-rose-700 transition-all flex items-center gap-1.5 disabled:opacity-50"
                        >
                            {processingMonth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />} 🔒 Lock Month
                        </button>
                    )}
                </div>

                {/* Month Nav */}
                <div className="flex items-center gap-2 ml-auto">
                    <button onClick={prevMonth} className="p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors">
                        <ChevronLeft className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                    </button>
                    <span className="text-sm font-bold text-slate-700 dark:text-slate-300 min-w-[140px] text-center">{monthName}</span>
                    <button onClick={nextMonth} className="p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors">
                        <ChevronRight className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                    </button>
                </div>
            </div>

            {/* Admin Reopen Modal */}
            {showReopenModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-md animate-fade-in" onClick={() => setShowReopenModal(false)}>
                    <div className="bg-white dark:bg-zinc-900 w-full max-w-md rounded-[2rem] shadow-2xl p-6 border border-slate-100 dark:border-zinc-800 animate-slide-up" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-3 mb-4">
                            <div className="w-10 h-10 rounded-xl bg-orange-100 text-orange-600 dark:bg-orange-900/30 flex items-center justify-center font-bold">
                                <Unlock className="w-5 h-5" />
                            </div>
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white">Reopen Attendance Period</h3>
                                <p className="text-xs text-slate-500">Period: {monthName}</p>
                            </div>
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mb-3 leading-relaxed">
                            Reopening this attendance period allows HR to correct punch logs or shifts. This action is auditable and will be rejected if Payroll has already been finalized.
                        </p>
                        <div className="space-y-2 mb-5">
                            <label className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                                Reopen Reason <span className="text-rose-500">*</span>
                            </label>
                            <textarea
                                required
                                value={reopenReason}
                                onChange={e => setReopenReason(e.target.value)}
                                placeholder="Explain why this period needs to be reopened..."
                                className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm focus:ring-2 focus:ring-orange-500/20 outline-none h-24 resize-none text-slate-900 dark:text-white"
                            />
                        </div>
                        <div className="flex items-center justify-end gap-2">
                            <button
                                onClick={() => setShowReopenModal(false)}
                                className="px-4 py-2 bg-slate-100 dark:bg-zinc-800 hover:bg-slate-200 dark:hover:bg-zinc-700 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-xl transition-all"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleReopenMonth}
                                disabled={processingMonth || !reopenReason.trim()}
                                className="px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold rounded-xl shadow-md shadow-orange-500/20 transition-all flex items-center gap-1.5 disabled:opacity-50"
                            >
                                {processingMonth ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlock className="w-3.5 h-3.5" />} Confirm Reopen
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Monthly Stats */}
            <div className="grid grid-cols-6 gap-3 mb-5 shrink-0">
                {[
                    { label: 'Present', value: monthStats.present, color: 'text-emerald-600', bg: 'bg-emerald-50 dark:bg-emerald-900/20' },
                    { label: 'Absent', value: monthStats.absent, color: 'text-rose-600', bg: 'bg-rose-50 dark:bg-rose-900/20' },
                    { label: 'Half Day', value: monthStats.half, color: 'text-amber-600', bg: 'bg-amber-50 dark:bg-amber-900/20' },
                    { label: 'On Leave', value: monthStats.leave, color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-900/20' },
                    { label: 'Total Hrs', value: monthStats.totalHours, color: 'text-indigo-600', bg: 'bg-indigo-50 dark:bg-indigo-900/20' },
                    { label: 'Processed', value: `${monthStats.processed}/${monthStats.total}`, color: 'text-violet-600', bg: 'bg-violet-50 dark:bg-violet-900/20' },
                ].map((s, i) => (
                    <div key={i} className={`${s.bg} rounded-2xl p-4 text-center`}>
                        <p className={`text-2xl font-black ${s.color}`}>{s.value}</p>
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mt-1">{s.label}</p>
                    </div>
                ))}
            </div>

            {/* Calendar Grid */}
            <div className="flex-1 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-auto p-5">
                {loading ? (
                    <div className="h-full flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
                ) : (
                    <div>
                        <div className="grid grid-cols-7 gap-2 mb-2">
                            {weekDays.map(d => (
                                <div key={d} className={`text-center text-[10px] font-bold uppercase tracking-widest py-2 ${d === 'Fri' || d === 'Sat' ? 'text-rose-400' : 'text-slate-400'}`}>{d}</div>
                            ))}
                        </div>
                        <div className="grid grid-cols-7 gap-2">
                            {Array.from({ length: calendarData.startOffset }, (_, i) => (
                                <div key={`empty-${i}`} className="aspect-square" />
                            ))}
                            {calendarData.days.map(dayData => {
                                const st = dayData.record?.status || (dayData.isOffDay ? 'Weekend' : 'Not Marked');
                                const isToday = dayData.date.toDateString() === new Date().toDateString();
                                const isProcessed = dayData.record?.is_processed;
                                return (
                                    <button
                                        key={dayData.day}
                                        onClick={() => openEditDay(dayData)}
                                        className={`aspect-square rounded-xl border-2 flex flex-col items-center justify-center gap-0.5 transition-all hover:scale-105 hover:shadow-md cursor-pointer relative group
                                            ${isToday ? 'ring-2 ring-indigo-500 ring-offset-2 dark:ring-offset-zinc-900' : ''}
                                            ${st === 'Present' ? 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20' :
                                                st === 'Absent' ? 'border-rose-200 bg-rose-50 dark:border-rose-800 dark:bg-rose-900/20' :
                                                    st === 'Half Day' ? 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20' :
                                                        st === 'On Leave' ? 'border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20' :
                                                            st === 'Weekend' ? 'border-slate-200 bg-slate-100 dark:border-zinc-700 dark:bg-zinc-800/50' :
                                                                'border-dashed border-slate-200 bg-white dark:border-zinc-700 dark:bg-zinc-900/30'
                                            }`}
                                    >
                                        <span className={`text-sm font-black ${st === 'Not Marked' || st === 'Weekend' ? 'text-slate-400 dark:text-zinc-500' : 'text-slate-700 dark:text-slate-200'}`}>
                                            {dayData.day}
                                        </span>
                                        <div className={`w-2 h-2 rounded-full ${statusDot(st)}`} />
                                        {isProcessed && <Lock className="w-2.5 h-2.5 absolute top-1 right-1 text-slate-400" />}
                                        <div className="absolute bottom-full mb-2 hidden group-hover:block bg-slate-900 text-white text-[10px] font-bold px-2 py-1 rounded-lg whitespace-nowrap z-20 pointer-events-none">
                                            {st}
                                            {dayData.record?.check_in && <> · {formatTime(dayData.record.check_in)}</>}
                                            {dayData.record?.check_out && <> - {formatTime(dayData.record.check_out)}</>}
                                            {isProcessed && ' 🔒'}
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex flex-wrap gap-4 mt-5 pt-4 border-t border-slate-100 dark:border-zinc-800">
                            {[
                                { label: 'Present', color: 'bg-emerald-500' },
                                { label: 'Absent', color: 'bg-rose-500' },
                                { label: 'Half Day', color: 'bg-amber-500' },
                                { label: 'On Leave', color: 'bg-blue-500' },
                                { label: 'Weekend', color: 'bg-slate-400' },
                                { label: 'Not Marked', color: 'bg-slate-300' },
                            ].map(l => (
                                <div key={l.label} className="flex items-center gap-1.5">
                                    <div className={`w-2.5 h-2.5 rounded-full ${l.color}`} />
                                    <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{l.label}</span>
                                </div>
                            ))}
                        </div>

                        {/* Separated Approval Status Breakdown Table for Monthly Attendance */}
                        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-zinc-800">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                                Monthly Daily Approval & Overtime Status ({monthName})
                            </h4>
                            <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-zinc-800">
                                <table className="w-full text-left text-xs">
                                    <thead className="bg-slate-50 dark:bg-zinc-800 text-[10px] uppercase text-slate-400">
                                        <tr>
                                            <th className="px-3 py-2.5">Date</th>
                                            <th className="px-3 py-2.5">Worksite</th>
                                            <th className="px-3 py-2.5">In / Out</th>
                                            <th className="px-3 py-2.5">Worked Hrs</th>
                                            <th className="px-3 py-2.5">Attendance Status</th>
                                            <th className="px-3 py-2.5">Application Approval</th>
                                            <th className="px-3 py-2.5">OT Hrs</th>
                                            <th className="px-3 py-2.5">Approved OT</th>
                                            <th className="px-3 py-2.5">OT Approval</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                                        {calendarData.days.map((dayData) => {
                                            const dateStr = `${currentMonth}-${String(dayData.day).padStart(2, '0')}`;
                                            const rec = dayData.record;
                                            const mpReq = mpByDate[dateStr];
                                            const otReq = otByDate[dateStr];
                                            if (!rec && !mpReq && !otReq) return null;

                                            const resolvedRow = resolveEffectiveAttendanceState({
                                                record: rec,
                                                mpReq,
                                                dateStr,
                                                isOffDay: dayData.isOffDay,
                                            });
                                            const st = rec || mpReq ? resolvedRow.status : (dayData.isOffDay ? 'Weekend' : 'Not Marked');
                                            const appSt = mapAttendanceApplicationStatus(mpReq, mpReq ? wfByEntityId[mpReq.id] : null);
                                            const rawOt = Number(rec?.ot_hours || otReq?.ot_hours || 0);
                                            const appOt = otReq?.status === 'Approved' ? Number(otReq.approved_hours ?? otReq.ot_hours ?? 0) : 0;
                                            const otSt = mapOvertimeApprovalStatus(otReq, rawOt, otReq ? wfByEntityId[otReq.id] : null);
                                            const worksite = resolveClientWorksite({ notes: rec?.notes, geofenceName: empLocName });

                                            return (
                                                <tr key={dateStr} className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40">
                                                    <td className="px-3 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">{dateStr}</td>
                                                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300 whitespace-nowrap">{worksite}</td>
                                                    <td className="px-3 py-2 font-mono text-slate-500 whitespace-nowrap">
                                                        {formatTime(resolvedRow.checkIn)} - {formatTime(resolvedRow.checkOut)}
                                                    </td>
                                                    <td className="px-3 py-2 font-bold text-slate-800 dark:text-white">{rec?.total_hours ? `${rec.total_hours}h` : '—'}</td>
                                                    <td className="px-3 py-2 whitespace-nowrap">
                                                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${statusColor(st)}`}>{st}</span>
                                                    </td>
                                                    <td className="px-3 py-2 whitespace-nowrap">
                                                        {mpReq ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => setMonthlyDrawerTarget({
                                                                    entityType: 'MISSED_PUNCH',
                                                                    entityId: mpReq.id,
                                                                    employeeId: selectedEmpId,
                                                                    employeeName: selectedEmp?.name,
                                                                    employeeCode: selectedEmp?.employee_code,
                                                                    requestDate: dateStr,
                                                                    rawEntity: mpReq,
                                                                })}
                                                                className={`px-2 py-0.5 rounded text-[10px] font-bold border hover:opacity-80 cursor-pointer inline-flex flex-col items-start gap-0.5 ${approvalBadgeClass(appSt)}`}
                                                            >
                                                                <span>{appSt}</span>
                                                                {resolvedRow.approvedDetailText && (
                                                                    <span className="text-[9px] font-medium opacity-85">{resolvedRow.approvedDetailText}</span>
                                                                )}
                                                            </button>
                                                        ) : (
                                                            <span className="text-slate-400">Not Applicable</span>
                                                        )}
                                                    </td>
                                                    <td className="px-3 py-2 font-mono">{rawOt > 0 ? `${rawOt}h` : '—'}</td>
                                                    <td className="px-3 py-2 font-mono font-bold text-emerald-600">{appOt > 0 ? `${appOt}h` : '—'}</td>
                                                    <td className="px-3 py-2 whitespace-nowrap">
                                                        {otReq ? (
                                                            <button
                                                                type="button"
                                                                onClick={() => setMonthlyDrawerTarget({
                                                                    entityType: 'OVERTIME_REQUEST',
                                                                    entityId: otReq.id,
                                                                    employeeId: selectedEmpId,
                                                                    employeeName: selectedEmp?.name,
                                                                    employeeCode: selectedEmp?.employee_code,
                                                                    requestDate: dateStr,
                                                                    rawEntity: otReq,
                                                                })}
                                                                className={`px-2 py-0.5 rounded text-[10px] font-bold border hover:opacity-80 cursor-pointer ${approvalBadgeClass(otSt)}`}
                                                            >
                                                                {otSt}
                                                            </button>
                                                        ) : (
                                                            <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${approvalBadgeClass(otSt)}`}>{otSt}</span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            <ApprovalDetailsDrawer
                target={monthlyDrawerTarget}
                companyId={companyId}
                onClose={() => setMonthlyDrawerTarget(null)}
            />

            {/* Edit Day Modal */}
            {editDay !== null && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/30 backdrop-blur-md animate-fade-in" onClick={() => setEditDay(null)}>
                    <div className="bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl w-full max-w-md rounded-[2rem] shadow-2xl overflow-hidden border border-white/50 dark:border-zinc-800 animate-slide-up" onClick={e => e.stopPropagation()}>
                        <div className="p-6 border-b border-slate-100 dark:border-zinc-800 flex justify-between items-center">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                                    {selectedEmp?.name} — {currentMonth}-{String(editDay).padStart(2, '0')}
                                </h3>
                                <p className="text-xs text-slate-500 mt-1">
                                    {new Date(yearNum, monthNum - 1, editDay).toLocaleDateString('en-US', { weekday: 'long' })}
                                </p>
                            </div>
                            <button onClick={() => setEditDay(null)} className="p-2 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl"><X className="w-5 h-5 text-slate-500" /></button>
                        </div>
                        <div className="p-6 space-y-5">
                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Check In</label>
                                    <input type="time" value={editForm.checkIn} onChange={e => setEditForm({ ...editForm, checkIn: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl font-mono text-sm outline-none text-slate-900 dark:text-white" />
                                </div>
                                <div className="space-y-2">
                                    <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Check Out</label>
                                    <input type="time" value={editForm.checkOut} onChange={e => setEditForm({ ...editForm, checkOut: e.target.value })}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl font-mono text-sm outline-none text-slate-900 dark:text-white" />
                                </div>
                            </div>

                            {/* Chronology Warning & 1-Click Fix */}
                            {editForm.checkIn && editForm.checkOut && !editForm.isOvernight && editForm.checkOut < editForm.checkIn && (
                                <div className="p-3.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-xl flex flex-col gap-2 text-xs text-amber-900 dark:text-amber-200">
                                    <div className="flex items-center gap-1.5 font-bold text-amber-700 dark:text-amber-400">
                                        <AlertTriangle className="w-4 h-4 shrink-0" />
                                        <span>Check-out ({editForm.checkOut}) is earlier than Check-in ({editForm.checkIn})</span>
                                    </div>
                                    {parseInt(editForm.checkOut.split(':')[0]) < 12 && (
                                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200 dark:border-amber-800/50">
                                            <span>Did you mean <strong>{String(parseInt(editForm.checkOut.split(':')[0]) + 12).padStart(2, '0')}:{editForm.checkOut.split(':')[1]} ({parseInt(editForm.checkOut.split(':')[0])}:{editForm.checkOut.split(':')[1]} PM)</strong>?</span>
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const h = parseInt(editForm.checkOut.split(':')[0]) + 12;
                                                    const m = editForm.checkOut.split(':')[1];
                                                    setEditForm({ ...editForm, checkOut: `${String(h).padStart(2, '0')}:${m}` });
                                                }}
                                                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-[11px] shadow-sm shrink-0"
                                            >
                                                Set {String(parseInt(editForm.checkOut.split(':')[0]) + 12).padStart(2, '0')}:{editForm.checkOut.split(':')[1]}
                                            </button>
                                        </div>
                                    )}
                                    <label className="flex items-center gap-2 mt-1 cursor-pointer select-none text-[11px] font-medium text-amber-800 dark:text-amber-300">
                                        <input
                                            type="checkbox"
                                            checked={editForm.isOvernight}
                                            onChange={e => setEditForm({ ...editForm, isOvernight: e.target.checked })}
                                            className="rounded border-amber-400 text-indigo-600"
                                        />
                                        <span>Overnight shift (Check-out ends next morning)</span>
                                    </label>
                                </div>
                            )}

                            <div className="space-y-2">
                                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Status</label>
                                <select value={editForm.status} onChange={e => setEditForm({ ...editForm, status: e.target.value })}
                                    className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none text-slate-900 dark:text-white">
                                    <option value="Present">Present</option>
                                    <option value="Absent">Absent</option>
                                    <option value="Half Day">Half Day</option>
                                    <option value="On Leave">On Leave</option>
                                    <option value="Weekend">Weekend</option>
                                </select>
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Notes / Reason</label>
                                <textarea value={editForm.reason} onChange={e => setEditForm({ ...editForm, reason: e.target.value })}
                                    placeholder="Optional notes..."
                                    className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none h-20 resize-none text-slate-900 dark:text-white" />
                            </div>
                            <button onClick={handleSaveDay} disabled={saving}
                                className="w-full py-4 bg-indigo-600 text-white rounded-2xl font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-70">
                                {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Save className="w-5 h-5" /> Save</>}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 4: SHIFTS
// ═══════════════════════════════════════════════════════════════════════
export const ShiftsTab: React.FC<{ companyId: string }> = ({ companyId }) => {
    const [shifts, setShifts] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        if (companyId) fetchShifts();
    }, [companyId]);

    const fetchShifts = async () => {
        setLoading(true);
        const { data } = await supabase.from('org_shift_timings')
            .select('*')
            .eq('company_id', companyId)
            .order('name');
        setShifts(data || []);
        setLoading(false);
    };

    const formatShiftTime = (t: string) => {
        if (!t) return '--:--';
        const [h, m] = t.split(':');
        const hour = parseInt(h);
        const ampm = hour >= 12 ? 'PM' : 'AM';
        return `${hour % 12 || 12}:${m} ${ampm}`;
    };

    return (
        <div className="h-full overflow-y-auto space-y-6">
            <div className="flex justify-between items-center">
                <div>
                    <h3 className="text-xl font-bold text-slate-800 dark:text-white">Shift Timings</h3>
                    <p className="text-sm text-slate-500 mt-1">Configured in Organisation → Masters → Shift Timings</p>
                </div>
                <button onClick={fetchShifts} className="p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl hover:bg-slate-50 transition-colors">
                    <RefreshCcw className="w-4 h-4 text-slate-500" />
                </button>
            </div>

            {loading ? (
                <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
            ) : shifts.length === 0 ? (
                <div className="bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl p-16 text-center">
                    <Layers className="w-12 h-12 text-slate-300 dark:text-zinc-600 mx-auto mb-4" />
                    <p className="font-bold text-slate-600 dark:text-slate-400">No shifts configured</p>
                    <p className="text-sm text-slate-400 mt-1">Go to Organisation → Masters → Shift Timings to create shifts.</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {shifts.map(shift => (
                        <div key={shift.id} className="bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-2xl border border-white/60 dark:border-zinc-800 shadow-lg p-6 hover:shadow-xl transition-all group">
                            <div className="flex items-center justify-between mb-4">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center shadow-lg shadow-violet-500/20">
                                        <Clock className="w-5 h-5 text-white" />
                                    </div>
                                    <div>
                                        <h4 className="font-bold text-slate-800 dark:text-white">{shift.name}</h4>
                                        <p className="text-[10px] font-mono text-slate-400 uppercase">{shift.code}</p>
                                    </div>
                                </div>
                                <span className={`px-2 py-1 text-[10px] font-bold rounded-lg ${shift.status === 'Active' || !shift.status ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' : 'bg-slate-100 text-slate-500'}`}>
                                    {shift.status || 'Active'}
                                </span>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="bg-slate-50 dark:bg-zinc-800 rounded-xl p-3 text-center">
                                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Start</p>
                                    <p className="text-lg font-black text-slate-700 dark:text-white">{formatShiftTime(shift.start_time)}</p>
                                </div>
                                <div className="bg-slate-50 dark:bg-zinc-800 rounded-xl p-3 text-center">
                                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">End</p>
                                    <p className="text-lg font-black text-slate-700 dark:text-white">{formatShiftTime(shift.end_time)}</p>
                                </div>
                            </div>
                            {shift.grace_period_minutes != null && (
                                <div className="mt-3 text-xs text-slate-500 flex items-center gap-1.5">
                                    <AlertCircle className="w-3 h-3" /> Grace period: {shift.grace_period_minutes} min
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 5: DUTY ROSTER (Enhanced with CSV Upload)
// ═══════════════════════════════════════════════════════════════════════
export const DutyRosterTab: React.FC<{ employees: Employee[]; companyId: string; companyOffDays: number[] }> = ({ employees, companyId, companyOffDays }) => {
    const [currentWeekStart, setCurrentWeekStart] = useState(() => {
        const now = new Date();
        const dayOfWeek = now.getDay();
        const diff = (dayOfWeek + 6) % 7; // Monday = 0
        const monday = new Date(now);
        monday.setDate(now.getDate() - diff);
        return monday.toISOString().split('T')[0];
    });

    const [shifts, setShifts] = useState<any[]>([]);
    const [locations, setLocations] = useState<any[]>([]);
    const [roster, setRoster] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    // Bulk assign modal
    const [showBulkModal, setShowBulkModal] = useState(false);
    const [bulkShiftId, setBulkShiftId] = useState('');
    const [bulkWorksiteId, setBulkWorksiteId] = useState('');
    const [bulkFromDate, setBulkFromDate] = useState('');
    const [bulkToDate, setBulkToDate] = useState('');
    const [bulkTargetType, setBulkTargetType] = useState<'ALL' | 'SPECIFIC' | 'DEPARTMENT' | 'MULTIPLE'>('ALL');
    const [bulkSelectedEmpId, setBulkSelectedEmpId] = useState('');
    const [bulkSelectedDept, setBulkSelectedDept] = useState('');
    const [bulkSelectedEmpIds, setBulkSelectedEmpIds] = useState<string[]>([]);
    const [bulkEmpSearch, setBulkEmpSearch] = useState('');

    const departmentList = useMemo(() => {
        const depts = new Set<string>();
        employees.forEach(e => {
            const d = e.department || (e as any).department_name;
            if (d && typeof d === 'string' && d.trim()) depts.add(d.trim());
        });
        return Array.from(depts).sort();
    }, [employees]);

    // CSV Upload Modal
    const [showCSVModal, setShowCSVModal] = useState(false);
    const [csvText, setCSVText] = useState('');
    const [parsedRows, setParsedRows] = useState<Array<{
        rawLine: string;
        empIdentifier: string;
        date: string;
        shiftIdentifier: string;
        employee_id?: string;
        employee_name?: string;
        shift_id?: number;
        shift_name?: string;
        status: 'VALID' | 'ERROR';
        errorMessage?: string;
    }>>([]);
    const [uploadingCSV, setUploadingCSV] = useState(false);

    const weekDates = useMemo(() => {
        const dates: string[] = [];
        const start = new Date(currentWeekStart);
        for (let i = 0; i < 7; i++) {
            const d = new Date(start);
            d.setDate(start.getDate() + i);
            dates.push(d.toISOString().split('T')[0]);
        }
        return dates;
    }, [currentWeekStart]);

    const fetchData = useCallback(async () => {
        if (!companyId) return;
        setLoading(true);

        const [shiftRes, rosterRes, locRes] = await Promise.all([
            supabase.from('org_shift_timings').select('*').eq('company_id', companyId).order('name'),
            supabase.from('duty_roster')
                .select('*, shift:org_shift_timings(id, name, code)')
                .eq('company_id', companyId)
                .gte('date', weekDates[0])
                .lte('date', weekDates[6]),
            supabase.from('locations').select('id, name').eq('company_id', companyId).order('name')
        ]);

        setShifts(shiftRes.data || []);
        setRoster(rosterRes.data || []);
        setLocations(locRes.data || []);
        setLoading(false);
    }, [companyId, weekDates]);

    useEffect(() => { fetchData(); }, [fetchData]);

    const getRosterEntry = (empId: string, date: string) => {
        return roster.find(r => r.employee_id === empId && r.date === date);
    };

    const handleAssignShift = async (empId: string, date: string, shiftId: string) => {
        if (!companyId) return;
        setSaving(true);

        const existing = getRosterEntry(empId, date);

        if (!shiftId) {
            if (existing) {
                await supabase.from('duty_roster').delete().eq('id', existing.id);
            }
        } else if (existing) {
            await supabase.from('duty_roster').update({ shift_id: parseInt(shiftId) }).eq('id', existing.id);
        } else {
            await supabase.from('duty_roster').insert([{
                company_id: companyId,
                employee_id: empId,
                shift_id: parseInt(shiftId),
                date
            }]);
        }

        setSaving(false);
        fetchData();
    };

    const handleBulkAssign = async () => {
        if (!companyId || !bulkShiftId || !bulkFromDate || !bulkToDate) return;

        let targetEmps: Employee[] = [];
        if (bulkTargetType === 'ALL') {
            targetEmps = employees;
        } else if (bulkTargetType === 'SPECIFIC') {
            targetEmps = employees.filter(e => e.id === bulkSelectedEmpId);
        } else if (bulkTargetType === 'DEPARTMENT') {
            targetEmps = employees.filter(e => ((e.department || (e as any).department_name || '') as string).trim() === bulkSelectedDept);
        } else if (bulkTargetType === 'MULTIPLE') {
            targetEmps = employees.filter(e => bulkSelectedEmpIds.includes(e.id));
        }

        if (targetEmps.length === 0) {
            alert('Please select at least one employee for the shift assignment.');
            return;
        }

        const selShift = shifts.find(s => s.id?.toString() === bulkShiftId);
        const shiftName = selShift ? selShift.name : 'Shift';

        if (!confirm(`Assign ${shiftName} to ${targetEmps.length} employee(s) from ${bulkFromDate} to ${bulkToDate}?`)) return;
        setSaving(true);

        const dates: string[] = [];
        let d = new Date(bulkFromDate);
        const end = new Date(bulkToDate);
        while (d <= end) {
            dates.push(d.toISOString().split('T')[0]);
            d.setDate(d.getDate() + 1);
        }

        const inserts = targetEmps.flatMap(emp =>
            dates.map(date => ({
                company_id: companyId,
                employee_id: emp.id,
                shift_id: parseInt(bulkShiftId),
                worksite_id: bulkWorksiteId ? parseInt(bulkWorksiteId, 10) : null,
                date
            }))
        );

        for (let i = 0; i < inserts.length; i += 100) {
            const batch = inserts.slice(i, i + 100);
            await (supabase as any).from('duty_roster').upsert(batch, { onConflict: 'company_id,employee_id,date' });
        }

        setSaving(false);
        setShowBulkModal(false);
        fetchData();
    };

    // CSV Parse Logic
    const parseCSVContent = (content: string) => {
        const lines = content.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
        if (lines.length === 0) {
            setParsedRows([]);
            return;
        }

        const results: any[] = [];
        const firstLine = lines[0].toLowerCase();
        const startIndex = (firstLine.includes('employee') || firstLine.includes('code') || firstLine.includes('email') || firstLine.includes('shift') || firstLine.includes('date')) ? 1 : 0;

        for (let i = startIndex; i < lines.length; i++) {
            const line = lines[i];
            const cols = line.split(',').map(c => c.trim().replace(/^["']|["']$/g, ''));
            if (cols.length < 3) continue;

            const empIdStr = cols[0];
            const dateStr = cols[1];
            const shiftStr = cols[2];

            const emp = employees.find(e =>
                (e.employee_code && e.employee_code.toLowerCase() === empIdStr.toLowerCase()) ||
                (e.email && e.email.toLowerCase() === empIdStr.toLowerCase()) ||
                (e.name && e.name.toLowerCase() === empIdStr.toLowerCase()) ||
                e.id === empIdStr
            );

            const shift = shifts.find(s =>
                (s.code && s.code.toLowerCase() === shiftStr.toLowerCase()) ||
                (s.name && s.name.toLowerCase() === shiftStr.toLowerCase()) ||
                s.id.toString() === shiftStr
            );

            const isValidDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) && !isNaN(new Date(dateStr).getTime());

            let errorMsg = '';
            if (!emp) errorMsg = `Employee "${empIdStr}" not found`;
            else if (!isValidDate) errorMsg = `Invalid date "${dateStr}" (use YYYY-MM-DD)`;
            else if (!shift) errorMsg = `Shift "${shiftStr}" not found`;

            results.push({
                rawLine: line,
                empIdentifier: empIdStr,
                date: dateStr,
                shiftIdentifier: shiftStr,
                employee_id: emp?.id,
                employee_name: emp?.name,
                shift_id: shift?.id,
                shift_name: shift?.name,
                status: errorMsg ? 'ERROR' : 'VALID',
                errorMessage: errorMsg
            });
        }

        setParsedRows(results);
    };

    const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            const text = evt.target?.result as string;
            setCSVText(text);
            parseCSVContent(text);
        };
        reader.readAsText(file);
    };

    const handleUploadParsedCSV = async () => {
        const validRows = parsedRows.filter(r => r.status === 'VALID');
        if (validRows.length === 0 || !companyId) return;
        setUploadingCSV(true);

        const inserts = validRows.map(r => ({
            company_id: companyId,
            employee_id: r.employee_id,
            shift_id: r.shift_id,
            date: r.date
        }));

        for (let i = 0; i < inserts.length; i += 100) {
            const batch = inserts.slice(i, i + 100);
            await (supabase as any).from('duty_roster').upsert(batch, { onConflict: 'company_id,employee_id,date' });
        }

        setUploadingCSV(false);
        setShowCSVModal(false);
        setParsedRows([]);
        setCSVText('');
        fetchData();
    };

    const downloadSampleCSV = () => {
        const empCode = employees[0]?.employee_code || 'EMP001';
        const shiftCode = shifts[0]?.code || shifts[0]?.name || 'Morning';
        const dateSample = weekDates[0] || todayStr();
        const content = `Employee Code / Email, Date (YYYY-MM-DD), Shift Name / Code\n${empCode}, ${dateSample}, ${shiftCode}`;
        const blob = new Blob([content], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'duty_roster_template.csv';
        a.click();
        URL.revokeObjectURL(url);
    };

    const prevWeek = () => {
        const d = new Date(currentWeekStart);
        d.setDate(d.getDate() - 7);
        setCurrentWeekStart(d.toISOString().split('T')[0]);
    };

    const nextWeek = () => {
        const d = new Date(currentWeekStart);
        d.setDate(d.getDate() + 7);
        setCurrentWeekStart(d.toISOString().split('T')[0]);
    };

    const weekLabel = useMemo(() => {
        const start = new Date(weekDates[0]);
        const end = new Date(weekDates[6]);
        return `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} — ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    }, [weekDates]);

    return (
        <div className="h-full flex flex-col">
            {/* Controls */}
            <div className="flex flex-wrap items-center gap-3 mb-5 shrink-0">
                <button onClick={prevWeek} className="p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors">
                    <ChevronLeft className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                </button>
                <span className="text-sm font-bold text-slate-700 dark:text-slate-300 min-w-[220px] text-center">{weekLabel}</span>
                <button onClick={nextWeek} className="p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl hover:bg-slate-50 dark:hover:bg-zinc-700 transition-colors">
                    <ChevronRight className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                </button>

                <div className="ml-auto flex items-center gap-2">
                    <button onClick={() => setShowCSVModal(true)} disabled={shifts.length === 0}
                        className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-700 dark:text-slate-300 shadow-sm hover:border-indigo-300 hover:text-indigo-600 transition-all flex items-center gap-2 disabled:opacity-50">
                        <Upload className="w-4 h-4 text-indigo-500" /> CSV Upload
                    </button>
                    <button onClick={() => setShowBulkModal(true)} disabled={shifts.length === 0}
                        className="px-4 py-2.5 bg-indigo-600 text-white rounded-2xl text-sm font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 transition-all flex items-center gap-2 disabled:opacity-50">
                        <Plus className="w-4 h-4" /> Bulk Assign
                    </button>
                </div>
            </div>

            {/* Roster Grid */}
            <div className="flex-1 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-auto">
                {loading ? (
                    <div className="flex items-center justify-center h-full"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
                ) : shifts.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-slate-400">
                        <Layers className="w-12 h-12 mb-4 opacity-30" />
                        <p className="font-bold">Configure shifts first</p>
                        <p className="text-sm mt-1">Go to Organisation → Masters → Shift Timings</p>
                    </div>
                ) : (
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/80 dark:bg-zinc-800/80 sticky top-0 z-10 border-b border-slate-200/60 dark:border-zinc-700">
                            <tr>
                                <th className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-wider min-w-[180px] sticky left-0 bg-slate-50/80 dark:bg-zinc-800/80 z-20">Employee</th>
                                {weekDates.map(date => {
                                    const d = new Date(date);
                                    const isWE = isOffDay(d, companyOffDays);
                                    return (
                                        <th key={date} className={`px-2 py-3 text-center min-w-[120px] ${isWE ? 'bg-rose-50/50 dark:bg-rose-900/10' : ''}`}>
                                            <div className="text-[10px] font-bold text-slate-400 uppercase">{d.toLocaleDateString('en-US', { weekday: 'short' })}</div>
                                            <div className={`text-xs font-black ${isWE ? 'text-rose-400' : 'text-slate-600 dark:text-slate-300'}`}>{d.getDate()}</div>
                                        </th>
                                    );
                                })}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/50 dark:divide-zinc-800/50">
                            {employees.map(emp => (
                                <tr key={emp.id} className="hover:bg-indigo-50/20 dark:hover:bg-indigo-900/10">
                                    <td className="px-4 py-2 sticky left-0 bg-white/90 dark:bg-zinc-900/90 z-10">
                                        <div className="flex items-center gap-2">
                                            <div className="w-7 h-7 rounded-full bg-slate-200 dark:bg-zinc-700 flex items-center justify-center text-[10px] font-bold text-slate-600 dark:text-slate-300 overflow-hidden">
                                                {emp.avatar && !emp.avatar.includes('ui-avatars') ?
                                                    <img src={emp.avatar} className="w-full h-full object-cover" /> :
                                                    emp.name?.charAt(0)}
                                            </div>
                                            <div>
                                                <span className="text-xs font-bold text-slate-700 dark:text-slate-200">{emp.name}</span>
                                                <p className="text-[9px] text-slate-400">{emp.employee_code || ''}</p>
                                            </div>
                                        </div>
                                    </td>
                                    {weekDates.map(date => {
                                        const entry = getRosterEntry(emp.id, date);
                                        const isWE = isOffDay(new Date(date), companyOffDays);
                                        const selShift = shifts.find(s => s.id?.toString() === entry?.shift_id?.toString());
                                        const isNight = selShift ? (selShift.is_overnight || selShift.shift_type === 'NIGHT' || (selShift.start_time > selShift.end_time)) : false;
                                        
                                        const selectStyle = entry 
                                            ? (isNight 
                                                ? 'bg-indigo-100 dark:bg-indigo-900/40 border-indigo-300 dark:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-bold' 
                                                : 'bg-emerald-50 dark:bg-emerald-900/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-bold')
                                            : 'bg-slate-50 dark:bg-zinc-800 border-slate-200 dark:border-zinc-700 text-slate-400';

                                        return (
                                            <td key={date} className={`px-1 py-1.5 text-center ${isWE ? 'bg-rose-50/30 dark:bg-rose-900/5' : ''}`}>
                                                <select
                                                    value={entry?.shift_id?.toString() || ''}
                                                    onChange={e => handleAssignShift(emp.id, date, e.target.value)}
                                                    className={`w-full px-1.5 py-1.5 rounded-lg text-[10px] outline-none transition-all cursor-pointer ${selectStyle}`}
                                                >
                                                    <option value="">—</option>
                                                    {shifts.map(s => (
                                                        <option key={s.id} value={s.id}>
                                                            {s.name} {(s.is_overnight || s.shift_type === 'NIGHT' || s.start_time > s.end_time) ? '🌙' : '☀️'}
                                                        </option>
                                                    ))}
                                                </select>
                                            </td>
                                        );
                                    })}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>

            {/* Bulk Assign Modal */}
            {showBulkModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-md animate-fade-in" onClick={() => setShowBulkModal(false)}>
                    <div className="bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl w-full max-w-lg rounded-[2rem] shadow-2xl border border-white/50 dark:border-zinc-800 animate-slide-up flex flex-col max-h-[90vh] overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="p-6 border-b border-slate-100 dark:border-zinc-800 flex justify-between items-center bg-slate-50/50 dark:bg-zinc-800/30">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                                    <Clock className="w-5 h-5 text-indigo-600" /> Bulk Assign Shift
                                </h3>
                                <p className="text-xs text-slate-500 mt-0.5">Assign shift schedule to all or selected employees across a date range.</p>
                            </div>
                            <button onClick={() => setShowBulkModal(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl transition-colors"><X className="w-5 h-5 text-slate-500" /></button>
                        </div>
                        
                        <div className="p-6 space-y-4 overflow-y-auto flex-1">
                            {/* Shift Selector */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Shift Timing</label>
                                <select 
                                    value={bulkShiftId} 
                                    onChange={e => setBulkShiftId(e.target.value)}
                                    className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">Select Shift Timing</option>
                                    {shifts.map(s => (
                                        <option key={s.id} value={s.id}>
                                            {s.name} ({s.start_time?.slice(0, 5)} – {s.end_time?.slice(0, 5)}) {(s.is_overnight || s.shift_type === 'NIGHT' || s.start_time > s.end_time) ? '🌙 (Night)' : '☀️ (Day)'}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            {/* Optional Worksite Selector */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Assigned Worksite (Optional)</label>
                                <select
                                    value={bulkWorksiteId}
                                    onChange={e => setBulkWorksiteId(e.target.value)}
                                    className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">Default / Employee Location</option>
                                    {locations.map(loc => (
                                        <option key={loc.id} value={loc.id}>{loc.name}</option>
                                    ))}
                                </select>
                            </div>

                            {/* Target Employees Mode Selector */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">Assign To</label>
                                <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-zinc-800/90 rounded-xl">
                                    <button
                                        type="button"
                                        onClick={() => setBulkTargetType('ALL')}
                                        className={`py-2 px-1 text-xs font-bold rounded-lg transition-all text-center flex items-center justify-center gap-1 ${bulkTargetType === 'ALL' ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
                                    >
                                        <Users className="w-3.5 h-3.5" /> All ({employees.length})
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setBulkTargetType('SPECIFIC')}
                                        className={`py-2 px-1 text-xs font-bold rounded-lg transition-all text-center flex items-center justify-center gap-1 ${bulkTargetType === 'SPECIFIC' ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
                                    >
                                        <User className="w-3.5 h-3.5" /> Single
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setBulkTargetType('DEPARTMENT')}
                                        className={`py-2 px-1 text-xs font-bold rounded-lg transition-all text-center flex items-center justify-center gap-1 ${bulkTargetType === 'DEPARTMENT' ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
                                    >
                                        <Building2 className="w-3.5 h-3.5" /> Dept
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setBulkTargetType('MULTIPLE')}
                                        className={`py-2 px-1 text-xs font-bold rounded-lg transition-all text-center flex items-center justify-center gap-1 ${bulkTargetType === 'MULTIPLE' ? 'bg-white dark:bg-zinc-900 text-indigo-600 shadow-sm' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}
                                    >
                                        <Filter className="w-3.5 h-3.5" /> Select ({bulkSelectedEmpIds.length})
                                    </button>
                                </div>
                            </div>

                            {/* Conditional Target UI */}
                            {bulkTargetType === 'SPECIFIC' && (
                                <div className="space-y-1.5 bg-slate-50 dark:bg-zinc-800/50 p-3 rounded-xl border border-slate-200 dark:border-zinc-700">
                                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Choose Employee</label>
                                    <select
                                        value={bulkSelectedEmpId}
                                        onChange={e => setBulkSelectedEmpId(e.target.value)}
                                        className="w-full p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500"
                                    >
                                        <option value="">-- Choose Employee --</option>
                                        {employees.map(emp => (
                                            <option key={emp.id} value={emp.id}>
                                                {emp.name} {emp.employee_code ? `(${emp.employee_code})` : ''} - {emp.department || (emp as any).department_name || 'General'}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            {bulkTargetType === 'DEPARTMENT' && (
                                <div className="space-y-1.5 bg-slate-50 dark:bg-zinc-800/50 p-3 rounded-xl border border-slate-200 dark:border-zinc-700">
                                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300">Choose Department</label>
                                    <select
                                        value={bulkSelectedDept}
                                        onChange={e => setBulkSelectedDept(e.target.value)}
                                        className="w-full p-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500"
                                    >
                                        <option value="">-- Choose Department --</option>
                                        {departmentList.map(dept => {
                                            const count = employees.filter(e => ((e.department || (e as any).department_name || '') as string).trim() === dept).length;
                                            return (
                                                <option key={dept} value={dept}>
                                                    {dept} ({count} employee{count === 1 ? '' : 's'})
                                                </option>
                                            );
                                        })}
                                    </select>
                                </div>
                            )}

                            {bulkTargetType === 'MULTIPLE' && (
                                <div className="space-y-2 bg-slate-50 dark:bg-zinc-800/50 p-3 rounded-xl border border-slate-200 dark:border-zinc-700">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                            Select Employees ({bulkSelectedEmpIds.length}/{employees.length})
                                        </span>
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => setBulkSelectedEmpIds(employees.map(e => e.id))}
                                                className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                            >
                                                Select All
                                            </button>
                                            <span className="text-slate-300 dark:text-zinc-600">|</span>
                                            <button
                                                type="button"
                                                onClick={() => setBulkSelectedEmpIds([])}
                                                className="text-[11px] font-bold text-rose-500 hover:underline"
                                            >
                                                Clear
                                            </button>
                                        </div>
                                    </div>
                                    <div className="relative">
                                        <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                                        <input
                                            type="text"
                                            placeholder="Search by name, code or department..."
                                            value={bulkEmpSearch}
                                            onChange={e => setBulkEmpSearch(e.target.value)}
                                            className="w-full pl-8 pr-3 py-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs outline-none text-slate-900 dark:text-white"
                                        />
                                    </div>
                                    <div className="max-h-40 overflow-y-auto space-y-1 bg-white dark:bg-zinc-900 p-2 rounded-lg border border-slate-200 dark:border-zinc-700 divide-y divide-slate-100 dark:divide-zinc-800">
                                        {employees.filter(emp => {
                                            if (!bulkEmpSearch) return true;
                                            const q = bulkEmpSearch.toLowerCase();
                                            return emp.name.toLowerCase().includes(q) || 
                                                   (emp.employee_code || '').toLowerCase().includes(q) ||
                                                   (emp.department || (emp as any).department_name || '').toLowerCase().includes(q);
                                        }).map(emp => {
                                            const isSelected = bulkSelectedEmpIds.includes(emp.id);
                                            return (
                                                <label key={emp.id} className="flex items-center gap-2.5 p-1.5 hover:bg-slate-50 dark:hover:bg-zinc-800/80 rounded-md cursor-pointer transition-colors pt-2">
                                                    <input
                                                        type="checkbox"
                                                        checked={isSelected}
                                                        onChange={() => {
                                                            if (isSelected) setBulkSelectedEmpIds(prev => prev.filter(id => id !== emp.id));
                                                            else setBulkSelectedEmpIds(prev => [...prev, emp.id]);
                                                        }}
                                                        className="rounded text-indigo-600 focus:ring-indigo-500 w-4 h-4"
                                                    />
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">{emp.name}</p>
                                                        <p className="text-[10px] text-slate-400 truncate">{emp.employee_code || ''} • {emp.department || (emp as any).department_name || 'General'}</p>
                                                    </div>
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Date Range */}
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1.5">
                                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">From Date</label>
                                    <input 
                                        type="date" 
                                        value={bulkFromDate} 
                                        onChange={e => setBulkFromDate(e.target.value)}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500" 
                                    />
                                </div>
                                <div className="space-y-1.5">
                                    <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">To Date</label>
                                    <input 
                                        type="date" 
                                        value={bulkToDate} 
                                        onChange={e => setBulkToDate(e.target.value)}
                                        className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm outline-none text-slate-900 dark:text-white font-medium focus:ring-2 focus:ring-indigo-500" 
                                    />
                                </div>
                            </div>

                            {/* Dynamic Helper Notice */}
                            <div className="text-xs bg-indigo-50/80 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900 text-indigo-800 dark:text-indigo-300 p-3.5 rounded-xl flex items-start gap-2.5">
                                <AlertCircle className="w-4 h-4 shrink-0 text-indigo-600 mt-0.5" />
                                <div>
                                    {bulkTargetType === 'ALL' && (
                                        <p>This will assign the shift to <strong>ALL {employees.length} active employees</strong> for the selected dates.</p>
                                    )}
                                    {bulkTargetType === 'SPECIFIC' && (
                                        <p>
                                            {bulkSelectedEmpId ? (
                                                <>This will assign the shift to <strong>{employees.find(e => e.id === bulkSelectedEmpId)?.name}</strong>.</>
                                            ) : (
                                                <span className="text-rose-600 dark:text-rose-400 font-semibold">Please select an employee above.</span>
                                            )}
                                        </p>
                                    )}
                                    {bulkTargetType === 'DEPARTMENT' && (
                                        <p>
                                            {bulkSelectedDept ? (
                                                <>This will assign the shift to <strong>{employees.filter(e => ((e.department || (e as any).department_name || '') as string).trim() === bulkSelectedDept).length} employees</strong> in <strong>{bulkSelectedDept}</strong>.</>
                                            ) : (
                                                <span className="text-rose-600 dark:text-rose-400 font-semibold">Please select a department above.</span>
                                            )}
                                        </p>
                                    )}
                                    {bulkTargetType === 'MULTIPLE' && (
                                        <p>
                                            {bulkSelectedEmpIds.length > 0 ? (
                                                <>This will assign the shift to <strong>{bulkSelectedEmpIds.length} selected employee(s)</strong>.</>
                                            ) : (
                                                <span className="text-rose-600 dark:text-rose-400 font-semibold">Please check at least one employee above.</span>
                                            )}
                                        </p>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="p-4 border-t border-slate-100 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/30">
                            <button 
                                onClick={handleBulkAssign} 
                                disabled={
                                    saving || 
                                    !bulkShiftId || 
                                    !bulkFromDate || 
                                    !bulkToDate || 
                                    (bulkTargetType === 'SPECIFIC' && !bulkSelectedEmpId) ||
                                    (bulkTargetType === 'DEPARTMENT' && !bulkSelectedDept) ||
                                    (bulkTargetType === 'MULTIPLE' && bulkSelectedEmpIds.length === 0)
                                }
                                className="w-full py-3.5 bg-indigo-600 text-white rounded-xl font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 active:scale-95 transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                                {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <><Save className="w-5 h-5" /> Assign Shift</>}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* CSV Upload Modal */}
            {showCSVModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-md animate-fade-in" onClick={() => setShowCSVModal(false)}>
                    <div className="bg-white/95 dark:bg-zinc-900/95 backdrop-blur-xl w-full max-w-2xl rounded-[2rem] shadow-2xl border border-white/50 dark:border-zinc-800 overflow-hidden flex flex-col max-h-[85vh] animate-slide-up" onClick={e => e.stopPropagation()}>
                        <div className="p-6 border-b border-slate-100 dark:border-zinc-800 flex justify-between items-center">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                                    <FileSpreadsheet className="w-5 h-5 text-indigo-600" /> Roster CSV Upload
                                </h3>
                                <p className="text-xs text-slate-500 mt-0.5">Bulk upload shift assignments via CSV file or raw text.</p>
                            </div>
                            <button onClick={() => setShowCSVModal(false)} className="p-2 hover:bg-slate-100 dark:hover:bg-zinc-800 rounded-xl"><X className="w-5 h-5 text-slate-500" /></button>
                        </div>

                        <div className="p-6 space-y-5 overflow-y-auto flex-1">
                            <div className="flex items-center justify-between bg-slate-50 dark:bg-zinc-800 p-4 rounded-2xl border border-slate-200/80 dark:border-zinc-700">
                                <div>
                                    <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Required CSV Format:</p>
                                    <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1">
                                        Employee Code / Email, Date (YYYY-MM-DD), Shift Name / Code
                                    </p>
                                </div>
                                <button onClick={downloadSampleCSV} className="px-3 py-1.5 bg-white dark:bg-zinc-700 border border-slate-200 dark:border-zinc-600 rounded-xl text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 transition-colors flex items-center gap-1.5 shrink-0">
                                    <Download className="w-3.5 h-3.5" /> Download Sample
                                </button>
                            </div>

                            <div className="space-y-2">
                                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Select CSV File</label>
                                <input
                                    type="file"
                                    accept=".csv,.txt"
                                    onChange={handleFileUpload}
                                    className="w-full text-xs text-slate-500 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-indigo-50 file:text-indigo-700 hover:file:bg-indigo-100 dark:file:bg-indigo-900/30 dark:file:text-indigo-400 border border-slate-200 dark:border-zinc-700 rounded-xl p-2 cursor-pointer bg-white dark:bg-zinc-800"
                                />
                            </div>

                            <div className="space-y-2">
                                <label className="text-xs font-bold text-slate-500 uppercase tracking-wider">Or Paste CSV Data Directly</label>
                                <textarea
                                    rows={4}
                                    value={csvText}
                                    onChange={e => {
                                        setCSVText(e.target.value);
                                        parseCSVContent(e.target.value);
                                    }}
                                    placeholder={`Employee Code / Email, Date (YYYY-MM-DD), Shift Name / Code\nEMP001, 2026-07-28, Morning\nEMP002, 2026-07-28, Night`}
                                    className="w-full p-3 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl font-mono text-xs outline-none focus:ring-2 focus:ring-indigo-500/20 resize-none text-slate-900 dark:text-white"
                                />
                            </div>

                            {/* Parsed Rows Preview */}
                            {parsedRows.length > 0 && (
                                <div className="space-y-2">
                                    <div className="flex items-center justify-between">
                                        <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                                            Parsed Records Preview ({parsedRows.filter(r => r.status === 'VALID').length} Valid / {parsedRows.filter(r => r.status === 'ERROR').length} Invalid)
                                        </p>
                                    </div>
                                    <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-zinc-700">
                                        <table className="w-full text-left text-xs">
                                            <thead className="bg-slate-100 dark:bg-zinc-800 sticky top-0 font-bold text-slate-500">
                                                <tr>
                                                    <th className="px-3 py-2">Employee</th>
                                                    <th className="px-3 py-2">Date</th>
                                                    <th className="px-3 py-2">Shift</th>
                                                    <th className="px-3 py-2">Status</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800 font-mono">
                                                {parsedRows.map((row, idx) => (
                                                    <tr key={idx} className={row.status === 'ERROR' ? 'bg-rose-50/40 dark:bg-rose-900/10' : 'hover:bg-slate-50 dark:hover:bg-zinc-800/50'}>
                                                        <td className="px-3 py-2">
                                                            {row.employee_name ? <span className="font-sans font-bold text-slate-700 dark:text-slate-200">{row.employee_name}</span> : <span className="text-rose-500">{row.empIdentifier}</span>}
                                                        </td>
                                                        <td className="px-3 py-2 text-slate-600 dark:text-slate-400">{row.date}</td>
                                                        <td className="px-3 py-2">
                                                            {row.shift_name ? <span className="text-violet-600 dark:text-violet-400 font-sans font-bold">{row.shift_name}</span> : <span className="text-rose-500">{row.shiftIdentifier}</span>}
                                                        </td>
                                                        <td className="px-3 py-2">
                                                            {row.status === 'VALID' ? (
                                                                <span className="text-[10px] font-sans font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-900/20 px-2 py-0.5 rounded-lg flex items-center gap-1 w-max">
                                                                    <CheckCircle2 className="w-3 h-3" /> Valid
                                                                </span>
                                                            ) : (
                                                                <span className="text-[10px] font-sans font-bold text-rose-600 bg-rose-50 dark:bg-rose-900/20 px-2 py-0.5 rounded-lg flex items-center gap-1 w-max" title={row.errorMessage}>
                                                                    <XCircle className="w-3 h-3" /> {row.errorMessage}
                                                                </span>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="p-6 border-t border-slate-100 dark:border-zinc-800 flex justify-end gap-3 shrink-0 bg-slate-50/50 dark:bg-zinc-900/50">
                            <button onClick={() => setShowCSVModal(false)} className="px-4 py-2.5 rounded-xl text-sm font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-zinc-800">
                                Cancel
                            </button>
                            <button
                                onClick={handleUploadParsedCSV}
                                disabled={uploadingCSV || parsedRows.filter(r => r.status === 'VALID').length === 0}
                                className="px-6 py-2.5 bg-indigo-600 text-white rounded-xl text-sm font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 transition-all flex items-center gap-2 disabled:opacity-50"
                            >
                                {uploadingCSV ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                                Upload & Save ({parsedRows.filter(r => r.status === 'VALID').length} records)
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 6: LOCATION MAPPING
// ═══════════════════════════════════════════════════════════════════════
export interface EmployeeLocation {
    id?: string;
    company_id?: string;
    employee_id?: string;
    location_name: string;
    latitude: number;
    longitude: number;
    radius_meters: number;
}

export const LocationMappingTab: React.FC<{ employees: Employee[]; companyId: string }> = ({ employees, companyId }) => {
    const [empData, setEmpData] = useState<Record<string, {
        geo_latitude: string;
        geo_longitude: string;
        geofence_radius_meters: number;
        gps_punch_enabled: boolean;
        punch_mode: 'ONLINE' | 'DEVICE' | 'BOTH';
    }>>({});
    const [empLocationsMap, setEmpLocationsMap] = useState<Record<string, EmployeeLocation[]>>({});
    const [companyMasterLocations, setCompanyMasterLocations] = useState<any[]>([]);
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [savingEmpId, setSavingEmpId] = useState<string | null>(null);
    const [bulkSaving, setBulkSaving] = useState(false);
    const [saveMessage, setSaveMessage] = useState<string | null>(null);

    // Modal state for multi-location editing per employee
    const [selectedEmpForModal, setSelectedEmpForModal] = useState<Employee | null>(null);
    const [selectedMasterLocId, setSelectedMasterLocId] = useState<string>('');
    const [locModalName, setLocModalName] = useState('');
    const [locModalLat, setLocModalLat] = useState('');
    const [locModalLng, setLocModalLng] = useState('');
    const [locModalRadius, setLocModalRadius] = useState('500');
    const [editingLocId, setEditingLocId] = useState<string | null>(null);
    const [locSaving, setLocSaving] = useState(false);

    const fetchEmployeesLocation = useCallback(async () => {
        if (!companyId) return;
        setLoading(true);

        // Fetch company master locations
        const { data: masterLocs } = await (supabase as any).from('locations')
            .select('*')
            .eq('company_id', companyId);
        if (masterLocs) setCompanyMasterLocations(masterLocs);

        // Fetch employee base settings
        const { data } = await supabase.from('employees')
            .select('id, name, employee_code, geo_latitude, geo_longitude, geofence_radius_meters, gps_punch_enabled, punch_mode')
            .eq('company_id', companyId);

        const map: Record<string, any> = {};
        if (data && data.length > 0) {
            data.forEach((emp: any) => {
                map[emp.id] = {
                    geo_latitude: emp.geo_latitude != null ? String(emp.geo_latitude) : '',
                    geo_longitude: emp.geo_longitude != null ? String(emp.geo_longitude) : '',
                    geofence_radius_meters: emp.geofence_radius_meters != null ? Number(emp.geofence_radius_meters) : 500,
                    gps_punch_enabled: emp.gps_punch_enabled ?? true,
                    punch_mode: (emp.punch_mode as any) || 'BOTH'
                };
            });
        }
        employees.forEach((emp: any) => {
            if (!map[emp.id]) {
                map[emp.id] = {
                    geo_latitude: emp.geo_latitude != null ? String(emp.geo_latitude) : '',
                    geo_longitude: emp.geo_longitude != null ? String(emp.geo_longitude) : '',
                    geofence_radius_meters: emp.geofence_radius_meters != null ? Number(emp.geofence_radius_meters) : 500,
                    gps_punch_enabled: emp.gps_punch_enabled ?? true,
                    punch_mode: (emp.punch_mode as any) || 'BOTH'
                };
            }
        });
        setEmpData(map);

        // Fetch employee_locations multi-location entries
        const { data: locs } = await (supabase as any).from('employee_locations')
            .select('*')
            .eq('company_id', companyId);

        const locMap: Record<string, EmployeeLocation[]> = {};
        if (locs && locs.length > 0) {
            locs.forEach((l: any) => {
                const empId = l.employee_id;
                if (!locMap[empId]) locMap[empId] = [];
                locMap[empId].push({
                    id: l.id,
                    company_id: l.company_id,
                    employee_id: l.employee_id,
                    location_name: l.location_name || l.name || 'Work Site',
                    latitude: Number(l.latitude || l.geo_latitude || 0),
                    longitude: Number(l.longitude || l.geo_longitude || 0),
                    radius_meters: Number(l.radius_meters || l.geofence_radius_meters || 500)
                });
            });
        }
        setEmpLocationsMap(locMap);
        setLoading(false);
    }, [companyId, employees]);

    useEffect(() => {
        fetchEmployeesLocation();
    }, [fetchEmployeesLocation]);

    const filteredEmployees = useMemo(() => {
        if (!search) return employees;
        const q = search.toLowerCase();
        return employees.filter(e => e.name?.toLowerCase().includes(q) || (e.employee_code || '').toLowerCase().includes(q));
    }, [employees, search]);

    const handleFieldChange = (empId: string, field: string, value: any) => {
        setEmpData(prev => ({
            ...prev,
            [empId]: {
                ...(prev[empId] || {
                    geo_latitude: '',
                    geo_longitude: '',
                    geofence_radius_meters: 500,
                    gps_punch_enabled: true,
                    punch_mode: 'BOTH'
                }),
                [field]: value
            }
        }));
    };

    const handleSaveSingle = async (empId: string) => {
        const item = empData[empId];
        if (!item) return;
        setSavingEmpId(empId);
        setSaveMessage(null);

        const latStr = String(item.geo_latitude || '').trim();
        const lngStr = String(item.geo_longitude || '').trim();
        const lat = latStr !== '' ? parseFloat(latStr) : null;
        const lng = lngStr !== '' ? parseFloat(lngStr) : null;
        const radius = Number(item.geofence_radius_meters) || 500;

        const { error } = await (supabase as any).from('employees').update({
            geo_latitude: lat,
            geo_longitude: lng,
            geofence_radius_meters: radius,
            gps_punch_enabled: item.gps_punch_enabled,
            punch_mode: item.punch_mode
        }).eq('id', empId);

        setSavingEmpId(null);
        if (error) {
            alert('Failed to update employee location settings: ' + error.message);
        } else {
            setSaveMessage(`Location settings saved.`);
            setTimeout(() => setSaveMessage(null), 3000);
        }
    };

    const handleBulkSave = async () => {
        setBulkSaving(true);
        setSaveMessage(null);
        let errorCount = 0;

        for (const emp of filteredEmployees) {
            const item = empData[emp.id];
            if (!item) continue;
            const latStr = String(item.geo_latitude || '').trim();
            const lngStr = String(item.geo_longitude || '').trim();
            const lat = latStr !== '' ? parseFloat(latStr) : null;
            const lng = lngStr !== '' ? parseFloat(lngStr) : null;
            const radius = Number(item.geofence_radius_meters) || 500;

            const { error } = await (supabase as any).from('employees').update({
                geo_latitude: lat,
                geo_longitude: lng,
                geofence_radius_meters: radius,
                gps_punch_enabled: item.gps_punch_enabled,
                punch_mode: item.punch_mode
            }).eq('id', emp.id);

            if (error) errorCount++;
        }

        setBulkSaving(false);
        if (errorCount > 0) {
            alert(`Saved with ${errorCount} errors.`);
        } else {
            setSaveMessage(`Bulk update completed for ${filteredEmployees.length} employees.`);
            setTimeout(() => setSaveMessage(null), 3000);
        }
    };

    // Multi-location modal actions
    const openLocationModal = (emp: Employee) => {
        setSelectedEmpForModal(emp);
        setSelectedMasterLocId('');
        setLocModalName('');
        setLocModalLat('');
        setLocModalLng('');
        setLocModalRadius('500');
        setEditingLocId(null);
    };

    const handleSelectMasterLocation = (locId: string) => {
        setSelectedMasterLocId(locId);
        if (!locId) return;
        const masterLoc = companyMasterLocations.find(l => String(l.id) === String(locId));
        if (masterLoc) {
            setLocModalName(masterLoc.name || '');
            if (masterLoc.latitude != null) setLocModalLat(String(masterLoc.latitude));
            if (masterLoc.longitude != null) setLocModalLng(String(masterLoc.longitude));
            if (masterLoc.geofence_radius_meters != null) setLocModalRadius(String(masterLoc.geofence_radius_meters));
        }
    };

    const handleSaveLocationItem = async () => {
        if (!selectedEmpForModal) return;
        if (!locModalName.trim() || !locModalLat.trim() || !locModalLng.trim()) {
            alert('Please provide location name, latitude, and longitude.');
            return;
        }

        const lat = parseFloat(locModalLat);
        const lng = parseFloat(locModalLng);
        const radius = parseInt(locModalRadius) || 500;

        if (isNaN(lat) || lat < -90 || lat > 90) {
            alert('Latitude must be a valid number between -90 and 90.');
            return;
        }
        if (isNaN(lng) || lng < -180 || lng > 180) {
            alert('Longitude must be a valid number between -180 and 180.');
            return;
        }
        if (isNaN(radius) || radius <= 0) {
            alert('Geofence radius must be a positive number in meters (default 500).');
            return;
        }

        setLocSaving(true);

        const payload = {
            company_id: companyId,
            employee_id: selectedEmpForModal.id,
            location_name: locModalName.trim(),
            latitude: lat,
            longitude: lng,
            radius_meters: radius,
            geofence_radius_meters: radius
        };

        if (editingLocId) {
            const { error } = await (supabase as any).from('employee_locations')
                .update(payload)
                .eq('id', editingLocId);
            if (error) alert('Error updating location: ' + error.message);
        } else {
            const { error } = await (supabase as any).from('employee_locations')
                .insert([payload]);
            if (error) alert('Error adding location: ' + error.message);
        }

        setLocSaving(false);
        setLocModalName('');
        setLocModalLat('');
        setLocModalLng('');
        setLocModalRadius('500');
        setEditingLocId(null);
        fetchEmployeesLocation();
    };

    const handleEditLocationClick = (loc: EmployeeLocation) => {
        if (!loc.id) return;
        setEditingLocId(loc.id);
        setLocModalName(loc.location_name);
        setLocModalLat(String(loc.latitude));
        setLocModalLng(String(loc.longitude));
        setLocModalRadius(String(loc.radius_meters));
    };

    const handleDeleteLocationClick = async (locId?: string) => {
        if (!locId) return;
        if (!confirm('Are you sure you want to delete this location?')) return;
        const { error } = await (supabase as any).from('employee_locations')
            .delete()
            .eq('id', locId);
        if (error) alert('Error deleting location: ' + error.message);
        else fetchEmployeesLocation();
    };

    return (
        <div className="h-full flex flex-col space-y-5">
            {/* Header & Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 shrink-0">
                <div className="relative flex-1 max-w-md">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search employee by name or code..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-300 shadow-sm"
                    />
                </div>

                {saveMessage && (
                    <div className="px-4 py-2 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 text-xs font-bold rounded-xl border border-emerald-200 dark:border-emerald-800 flex items-center gap-2 animate-fade-in">
                        <Check className="w-4 h-4" /> {saveMessage}
                    </div>
                )}

                <button
                    onClick={handleBulkSave}
                    disabled={bulkSaving || loading || filteredEmployees.length === 0}
                    className="px-5 py-2.5 bg-indigo-600 text-white rounded-2xl text-sm font-bold shadow-lg shadow-indigo-500/30 hover:bg-indigo-700 active:scale-95 transition-all flex items-center gap-2 disabled:opacity-50 ml-auto"
                >
                    {bulkSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    Bulk Save All ({filteredEmployees.length})
                </button>
            </div>

            {/* Table */}
            <div className="flex-1 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-hidden flex flex-col">
                <div className="flex-1 overflow-y-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/80 dark:bg-zinc-800/80 sticky top-0 backdrop-blur-sm z-10 border-b border-slate-200/60 dark:border-zinc-700">
                            <tr>
                                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Employee</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Geofence Locations</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-center">GPS Punch</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch Mode</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider text-right">Action</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/50 dark:divide-zinc-800/50">
                            {loading ? (
                                <tr><td colSpan={5} className="text-center py-12"><Loader2 className="w-6 h-6 mx-auto animate-spin text-slate-400" /></td></tr>
                            ) : filteredEmployees.length === 0 ? (
                                <tr>
                                    <td colSpan={5} className="text-center py-12 text-slate-400 font-medium">
                                        No employees found matching search.
                                    </td>
                                </tr>
                            ) : filteredEmployees.map(emp => {
                                const item = empData[emp.id] || {
                                    geo_latitude: '',
                                    geo_longitude: '',
                                    geofence_radius_meters: 500,
                                    gps_punch_enabled: true,
                                    punch_mode: 'BOTH'
                                };
                                const isSavingThis = savingEmpId === emp.id;
                                const locs = empLocationsMap[emp.id] || [];

                                return (
                                    <tr key={emp.id} className="hover:bg-indigo-50/30 dark:hover:bg-indigo-900/10 transition-colors">
                                        <td className="px-6 py-3">
                                            <div className="flex items-center gap-3">
                                                <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-zinc-700 flex items-center justify-center text-xs font-bold text-slate-600 dark:text-slate-300 ring-2 ring-white dark:ring-zinc-800 overflow-hidden shrink-0">
                                                    {emp.avatar && !emp.avatar.includes('ui-avatars') ?
                                                        <img src={emp.avatar} className="w-full h-full object-cover" /> :
                                                        emp.name?.charAt(0)}
                                                </div>
                                                <div>
                                                    <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{emp.name}</span>
                                                    <p className="text-[10px] text-slate-400">{emp.employee_code || ''}</p>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-4 py-3">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                {locs.length > 0 ? (
                                                    locs.map(l => (
                                                        <span key={l.id || l.location_name} className="px-2.5 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 rounded-lg text-xs font-semibold border border-indigo-200 dark:border-indigo-800 flex items-center gap-1">
                                                            <MapPin className="w-3 h-3 text-indigo-500" />
                                                            {l.location_name} ({l.radius_meters}m)
                                                        </span>
                                                    ))
                                                ) : item.geo_latitude ? (
                                                    <span className="px-2.5 py-1 bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-slate-400 rounded-lg text-xs font-medium border border-slate-200 dark:border-zinc-700">
                                                        Default Coords ({item.geofence_radius_meters}m)
                                                    </span>
                                                ) : (
                                                    <span className="text-xs text-slate-400 italic">No location mapped</span>
                                                )}
                                                <button
                                                    type="button"
                                                    onClick={() => openLocationModal(emp)}
                                                    className="px-2.5 py-1 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 hover:border-indigo-400 text-indigo-600 dark:text-indigo-400 rounded-lg text-xs font-bold transition-all shadow-sm flex items-center gap-1"
                                                >
                                                    <Plus className="w-3 h-3" /> Manage ({locs.length})
                                                </button>
                                            </div>
                                        </td>
                                        <td className="px-4 py-3 text-center">
                                            <button
                                                type="button"
                                                onClick={() => handleFieldChange(emp.id, 'gps_punch_enabled', !item.gps_punch_enabled)}
                                                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${item.gps_punch_enabled ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-zinc-700'}`}
                                            >
                                                <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${item.gps_punch_enabled ? 'translate-x-6' : 'translate-x-1'}`} />
                                            </button>
                                        </td>
                                        <td className="px-4 py-3">
                                            <select
                                                value={item.punch_mode}
                                                onChange={e => handleFieldChange(emp.id, 'punch_mode', e.target.value)}
                                                className="px-3 py-1.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-bold outline-none text-slate-700 dark:text-slate-300"
                                            >
                                                <option value="BOTH">BOTH (Online & Device)</option>
                                                <option value="ONLINE">ONLINE (GPS / ESSP)</option>
                                                <option value="DEVICE">DEVICE (Biometric)</option>
                                            </select>
                                        </td>
                                        <td className="px-4 py-3 text-right">
                                            <button
                                                onClick={() => handleSaveSingle(emp.id)}
                                                disabled={isSavingThis || bulkSaving}
                                                className="px-3 py-1.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 hover:border-indigo-300 hover:text-indigo-600 dark:hover:border-indigo-500 rounded-xl text-xs font-bold transition-all shadow-sm flex items-center gap-1.5 ml-auto disabled:opacity-50"
                                            >
                                                {isSavingThis ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                                                Save
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Modal for Managing Multi-Locations per Employee */}
            {selectedEmpForModal && (
                <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-zinc-900 rounded-3xl max-w-xl w-full p-6 border border-slate-200 dark:border-zinc-800 shadow-2xl space-y-5 animate-scale-up">
                        <div className="flex justify-between items-center pb-3 border-b border-slate-100 dark:border-zinc-800">
                            <div>
                                <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                                    <MapPin className="w-5 h-5 text-indigo-600" /> Geofence Locations
                                </h3>
                                <p className="text-xs text-slate-500 font-medium mt-0.5">
                                    {selectedEmpForModal.name} ({(selectedEmpForModal as any).employee_code || selectedEmpForModal.id.substring(0, 6)})
                                </p>
                            </div>
                            <button
                                onClick={() => setSelectedEmpForModal(null)}
                                className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-white rounded-xl"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* List of existing locations */}
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                            <h4 className="text-xs font-bold text-slate-500 uppercase tracking-wider">Active Locations</h4>
                            {(empLocationsMap[selectedEmpForModal.id] || []).length === 0 ? (
                                <p className="text-xs text-slate-400 italic py-2">No locations added for this employee yet.</p>
                            ) : (
                                (empLocationsMap[selectedEmpForModal.id] || []).map(loc => (
                                    <div key={loc.id || loc.location_name} className="flex items-center justify-between p-3 bg-slate-50 dark:bg-zinc-800 rounded-2xl border border-slate-200/60 dark:border-zinc-700">
                                        <div>
                                            <span className="text-sm font-bold text-slate-800 dark:text-white">{loc.location_name}</span>
                                            <p className="text-xs font-mono text-slate-500">
                                                {loc.latitude.toFixed(4)}, {loc.longitude.toFixed(4)} | Radius: {loc.radius_meters}m
                                            </p>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <button
                                                type="button"
                                                onClick={() => handleEditLocationClick(loc)}
                                                className="px-2.5 py-1 bg-white dark:bg-zinc-700 text-slate-700 dark:text-slate-200 rounded-xl text-xs font-bold border border-slate-200 dark:border-zinc-600 hover:border-indigo-400"
                                            >
                                                Edit
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDeleteLocationClick(loc.id)}
                                                className="px-2.5 py-1 bg-rose-50 dark:bg-rose-900/30 text-rose-600 rounded-xl text-xs font-bold border border-rose-200 dark:border-rose-800 hover:bg-rose-100"
                                            >
                                                Delete
                                            </button>
                                        </div>
                                    </div>
                                ))
                            )}
                        </div>

                        {/* Form to Add / Edit Location */}
                        <div className="p-4 bg-indigo-50/50 dark:bg-indigo-950/20 rounded-2xl border border-indigo-100 dark:border-indigo-900/40 space-y-3">
                            <div className="flex justify-between items-center">
                                <h4 className="text-xs font-bold text-indigo-900 dark:text-indigo-300 uppercase tracking-wider">
                                    {editingLocId ? 'Edit Location' : 'Add New Location'}
                                </h4>
                            </div>

                            {/* Dropdown to pick from Company Master Locations */}
                            {companyMasterLocations.length > 0 && !editingLocId && (
                                <div className="p-2.5 bg-white dark:bg-zinc-900 rounded-xl border border-indigo-200 dark:border-indigo-800">
                                    <label className="block text-[10px] font-bold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider mb-1">
                                        Select from Company Location Master
                                    </label>
                                    <select
                                        value={selectedMasterLocId}
                                        onChange={e => handleSelectMasterLocation(e.target.value)}
                                        className="w-full px-3 py-1.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-lg text-xs font-bold text-slate-800 dark:text-white outline-none"
                                    >
                                        <option value="">-- Choose Master Location to Auto-Fill --</option>
                                        {companyMasterLocations.map(ml => (
                                            <option key={ml.id} value={ml.id}>
                                                {ml.name} {ml.latitude && ml.longitude ? `(${ml.latitude}, ${ml.longitude})` : '(No Coordinates Set)'}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">Location Name</label>
                                    <input
                                        type="text"
                                        placeholder="e.g. Main Office / Client Site"
                                        value={locModalName}
                                        onChange={e => setLocModalName(e.target.value)}
                                        className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-medium"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">Radius (Meters)</label>
                                    <input
                                        type="number"
                                        placeholder="500"
                                        value={locModalRadius}
                                        onChange={e => setLocModalRadius(e.target.value)}
                                        className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-medium"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">Latitude</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="25.2048"
                                        value={locModalLat}
                                        onChange={e => setLocModalLat(e.target.value)}
                                        className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-mono"
                                    />
                                </div>
                                <div>
                                    <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-400 mb-1">Longitude</label>
                                    <input
                                        type="number"
                                        step="any"
                                        placeholder="55.2708"
                                        value={locModalLng}
                                        onChange={e => setLocModalLng(e.target.value)}
                                        className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-mono"
                                    />
                                </div>
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                                {editingLocId && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setEditingLocId(null);
                                            setLocModalName('');
                                            setLocModalLat('');
                                            setLocModalLng('');
                                            setLocModalRadius('500');
                                        }}
                                        className="px-3 py-1.5 bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-slate-300 rounded-xl text-xs font-bold"
                                    >
                                        Cancel Edit
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={handleSaveLocationItem}
                                    disabled={locSaving}
                                    className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md flex items-center gap-1 disabled:opacity-50"
                                >
                                    {locSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                                    {editingLocId ? 'Update Location' : 'Add Location'}
                                </button>
                            </div>
                        </div>

                        <div className="flex justify-end pt-2">
                            <button
                                onClick={() => setSelectedEmpForModal(null)}
                                className="px-5 py-2 bg-slate-900 text-white dark:bg-white dark:text-slate-900 rounded-xl text-xs font-bold"
                            >
                                Done
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB 7: OUTDOOR REPORT
// ═══════════════════════════════════════════════════════════════════════
export const OutdoorReportTab: React.FC<{ employees: Employee[]; companyId: string }> = ({ employees, companyId }) => {
    const [records, setRecords] = useState<any[]>([]);
    const [empLocationsMap, setEmpLocationsMap] = useState<Record<string, EmployeeLocation[]>>({});
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [startDate, setStartDate] = useState(() => {
        const d = new Date();
        d.setDate(d.getDate() - 30);
        return d.toISOString().split('T')[0];
    });
    const [endDate, setEndDate] = useState(todayStr());

    const fetchOutdoorLogs = useCallback(async () => {
        if (!companyId) return;
        setLoading(true);

        const { data } = await supabase.from('attendance')
            .select('*')
            .eq('company_id', companyId)
            .gte('date', startDate)
            .lte('date', endDate)
            .order('date', { ascending: false });

        // Also fetch employee_locations mapping for calculation
        const { data: locs } = await (supabase as any).from('employee_locations')
            .select('*')
            .eq('company_id', companyId);

        const locMap: Record<string, EmployeeLocation[]> = {};
        if (locs && locs.length > 0) {
            locs.forEach((l: any) => {
                const empId = l.employee_id;
                if (!locMap[empId]) locMap[empId] = [];
                locMap[empId].push({
                    id: l.id,
                    company_id: l.company_id,
                    employee_id: l.employee_id,
                    location_name: l.location_name || l.name || 'Work Site',
                    latitude: Number(l.latitude || l.geo_latitude || 0),
                    longitude: Number(l.longitude || l.geo_longitude || 0),
                    radius_meters: Number(l.radius_meters || l.geofence_radius_meters || 500)
                });
            });
        }
        setEmpLocationsMap(locMap);

        const allLogs = data || [];

        const outdoorLogs = allLogs.filter((rec: any) => {
            if (rec.check_in_location || rec.check_out_location || rec.location || rec.check_in_lat || rec.geo_latitude || rec.latitude) {
                return true;
            }
            if (rec.source === 'punch' || rec.source === 'mobile' || rec.source === 'online' || rec.punch_mode === 'ONLINE' || rec.punch_method === 'ONLINE') {
                return true;
            }
            return false;
        });

        setRecords(outdoorLogs);
        setLoading(false);
    }, [companyId, startDate, endDate]);

    useEffect(() => {
        fetchOutdoorLogs();
    }, [fetchOutdoorLogs]);

    const calculateDistanceMeters = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
        const R = 6371000;
        const dLat = (lat2 - lat1) * (Math.PI / 180);
        const dLon = (lon2 - lon1) * (Math.PI / 180);
        const a =
            Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return Math.round(R * c);
    };

    const parseLocation = (rec: any): { lat: number; lng: number } | null => {
        const locStr = rec.check_in_location || rec.check_out_location || rec.location;
        if (locStr && typeof locStr === 'string' && locStr.includes(',')) {
            const parts = locStr.split(',').map(p => parseFloat(p.trim()));
            if (!isNaN(parts[0]) && !isNaN(parts[1]) && parts[0] !== 0 && parts[1] !== 0) {
                return { lat: parts[0], lng: parts[1] };
            }
        }
        const lat = parseFloat(rec.check_in_lat || rec.geo_latitude || rec.latitude);
        const lng = parseFloat(rec.check_in_lng || rec.geo_longitude || rec.longitude);
        if (!isNaN(lat) && !isNaN(lng) && (lat !== 0 || lng !== 0)) {
            return { lat, lng };
        }
        return null;
    };

    const mergedLogs = useMemo(() => {
        return records.map(rec => {
            const emp = employees.find(e => e.id === rec.employee_id);
            const coords = parseLocation(rec);
            let geofenceStatus = 'Outdoor';
            let minDistance: number | null = null;

            if (coords && emp) {
                const mappedLocs = empLocationsMap[emp.id] || [];
                if (mappedLocs.length > 0) {
                    let insideAny = false;
                    let lowestDist = Infinity;

                    mappedLocs.forEach(loc => {
                        const dist = calculateDistanceMeters(coords.lat, coords.lng, loc.latitude, loc.longitude);
                        if (dist < lowestDist) lowestDist = dist;
                        if (dist <= loc.radius_meters) insideAny = true;
                    });

                    if (lowestDist !== Infinity) minDistance = lowestDist;

                    if (insideAny) {
                        geofenceStatus = 'In Fence';
                    } else if (minDistance !== null) {
                        geofenceStatus = `Outdoor (${minDistance}m)`;
                    } else {
                        geofenceStatus = 'Outdoor';
                    }
                } else if ((emp as any).geo_latitude != null && (emp as any).geo_longitude != null) {
                    const empLat = Number((emp as any).geo_latitude);
                    const empLng = Number((emp as any).geo_longitude);
                    if (!isNaN(empLat) && !isNaN(empLng) && (empLat !== 0 || empLng !== 0)) {
                        minDistance = calculateDistanceMeters(coords.lat, coords.lng, empLat, empLng);
                        const radius = (emp as any).geofence_radius_meters || 500;
                        if (minDistance <= radius) {
                            geofenceStatus = 'In Fence';
                        } else {
                            geofenceStatus = `Outdoor (${minDistance}m)`;
                        }
                    }
                }
            }

            const punchMode = (rec.source === 'device' || rec.punch_mode === 'DEVICE') ? 'Device' : 'Online';

            return {
                ...rec,
                employeeName: emp?.name || 'Unknown Employee',
                employeeCode: emp?.employee_code || '',
                employeeAvatar: emp?.avatar || '',
                coords,
                punchMode,
                geofenceStatus,
                distance: minDistance
            };
        }).filter(item => {
            if (!search) return true;
            const q = search.toLowerCase();
            return item.employeeName.toLowerCase().includes(q) || item.employeeCode.toLowerCase().includes(q);
        });
    }, [records, employees, search, empLocationsMap]);

    const handleExportCSV = () => {
        const headers = ['Employee', 'Code', 'Date', 'Check In', 'Check Out', 'Site / Project', 'Latitude', 'Longitude', 'Punch Mode', 'Geofence Status'];
        const rows = mergedLogs.map(m => [
            `"${m.employeeName}"`,
            m.employeeCode,
            m.date,
            formatTime(m.check_in),
            formatTime(m.check_out),
            `"${(m.notes || '').replace(/"/g, '""')}"`,
            m.coords ? m.coords.lat : '',
            m.coords ? m.coords.lng : '',
            m.punchMode,
            m.geofenceStatus
        ].join(','));
        const csvContent = "data:text/csv;charset=utf-8," + [headers.join(','), ...rows].join('\n');
        const link = document.createElement("a");
        link.setAttribute("href", encodeURI(csvContent));
        link.setAttribute("download", `outdoor_report_${startDate}_to_${endDate}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    return (
        <div className="h-full flex flex-col space-y-5">
            {/* Filter Bar */}
            <div className="flex flex-wrap items-center gap-3 shrink-0">
                <div className="flex items-center gap-2 bg-white dark:bg-zinc-800 p-1 rounded-2xl border border-slate-200 dark:border-zinc-700 shadow-sm">
                    <input
                        type="date"
                        value={startDate}
                        onChange={e => setStartDate(e.target.value)}
                        className="px-3 py-1.5 bg-transparent text-xs font-bold text-slate-700 dark:text-slate-300 outline-none"
                    />
                    <span className="text-xs text-slate-400 font-bold">to</span>
                    <input
                        type="date"
                        value={endDate}
                        onChange={e => setEndDate(e.target.value)}
                        className="px-3 py-1.5 bg-transparent text-xs font-bold text-slate-700 dark:text-slate-300 outline-none"
                    />
                </div>

                <div className="relative flex-1 max-w-xs">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search employee..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                        className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm outline-none focus:ring-2 focus:ring-indigo-500/20 text-slate-700 dark:text-slate-300 shadow-sm"
                    />
                </div>

                <button
                    onClick={handleExportCSV}
                    disabled={mergedLogs.length === 0}
                    className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-2xl text-sm font-bold text-slate-600 dark:text-slate-300 shadow-sm hover:border-indigo-300 hover:text-indigo-600 transition-all flex items-center gap-2 ml-auto disabled:opacity-50"
                >
                    <Download className="w-4 h-4" /> Export Report
                </button>
            </div>

            {/* Logs Table */}
            <div className="flex-1 bg-white/70 dark:bg-zinc-900/70 backdrop-blur-xl rounded-[2rem] border border-white/60 dark:border-zinc-800 shadow-xl overflow-hidden flex flex-col">
                <div className="flex-1 overflow-y-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/80 dark:bg-zinc-800/80 sticky top-0 backdrop-blur-sm z-10 border-b border-slate-200/60 dark:border-zinc-700">
                            <tr>
                                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Employee</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Date</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch In</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch Out</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Site / Project</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Location (Lat/Lng)</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Map Link</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Punch Mode</th>
                                <th className="px-4 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-wider">Geofence Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100/50 dark:divide-zinc-800/50">
                            {loading ? (
                                <tr><td colSpan={9} className="text-center py-12"><Loader2 className="w-6 h-6 mx-auto animate-spin text-slate-400" /></td></tr>
                            ) : mergedLogs.length === 0 ? (
                                <tr>
                                    <td colSpan={9} className="text-center py-12 text-slate-400 font-medium">
                                        No outdoor/GPS attendance records found for this period.
                                    </td>
                                </tr>
                            ) : mergedLogs.map(log => (
                                <tr key={log.id} className="hover:bg-indigo-50/30 dark:hover:bg-indigo-900/10 transition-colors">
                                    <td className="px-6 py-3">
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-full bg-slate-200 dark:bg-zinc-700 flex items-center justify-center text-xs font-bold text-slate-600 dark:text-slate-300 ring-2 ring-white dark:ring-zinc-800 overflow-hidden shrink-0">
                                                {log.employeeAvatar && !log.employeeAvatar.includes('ui-avatars') ?
                                                    <img src={log.employeeAvatar} className="w-full h-full object-cover" /> :
                                                    log.employeeName?.charAt(0)}
                                            </div>
                                            <div>
                                                <span className="text-sm font-bold text-slate-700 dark:text-slate-200">{log.employeeName}</span>
                                                <p className="text-[10px] text-slate-400">{log.employeeCode}</p>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="px-4 py-3 text-sm font-medium text-slate-600 dark:text-slate-400">{log.date}</td>
                                    <td className="px-4 py-3 text-sm font-mono text-slate-600 dark:text-slate-400">{formatTime(log.check_in)}</td>
                                    <td className="px-4 py-3 text-sm font-mono text-slate-600 dark:text-slate-400">{formatTime(log.check_out)}</td>
                                    <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-400">
                                        {log.notes ? (
                                            <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-medium" title={log.notes}>
                                                <MapPin className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                                                <span className="truncate max-w-[130px]">{log.notes}</span>
                                            </span>
                                        ) : (
                                            <span className="text-slate-400">—</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3 text-xs font-mono text-slate-600 dark:text-slate-400">
                                        {log.coords ? (
                                            <span>{log.coords.lat.toFixed(5)}, {log.coords.lng.toFixed(5)}</span>
                                        ) : (
                                            <span className="text-slate-400">—</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        {log.coords ? (
                                            <a
                                                href={`https://maps.google.com/?q=${log.coords.lat},${log.coords.lng}`}
                                                target="_blank"
                                                rel="noreferrer"
                                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-100 rounded-lg text-xs font-bold transition-colors"
                                            >
                                                <Globe className="w-3.5 h-3.5" /> View Map <ExternalLink className="w-3 h-3 ml-0.5" />
                                            </a>
                                        ) : (
                                            <span className="text-xs text-slate-400">—</span>
                                        )}
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${log.punchMode === 'Device' ? 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400' : 'bg-indigo-50 text-indigo-600 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-400'}`}>
                                            {log.punchMode}
                                        </span>
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${log.geofenceStatus === 'In Fence' ? 'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400' : 'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400'}`}>
                                            {log.geofenceStatus}
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════════════════
// SUB-TAB: MISSED PUNCH APPLICATIONS (HRMS ONLY)
// ═══════════════════════════════════════════════════════════════════════
export const MissedPunchTab: React.FC<{ employees: Employee[]; companyId: string }> = ({ employees, companyId }) => {
    const { canEdit } = useAuth();
    const [requests, setRequests] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState('ALL');
    const [drawerTarget, setDrawerTarget] = useState<ApprovalDetailsTarget | null>(null);

    // Create Modal State
    const [showModal, setShowModal] = useState(false);
    const [selectedEmpId, setSelectedEmpId] = useState('');
    const [requestDate, setRequestDate] = useState(todayStr());
    const [punchType, setPunchType] = useState('check_in');
    const [requestedTime, setRequestedTime] = useState('08:00');
    const [reason, setReason] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [processingId, setProcessingId] = useState<string | null>(null);

    useEffect(() => {
        if (companyId) fetchRequests();
    }, [companyId]);

    const fetchRequests = async () => {
        setLoading(true);
        const { data, error } = await (supabase as any)
            .from('missed_punch_requests')
            .select(`
                *,
                employee:employees!employee_id(name, employee_code, department)
            `)
            .eq('company_id', companyId)
            .order('created_at', { ascending: false });

        if (error) console.error('Fetch missed punch requests error:', error);
        else setRequests(data || []);
        setLoading(false);
    };

    const handleCreateRequest = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedEmpId || !requestDate || !requestedTime || !reason.trim()) {
            alert('Please complete all required fields.');
            return;
        }

        setSubmitting(true);
        try {
            const timeISO = `${requestDate}T${requestedTime}:00`;

            const normalizedType = String(punchType || 'check_in').toLowerCase() === 'check_out' ? 'check_out' : 'check_in';
            const lockState = await WorkflowEngine.checkDateLockState(companyId, requestDate);
            if (lockState.is_locked) {
                alert('This attendance month or payroll period is locked. Missed punch changes are blocked.');
                setSubmitting(false);
                return;
            }

            // Insert into missed_punch_requests
            const { data: newReq, error } = await (supabase as any)
                .from('missed_punch_requests')
                .insert([{
                    company_id: companyId,
                    employee_id: selectedEmpId,
                    request_date: requestDate,
                    punch_type: normalizedType,
                    requested_time: timeISO,
                    reason: reason.trim(),
                    status: 'Approved' // HR direct entry is auto-approved
                }])
                .select()
                .single();

            if (error) throw error;

            // Auto-finalize attendance record via WorkflowEngine
            if (newReq?.id) {
                await WorkflowEngine.finalizeEntity('MISSED_PUNCH', newReq.id, 'Approved');
            }

            alert('Missed Punch Request created and attendance updated!');
            setShowModal(false);
            setSelectedEmpId('');
            setReason('');
            fetchRequests();
        } catch (err: any) {
            console.error(err);
            alert('Error saving request: ' + err.message);
        } finally {
            setSubmitting(false);
        }
    };

    const handleApprove = async (reqId: string) => {
        if (!confirm('Confirm approve this missed punch request? This will update the employee attendance record.')) return;
        setProcessingId(reqId);
        try {
            await WorkflowEngine.finalizeEntity('MISSED_PUNCH', reqId, 'Approved');
            alert('Missed Punch approved successfully!');
            fetchRequests();
        } catch (err: any) {
            console.error(err);
            alert('Error approving request: ' + err.message);
        } finally {
            setProcessingId(null);
        }
    };

    const handleReject = async (reqId: string) => {
        if (!confirm('Reject this missed punch request?')) return;
        setProcessingId(reqId);
        try {
            await WorkflowEngine.finalizeEntity('MISSED_PUNCH', reqId, 'Rejected');
            alert('Request rejected.');
            fetchRequests();
        } catch (err: any) {
            console.error(err);
            alert('Error rejecting request: ' + err.message);
        } finally {
            setProcessingId(null);
        }
    };

    const filteredRequests = useMemo(() => {
        return requests.filter(r => {
            const empName = r.employee?.name?.toLowerCase() || '';
            const empCode = r.employee?.employee_code?.toLowerCase() || '';
            const matchesSearch = empName.includes(searchTerm.toLowerCase()) || empCode.includes(searchTerm.toLowerCase());
            const matchesStatus = statusFilter === 'ALL' || r.status?.toUpperCase() === statusFilter.toUpperCase();
            return matchesSearch && matchesStatus;
        });
    }, [requests, searchTerm, statusFilter]);

    return (
        <div className="h-full flex flex-col space-y-4 overflow-y-auto pr-2">
            {/* Header & Controls */}
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800">
                <div>
                    <h3 className="text-lg font-bold text-slate-800 dark:text-white flex items-center gap-2">
                        <AlertTriangle className="w-5 h-5 text-amber-500" /> Missed Punch Applications
                    </h3>
                    <p className="text-xs text-slate-500">Manage and regularize employee missed punches (HRMS Exclusive)</p>
                </div>
                <div className="flex items-center gap-3 w-full md:w-auto">
                    <div className="relative flex-1 md:flex-initial">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                        <input
                            type="text"
                            placeholder="Search employee..."
                            value={searchTerm}
                            onChange={e => setSearchTerm(e.target.value)}
                            className="pl-9 pr-4 py-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs outline-none focus:ring-2 focus:ring-indigo-500/20"
                        />
                    </div>
                    <select
                        value={statusFilter}
                        onChange={e => setStatusFilter(e.target.value)}
                        className="px-3 py-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-bold outline-none"
                    >
                        <option value="ALL">All Status</option>
                        <option value="PENDING">Pending</option>
                        <option value="RETURNED FOR CORRECTION">Returned for Correction</option>
                        <option value="APPROVED">Approved</option>
                        <option value="REJECTED">Rejected</option>
                        <option value="CANCELLED">Cancelled</option>
                    </select>
                    {canEdit && (
                        <button
                            onClick={() => setShowModal(true)}
                            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-500/20 transition-all flex items-center gap-1.5 whitespace-nowrap"
                        >
                            <Plus className="w-4 h-4" /> New Application
                        </button>
                    )}
                </div>
            </div>

            {/* Applications Table */}
            <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 dark:bg-zinc-800 text-slate-500 font-bold uppercase border-b border-slate-100 dark:border-zinc-800">
                        <tr>
                            <th className="p-4">Employee</th>
                            <th className="p-4">Request Date</th>
                            <th className="p-4">Punch Type</th>
                            <th className="p-4">Requested Time</th>
                            <th className="p-4">Reason</th>
                            <th className="p-4">Status</th>
                            <th className="p-4 text-center">Actions</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                        {loading ? (
                            <tr><td colSpan={7} className="p-8 text-center text-slate-400">Loading missed punch applications...</td></tr>
                        ) : filteredRequests.length === 0 ? (
                            <tr><td colSpan={7} className="p-8 text-center text-slate-400">No missed punch requests found.</td></tr>
                        ) : filteredRequests.map(req => (
                            <tr key={req.id} className="hover:bg-slate-50 dark:hover:bg-zinc-800/50 transition-colors">
                                <td className="p-4">
                                    <div className="font-bold text-slate-800 dark:text-white">{req.employee?.name}</div>
                                    <div className="text-[10px] text-slate-400">{req.employee?.employee_code} • {req.employee?.department}</div>
                                </td>
                                <td className="p-4 font-semibold text-slate-700 dark:text-slate-300">{req.request_date}</td>
                                <td className="p-4">
                                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${String(req.punch_type || '').toLowerCase() === 'check_in' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}`}>
                                        {String(req.punch_type || '').toLowerCase() === 'check_in' ? 'Check In' : 'Check Out'}
                                    </span>
                                </td>
                                <td className="p-4 font-mono font-bold text-slate-800 dark:text-slate-200">
                                    {formatTime(req.requested_time)}
                                </td>
                                <td className="p-4 max-w-xs truncate text-slate-600 dark:text-slate-400" title={req.reason}>
                                    {req.reason}
                                </td>
                                <td className="p-4">
                                    <button
                                        type="button"
                                        onClick={() => setDrawerTarget({
                                            entityType: 'MISSED_PUNCH',
                                            entityId: req.id,
                                            employeeId: req.employee_id,
                                            employeeName: req.employee?.name,
                                            employeeCode: req.employee?.employee_code,
                                            requestDate: req.request_date,
                                            rawEntity: req,
                                        })}
                                        className={`px-2.5 py-1 rounded-full text-[10px] font-bold border hover:opacity-80 cursor-pointer ${approvalBadgeClass(req.status || 'Pending')}`}
                                        title="Click to inspect workflow timeline"
                                    >
                                        {req.status || 'Pending'}
                                    </button>
                                </td>
                                <td className="p-4 text-center">
                                    <div className="flex justify-center gap-2 items-center">
                                        <button
                                            type="button"
                                            onClick={() => setDrawerTarget({
                                                entityType: 'MISSED_PUNCH',
                                                entityId: req.id,
                                                employeeId: req.employee_id,
                                                employeeName: req.employee?.name,
                                                employeeCode: req.employee?.employee_code,
                                                requestDate: req.request_date,
                                                rawEntity: req,
                                            })}
                                            className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-indigo-50"
                                            title="View Workflow Details"
                                        >
                                            <Eye className="w-3.5 h-3.5" />
                                        </button>
                                        {canEdit && (req.status === 'Pending' || !req.status) && (
                                            <>
                                                <button
                                                    onClick={() => handleApprove(req.id)}
                                                    disabled={processingId === req.id}
                                                    className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-[11px] font-bold hover:bg-emerald-700 transition-colors flex items-center gap-1"
                                                >
                                                    <Check className="w-3 h-3" /> Approve
                                                </button>
                                                <button
                                                    onClick={() => handleReject(req.id)}
                                                    disabled={processingId === req.id}
                                                    className="px-2.5 py-1 bg-rose-600 text-white rounded-lg text-[11px] font-bold hover:bg-rose-700 transition-colors flex items-center gap-1"
                                                >
                                                    <X className="w-3 h-3" /> Reject
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Create Modal */}
            {showModal && (
                <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 w-full max-w-md p-6 space-y-4 shadow-2xl">
                        <div className="flex justify-between items-center pb-2 border-b border-slate-100 dark:border-zinc-800">
                            <h3 className="font-bold text-slate-800 dark:text-white flex items-center gap-2">
                                <Clock className="w-5 h-5 text-indigo-500" /> Apply Missed Punch (HRMS)
                            </h3>
                            <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600"><X className="w-5 h-5" /></button>
                        </div>

                        <form onSubmit={handleCreateRequest} className="space-y-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Employee *</label>
                                <select
                                    required
                                    value={selectedEmpId}
                                    onChange={e => setSelectedEmpId(e.target.value)}
                                    className="w-full p-2.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm"
                                >
                                    <option value="">Select Employee</option>
                                    {employees.map(emp => (
                                        <option key={emp.id} value={emp.id}>{emp.name} ({emp.employee_code})</option>
                                    ))}
                                </select>
                            </div>

                            <div className="grid grid-cols-2 gap-4">
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Date *</label>
                                    <input
                                        type="date"
                                        required
                                        value={requestDate}
                                        onChange={e => setRequestDate(e.target.value)}
                                        className="w-full p-2.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Punch Type *</label>
                                    <select
                                        value={punchType}
                                        onChange={e => setPunchType(e.target.value)}
                                        className="w-full p-2.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm"
                                    >
                                        <option value="check_in">Check In</option>
                                        <option value="check_out">Check Out</option>
                                    </select>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Requested Time *</label>
                                <input
                                    type="time"
                                    required
                                    value={requestedTime}
                                    onChange={e => setRequestedTime(e.target.value)}
                                    className="w-full p-2.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm"
                                />
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">Reason / Justification *</label>
                                <textarea
                                    required
                                    rows={3}
                                    value={reason}
                                    onChange={e => setReason(e.target.value)}
                                    placeholder="State reason for missed punch..."
                                    className="w-full p-2.5 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm"
                                />
                            </div>

                            <div className="pt-3 flex justify-end gap-3">
                                <button
                                    type="button"
                                    onClick={() => setShowModal(false)}
                                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={submitting}
                                    className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5"
                                >
                                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                                    Submit & Regularize
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            <ApprovalDetailsDrawer
                target={drawerTarget}
                companyId={companyId}
                onClose={() => setDrawerTarget(null)}
            />
        </div>
    );
};

