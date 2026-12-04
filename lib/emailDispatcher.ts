import { supabase } from './supabase';

export interface NotificationDispatchParams {
    companyId: string;
    eventType: string;
    module: string;
    entityType: string;
    entityId: string;
    recipientEmployeeId?: string | null;
    recipientUserId?: string | null;
    recipientEmail?: string | null;
    recipientName?: string | null;
    title: string;
    message: string;
    notificationType?: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
    link?: string;
    variables?: Record<string, string | number | boolean | null | undefined>;
    idempotencySuffix?: string;
    skipInApp?: boolean;
}

const escapeHtml = (input: string): string =>
    input
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

export const renderEmailTemplate = (
    template: string,
    vars: Record<string, string | number | boolean | null | undefined>,
    htmlEscape = true
): string => {
    return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
        const val = vars[key];
        const str = val === null || val === undefined ? '' : String(val);
        return htmlEscape ? escapeHtml(str) : str;
    });
};

export async function resolveEmployeeNotificationTarget(employeeId: string): Promise<{
    employeeId: string;
    name: string;
    email: string | null;
    userId: string | null;
} | null> {
    if (!employeeId) return null;
    const { data: emp } = await (supabase as any)
        .from('employees')
        .select('id, name, office_email, email, profile_id')
        .eq('id', employeeId)
        .maybeSingle();

    if (!emp) return null;
    return {
        employeeId: emp.id,
        name: emp.name || 'Employee',
        email: emp.office_email || emp.email || null,
        userId: emp.profile_id || null,
    };
}

/**
 * Central notification & email queue dispatcher:
 * Event Trigger -> Notification Engine -> In-App Notification -> Email Queue (if enabled) -> Edge Function -> Delivery Log.
 * Never throws on notification failure so core business transactions remain uninterrupted.
 */
export async function dispatchNotificationEvent(params: NotificationDispatchParams): Promise<void> {
    try {
        if (!params.companyId || !params.eventType) return;

        let resolvedEmail = params.recipientEmail || null;
        let resolvedUserId = params.recipientUserId || null;
        let resolvedName = params.recipientName || null;

        if (params.recipientEmployeeId && (!resolvedEmail || !resolvedUserId || !resolvedName)) {
            const target = await resolveEmployeeNotificationTarget(params.recipientEmployeeId);
            if (target) {
                resolvedEmail = resolvedEmail || target.email;
                resolvedUserId = resolvedUserId || target.userId;
                resolvedName = resolvedName || target.name;
            }
        }

        // 1. Check event-specific notification_settings row if configured
        const { data: settingRow } = await (supabase as any)
            .from('notification_settings')
            .select('email_enabled, in_app_enabled')
            .eq('company_id', params.companyId)
            .eq('event_type', params.eventType)
            .maybeSingle();

        const shouldSendInApp = !params.skipInApp && (settingRow ? settingRow.in_app_enabled !== false : true);
        const eventAllowsEmail = settingRow ? settingRow.email_enabled !== false : true;

        // 2. Create In-App notification (works with both profile user_id and employee_id in NotificationsPopover)
        const inAppTargetId = resolvedUserId || params.recipientEmployeeId || null;
        if (shouldSendInApp && inAppTargetId) {
            await (supabase as any).from('notifications').insert({
                company_id: params.companyId,
                user_id: inAppTargetId,
                title: params.title,
                message: params.message,
                type: params.notificationType || 'INFO',
                link: params.link || '/essp',
                is_read: false,
            });
        }

        // 3. Check company email configuration (disabled by default!)
        if (!eventAllowsEmail || !resolvedEmail) return;

        const { data: emailCfg } = await (supabase as any)
            .from('org_email_settings')
            .select('is_enabled')
            .eq('company_id', params.companyId)
            .maybeSingle();

        if (!emailCfg || emailCfg.is_enabled !== true) {
            // Do not flood queue or send when email integration is explicitly disabled
            return;
        }

        // 4. Resolve custom company template or built-in HTML fallback
        const { data: tpl } = await (supabase as any)
            .from('email_templates')
            .select('subject_template, body_html_template, body_text_template, is_active')
            .eq('company_id', params.companyId)
            .eq('event_type', params.eventType)
            .eq('is_active', true)
            .maybeSingle();

        const vars: Record<string, string | number | boolean | null | undefined> = {
            employee_name: resolvedName || 'Team Member',
            title: params.title,
            message: params.message,
            action_url: typeof window !== 'undefined' ? `${window.location.origin}/#${params.link || '/essp'}` : (params.link || '/essp'),
            ...(params.variables || {}),
        };

        const subject = tpl?.subject_template
            ? renderEmailTemplate(tpl.subject_template, vars, false)
            : `[KAA ERP] ${params.title}`;

        const bodyHtml = tpl?.body_html_template
            ? renderEmailTemplate(tpl.body_html_template, vars, true)
            : `
                <div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;">
                    <h2 style="margin:0 0 12px;color:#0f172a;font-size:18px;">${escapeHtml(params.title)}</h2>
                    <p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">Hello ${escapeHtml(String(vars.employee_name))},</p>
                    <p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.6;">${escapeHtml(params.message)}</p>
                    ${vars.remarks ? `<p style="margin:0 0 16px;padding:12px;background:#f8fafc;border-left:3px solid #6366f1;color:#475569;font-size:13px;"><strong>Remarks:</strong> ${escapeHtml(String(vars.remarks))}</p>` : ''}
                    <p style="margin:20px 0 0;font-size:12px;color:#64748b;">Log in to KAA ERP Hub to view full details.</p>
                </div>
            `;

        const idempotencyKey = [
            params.companyId,
            params.eventType,
            params.entityType,
            params.entityId,
            resolvedEmail.toLowerCase(),
            params.idempotencySuffix || 'default',
        ].join(':');

        const { data: queuedRow, error: qErr } = await (supabase as any)
            .from('email_queue')
            .upsert(
                {
                    company_id: params.companyId,
                    idempotency_key: idempotencyKey,
                    event_type: params.eventType,
                    module: params.module,
                    entity_type: params.entityType,
                    entity_id: params.entityId,
                    recipient_email: resolvedEmail,
                    recipient_name: resolvedName,
                    recipient_user_id: resolvedUserId,
                    subject,
                    body_html: bodyHtml,
                    body_text: params.message,
                    payload: vars,
                    status: 'PENDING',
                },
                { onConflict: 'idempotency_key', ignoreDuplicates: true }
            )
            .select('id')
            .maybeSingle();

        if (!qErr && queuedRow?.id) {
            // Fire-and-forget asynchronous invocation of server-side Edge Function
            supabase.functions
                .invoke('send-email', {
                    body: {
                        action: 'process-queue',
                        company_id: params.companyId,
                        queue_ids: [queuedRow.id],
                    },
                })
                .catch((err) => {
                    console.warn('Non-blocking email dispatch warning:', err);
                });
        }
    } catch (err) {
        console.warn('dispatchNotificationEvent suppressed error:', err);
    }
}
