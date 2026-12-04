import React, { useEffect, useState } from 'react';
import {
    X,
    CheckCircle2,
    Clock,
    XCircle,
    RotateCcw,
    Ban,
    ShieldAlert,
    Loader2,
    Calendar,
    User,
    MessageSquare,
    Layers,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { approvalBadgeClass, formatRefNumber, LevelMatrixRow } from './attendanceApprovalUtils';

export type DrawerEntityType = 'MISSED_PUNCH' | 'OVERTIME_REQUEST' | 'LEAVE_REQUEST';

export interface ApprovalDetailsTarget {
    entityType: DrawerEntityType;
    entityId: string;
    employeeId?: string;
    employeeName?: string;
    employeeCode?: string;
    requestDate?: string;
    title?: string;
    rawEntity?: any;
}

interface ApprovalDetailsDrawerProps {
    target: ApprovalDetailsTarget | null;
    companyId: string;
    onClose: () => void;
    onActionCompleted?: () => void;
}

export const ApprovalDetailsDrawer: React.FC<ApprovalDetailsDrawerProps> = ({
    target,
    companyId,
    onClose,
}) => {
    const [loading, setLoading] = useState(false);
    const [entity, setEntity] = useState<any>(null);
    const [instance, setInstance] = useState<any>(null);
    const [logs, setLogs] = useState<any[]>([]);
    const [levelMatrix, setLevelMatrix] = useState<LevelMatrixRow[]>([]);
    const [employeeMeta, setEmployeeMeta] = useState<any>(null);

    useEffect(() => {
        if (!target || !target.entityId) return;
        let cancelled = false;

        const loadDetails = async () => {
            setLoading(true);
            try {
                const table =
                    target.entityType === 'MISSED_PUNCH'
                        ? 'missed_punch_requests'
                        : target.entityType === 'OVERTIME_REQUEST'
                        ? 'overtime_requests'
                        : 'leaves';

                const { data: ent } = await (supabase as any)
                    .from(table)
                    .select('*')
                    .eq('id', target.entityId)
                    .maybeSingle();

                const resolvedEntity = ent || target.rawEntity || null;
                const empId = resolvedEntity?.employee_id || target.employeeId;

                const [{ data: inst }, { data: empRow }] = await Promise.all([
                    (supabase as any)
                        .from('workflow_instances')
                        .select('*')
                        .eq('entity_id', target.entityId)
                        .eq('trigger_type', target.entityType)
                        .order('created_at', { ascending: false })
                        .limit(1)
                        .maybeSingle(),
                    empId
                        ? (supabase as any)
                              .from('employees')
                              .select('id, name, employee_code, department, designation, manager_id')
                              .eq('id', empId)
                              .maybeSingle()
                        : Promise.resolve({ data: null }),
                ]);

                let actionLogs: any[] = [];
                if (inst?.id) {
                    const { data: logRows } = await (supabase as any)
                        .from('workflow_action_logs')
                        .select('*')
                        .eq('instance_id', inst.id)
                        .order('created_at', { ascending: true });
                    actionLogs = logRows || [];
                }

                // Fetch configured authority + workflow_levels if workflow_id set
                let authRow: any = null;
                let wfLevels: any[] = [];
                if (inst?.workflow_id) {
                    const { data: lvRows } = await (supabase as any)
                        .from('workflow_levels')
                        .select('*')
                        .eq('workflow_id', inst.workflow_id)
                        .order('level_order', { ascending: true });
                    wfLevels = lvRows || [];
                }

                if (empId && companyId) {
                    if (target.entityType === 'OVERTIME_REQUEST') {
                        const { data: otAuth } = await (supabase as any)
                            .from('employee_ot_authority')
                            .select('approver_level_1, approver_level_2, approver_level_3')
                            .eq('company_id', companyId)
                            .eq('employee_id', empId)
                            .eq('is_active', true)
                            .maybeSingle();
                        if (otAuth) authRow = otAuth;
                    }
                    if (!authRow) {
                        const { data: lvAuth } = await (supabase as any)
                            .from('employee_leave_authority')
                            .select('approver_level_1, approver_level_2, approver_level_3')
                            .eq('company_id', companyId)
                            .eq('employee_id', empId)
                            .eq('is_active', true)
                            .maybeSingle();
                        if (lvAuth) authRow = lvAuth;
                    }
                }

                // Resolve all referenced employee/actor IDs via public.employees (primary) + profiles (fallback)
                const lookupIds = new Set<string>();
                if (inst?.assigned_to_user_id) lookupIds.add(inst.assigned_to_user_id);
                if (inst?.requester_id) lookupIds.add(inst.requester_id);
                if (resolvedEntity?.reviewed_by) lookupIds.add(resolvedEntity.reviewed_by);
                if (resolvedEntity?.approved_by) lookupIds.add(resolvedEntity.approved_by);
                if (authRow?.approver_level_1) lookupIds.add(authRow.approver_level_1);
                if (authRow?.approver_level_2) lookupIds.add(authRow.approver_level_2);
                if (authRow?.approver_level_3) lookupIds.add(authRow.approver_level_3);
                if (empRow?.manager_id) lookupIds.add(empRow.manager_id);
                actionLogs.forEach((l) => l.actor_id && lookupIds.add(l.actor_id));
                wfLevels.forEach((wl) => {
                    if (wl.approver_type === 'USER' && Array.isArray(wl.approver_ids)) {
                        wl.approver_ids.forEach((id: string) => lookupIds.add(id));
                    }
                });

                const idArray = Array.from(lookupIds).filter(Boolean);
                const actorMap = new Map<string, string>();
                if (idArray.length > 0) {
                    const [{ data: empNames }, { data: profNames }] = await Promise.all([
                        (supabase as any)
                            .from('employees')
                            .select('id, name, profile_id')
                            .in('id', idArray),
                        (supabase as any)
                            .from('profiles')
                            .select('id, full_name')
                            .in('id', idArray),
                    ]);
                    (profNames || []).forEach((p: any) => {
                        if (p.id && p.full_name) actorMap.set(p.id, p.full_name);
                    });
                    (empNames || []).forEach((e: any) => {
                        if (e.id && e.name) actorMap.set(e.id, e.name);
                        if (e.profile_id && e.name) actorMap.set(e.profile_id, e.name);
                    });
                }

                // Construct dynamic N-level matrix
                const approvalLogs = actionLogs.filter((l) => l.action !== 'SUBMIT' && l.action !== 'RESUBMIT');
                const chainEntries: Array<{ levelOrder: number; label: string; approverId: string | null; approverName: string }> = [];

                if (wfLevels.length > 0) {
                    wfLevels.forEach((wl: any, idx: number) => {
                        const firstId = wl.approver_type === 'USER' && wl.approver_ids?.[0] ? wl.approver_ids[0] : null;
                        chainEntries.push({
                            levelOrder: Number(wl.level_order || idx + 1),
                            label: wl.level_name || `Level ${idx + 1}`,
                            approverId: firstId,
                            approverName: firstId ? actorMap.get(firstId) || 'Configured Approver' : wl.approver_type === 'ROLE' ? 'Role Approver' : 'Assigned Approver',
                        });
                    });
                } else {
                    const l1 = authRow?.approver_level_1 || empRow?.manager_id || inst?.assigned_to_user_id || null;
                    const l2 = authRow?.approver_level_2 || null;
                    const l3 = authRow?.approver_level_3 || null;
                    const rawChain = [l1, l2, l3].filter(Boolean) as string[];
                    const deduped = Array.from(new Set(rawChain));
                    deduped.forEach((appId, idx) => {
                        chainEntries.push({
                            levelOrder: idx + 1,
                            label: idx === 0 ? 'Level 1 (Supervisor)' : idx === 1 ? 'Level 2 (Dept / Manager)' : `Level ${idx + 1} (HR / Management)`,
                            approverId: appId,
                            approverName: actorMap.get(appId) || 'Assigned Approver',
                        });
                    });
                }

                const currentOrder = Number(inst?.current_level_order || 1);
                const instStatus = String(inst?.status || '').toUpperCase();
                const entStatus = String(resolvedEntity?.status || '');

                const matrix: LevelMatrixRow[] = chainEntries.map((entry) => {
                    const matchedLog =
                        approvalLogs.find((l) => Number(l.step_order) === entry.levelOrder) ||
                        approvalLogs.find((l) => l.actor_id && l.actor_id === entry.approverId);

                    let status: LevelMatrixRow['status'] = 'Not Reached';
                    if (matchedLog) {
                        if (matchedLog.action === 'APPROVE') status = 'Approved';
                        else if (matchedLog.action === 'REJECT') status = 'Rejected';
                        else if (matchedLog.action === 'RETURN_FOR_CORRECTION') status = 'Returned for Correction';
                        else if (matchedLog.action === 'CANCEL') status = 'Cancelled';
                    } else if (entStatus === 'Approved' || instStatus === 'APPROVED') {
                        status = entry.levelOrder <= currentOrder ? 'Approved' : 'Not Reached';
                    } else if (entStatus === 'Cancelled' || instStatus === 'CANCELLED') {
                        status = 'Cancelled';
                    } else if (entStatus === 'Returned for Correction' || instStatus === 'RETURNED') {
                        status = entry.levelOrder === currentOrder ? 'Returned for Correction' : entry.levelOrder < currentOrder ? 'Approved' : 'Not Reached';
                    } else if (entStatus === 'Rejected' || instStatus === 'REJECTED') {
                        status = entry.levelOrder === currentOrder ? 'Rejected' : entry.levelOrder < currentOrder ? 'Approved' : 'Not Reached';
                    } else {
                        status = entry.levelOrder < currentOrder ? 'Approved' : entry.levelOrder === currentOrder ? 'Pending' : 'Not Reached';
                    }

                    return {
                        levelOrder: entry.levelOrder,
                        levelLabel: entry.label,
                        approverId: entry.approverId,
                        approverName: entry.approverId === inst?.assigned_to_user_id && inst?.assigned_to_user_id
                            ? actorMap.get(inst.assigned_to_user_id) || entry.approverName
                            : entry.approverName,
                        status,
                        actedAt: matchedLog?.created_at || null,
                        comment: matchedLog?.comment || null,
                    };
                });

                const enrichedLogs = actionLogs.map((l) => ({
                    ...l,
                    actorName: actorMap.get(l.actor_id) || 'System',
                }));

                if (!cancelled) {
                    setEntity(resolvedEntity);
                    setInstance(inst ? { ...inst, assignedName: actorMap.get(inst.assigned_to_user_id) || 'Unassigned' } : null);
                    setLogs(enrichedLogs);
                    setLevelMatrix(matrix);
                    setEmployeeMeta(empRow);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        loadDetails();
        return () => {
            cancelled = true;
        };
    }, [target, companyId]);

    if (!target) return null;

    const appTypeLabel =
        target.entityType === 'MISSED_PUNCH'
            ? 'Missed Punch Correction'
            : target.entityType === 'OVERTIME_REQUEST'
            ? 'Overtime Request'
            : 'Leave Application';

    const rawStatus = entity?.status || instance?.status || 'Pending';
    const currentOrder = Number(instance?.current_level_order || 1);
    const totalLevels = Math.max(levelMatrix.length || 1, Number(instance?.total_levels || 1));

    const correctionDetails =
        target.entityType === 'MISSED_PUNCH' && entity
            ? `${String(entity.punch_type || '').toLowerCase() === 'check_in' ? 'Check-In' : 'Check-Out'} @ ${
                  entity.requested_time
                      ? new Date(entity.requested_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                      : '-'
              }`
            : target.entityType === 'OVERTIME_REQUEST' && entity
            ? `Requested ${entity.ot_hours ?? 0}h${entity.approved_hours !== null && entity.approved_hours !== undefined ? ` • Approved ${entity.approved_hours}h` : ''}`
            : entity
            ? `${entity.type || 'Leave'} (${entity.start_date || '-'} to ${entity.end_date || '-'})`
            : '-';

    return (
        <div className="fixed inset-0 z-[70] flex justify-end bg-slate-900/50 backdrop-blur-sm animate-fade-in">
            <div className="w-full max-w-xl bg-white dark:bg-zinc-900 h-full shadow-2xl border-l border-slate-200 dark:border-zinc-800 flex flex-col overflow-hidden">
                {/* Header */}
                <div className="px-6 py-5 border-b border-slate-200 dark:border-zinc-800 flex items-start justify-between bg-slate-50/70 dark:bg-zinc-950/60">
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold font-mono">
                                {formatRefNumber(target.entityType, target.entityId)}
                            </span>
                            <span className={`px-2.5 py-0.5 rounded-lg text-[11px] font-bold border ${approvalBadgeClass(rawStatus)}`}>
                                {rawStatus}
                            </span>
                        </div>
                        <h3 className="text-lg font-bold text-slate-900 dark:text-white mt-2">
                            {target.title || appTypeLabel}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            {employeeMeta?.name || target.employeeName || 'Employee'}
                            {employeeMeta?.employee_code || target.employeeCode ? ` (${employeeMeta?.employee_code || target.employeeCode})` : ''}
                            {employeeMeta?.department ? ` • ${employeeMeta.department}` : ''}
                        </p>
                    </div>
                    <button
                        onClick={onClose}
                        className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                {/* Body */}
                <div className="flex-1 overflow-y-auto p-6 space-y-6">
                    {loading ? (
                        <div className="py-16 flex flex-col items-center justify-center text-slate-400">
                            <Loader2 className="w-7 h-7 animate-spin mb-2" />
                            <span className="text-xs font-semibold">Loading workflow history...</span>
                        </div>
                    ) : (
                        <>
                            {/* Summary Metadata */}
                            <div className="grid grid-cols-2 gap-3 text-xs">
                                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                                        <Calendar className="w-3 h-3" /> Attendance Date
                                    </div>
                                    <div className="font-bold text-slate-800 dark:text-white">
                                        {entity?.request_date || entity?.start_date || target.requestDate || '—'}
                                    </div>
                                </div>
                                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                                        <Layers className="w-3 h-3" /> Approval Level
                                    </div>
                                    <div className="font-bold text-slate-800 dark:text-white">
                                        {rawStatus === 'Approved'
                                            ? `Completed (${totalLevels} Level${totalLevels > 1 ? 's' : ''})`
                                            : `Level ${currentOrder} of ${totalLevels}`}
                                    </div>
                                </div>
                                <div className="col-span-2 p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1">Requested Correction / Detail</div>
                                    <div className="font-bold text-slate-800 dark:text-white">{correctionDetails}</div>
                                </div>
                                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                                        <User className="w-3 h-3" /> Assigned Approver
                                    </div>
                                    <div className="font-bold text-slate-800 dark:text-white">
                                        {rawStatus === 'Approved' || rawStatus === 'Rejected' || rawStatus === 'Cancelled'
                                            ? '—'
                                            : instance?.assignedName || 'Pending Assignment'}
                                    </div>
                                </div>
                                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-100 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1 flex items-center gap-1">
                                        <Clock className="w-3 h-3" /> Submitted
                                    </div>
                                    <div className="font-semibold text-slate-700 dark:text-slate-300">
                                        {entity?.created_at ? new Date(entity.created_at).toLocaleString() : '—'}
                                    </div>
                                </div>
                            </div>

                            {/* Reason & Reviewer Remarks */}
                            <div className="space-y-3">
                                <div className="p-4 rounded-2xl bg-white dark:bg-zinc-800/40 border border-slate-200 dark:border-zinc-800">
                                    <div className="text-[10px] font-bold uppercase text-slate-400 mb-1">Application Reason</div>
                                    <p className="text-sm text-slate-700 dark:text-slate-200">{entity?.reason || 'No reason provided'}</p>
                                </div>

                                {(entity?.returned_reason || entity?.review_notes || entity?.manager_comment) && (
                                    <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/50">
                                        <div className="text-[10px] font-bold uppercase text-amber-700 dark:text-amber-300 mb-1 flex items-center gap-1">
                                            <MessageSquare className="w-3 h-3" /> Reviewer Remarks / Return Reason
                                        </div>
                                        <p className="text-sm text-amber-900 dark:text-amber-100">
                                            {entity.returned_reason || entity.review_notes || entity.manager_comment}
                                        </p>
                                    </div>
                                )}

                                {entity?.attendance_sync_status === 'PENDING_AUTHORIZED_CORRECTION' && (
                                    <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-800/60 flex items-start gap-2.5">
                                        <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                                        <div>
                                            <div className="text-xs font-bold text-rose-800 dark:text-rose-200">
                                                Attendance Update: Pending Authorized Correction
                                            </div>
                                            <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">
                                                {entity.attendance_sync_note || 'Month/Payroll period is locked; attendance snapshot cannot be modified automatically.'}
                                            </p>
                                        </div>
                                    </div>
                                )}

                                {(entity?.approved_at || entity?.reviewed_at) && (
                                    <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                                        <span>Final Decision Timestamp: {new Date(entity.approved_at || entity.reviewed_at).toLocaleString()}</span>
                                    </div>
                                )}
                            </div>

                            {/* Multi-Level Approval Matrix */}
                            <div>
                                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2.5">
                                    Configured Approval Levels
                                </h4>
                                <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 overflow-hidden">
                                    <table className="w-full text-left text-xs">
                                        <thead className="bg-slate-50 dark:bg-zinc-800 text-[10px] uppercase text-slate-400">
                                            <tr>
                                                <th className="px-4 py-2.5">Approval Level</th>
                                                <th className="px-4 py-2.5">Approver</th>
                                                <th className="px-4 py-2.5">Status</th>
                                            </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                                            {levelMatrix.length === 0 ? (
                                                <tr>
                                                    <td colSpan={3} className="px-4 py-4 text-center text-slate-400">
                                                        No multi-level workflow chain recorded.
                                                    </td>
                                                </tr>
                                            ) : (
                                                levelMatrix.map((row) => (
                                                    <tr key={row.levelOrder}>
                                                        <td className="px-4 py-2.5 font-semibold text-slate-700 dark:text-slate-200">
                                                            {row.levelLabel}
                                                        </td>
                                                        <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                                                            {row.approverName}
                                                        </td>
                                                        <td className="px-4 py-2.5">
                                                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${approvalBadgeClass(row.status)}`}>
                                                                {row.status}
                                                            </span>
                                                        </td>
                                                    </tr>
                                                ))
                                            )}
                                        </tbody>
                                    </table>
                                </div>
                            </div>

                            {/* Chronological Audit Timeline */}
                            <div>
                                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2.5">
                                    Complete Workflow History
                                </h4>
                                <div className="space-y-3 border-l-2 border-slate-200 dark:border-zinc-800 ml-2 pl-4">
                                    {logs.length === 0 ? (
                                        <p className="text-xs text-slate-400">No workflow action logs recorded yet.</p>
                                    ) : (
                                        logs.map((log, idx) => {
                                            const actionIcon =
                                                log.action === 'APPROVE' ? (
                                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                                ) : log.action === 'REJECT' ? (
                                                    <XCircle className="w-3.5 h-3.5 text-rose-600" />
                                                ) : log.action === 'RETURN_FOR_CORRECTION' ? (
                                                    <RotateCcw className="w-3.5 h-3.5 text-orange-600" />
                                                ) : log.action === 'CANCEL' ? (
                                                    <Ban className="w-3.5 h-3.5 text-slate-500" />
                                                ) : (
                                                    <Clock className="w-3.5 h-3.5 text-indigo-600" />
                                                );

                                            return (
                                                <div key={log.id || idx} className="relative text-xs">
                                                    <div className="flex items-center justify-between gap-2">
                                                        <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
                                                            {actionIcon}
                                                            <span>{log.action.replace(/_/g, ' ')}</span>
                                                            {log.step_order ? (
                                                                <span className="text-[10px] font-semibold text-slate-400">
                                                                    (Level {log.step_order})
                                                                </span>
                                                            ) : null}
                                                        </div>
                                                        <span className="text-[10px] text-slate-400">
                                                            {log.created_at ? new Date(log.created_at).toLocaleString() : ''}
                                                        </span>
                                                    </div>
                                                    <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                                                        By: <span className="font-semibold text-slate-700 dark:text-slate-300">{log.actorName}</span>
                                                    </div>
                                                    {log.comment && (
                                                        <div className="mt-1 p-2 rounded-xl bg-slate-50 dark:bg-zinc-800/70 text-slate-600 dark:text-slate-300 italic">
                                                            "{log.comment}"
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};
