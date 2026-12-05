import { supabase } from './supabase';
import { dispatchNotificationEvent } from './emailDispatcher';

export type ApprovalStatus =
    | 'PENDING'
    | 'APPROVED'
    | 'REJECTED'
    | 'RETURNED'
    | 'CANCELLED';

export interface ApproverSequence {
    level1?: string | null;
    level2?: string | null;
    level3?: string | null;
}

export interface MonthLockState {
    is_locked: boolean;
    attendance_locked: boolean;
    payroll_finalized: boolean;
    period_name?: string | null;
    period_status?: string | null;
    payroll_status?: string | null;
}

export interface ApprovalActionOptions {
    allowAdminOverride?: boolean;
    approvedHours?: number;
}

export class WorkflowEngine {
    /**
     * Resolve canonical public.employees(id) for either an employee.id or auth.users.id / profiles.id.
     */
    static async resolveEmployeeId(companyId: string | null | undefined, userOrEmpId: string): Promise<string | null> {
        if (!userOrEmpId) return null;
        let query = supabase
            .from('employees')
            .select('id')
            .or(`id.eq.${userOrEmpId},profile_id.eq.${userOrEmpId}`);
        if (companyId) query = query.eq('company_id', companyId);
        const { data } = await query.limit(1).maybeSingle();
        return data?.id || null;
    }

    /**
     * Check whether a target YYYY-MM-DD date falls in a LOCKED attendance period or FINALIZED/PAID payroll run.
     */
    static async checkDateLockState(companyId: string, dateStr: string): Promise<MonthLockState> {
        if (!companyId || !dateStr) {
            return { is_locked: false, attendance_locked: false, payroll_finalized: false };
        }
        try {
            const { data, error } = await (supabase as any).rpc('fn_is_month_locked_for_date', {
                p_company_id: companyId,
                p_target_date: dateStr,
            });
            if (!error && data) {
                return {
                    is_locked: Boolean(data.is_locked),
                    attendance_locked: Boolean(data.attendance_locked),
                    payroll_finalized: Boolean(data.payroll_finalized),
                    period_name: data.period_name || null,
                    period_status: data.period_status || null,
                    payroll_status: data.payroll_status || null,
                };
            }
        } catch {
            // Fallback query if RPC is not yet deployed
        }

        const monthYear = dateStr.slice(0, 7);
        const [{ data: period }, { data: run }] = await Promise.all([
            supabase
                .from('attendance_periods')
                .select('name, status')
                .eq('company_id', companyId)
                .lte('start_date', dateStr)
                .gte('end_date', dateStr)
                .order('start_date', { ascending: false })
                .limit(1)
                .maybeSingle(),
            supabase
                .from('payroll_runs')
                .select('status')
                .eq('company_id', companyId)
                .eq('month_year', monthYear)
                .limit(1)
                .maybeSingle(),
        ]);

        const attLocked = period?.status === 'LOCKED';
        const payLocked = ['FINALIZED', 'LOCKED', 'COMPLETED', 'PAID'].includes(String(run?.status || '').toUpperCase());
        return {
            is_locked: attLocked || payLocked,
            attendance_locked: attLocked,
            payroll_finalized: payLocked,
            period_name: period?.name || null,
            period_status: period?.status || null,
            payroll_status: run?.status || null,
        };
    }

    /**
     * Helper to get the employee leave/OT authority or manager hierarchy for a given employee.
     * Used as primary authority table or fallback when workflow_levels are not configured.
     */
    static async getEmployeeApprovers(companyId: string, employeeId: string, triggerType?: string): Promise<ApproverSequence> {
        let auth: any = null;
        const todayStr = new Date().toISOString().split('T')[0];

        if (triggerType === 'OVERTIME_REQUEST') {
            const { data: otAuth } = await (supabase as any)
                .from('employee_ot_authority')
                .select('approver_level_1, approver_level_2, approver_level_3')
                .eq('company_id', companyId)
                .eq('employee_id', employeeId)
                .eq('is_active', true)
                .lte('effective_from', todayStr)
                .maybeSingle();

            if (otAuth) auth = otAuth;
        }

        if (!auth) {
            const { data: leaveAuth } = await (supabase as any)
                .from('employee_leave_authority')
                .select('approver_level_1, approver_level_2, approver_level_3')
                .eq('company_id', companyId)
                .eq('employee_id', employeeId)
                .eq('is_active', true)
                .lte('effective_from', todayStr)
                .maybeSingle();

            if (leaveAuth) auth = leaveAuth;
        }

        const { data: emp } = await supabase
            .from('employees')
            .select('manager_id')
            .eq('id', employeeId)
            .maybeSingle();

        const managerId = emp?.manager_id || null;
        const rawL1 = auth?.approver_level_1 || managerId;
        const rawL2 = auth?.approver_level_2 || null;
        const rawL3 = auth?.approver_level_3 || null;

        const level1 = rawL1 && rawL1 !== employeeId ? rawL1 : null;
        const level2 = rawL2 && rawL2 !== employeeId && rawL2 !== level1 ? rawL2 : null;
        const level3 = rawL3 && rawL3 !== employeeId && rawL3 !== level1 && rawL3 !== level2 ? rawL3 : null;

        return { level1, level2, level3 };
    }

    /**
     * Resolve the initial approver from workflow_levels configuration.
     */
    private static async resolveApproverFromLevels(
        workflowId: string,
        requesterEmpId: string,
        companyId: string
    ): Promise<{ approverId: string | null; levelOrder: number; totalLevels: number }> {
        const { data: levels } = await (supabase as any)
            .from('workflow_levels')
            .select('*')
            .eq('workflow_id', workflowId)
            .order('level_order', { ascending: true });

        if (!levels || levels.length === 0) {
            return { approverId: null, levelOrder: 0, totalLevels: 0 };
        }

        const firstLevel = levels[0];
        const approverId = await this.resolveApproverFromLevel(firstLevel, requesterEmpId, companyId);
        return {
            approverId,
            levelOrder: Number(firstLevel.level_order || 1),
            totalLevels: levels.length,
        };
    }

    /**
     * Resolve an approver employee ID from a workflow_level record.
     * Ensures returned ID always points to public.employees(id) to satisfy workflow_instances FK.
     */
    private static async resolveApproverFromLevel(
        level: any,
        requesterEmpId: string,
        companyId?: string
    ): Promise<string | null> {
        if (!level?.approver_ids || level.approver_ids.length === 0) return null;

        if (level.approver_type === 'USER') {
            for (const uid of level.approver_ids) {
                const resolvedEmpId = (await this.resolveEmployeeId(companyId, uid)) || uid;
                if (resolvedEmpId && resolvedEmpId !== requesterEmpId) return resolvedEmpId;
            }
            return null;
        }

        if (level.approver_type === 'ROLE') {
            let roleQuery = (supabase as any)
                .from('user_company_access')
                .select('user_id')
                .in('role_id', level.approver_ids)
                .eq('status', 'active');
            if (companyId) roleQuery = roleQuery.eq('company_id', companyId);

            const { data: usersWithRole } = await roleQuery;
            if (!usersWithRole || usersWithRole.length === 0) return null;

            for (const u of usersWithRole) {
                const resolvedEmpId = await this.resolveEmployeeId(companyId, u.user_id);
                if (resolvedEmpId && resolvedEmpId !== requesterEmpId) return resolvedEmpId;
            }
            return null;
        }

        return null;
    }

    /**
     * Start a new workflow for an entity (Leave Request, Missed Punch, Overtime Request, etc.)
     */
    static async startWorkflow(
        companyId: string,
        triggerType: string,
        entityId: string,
        requesterId: string,
        module: string
    ) {
        const canonicalRequesterId = (await this.resolveEmployeeId(companyId, requesterId)) || requesterId;

        const { data: workflow } = await supabase
            .from('workflows')
            .select('id')
            .eq('company_id', companyId)
            .eq('trigger_type', triggerType)
            .eq('is_active', true)
            .limit(1)
            .maybeSingle();

        let initialApprover: string | null = null;
        let firstStepId: string | null = null;
        let currentLevelOrder = 1;
        let totalLevels = 1;

        if (workflow) {
            const levelResult = await this.resolveApproverFromLevels(workflow.id, canonicalRequesterId, companyId);
            if (levelResult.approverId) {
                initialApprover = levelResult.approverId;
                currentLevelOrder = levelResult.levelOrder || 1;
                totalLevels = levelResult.totalLevels || 1;
            }
        }

        if (!initialApprover) {
            const approvers = await this.getEmployeeApprovers(companyId, canonicalRequesterId, triggerType);
            const activeChain = [approvers.level1, approvers.level2, approvers.level3].filter(Boolean) as string[];
            initialApprover = activeChain[0] || null;
            totalLevels = Math.max(1, activeChain.length);

            if (workflow) {
                const { data: step } = await supabase
                    .from('workflow_steps')
                    .select('id')
                    .eq('workflow_id', workflow.id)
                    .order('step_order', { ascending: true })
                    .limit(1)
                    .maybeSingle();
                firstStepId = step?.id || null;
            }
        }

        const { data: instance, error } = await (supabase as any)
            .from('workflow_instances')
            .insert([
                {
                    company_id: companyId,
                    workflow_id: workflow?.id || null,
                    module,
                    trigger_type: triggerType,
                    entity_id: entityId,
                    current_step_id: firstStepId,
                    current_level_order: currentLevelOrder,
                    total_levels: totalLevels,
                    status: initialApprover ? 'PENDING' : 'APPROVED',
                    requester_id: canonicalRequesterId,
                    assigned_to_user_id: initialApprover,
                },
            ])
            .select()
            .single();

        if (error) {
            console.error('Error creating workflow instance:', error);
            throw error;
        }

        // Initial submission log so timelines always show Submitted -> Level 1 -> ...
        await (supabase as any).from('workflow_action_logs').insert([
            {
                instance_id: instance.id,
                step_id: firstStepId,
                step_order: 0,
                actor_id: canonicalRequesterId,
                action: 'SUBMIT',
                comment: 'Submitted application',
            },
        ]);

        if (!initialApprover) {
            await this.finalizeEntity(triggerType, entityId, 'APPROVED', {
                actorEmpId: canonicalRequesterId,
            });
            await dispatchNotificationEvent({
                companyId,
                eventType: 'WORKFLOW_APPROVED',
                module,
                entityType: triggerType,
                entityId,
                recipientEmployeeId: canonicalRequesterId,
                title: `${triggerType.replace(/_/g, ' ')} Auto-Approved`,
                message: 'Your request was automatically approved because no intermediate approval levels are configured.',
                notificationType: 'SUCCESS',
                link: '/essp',
                idempotencySuffix: `auto-approved:${instance.id}`,
            });
        } else {
            await dispatchNotificationEvent({
                companyId,
                eventType: 'WORKFLOW_PENDING_APPROVAL',
                module,
                entityType: triggerType,
                entityId,
                recipientEmployeeId: initialApprover,
                title: `Approval Required: ${triggerType.replace(/_/g, ' ')}`,
                message: `A new ${triggerType.replace(/_/g, ' ').toLowerCase()} requires your Level ${currentLevelOrder} review.`,
                notificationType: 'INFO',
                link: '/essp',
                idempotencySuffix: `submit:${instance.id}:L${currentLevelOrder}:${initialApprover}`,
            });
        }

        return instance;
    }

    /**
     * Fetch pending approvals for a specific employee/user.
     * Always enforces non-self-approval (requester_id !== actorEmpId).
     */
    static async getMyApprovals(userId: string, companyId?: string, isHRorAdmin: boolean = false) {
        const actorEmpId = await this.resolveEmployeeId(companyId, userId);

        let query = supabase
            .from('workflow_instances')
            .select(
                `
                *,
                workflow:workflows(name),
                requester:employees!requester_id(id, name, profile_photo_url, designation, department)
            `
            )
            .eq('status', 'PENDING');

        if (companyId) {
            query = query.eq('company_id', companyId);
        }

        if (!isHRorAdmin) {
            const matchIds = Array.from(new Set([actorEmpId, userId].filter(Boolean) as string[]));
            query = query.or(matchIds.map((id) => `assigned_to_user_id.eq.${id}`).join(','));
        }

        if (actorEmpId) {
            query = query.neq('requester_id', actorEmpId);
        }

        const { data: requests, error } = await query.order('created_at', { ascending: false });

        if (error) {
            console.error('Error fetching approvals:', error);
            throw error;
        }

        if (!requests || requests.length === 0) return [];

        const detailsByKey = await this.fetchEntityDetailsBatch(requests);
        return requests
            .filter((req: any) => !actorEmpId || req.requester_id !== actorEmpId)
            .map((req: any) => ({
                ...req,
                entity_details: detailsByKey.get(`${req.trigger_type}:${req.entity_id}`) ?? null,
            }));
    }

    private static formatEntityDetails(
        triggerType: string,
        data: any,
        overtimeEmpMap?: Map<string, string>
    ): any {
        if (!data) return null;

        if (triggerType === 'LEAVE_REQUEST') {
            return {
                reason: data.reason,
                start_date: data.start_date,
                end_date: data.end_date,
                type_label: data.leave_type?.name || data.type || 'Leave',
                status: data.status,
            };
        } else if (triggerType === 'RESIGNATION') {
            return {
                reason: data.reason_text,
                type_label: data.reason_category || 'Resignation',
                proposed_last_working_date: data.proposed_last_working_date,
                status: data.status,
            };
        } else if (triggerType === 'MISSED_PUNCH') {
            return {
                reason: data.reason,
                request_date: data.request_date,
                punch_type: String(data.punch_type || '').toLowerCase() === 'check_in' ? 'Check In' : 'Check Out',
                requested_time: data.requested_time,
                type_label: 'Missed Punch',
                status: data.status,
            };
        } else if (triggerType === 'SUPPORT_TICKET') {
            return {
                reason: data.description,
                subject: data.subject,
                category: data.category,
                priority: data.priority,
                type_label: data.category || 'Support Ticket',
                status: data.status,
            };
        } else if (triggerType === 'PRO_SERVICE_REQUEST' || triggerType === 'PRO') {
            return {
                reason: data.remarks || data.title,
                subject: data.title,
                applicant_name: data.applicant?.name,
                service_category: data.service_category || data.application_type,
                qid_number: data.qid_number,
                passport_number: data.passport_number,
                urgent: data.urgent_flag,
                type_label: data.application_type || 'PRO Service',
                status: data.status,
            };
        } else if (triggerType === 'EXPENSE_CLAIM') {
            return {
                reason: data.description || data.reason,
                type_label: 'Expense Claim',
                amount: data.amount,
                status: data.status,
            };
        } else if (triggerType === 'OVERTIME_REQUEST') {
            return {
                reason: data.reason,
                request_date: data.request_date,
                ot_hours: data.ot_hours,
                approved_hours: data.approved_hours,
                employee_name: overtimeEmpMap?.get(data.employee_id) ?? data.employee?.name,
                type_label: 'Overtime Request',
                status: data.status,
            };
        } else if (triggerType === 'TECHNICAL_PROPOSAL' || triggerType === 'COMMERCIAL_PROPOSAL') {
            return {
                reason: data.remarks || data.title,
                subject: data.title,
                proposal_type: data.proposal_type,
                client_name: data.client?.name,
                rfq_reference: data.rfq_reference,
                currency: data.currency,
                submission_deadline: data.submission_deadline,
                current_revision: data.current_revision,
                type_label: data.proposal_type === 'TECHNICAL' ? 'Technical Proposal' : 'Commercial Proposal',
                status: data.status,
            };
        } else if (triggerType === 'PROJECT_APPROVAL') {
            return {
                reason: data.remarks || data.name,
                subject: data.name,
                client_name: data.client?.name,
                lpo_number: data.lpo_number,
                lpo_cost: data.lpo_cost,
                project_manager: data.project_manager?.name,
                start_date: data.start_date,
                end_date: data.end_date,
                type_label: 'Project Approval',
                status: data.status,
            };
        } else if (triggerType === 'PROJECT_COMPLETION') {
            return {
                reason: data.completion_summary,
                subject: `Completion: ${data.project?.name || 'Project'}`,
                project_name: data.project?.name,
                client_name: data.project?.client?.name,
                actual_completion_date: data.actual_completion_date,
                final_completion_pct: data.final_completion_pct,
                outstanding_work: data.outstanding_work,
                type_label: 'Project Completion',
                status: data.status,
            };
        }
        return null;
    }

    private static async fetchEntityDetailsBatch(
        requests: Array<{ trigger_type: string; entity_id: string }>
    ): Promise<Map<string, any>> {
        const resultMap = new Map<string, any>();
        const groups = new Map<string, Array<{ trigger_type: string; entity_id: string }>>();

        const resolveBucket = (triggerType: string) => {
            if (triggerType === 'PRO_SERVICE_REQUEST' || triggerType === 'PRO') return 'PRO_GROUP';
            if (triggerType === 'TECHNICAL_PROPOSAL' || triggerType === 'COMMERCIAL_PROPOSAL') return 'PROPOSAL_GROUP';
            return triggerType;
        };

        for (const req of requests) {
            if (!req.entity_id || !req.trigger_type) continue;
            const bucket = resolveBucket(req.trigger_type);
            const list = groups.get(bucket) || [];
            list.push(req);
            groups.set(bucket, list);
        }

        const querySpec: Record<string, { table: string; select: string }> = {
            LEAVE_REQUEST: { table: 'leaves', select: '*, leave_type:leave_type_id(name)' },
            RESIGNATION: { table: 'resignations', select: '*' },
            MISSED_PUNCH: { table: 'missed_punch_requests', select: '*' },
            SUPPORT_TICKET: { table: 'tickets', select: '*' },
            PRO_GROUP: { table: 'pro_applications', select: '*, applicant:employees!applicant_employee_id(name)' },
            EXPENSE_CLAIM: { table: 'expenses', select: '*' },
            OVERTIME_REQUEST: { table: 'overtime_requests', select: '*' },
            PROPOSAL_GROUP: { table: 'project_proposals', select: '*, client:client_id(name), first_reviewer:first_reviewer_id(name)' },
            PROJECT_APPROVAL: { table: 'pm_projects', select: '*, client:client_id(name), project_manager:project_manager_id(name)' },
            PROJECT_COMPLETION: { table: 'project_completion_requests', select: '*, project:project_id(name, client:client_id(name))' },
        };

        await Promise.all(
            Array.from(groups.entries()).map(async ([bucket, bucketRequests]) => {
                const spec = querySpec[bucket];
                if (!spec) return;
                const ids = Array.from(new Set(bucketRequests.map((r) => r.entity_id)));
                if (ids.length === 0) return;

                try {
                    const { data, error } = await (supabase as any)
                        .from(spec.table)
                        .select(spec.select)
                        .in('id', ids);

                    if (error || !data) return;

                    let overtimeEmpMap: Map<string, string> | undefined;
                    if (bucket === 'OVERTIME_REQUEST') {
                        const empIds = Array.from(new Set(data.map((row: any) => row.employee_id).filter(Boolean)));
                        if (empIds.length > 0) {
                            const { data: empRows } = await (supabase as any)
                                .from('employees')
                                .select('id, name')
                                .in('id', empIds);
                            if (empRows) {
                                overtimeEmpMap = new Map(empRows.map((e: any) => [e.id, e.name]));
                            }
                        }
                    }

                    const rowsById = new Map<string, any>(data.map((row: any) => [row.id, row]));
                    for (const req of bucketRequests) {
                        const row = rowsById.get(req.entity_id);
                        if (row) {
                            resultMap.set(
                                `${req.trigger_type}:${req.entity_id}`,
                                this.formatEntityDetails(req.trigger_type, row, overtimeEmpMap)
                            );
                        }
                    }
                } catch {
                    // Preserve resilience per bucket
                }
            })
        );

        return resultMap;
    }

    private static async assertCanAct(
        instance: any,
        actorId: string,
        allowAdminOverride = false
    ): Promise<string> {
        const actorEmpId = (await this.resolveEmployeeId(instance.company_id, actorId)) || actorId;
        if (actorEmpId === instance.requester_id || actorId === instance.requester_id) {
            throw new Error('Self-approval or self-rejection is not permitted.');
        }
        const isAssigned =
            instance.assigned_to_user_id === actorEmpId ||
            instance.assigned_to_user_id === actorId;
        if (!isAssigned && !allowAdminOverride) {
            throw new Error('You are not the assigned approver for the current approval level.');
        }
        return actorEmpId;
    }

    /**
     * Process an Approval & Route to Next Approver Level.
     */
    static async approve(
        instanceId: string,
        actorId: string,
        comment?: string,
        options?: ApprovalActionOptions
    ) {
        const { data: instance } = await supabase
            .from('workflow_instances')
            .select('*')
            .eq('id', instanceId)
            .single();
        if (!instance) throw new Error('Workflow instance not found');
        if (instance.status !== 'PENDING') {
            throw new Error(`Workflow is already ${instance.status}.`);
        }

        const actorEmpId = await this.assertCanAct(instance, actorId, options?.allowAdminOverride);
        const currentOrder = Number((instance as any).current_level_order || 1);

        await (supabase as any).from('workflow_action_logs').insert([
            {
                instance_id: instanceId,
                step_id: instance.current_step_id,
                step_order: currentOrder,
                actor_id: actorEmpId,
                action: 'APPROVE',
                comment: comment || null,
            },
        ]);

        // Try workflow_levels first when workflow_id is linked and has configured levels
        let handledByLevels = false;
        if (instance.workflow_id) {
            handledByLevels = await this.advanceThroughLevels(instance, instanceId, actorEmpId, comment, options);
        }

        if (!handledByLevels) {
            const approvers = await this.getEmployeeApprovers(
                instance.company_id,
                instance.requester_id,
                instance.trigger_type
            );
            const chain = [approvers.level1, approvers.level2, approvers.level3].filter(Boolean) as string[];
            const currentIdx = chain.indexOf(instance.assigned_to_user_id);
            const nextIdx = currentIdx >= 0 ? currentIdx + 1 : currentOrder;
            const nextApprover = nextIdx < chain.length ? chain[nextIdx] : null;

            if (nextApprover) {
                await (supabase as any)
                    .from('workflow_instances')
                    .update({
                        assigned_to_user_id: nextApprover,
                        current_level_order: nextIdx + 1,
                        total_levels: chain.length,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', instanceId);

                if (instance.trigger_type === 'LEAVE_REQUEST') {
                    if (currentIdx === 0 || currentOrder === 1) {
                        await supabase.from('leaves').update({ level1_status: 'Approved' }).eq('id', instance.entity_id);
                    } else if (currentIdx === 1 || currentOrder === 2) {
                        await supabase.from('leaves').update({ level2_status: 'Approved' }).eq('id', instance.entity_id);
                    }
                }

                await dispatchNotificationEvent({
                    companyId: instance.company_id,
                    eventType: 'WORKFLOW_PENDING_APPROVAL',
                    module: instance.module || 'HRMS',
                    entityType: instance.trigger_type,
                    entityId: instance.entity_id,
                    recipientEmployeeId: nextApprover,
                    title: `Level ${nextIdx + 1} Approval Required`,
                    message: `Level ${currentOrder} approved. A ${instance.trigger_type.replace(/_/g, ' ').toLowerCase()} now awaits your review.`,
                    notificationType: 'INFO',
                    link: '/essp',
                    variables: { remarks: comment || '' },
                    idempotencySuffix: `advance:${instanceId}:L${nextIdx + 1}:${nextApprover}`,
                });
            } else {
                await (supabase as any)
                    .from('workflow_instances')
                    .update({
                        status: 'APPROVED',
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', instanceId);

                await this.finalizeEntity(instance.trigger_type, instance.entity_id, 'APPROVED', {
                    actorEmpId,
                    approvedHours: options?.approvedHours,
                    comment,
                });

                await dispatchNotificationEvent({
                    companyId: instance.company_id,
                    eventType: 'WORKFLOW_APPROVED',
                    module: instance.module || 'HRMS',
                    entityType: instance.trigger_type,
                    entityId: instance.entity_id,
                    recipientEmployeeId: instance.requester_id,
                    title: `${instance.trigger_type.replace(/_/g, ' ')} Approved`,
                    message: 'Your application has received final approval.',
                    notificationType: 'SUCCESS',
                    link: '/essp',
                    variables: { status: 'Approved', remarks: comment || '' },
                    idempotencySuffix: `final-approved:${instanceId}`,
                });
            }
        }
    }

    private static async advanceThroughLevels(
        instance: any,
        instanceId: string,
        actorEmpId: string,
        comment?: string,
        options?: ApprovalActionOptions
    ): Promise<boolean> {
        const { data: levels } = await (supabase as any)
            .from('workflow_levels')
            .select('*')
            .eq('workflow_id', instance.workflow_id)
            .order('level_order', { ascending: true });

        if (!levels || levels.length === 0) return false;

        const currentOrder = Number(instance.current_level_order || 1);
        const currentIdx = Math.max(0, levels.findIndex((l: any) => Number(l.level_order) === currentOrder));
        const nextIdx = currentIdx + 1;

        if (nextIdx < levels.length) {
            const nextLevel = levels[nextIdx];
            const nextApprover = await this.resolveApproverFromLevel(nextLevel, instance.requester_id, instance.company_id);

            if (nextApprover) {
                await (supabase as any)
                    .from('workflow_instances')
                    .update({
                        assigned_to_user_id: nextApprover,
                        current_level_order: Number(nextLevel.level_order || nextIdx + 1),
                        total_levels: levels.length,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', instanceId);

                if (instance.trigger_type === 'LEAVE_REQUEST') {
                    if (currentIdx === 0) {
                        await supabase.from('leaves').update({ level1_status: 'Approved' }).eq('id', instance.entity_id);
                    } else if (currentIdx === 1) {
                        await supabase.from('leaves').update({ level2_status: 'Approved' }).eq('id', instance.entity_id);
                    }
                }

                await dispatchNotificationEvent({
                    companyId: instance.company_id,
                    eventType: 'WORKFLOW_PENDING_APPROVAL',
                    module: instance.module || 'HRMS',
                    entityType: instance.trigger_type,
                    entityId: instance.entity_id,
                    recipientEmployeeId: nextApprover,
                    title: `Level ${nextIdx + 1} Approval Required`,
                    message: `Level ${currentOrder} approved. A request now awaits your review.`,
                    notificationType: 'INFO',
                    link: '/essp',
                    variables: { remarks: comment || '' },
                    idempotencySuffix: `level:${instanceId}:L${nextIdx + 1}:${nextApprover}`,
                });
                return true;
            }
        }

        await (supabase as any)
            .from('workflow_instances')
            .update({
                status: 'APPROVED',
                updated_at: new Date().toISOString(),
            })
            .eq('id', instanceId);

        await this.finalizeEntity(instance.trigger_type, instance.entity_id, 'APPROVED', {
            actorEmpId,
            approvedHours: options?.approvedHours,
            comment,
        });

        await dispatchNotificationEvent({
            companyId: instance.company_id,
            eventType: 'WORKFLOW_APPROVED',
            module: instance.module || 'HRMS',
            entityType: instance.trigger_type,
            entityId: instance.entity_id,
            recipientEmployeeId: instance.requester_id,
            title: `${instance.trigger_type.replace(/_/g, ' ')} Approved`,
            message: 'Your application has received final approval.',
            notificationType: 'SUCCESS',
            link: '/essp',
            variables: { status: 'Approved', remarks: comment || '' },
            idempotencySuffix: `level-final:${instanceId}`,
        });

        return true;
    }

    /**
     * Process a Rejection
     */
    static async reject(
        instanceId: string,
        actorId: string,
        comment?: string,
        options?: ApprovalActionOptions
    ) {
        const { data: instance } = await supabase
            .from('workflow_instances')
            .select('*')
            .eq('id', instanceId)
            .single();
        if (!instance) throw new Error('Workflow instance not found');
        if (instance.status !== 'PENDING') {
            throw new Error(`Workflow is already ${instance.status}.`);
        }

        const actorEmpId = await this.assertCanAct(instance, actorId, options?.allowAdminOverride);
        const currentOrder = Number((instance as any).current_level_order || 1);

        await (supabase as any).from('workflow_action_logs').insert([
            {
                instance_id: instanceId,
                step_id: instance.current_step_id,
                step_order: currentOrder,
                actor_id: actorEmpId,
                action: 'REJECT',
                comment: comment || null,
            },
        ]);

        await supabase
            .from('workflow_instances')
            .update({
                status: 'REJECTED',
                updated_at: new Date().toISOString(),
            })
            .eq('id', instanceId);

        await this.finalizeEntity(instance.trigger_type, instance.entity_id, 'REJECTED', {
            actorEmpId,
            comment,
        });

        await dispatchNotificationEvent({
            companyId: instance.company_id,
            eventType: 'WORKFLOW_REJECTED',
            module: instance.module || 'HRMS',
            entityType: instance.trigger_type,
            entityId: instance.entity_id,
            recipientEmployeeId: instance.requester_id,
            title: `${instance.trigger_type.replace(/_/g, ' ')} Rejected`,
            message: comment ? `Your request was rejected: ${comment}` : 'Your request was rejected.',
            notificationType: 'ERROR',
            link: '/essp',
            variables: { status: 'Rejected', remarks: comment || '' },
            idempotencySuffix: `rejected:${instanceId}`,
        });
    }

    /**
     * Return a pending request back to employee for correction & resubmission.
     */
    static async returnForCorrection(
        instanceId: string,
        actorId: string,
        reason: string,
        options?: ApprovalActionOptions
    ) {
        if (!reason || !reason.trim()) {
            throw new Error('A clear reason is required when returning a request for correction.');
        }

        const { data: instance } = await supabase
            .from('workflow_instances')
            .select('*')
            .eq('id', instanceId)
            .single();
        if (!instance) throw new Error('Workflow instance not found');
        if (instance.status !== 'PENDING') {
            throw new Error(`Workflow is already ${instance.status}.`);
        }

        const actorEmpId = await this.assertCanAct(instance, actorId, options?.allowAdminOverride);
        const currentOrder = Number((instance as any).current_level_order || 1);
        const nowIso = new Date().toISOString();

        await (supabase as any).from('workflow_action_logs').insert([
            {
                instance_id: instanceId,
                step_id: instance.current_step_id,
                step_order: currentOrder,
                actor_id: actorEmpId,
                action: 'RETURN_FOR_CORRECTION',
                comment: reason.trim(),
            },
        ]);

        await (supabase as any)
            .from('workflow_instances')
            .update({
                status: 'RETURNED',
                returned_reason: reason.trim(),
                updated_at: nowIso,
            })
            .eq('id', instanceId);

        if (instance.trigger_type === 'MISSED_PUNCH') {
            await (supabase as any)
                .from('missed_punch_requests')
                .update({
                    status: 'Returned for Correction',
                    returned_reason: reason.trim(),
                    review_notes: reason.trim(),
                    reviewed_by: actorEmpId,
                    reviewed_at: nowIso,
                })
                .eq('id', instance.entity_id);
        } else if (instance.trigger_type === 'OVERTIME_REQUEST') {
            await (supabase as any)
                .from('overtime_requests')
                .update({
                    status: 'Returned for Correction',
                    returned_reason: reason.trim(),
                    review_notes: reason.trim(),
                    reviewed_by: actorEmpId,
                    reviewed_at: nowIso,
                })
                .eq('id', instance.entity_id);
        } else if (instance.trigger_type === 'LEAVE_REQUEST') {
            await (supabase as any)
                .from('leaves')
                .update({
                    status: 'Returned for Correction',
                    returned_reason: reason.trim(),
                    manager_comment: reason.trim(),
                })
                .eq('id', instance.entity_id);
        }

        await dispatchNotificationEvent({
            companyId: instance.company_id,
            eventType: 'WORKFLOW_RETURNED',
            module: instance.module || 'HRMS',
            entityType: instance.trigger_type,
            entityId: instance.entity_id,
            recipientEmployeeId: instance.requester_id,
            title: `${instance.trigger_type.replace(/_/g, ' ')} Returned for Correction`,
            message: `Please update and resubmit your application. Reason: ${reason.trim()}`,
            notificationType: 'WARNING',
            link: '/essp',
            variables: { status: 'Returned for Correction', remarks: reason.trim() },
            idempotencySuffix: `returned:${instanceId}:${nowIso}`,
        });
    }

    /**
     * Cancel / withdraw an employee's pending or returned application.
     */
    static async cancel(
        companyId: string,
        triggerType: 'MISSED_PUNCH' | 'OVERTIME_REQUEST' | 'LEAVE_REQUEST',
        entityId: string,
        actorId: string,
        reason?: string
    ) {
        const table =
            triggerType === 'MISSED_PUNCH'
                ? 'missed_punch_requests'
                : triggerType === 'OVERTIME_REQUEST'
                ? 'overtime_requests'
                : 'leaves';

        const { data: row } = await (supabase as any).from(table).select('*').eq('id', entityId).single();
        if (!row) throw new Error('Application not found.');
        if (!['Pending', 'Returned for Correction'].includes(row.status)) {
            throw new Error(`Cannot cancel a request with status "${row.status}".`);
        }

        const actorEmpId = (await this.resolveEmployeeId(companyId, actorId)) || actorId;
        if (row.employee_id !== actorEmpId && row.employee_id !== actorId) {
            throw new Error('Only the applicant can cancel this application.');
        }

        const nowIso = new Date().toISOString();
        await (supabase as any)
            .from(table)
            .update({
                status: 'Cancelled',
                cancelled_at: nowIso,
            })
            .eq('id', entityId);

        const { data: inst } = await (supabase as any)
            .from('workflow_instances')
            .select('id, current_step_id, current_level_order, assigned_to_user_id')
            .eq('entity_id', entityId)
            .eq('trigger_type', triggerType)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (inst) {
            await (supabase as any)
                .from('workflow_instances')
                .update({
                    status: 'CANCELLED',
                    cancelled_at: nowIso,
                    updated_at: nowIso,
                })
                .eq('id', inst.id);

            await (supabase as any).from('workflow_action_logs').insert([
                {
                    instance_id: inst.id,
                    step_id: inst.current_step_id,
                    step_order: inst.current_level_order || 1,
                    actor_id: actorEmpId,
                    action: 'CANCEL',
                    comment: reason || 'Cancelled by applicant',
                },
            ]);
        }
    }

    /**
     * Edit & Resubmit an application that was Returned for Correction.
     */
    static async resubmit(
        companyId: string,
        triggerType: 'MISSED_PUNCH' | 'OVERTIME_REQUEST' | 'LEAVE_REQUEST',
        entityId: string,
        actorId: string,
        updates: Record<string, any>,
        resubmitComment?: string
    ) {
        const table =
            triggerType === 'MISSED_PUNCH'
                ? 'missed_punch_requests'
                : triggerType === 'OVERTIME_REQUEST'
                ? 'overtime_requests'
                : 'leaves';

        const { data: row } = await (supabase as any).from(table).select('*').eq('id', entityId).single();
        if (!row) throw new Error('Application not found.');
        if (row.status !== 'Returned for Correction') {
            throw new Error('Only applications marked "Returned for Correction" can be edited and resubmitted.');
        }

        const actorEmpId = (await this.resolveEmployeeId(companyId, actorId)) || actorId;
        if (row.employee_id !== actorEmpId && row.employee_id !== actorId) {
            throw new Error('Only the applicant can resubmit this application.');
        }

        const targetDate = updates.request_date || row.request_date || updates.start_date || row.start_date;
        if (targetDate) {
            const lockState = await this.checkDateLockState(companyId, targetDate);
            if (lockState.is_locked) {
                throw new Error('This attendance period or payroll run is locked. Resubmission is blocked.');
            }
        }

        const nowIso = new Date().toISOString();
        const entityPayload: Record<string, any> = {
            ...updates,
            status: 'Pending',
            returned_reason: null,
            resubmitted_at: nowIso,
        };
        if (triggerType === 'LEAVE_REQUEST') {
            entityPayload.level1_status = 'Pending';
            entityPayload.level2_status = 'Pending';
        }

        const { error: updErr } = await (supabase as any).from(table).update(entityPayload).eq('id', entityId);
        if (updErr) throw updErr;

        const { data: inst } = await (supabase as any)
            .from('workflow_instances')
            .select('*')
            .eq('entity_id', entityId)
            .eq('trigger_type', triggerType)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (!inst) {
            await this.startWorkflow(companyId, triggerType, entityId, actorEmpId, 'HRMS');
            return;
        }

        const approvers = await this.getEmployeeApprovers(companyId, actorEmpId, triggerType);
        const firstApprover = approvers.level1 || approvers.level2 || approvers.level3 || inst.assigned_to_user_id;

        await (supabase as any)
            .from('workflow_instances')
            .update({
                status: 'PENDING',
                current_level_order: 1,
                assigned_to_user_id: firstApprover,
                returned_reason: null,
                updated_at: nowIso,
            })
            .eq('id', inst.id);

        await (supabase as any).from('workflow_action_logs').insert([
            {
                instance_id: inst.id,
                step_id: inst.current_step_id,
                step_order: 0,
                actor_id: actorEmpId,
                action: 'RESUBMIT',
                comment: resubmitComment || 'Updated and resubmitted after correction',
            },
        ]);

        if (firstApprover) {
            await dispatchNotificationEvent({
                companyId,
                eventType: 'WORKFLOW_PENDING_APPROVAL',
                module: 'HRMS',
                entityType: triggerType,
                entityId,
                recipientEmployeeId: firstApprover,
                title: `Resubmitted for Approval: ${triggerType.replace(/_/g, ' ')}`,
                message: 'An employee updated and resubmitted their returned application for your review.',
                notificationType: 'INFO',
                link: '/essp',
                variables: { remarks: resubmitComment || '' },
                idempotencySuffix: `resubmit:${inst.id}:${nowIso}`,
            });
        }
    }

    /**
     * Update the entity record status after workflow completes, strictly respecting Month Lock / Payroll Finalization.
     */
    public static async finalizeEntity(
        type: string,
        entityId: string,
        status: string,
        extra?: { actorEmpId?: string; approvedHours?: number; comment?: string }
    ) {
        const dbStatus = status === 'APPROVED' ? 'Approved' : status === 'REJECTED' ? 'Rejected' : status;
        const nowIso = new Date().toISOString();

        if (type === 'LEAVE_REQUEST') {
            const { data: leaveRow } = await (supabase as any)
                .from('leaves')
                .select('company_id, start_date')
                .eq('id', entityId)
                .maybeSingle();

            let syncStatus = dbStatus === 'Approved' ? 'SYNCED' : 'NOT_REQUIRED';
            let syncNote: string | null = null;
            if (dbStatus === 'Approved' && leaveRow?.company_id && leaveRow?.start_date) {
                const lockState = await this.checkDateLockState(leaveRow.company_id, leaveRow.start_date);
                if (lockState.is_locked) {
                    syncStatus = 'PENDING_AUTHORIZED_CORRECTION';
                    syncNote = 'Leave approved; attendance/payroll month is locked. Pending authorized correction.';
                }
            }

            await (supabase as any)
                .from('leaves')
                .update({
                    status: dbStatus,
                    level1_status: dbStatus,
                    level2_status: dbStatus,
                    approved_by: extra?.actorEmpId || null,
                    manager_comment: extra?.comment || undefined,
                    attendance_sync_status: syncStatus,
                    attendance_sync_note: syncNote,
                })
                .eq('id', entityId);
        } else if (type === 'RESIGNATION') {
            await supabase
                .from('resignations')
                .update({
                    status: dbStatus,
                    exit_status: dbStatus,
                })
                .eq('id', entityId);
        } else if (type === 'EXPENSE_CLAIM') {
            await (supabase as any)
                .from('expenses')
                .update({
                    status: dbStatus,
                })
                .eq('id', entityId);
        } else if (type === 'MISSED_PUNCH') {
            const { data: mpReq } = await (supabase as any)
                .from('missed_punch_requests')
                .select('*')
                .eq('id', entityId)
                .maybeSingle();

            if (status?.toUpperCase() === 'APPROVED' || dbStatus === 'Approved') {
                if (mpReq && mpReq.employee_id && mpReq.request_date) {
                    const lockState = await this.checkDateLockState(mpReq.company_id, mpReq.request_date);
                    if (lockState.is_locked) {
                        // Never mutate locked attendance or raise unhandled trigger errors!
                        await (supabase as any)
                            .from('missed_punch_requests')
                            .update({
                                status: dbStatus,
                                reviewed_by: extra?.actorEmpId || null,
                                reviewed_at: nowIso,
                                review_notes: extra?.comment || null,
                                attendance_sync_status: 'PENDING_AUTHORIZED_CORRECTION',
                                attendance_sync_note: 'Approved after month/payroll lock. Attendance update requires authorized reopening.',
                            })
                            .eq('id', entityId);
                        return;
                    }

                    const reqTime = mpReq.requested_time || nowIso;
                    const normalizedPunchType = String(mpReq.punch_type || '').toLowerCase();
                    const { data: existingAtt } = await (supabase as any)
                        .from('attendance')
                        .select('id, check_in, check_out')
                        .eq('employee_id', mpReq.employee_id)
                        .eq('date', mpReq.request_date)
                        .maybeSingle();

                    let syncOk = true;
                    let syncErrMsg: string | null = null;

                    if (existingAtt) {
                        const updatePayload: any = {
                            source: 'missed_punch_approval',
                            edit_reason: 'Approved Missed Punch',
                        };
                        if (normalizedPunchType === 'check_in') {
                            updatePayload.check_in = reqTime;
                        } else {
                            updatePayload.check_out = reqTime;
                        }

                        const cin =
                            normalizedPunchType === 'check_in'
                                ? new Date(reqTime)
                                : existingAtt.check_in
                                ? new Date(existingAtt.check_in)
                                : null;
                        const cout =
                            normalizedPunchType === 'check_out'
                                ? new Date(reqTime)
                                : existingAtt.check_out
                                ? new Date(existingAtt.check_out)
                                : null;

                        if (cin && cout && !isNaN(cin.getTime()) && !isNaN(cout.getTime())) {
                            let diffMs = cout.getTime() - cin.getTime();
                            if (diffMs < 0 && Math.abs(diffMs) < 24 * 60 * 60 * 1000) {
                                const coutNextDay = new Date(cout.getTime() + 24 * 60 * 60 * 1000);
                                const adjustedDiffMs = coutNextDay.getTime() - cin.getTime();
                                if (adjustedDiffMs > 0 && adjustedDiffMs <= 16 * 60 * 60 * 1000) {
                                    diffMs = adjustedDiffMs;
                                    updatePayload.check_out = coutNextDay.toISOString();
                                }
                            }
                            if (diffMs < 0) {
                                updatePayload.total_hours = 0;
                                updatePayload.status = 'Missing Punch';
                            } else {
                                updatePayload.total_hours = Math.min(16, parseFloat((diffMs / (1000 * 60 * 60)).toFixed(2)));
                                updatePayload.status = 'Present';
                            }
                        }

                        const { error: updErr } = await (supabase as any)
                            .from('attendance')
                            .update(updatePayload)
                            .eq('id', existingAtt.id);
                        if (updErr) {
                            syncOk = false;
                            syncErrMsg = updErr.message;
                        }
                    } else {
                        const insertPayload: any = {
                            company_id: mpReq.company_id,
                            employee_id: mpReq.employee_id,
                            date: mpReq.request_date,
                            status: 'Present',
                            source: 'missed_punch_approval',
                            punch_method: 'ONLINE',
                            edit_reason: 'Approved Missed Punch',
                        };
                        if (normalizedPunchType === 'check_in') {
                            insertPayload.check_in = reqTime;
                        } else {
                            insertPayload.check_out = reqTime;
                        }
                        const { error: insErr } = await (supabase as any)
                            .from('attendance')
                            .upsert([insertPayload], { onConflict: 'employee_id,date' });
                        if (insErr) {
                            syncOk = false;
                            syncErrMsg = insErr.message;
                        }
                    }

                    if (syncOk) {
                        await (supabase as any)
                            .from('missed_punch_requests')
                            .update({
                                status: dbStatus,
                                reviewed_by: extra?.actorEmpId || null,
                                reviewed_at: nowIso,
                                review_notes: extra?.comment || null,
                                attendance_sync_status: 'SYNCED',
                                attendance_sync_note: null,
                            })
                            .eq('id', entityId);

                        if (mpReq.company_id) {
                            await (supabase as any).rpc('rpc_recalculate_attendance_shift_rules', {
                                p_company_id: mpReq.company_id,
                                p_start_date: mpReq.request_date,
                                p_end_date: mpReq.request_date,
                            });
                        }

                        // Ensure approved missed-punch day always reads Present with 0 late even if single punch
                        await (supabase as any)
                            .from('attendance')
                            .update({
                                status: 'Present',
                                late_minutes: 0,
                                early_minutes: 0,
                            })
                            .eq('employee_id', mpReq.employee_id)
                            .eq('date', mpReq.request_date);
                    } else {
                        await (supabase as any)
                            .from('missed_punch_requests')
                            .update({
                                status: dbStatus,
                                reviewed_by: extra?.actorEmpId || null,
                                reviewed_at: nowIso,
                                review_notes: extra?.comment || null,
                                attendance_sync_status: 'PENDING_AUTHORIZED_CORRECTION',
                                attendance_sync_note:
                                    syncErrMsg || 'Attendance sync deferred for authorized review.',
                            })
                            .eq('id', entityId);
                    }
                }
            } else {
                await (supabase as any)
                    .from('missed_punch_requests')
                    .update({
                        status: dbStatus,
                        reviewed_by: extra?.actorEmpId || null,
                        reviewed_at: nowIso,
                        review_notes: extra?.comment || null,
                        attendance_sync_status: 'NOT_REQUIRED',
                    })
                    .eq('id', entityId);
            }
        } else if (type === 'SUPPORT_TICKET') {
            const ticketStatus = status === 'APPROVED' ? 'Resolved' : status === 'REJECTED' ? 'Closed' : dbStatus;
            await (supabase as any)
                .from('tickets')
                .update({
                    status: ticketStatus,
                })
                .eq('id', entityId);
        } else if (type === 'PRO_SERVICE_REQUEST' || type === 'PRO') {
            const appStatus = status === 'APPROVED' ? 'IN_PROGRESS' : 'REJECTED';
            const stage = status === 'APPROVED' ? 'MANAGER_APPROVED' : 'REJECTED';
            await (supabase as any)
                .from('pro_applications')
                .update({
                    status: appStatus,
                    stage: stage,
                })
                .eq('id', entityId);

            const { data: appData } = await (supabase as any)
                .from('pro_applications')
                .select('*, applicant:employees!applicant_employee_id(name)')
                .eq('id', entityId)
                .maybeSingle();

            if (status === 'APPROVED' && appData) {
                await (supabase as any).from('pro_tasks').insert([
                    {
                        company_id: appData.company_id,
                        task_name: `Process ${appData.application_type || 'PRO Request'}: ${appData.title}`,
                        description: `Approved request for ${appData.applicant?.name || 'employee'}. QID: ${appData.qid_number || 'N/A'}, Passport: ${appData.passport_number || 'N/A'}. Notes: ${appData.remarks || 'None'}`,
                        due_date: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
                        priority: appData.urgent_flag ? 'HIGH' : 'MEDIUM',
                        status: 'PENDING',
                        related_application_id: entityId,
                    },
                ]);

                await (supabase as any).from('pro_activity_log').insert([
                    {
                        company_id: appData.company_id,
                        application_id: entityId,
                        action_type: 'STATUS_CHANGE',
                        old_status: 'PENDING',
                        new_status: 'IN_PROGRESS',
                        comment: 'Request approved via workflow. PRO field task auto-created.',
                        created_by_name: 'Workflow Engine',
                        created_by_role: 'SYSTEM',
                    },
                ]);
            } else {
                await (supabase as any).from('pro_activity_log').insert([
                    {
                        company_id: appData?.company_id || null,
                        application_id: entityId,
                        action_type: 'STATUS_CHANGE',
                        old_status: 'PENDING',
                        new_status: 'REJECTED',
                        comment: 'Request rejected via workflow engine.',
                        created_by_name: 'Workflow Engine',
                        created_by_role: 'SYSTEM',
                    },
                ]);
            }
        } else if (type === 'OVERTIME_REQUEST') {
            const { data: otReq } = await (supabase as any)
                .from('overtime_requests')
                .select('company_id, request_date, ot_hours')
                .eq('id', entityId)
                .maybeSingle();

            let syncStatus = dbStatus === 'Approved' ? 'SYNCED' : 'NOT_REQUIRED';
            let syncNote: string | null = null;
            if (dbStatus === 'Approved' && otReq?.company_id && otReq?.request_date) {
                const lockState = await this.checkDateLockState(otReq.company_id, otReq.request_date);
                if (lockState.is_locked) {
                    syncStatus = 'PENDING_AUTHORIZED_CORRECTION';
                    syncNote = 'Overtime approved; month/payroll snapshot is locked and pending authorized adjustment.';
                }
            }

            const updateData: any = {
                status: dbStatus,
                approved_at: nowIso,
                approved_by: extra?.actorEmpId || null,
                reviewed_by: extra?.actorEmpId || null,
                reviewed_at: nowIso,
                review_notes: extra?.comment || null,
                attendance_sync_status: syncStatus,
                attendance_sync_note: syncNote,
            };
            if (dbStatus === 'Approved') {
                updateData.approved_hours =
                    extra?.approvedHours !== undefined ? extra.approvedHours : otReq?.ot_hours || 0;
            }
            await (supabase as any).from('overtime_requests').update(updateData).eq('id', entityId);
        } else if (type === 'TECHNICAL_PROPOSAL' || type === 'COMMERCIAL_PROPOSAL') {
            const propStatus = status === 'APPROVED' ? 'APPROVED' : status === 'REJECTED' ? 'REJECTED' : status;
            await (supabase as any)
                .from('project_proposals')
                .update({
                    status: propStatus,
                    is_locked: status === 'APPROVED',
                    locked_at: status === 'APPROVED' ? nowIso : null,
                })
                .eq('id', entityId);

            const { data: prop } = await (supabase as any)
                .from('project_proposals')
                .select('company_id, current_revision')
                .eq('id', entityId)
                .maybeSingle();
            if (prop) {
                await (supabase as any).from('project_proposal_audit').insert([
                    {
                        company_id: prop.company_id,
                        proposal_id: entityId,
                        action: status === 'APPROVED' ? 'FINAL_APPROVED' : 'REJECTED',
                        actor_id: (await supabase.auth.getUser()).data.user?.id || '00000000-0000-0000-0000-000000000000',
                        previous_status: 'PENDING_FINAL_APPROVAL',
                        new_status: propStatus,
                        remarks: `Proposal ${status === 'APPROVED' ? 'fully approved and locked' : 'rejected via workflow'}`,
                    },
                ]);
            }
        } else if (type === 'PROJECT_APPROVAL') {
            const projStatus = status === 'APPROVED' ? 'APPROVED' : status === 'REJECTED' ? 'REJECTED' : status;
            await (supabase as any)
                .from('pm_projects')
                .update({
                    status: projStatus,
                })
                .eq('id', entityId);

            const { data: proj } = await (supabase as any)
                .from('pm_projects')
                .select('company_id')
                .eq('id', entityId)
                .maybeSingle();
            if (proj) {
                await (supabase as any).from('project_audit_log').insert([
                    {
                        company_id: proj.company_id,
                        project_id: entityId,
                        entity_type: 'PROJECT',
                        entity_id: entityId,
                        action: status === 'APPROVED' ? 'PROJECT_APPROVED' : 'PROJECT_REJECTED',
                        actor_id: (await supabase.auth.getUser()).data.user?.id || '00000000-0000-0000-0000-000000000000',
                        previous_status: 'PENDING_PROJECT_HEAD_APPROVAL',
                        new_status: projStatus,
                        remarks: `Project ${status === 'APPROVED' ? 'approved by Project Head' : 'rejected'}`,
                    },
                ]);
            }
        } else if (type === 'PROJECT_COMPLETION') {
            const compStatus = status === 'APPROVED' ? 'APPROVED' : status === 'REJECTED' ? 'REJECTED' : status;
            await (supabase as any)
                .from('project_completion_requests')
                .update({
                    status: compStatus,
                    reviewed_at: nowIso,
                })
                .eq('id', entityId);

            const { data: compReq } = await (supabase as any)
                .from('project_completion_requests')
                .select('company_id, project_id')
                .eq('id', entityId)
                .maybeSingle();
            if (compReq) {
                if (status === 'APPROVED') {
                    await (supabase as any)
                        .from('pm_projects')
                        .update({
                            status: 'COMPLETED',
                            is_locked: true,
                            locked_at: nowIso,
                            completion_pct: 100,
                        })
                        .eq('id', compReq.project_id);
                }
                await (supabase as any).from('project_audit_log').insert([
                    {
                        company_id: compReq.company_id,
                        project_id: compReq.project_id,
                        entity_type: 'COMPLETION',
                        entity_id: entityId,
                        action: status === 'APPROVED' ? 'COMPLETION_APPROVED' : 'COMPLETION_REJECTED',
                        actor_id: (await supabase.auth.getUser()).data.user?.id || '00000000-0000-0000-0000-000000000000',
                        previous_status: 'COMPLETION_REVIEW',
                        new_status: compStatus,
                        remarks: `Project completion ${status === 'APPROVED' ? 'approved and project locked' : 'rejected'}`,
                    },
                ]);
            }
        }
    }
}
