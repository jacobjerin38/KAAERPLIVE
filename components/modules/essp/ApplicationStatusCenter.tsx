import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
    ClipboardList,
    Search,
    Clock,
    CheckCircle2,
    XCircle,
    RotateCcw,
    Ban,
    Edit3,
    Eye,
    Loader2,
    ShieldAlert,
    Calendar,
    RefreshCw,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { WorkflowEngine } from '../../../lib/WorkflowEngine';
import { useAuth } from '../../../contexts/AuthContext';
import { ApprovalDetailsDrawer, ApprovalDetailsTarget, DrawerEntityType } from '../../shared/ApprovalDetailsDrawer';
import {
    approvalBadgeClass,
    formatRefNumber,
    mapAttendanceApplicationStatus,
    mapOvertimeApprovalStatus,
} from '../../shared/attendanceApprovalUtils';

interface ApplicationItem {
    id: string;
    entityType: DrawerEntityType;
    typeLabel: string;
    refNumber: string;
    targetDate: string;
    endDate?: string;
    detailsSummary: string;
    reason: string;
    rawStatus: string;
    displayStatus: string;
    syncStatus?: string | null;
    syncNote?: string | null;
    returnedReason?: string | null;
    submittedAt: string;
    currentLevelOrder: number;
    totalLevels: number;
    pendingApproverName: string;
    rawEntity: any;
    workflowInstance: any;
}

interface ApplicationStatusCenterProps {
    currentEmployee: any;
    initialFilterType?: string;
}

export const ApplicationStatusCenter: React.FC<ApplicationStatusCenterProps> = ({
    currentEmployee,
    initialFilterType = 'ALL',
}) => {
    const { canEdit } = useAuth();
    const [loading, setLoading] = useState(true);
    const [items, setItems] = useState<ApplicationItem[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [typeFilter, setTypeFilter] = useState<string>(initialFilterType);
    const [statusFilter, setStatusFilter] = useState<string>('ALL');
    const [fromDate, setFromDate] = useState<string>('');
    const [toDate, setToDate] = useState<string>('');
    const [drawerTarget, setDrawerTarget] = useState<ApprovalDetailsTarget | null>(null);

    // Edit & Resubmit Modal
    const [editingItem, setEditingItem] = useState<ApplicationItem | null>(null);
    const [editForm, setEditForm] = useState<Record<string, any>>({});
    const [resubmitComment, setResubmitComment] = useState('');
    const [actionBusyId, setActionBusyId] = useState<string | null>(null);

    const fetchApplications = useCallback(async () => {
        if (!currentEmployee?.id || !currentEmployee?.company_id) return;
        setLoading(true);
        try {
            const [mpRes, otRes, lvRes] = await Promise.all([
                (supabase as any)
                    .from('missed_punch_requests')
                    .select('*')
                    .eq('company_id', currentEmployee.company_id)
                    .eq('employee_id', currentEmployee.id)
                    .order('created_at', { ascending: false })
                    .limit(100),
                (supabase as any)
                    .from('overtime_requests')
                    .select('*')
                    .eq('company_id', currentEmployee.company_id)
                    .eq('employee_id', currentEmployee.id)
                    .order('created_at', { ascending: false })
                    .limit(100),
                (supabase as any)
                    .from('leaves')
                    .select('*')
                    .eq('company_id', currentEmployee.company_id)
                    .eq('employee_id', currentEmployee.id)
                    .order('created_at', { ascending: false })
                    .limit(100),
            ]);

            const mpRows = mpRes.data || [];
            const otRows = otRes.data || [];
            const lvRows = lvRes.data || [];
            const allEntityIds = [
                ...mpRows.map((r: any) => r.id),
                ...otRows.map((r: any) => r.id),
                ...lvRows.map((r: any) => r.id),
            ].filter(Boolean);

            const wfMap = new Map<string, any>();
            const approverIds = new Set<string>();
            if (allEntityIds.length > 0) {
                const { data: wfRows } = await (supabase as any)
                    .from('workflow_instances')
                    .select('*')
                    .eq('company_id', currentEmployee.company_id)
                    .in('entity_id', allEntityIds);

                (wfRows || []).forEach((w: any) => {
                    wfMap.set(`${w.trigger_type}:${w.entity_id}`, w);
                    if (w.assigned_to_user_id) approverIds.add(w.assigned_to_user_id);
                });
            }

            const approverNameMap = new Map<string, string>();
            if (approverIds.size > 0) {
                const { data: empRows } = await (supabase as any)
                    .from('employees')
                    .select('id, name, profile_id')
                    .in('id', Array.from(approverIds));
                (empRows || []).forEach((e: any) => {
                    approverNameMap.set(e.id, e.name);
                    if (e.profile_id) approverNameMap.set(e.profile_id, e.name);
                });
            }

            const combined: ApplicationItem[] = [];

            mpRows.forEach((m: any) => {
                const wf = wfMap.get(`MISSED_PUNCH:${m.id}`) || null;
                const displayStatus = mapAttendanceApplicationStatus(m, wf);
                const tStr = m.requested_time
                    ? new Date(m.requested_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : '--:--';
                const pLabel = String(m.punch_type || '').toLowerCase() === 'check_in' ? 'Check-In' : 'Check-Out';
                combined.push({
                    id: m.id,
                    entityType: 'MISSED_PUNCH',
                    typeLabel: 'Missed Punch',
                    refNumber: formatRefNumber('MISSED_PUNCH', m.id),
                    targetDate: m.request_date,
                    detailsSummary: `${pLabel} @ ${tStr}`,
                    reason: m.reason || '',
                    rawStatus: m.status || 'Pending',
                    displayStatus,
                    syncStatus: m.attendance_sync_status,
                    syncNote: m.attendance_sync_note,
                    returnedReason: m.returned_reason || m.review_notes,
                    submittedAt: m.created_at,
                    currentLevelOrder: Number(wf?.current_level_order || 1),
                    totalLevels: Number(wf?.total_levels || 1),
                    pendingApproverName:
                        wf?.status === 'PENDING' && wf?.assigned_to_user_id
                            ? approverNameMap.get(wf.assigned_to_user_id) || 'Assigned Approver'
                            : '—',
                    rawEntity: m,
                    workflowInstance: wf,
                });
            });

            otRows.forEach((o: any) => {
                const wf = wfMap.get(`OVERTIME_REQUEST:${o.id}`) || null;
                const displayStatus = mapOvertimeApprovalStatus(o, o.ot_hours, wf);
                combined.push({
                    id: o.id,
                    entityType: 'OVERTIME_REQUEST',
                    typeLabel: 'Overtime',
                    refNumber: formatRefNumber('OVERTIME_REQUEST', o.id),
                    targetDate: o.request_date,
                    detailsSummary: `Requested ${o.ot_hours}h${o.approved_hours != null ? ` • Approved ${o.approved_hours}h` : ''}`,
                    reason: o.reason || '',
                    rawStatus: o.status || 'Pending',
                    displayStatus,
                    syncStatus: o.attendance_sync_status,
                    syncNote: o.attendance_sync_note,
                    returnedReason: o.returned_reason || o.review_notes,
                    submittedAt: o.created_at,
                    currentLevelOrder: Number(wf?.current_level_order || 1),
                    totalLevels: Number(wf?.total_levels || 1),
                    pendingApproverName:
                        wf?.status === 'PENDING' && wf?.assigned_to_user_id
                            ? approverNameMap.get(wf.assigned_to_user_id) || 'Assigned Approver'
                            : '—',
                    rawEntity: o,
                    workflowInstance: wf,
                });
            });

            lvRows.forEach((l: any) => {
                const wf = wfMap.get(`LEAVE_REQUEST:${l.id}`) || null;
                const rawSt = l.status || 'Pending';
                const displayStatus =
                    rawSt === 'Pending' && Number(wf?.current_level_order || 1) > 1
                        ? 'Partially Approved'
                        : rawSt === 'Pending'
                        ? 'Pending Approval'
                        : rawSt;
                combined.push({
                    id: l.id,
                    entityType: 'LEAVE_REQUEST',
                    typeLabel: 'Leave Application',
                    refNumber: formatRefNumber('LEAVE_REQUEST', l.id),
                    targetDate: l.start_date,
                    endDate: l.end_date,
                    detailsSummary: `${l.type || 'Leave'} (${l.start_date} → ${l.end_date})`,
                    reason: l.reason || '',
                    rawStatus: rawSt,
                    displayStatus,
                    syncStatus: l.attendance_sync_status,
                    syncNote: l.attendance_sync_note,
                    returnedReason: l.returned_reason || l.manager_comment,
                    submittedAt: l.created_at,
                    currentLevelOrder: Number(wf?.current_level_order || 1),
                    totalLevels: Number(wf?.total_levels || 1),
                    pendingApproverName:
                        wf?.status === 'PENDING' && wf?.assigned_to_user_id
                            ? approverNameMap.get(wf.assigned_to_user_id) || 'Assigned Approver'
                            : '—',
                    rawEntity: l,
                    workflowInstance: wf,
                });
            });

            combined.sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
            setItems(combined);
        } finally {
            setLoading(false);
        }
    }, [currentEmployee?.id, currentEmployee?.company_id]);

    useEffect(() => {
        fetchApplications();
    }, [fetchApplications]);

    const kpiCounts = useMemo(() => {
        return {
            total: items.length,
            pending: items.filter((i) => i.displayStatus === 'Pending Approval').length,
            partial: items.filter((i) => i.displayStatus === 'Partially Approved').length,
            returned: items.filter((i) => i.displayStatus === 'Returned for Correction').length,
            approved: items.filter((i) => i.displayStatus === 'Approved').length,
            rejectedOrCancelled: items.filter((i) => i.displayStatus === 'Rejected' || i.displayStatus === 'Cancelled').length,
        };
    }, [items]);

    const filteredItems = useMemo(() => {
        return items.filter((item) => {
            if (typeFilter !== 'ALL' && item.entityType !== typeFilter) return false;
            if (statusFilter === 'REJECTED_CANCELLED') {
                if (item.displayStatus !== 'Rejected' && item.displayStatus !== 'Cancelled') return false;
            } else if (statusFilter !== 'ALL' && item.displayStatus !== statusFilter) {
                return false;
            }
            if (fromDate && item.targetDate < fromDate) return false;
            if (toDate && item.targetDate > toDate) return false;
            if (searchTerm.trim()) {
                const q = searchTerm.toLowerCase();
                return (
                    item.refNumber.toLowerCase().includes(q) ||
                    item.typeLabel.toLowerCase().includes(q) ||
                    item.detailsSummary.toLowerCase().includes(q) ||
                    item.reason.toLowerCase().includes(q) ||
                    item.targetDate.includes(q)
                );
            }
            return true;
        });
    }, [items, typeFilter, statusFilter, fromDate, toDate, searchTerm]);

    const handleCancel = async (item: ApplicationItem) => {
        if (!canEdit) return;
        const reason = prompt(`Cancel ${item.typeLabel} (${item.refNumber})? Optional reason:`);
        if (reason === null) return;
        setActionBusyId(item.id);
        try {
            await WorkflowEngine.cancel(
                currentEmployee.company_id,
                item.entityType,
                item.id,
                currentEmployee.id,
                reason || 'Cancelled by employee'
            );
            await fetchApplications();
        } catch (err: any) {
            alert('Cancel failed: ' + (err.message || err));
        } finally {
            setActionBusyId(null);
        }
    };

    const openEditModal = (item: ApplicationItem) => {
        if (!canEdit) return;
        setEditingItem(item);
        setResubmitComment('');
        if (item.entityType === 'MISSED_PUNCH') {
            const iso = item.rawEntity?.requested_time;
            const hhmm = iso ? new Date(iso).toTimeString().slice(0, 5) : '08:00';
            setEditForm({
                request_date: item.rawEntity?.request_date || item.targetDate,
                punch_type: String(item.rawEntity?.punch_type || 'check_in').toLowerCase(),
                requested_time: hhmm,
                reason: item.rawEntity?.reason || '',
            });
        } else if (item.entityType === 'OVERTIME_REQUEST') {
            setEditForm({
                request_date: item.rawEntity?.request_date || item.targetDate,
                ot_hours: item.rawEntity?.ot_hours || 1,
                reason: item.rawEntity?.reason || '',
            });
        } else {
            setEditForm({
                start_date: item.rawEntity?.start_date || item.targetDate,
                end_date: item.rawEntity?.end_date || item.targetDate,
                reason: item.rawEntity?.reason || '',
            });
        }
    };

    const handleResubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingItem || !canEdit) return;
        setActionBusyId(editingItem.id);
        try {
            let updates: Record<string, any> = {};
            if (editingItem.entityType === 'MISSED_PUNCH') {
                updates = {
                    request_date: editForm.request_date,
                    punch_type: editForm.punch_type === 'check_out' ? 'check_out' : 'check_in',
                    requested_time: new Date(`${editForm.request_date}T${editForm.requested_time}:00`).toISOString(),
                    reason: String(editForm.reason || '').trim(),
                };
            } else if (editingItem.entityType === 'OVERTIME_REQUEST') {
                updates = {
                    request_date: editForm.request_date,
                    ot_hours: Number(editForm.ot_hours),
                    reason: String(editForm.reason || '').trim(),
                };
            } else {
                updates = {
                    start_date: editForm.start_date,
                    end_date: editForm.end_date,
                    reason: String(editForm.reason || '').trim(),
                };
            }

            await WorkflowEngine.resubmit(
                currentEmployee.company_id,
                editingItem.entityType,
                editingItem.id,
                currentEmployee.id,
                updates,
                resubmitComment || 'Resubmitted after correction'
            );
            setEditingItem(null);
            await fetchApplications();
        } catch (err: any) {
            alert('Resubmit failed: ' + (err.message || err));
        } finally {
            setActionBusyId(null);
        }
    };

    return (
        <div className="p-8 h-full overflow-y-auto animate-page-enter space-y-6">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4">
                <div>
                    <h1 className="text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-3">
                        <ClipboardList className="w-8 h-8 text-indigo-600" /> Application Status Center
                    </h1>
                    <p className="text-slate-500 mt-1">
                        Track real-time approval stages, review remarks, resubmit returned requests, or withdraw pending applications.
                    </p>
                </div>
                <button
                    onClick={fetchApplications}
                    disabled={loading}
                    className="px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-2 hover:border-indigo-300"
                >
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
                </button>
            </div>

            {/* Clickable KPI Summary Cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {[
                    { key: 'ALL', label: 'Total Requests', count: kpiCounts.total, icon: ClipboardList, style: 'bg-white dark:bg-zinc-900 text-slate-800 dark:text-white border-slate-200 dark:border-zinc-800' },
                    { key: 'Pending Approval', label: 'Pending', count: kpiCounts.pending, icon: Clock, style: 'bg-amber-50 dark:bg-amber-900/20 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800' },
                    { key: 'Partially Approved', label: 'Partially Appr.', count: kpiCounts.partial, icon: CheckCircle2, style: 'bg-sky-50 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800' },
                    { key: 'Returned for Correction', label: 'Returned', count: kpiCounts.returned, icon: RotateCcw, style: 'bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800' },
                    { key: 'Approved', label: 'Approved', count: kpiCounts.approved, icon: CheckCircle2, style: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
                    { key: 'REJECTED_CANCELLED', label: 'Rejected / Canc.', count: kpiCounts.rejectedOrCancelled, icon: XCircle, style: 'bg-rose-50 dark:bg-rose-900/20 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800' },
                ].map((card) => (
                    <button
                        key={card.key}
                        type="button"
                        onClick={() => setStatusFilter(card.key)}
                        className={`text-left p-4 rounded-2xl border transition-all ${card.style} ${
                            statusFilter === card.key ? 'ring-2 ring-indigo-500 shadow-md' : 'opacity-90 hover:opacity-100'
                        }`}
                    >
                        <div className="flex items-center justify-between mb-2">
                            <card.icon className="w-4 h-4 opacity-70" />
                            <span className="text-2xl font-black">{card.count}</span>
                        </div>
                        <div className="text-[11px] font-bold uppercase tracking-wider opacity-80">{card.label}</div>
                    </button>
                ))}
            </div>

            {/* Filters Bar */}
            <div className="bg-white dark:bg-zinc-900/60 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search ref #, date, reason..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                    />
                </div>
                <select
                    value={typeFilter}
                    onChange={(e) => setTypeFilter(e.target.value)}
                    className="p-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                >
                    <option value="ALL">All Application Types</option>
                    <option value="MISSED_PUNCH">Missed Punch</option>
                    <option value="OVERTIME_REQUEST">Overtime Request</option>
                    <option value="LEAVE_REQUEST">Leave Application</option>
                </select>
                <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="p-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                >
                    <option value="ALL">All Statuses</option>
                    <option value="Pending Approval">Pending Approval</option>
                    <option value="Partially Approved">Partially Approved</option>
                    <option value="Returned for Correction">Returned for Correction</option>
                    <option value="Approved">Approved</option>
                    <option value="Rejected">Rejected</option>
                    <option value="Cancelled">Cancelled</option>
                </select>
                <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                    title="From Date"
                    className="p-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                />
                <input
                    type="date"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    title="To Date"
                    className="p-2 bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                />
            </div>

            {/* Unified Applications Table */}
            <div className="bg-white dark:bg-zinc-900 rounded-[2rem] border border-slate-200 dark:border-zinc-800 shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-zinc-800 text-[10px] font-bold uppercase text-slate-400 border-b border-slate-100 dark:border-zinc-800">
                            <tr>
                                <th className="p-4">Reference #</th>
                                <th className="p-4">Application Type</th>
                                <th className="p-4">Target Date</th>
                                <th className="p-4">Requested Details</th>
                                <th className="p-4">Reason / Remarks</th>
                                <th className="p-4">Status</th>
                                <th className="p-4">Level & Approver</th>
                                <th className="p-4 text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                            {loading ? (
                                <tr>
                                    <td colSpan={8} className="py-12 text-center text-slate-400">
                                        <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />
                                        Loading your applications...
                                    </td>
                                </tr>
                            ) : filteredItems.length === 0 ? (
                                <tr>
                                    <td colSpan={8} className="py-12 text-center text-slate-400">
                                        No applications match the selected filters.
                                    </td>
                                </tr>
                            ) : (
                                filteredItems.map((item) => {
                                    const canResubmit = canEdit && item.rawStatus === 'Returned for Correction';
                                    const canCancel = canEdit && (item.rawStatus === 'Pending' || item.rawStatus === 'Returned for Correction');
                                    return (
                                        <tr key={`${item.entityType}:${item.id}`} className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40 transition-colors">
                                            <td className="p-4 font-mono font-bold text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                                                {item.refNumber}
                                            </td>
                                            <td className="p-4 font-bold text-slate-800 dark:text-white whitespace-nowrap">
                                                {item.typeLabel}
                                            </td>
                                            <td className="p-4 font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                                {item.targetDate}
                                                {item.endDate && item.endDate !== item.targetDate ? ` → ${item.endDate}` : ''}
                                            </td>
                                            <td className="p-4 font-medium text-slate-700 dark:text-slate-200">{item.detailsSummary}</td>
                                            <td className="p-4 max-w-xs">
                                                <p className="text-slate-600 dark:text-slate-300 truncate" title={item.reason}>
                                                    {item.reason || '—'}
                                                </p>
                                                {item.returnedReason && (
                                                    <p className="text-[11px] text-orange-600 dark:text-orange-400 mt-0.5 font-semibold truncate" title={item.returnedReason}>
                                                        Note: {item.returnedReason}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="p-4 whitespace-nowrap">
                                                <div className="flex flex-col gap-1 items-start">
                                                    <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${approvalBadgeClass(item.displayStatus)}`}>
                                                        {item.displayStatus}
                                                    </span>
                                                    {item.syncStatus === 'PENDING_AUTHORIZED_CORRECTION' && (
                                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold" title={item.syncNote || ''}>
                                                            <ShieldAlert className="w-3 h-3" /> Attendance Update: Pending Authorized Correction
                                                        </span>
                                                    )}
                                                </div>
                                            </td>
                                            <td className="p-4 whitespace-nowrap">
                                                <div className="font-bold text-slate-700 dark:text-slate-200">
                                                    {item.rawStatus === 'Approved'
                                                        ? `Completed (${item.totalLevels}L)`
                                                        : `Level ${item.currentLevelOrder}/${item.totalLevels}`}
                                                </div>
                                                <div className="text-[11px] text-slate-400">{item.pendingApproverName}</div>
                                            </td>
                                            <td className="p-4 text-right whitespace-nowrap">
                                                <div className="flex justify-end gap-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setDrawerTarget({
                                                                entityType: item.entityType,
                                                                entityId: item.id,
                                                                employeeId: currentEmployee.id,
                                                                employeeName: currentEmployee.name,
                                                                employeeCode: currentEmployee.employee_code,
                                                                requestDate: item.targetDate,
                                                                rawEntity: item.rawEntity,
                                                            })
                                                        }
                                                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-zinc-800 hover:bg-indigo-50 hover:text-indigo-600 text-[11px] font-bold flex items-center gap-1"
                                                    >
                                                        <Eye className="w-3.5 h-3.5" /> Timeline
                                                    </button>
                                                    {canResubmit && (
                                                        <button
                                                            type="button"
                                                            onClick={() => openEditModal(item)}
                                                            disabled={actionBusyId === item.id}
                                                            className="px-2.5 py-1.5 rounded-lg bg-orange-600 text-white hover:bg-orange-700 text-[11px] font-bold flex items-center gap-1"
                                                        >
                                                            <Edit3 className="w-3.5 h-3.5" /> Edit & Resubmit
                                                        </button>
                                                    )}
                                                    {canCancel && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleCancel(item)}
                                                            disabled={actionBusyId === item.id}
                                                            className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 border border-rose-200 text-[11px] font-bold flex items-center gap-1"
                                                        >
                                                            <Ban className="w-3.5 h-3.5" /> Cancel
                                                        </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <ApprovalDetailsDrawer
                target={drawerTarget}
                companyId={currentEmployee?.company_id || ''}
                onClose={() => setDrawerTarget(null)}
            />

            {/* Edit & Resubmit Modal */}
            {editingItem && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-zinc-900 w-full max-w-md rounded-3xl border border-slate-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
                        <div className="p-5 border-b border-slate-100 dark:border-zinc-800 flex justify-between items-center">
                            <div>
                                <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                                    <Calendar className="w-4 h-4 text-orange-500" /> Edit & Resubmit {editingItem.typeLabel}
                                </h3>
                                <p className="text-xs text-slate-400 font-mono mt-0.5">{editingItem.refNumber}</p>
                            </div>
                            <button onClick={() => setEditingItem(null)} className="text-slate-400 hover:text-slate-600 text-xs font-bold">Close</button>
                        </div>
                        <form onSubmit={handleResubmit} className="p-5 space-y-4 text-xs">
                            {editingItem.returnedReason && (
                                <div className="p-3 rounded-xl bg-orange-50 border border-orange-200 text-orange-800">
                                    <strong>Returned Reason:</strong> {editingItem.returnedReason}
                                </div>
                            )}

                            {editingItem.entityType === 'MISSED_PUNCH' && (
                                <>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div>
                                            <label className="block font-bold text-slate-500 uppercase mb-1">Date</label>
                                            <input
                                                type="date"
                                                required
                                                value={editForm.request_date || ''}
                                                onChange={(e) => setEditForm({ ...editForm, request_date: e.target.value })}
                                                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                            />
                                        </div>
                                        <div>
                                            <label className="block font-bold text-slate-500 uppercase mb-1">Punch Type</label>
                                            <select
                                                value={editForm.punch_type || 'check_in'}
                                                onChange={(e) => setEditForm({ ...editForm, punch_type: e.target.value })}
                                                className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                            >
                                                <option value="check_in">Check In</option>
                                                <option value="check_out">Check Out</option>
                                            </select>
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block font-bold text-slate-500 uppercase mb-1">Requested Time</label>
                                        <input
                                            type="time"
                                            required
                                            value={editForm.requested_time || ''}
                                            onChange={(e) => setEditForm({ ...editForm, requested_time: e.target.value })}
                                            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                        />
                                    </div>
                                </>
                            )}

                            {editingItem.entityType === 'OVERTIME_REQUEST' && (
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-slate-500 uppercase mb-1">Date</label>
                                        <input
                                            type="date"
                                            required
                                            value={editForm.request_date || ''}
                                            onChange={(e) => setEditForm({ ...editForm, request_date: e.target.value })}
                                            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-bold text-slate-500 uppercase mb-1">OT Hours</label>
                                        <input
                                            type="number"
                                            step="0.5"
                                            min="0.5"
                                            max="12"
                                            required
                                            value={editForm.ot_hours || 1}
                                            onChange={(e) => setEditForm({ ...editForm, ot_hours: e.target.value })}
                                            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                        />
                                    </div>
                                </div>
                            )}

                            {editingItem.entityType === 'LEAVE_REQUEST' && (
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block font-bold text-slate-500 uppercase mb-1">Start Date</label>
                                        <input
                                            type="date"
                                            required
                                            value={editForm.start_date || ''}
                                            onChange={(e) => setEditForm({ ...editForm, start_date: e.target.value })}
                                            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                        />
                                    </div>
                                    <div>
                                        <label className="block font-bold text-slate-500 uppercase mb-1">End Date</label>
                                        <input
                                            type="date"
                                            required
                                            value={editForm.end_date || ''}
                                            onChange={(e) => setEditForm({ ...editForm, end_date: e.target.value })}
                                            className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                        />
                                    </div>
                                </div>
                            )}

                            <div>
                                <label className="block font-bold text-slate-500 uppercase mb-1">Updated Reason *</label>
                                <textarea
                                    required
                                    rows={3}
                                    value={editForm.reason || ''}
                                    onChange={(e) => setEditForm({ ...editForm, reason: e.target.value })}
                                    className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                />
                            </div>
                            <div>
                                <label className="block font-bold text-slate-500 uppercase mb-1">Correction Note for Approver</label>
                                <input
                                    type="text"
                                    placeholder="Explain what you corrected..."
                                    value={resubmitComment}
                                    onChange={(e) => setResubmitComment(e.target.value)}
                                    className="w-full p-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                                />
                            </div>
                            <div className="flex justify-end gap-2 pt-2">
                                <button type="button" onClick={() => setEditingItem(null)} className="px-4 py-2 rounded-xl bg-slate-100 text-slate-600 font-bold">
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={actionBusyId === editingItem.id}
                                    className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5"
                                >
                                    {actionBusyId === editingItem.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                                    Resubmit Request
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
};
