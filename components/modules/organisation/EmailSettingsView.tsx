import React, { useEffect, useMemo, useState } from 'react';
import {
    Mail,
    Send,
    ShieldCheck,
    KeyRound,
    CheckCircle2,
    AlertTriangle,
    XCircle,
    RefreshCw,
    FileCode2,
    Loader2,
    Save,
    Search,
    Clock,
    Ban,
    Eye,
    EyeOff
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { useAuth } from '../../../contexts/AuthContext';

interface OrgEmailSettingsRow {
    id?: string;
    company_id: string;
    is_enabled: boolean;
    provider: 'SMTP' | 'RESEND';
    smtp_host: string;
    smtp_port: number;
    smtp_secure: boolean;
    smtp_username: string;
    sender_name: string;
    sender_email: string;
    reply_to_email: string;
    daily_limit: number;
    has_secret: boolean;
    secret_last4: string | null;
    last_tested_at: string | null;
    last_test_status: string | null;
    last_test_error: string | null;
}

interface EmailTemplateRow {
    id?: string;
    company_id?: string;
    event_type: string;
    name: string;
    subject_template: string;
    body_html_template: string;
    available_variables?: string[];
    is_active: boolean;
}

interface EmailLogRow {
    id: string;
    queue_id: string | null;
    event_type: string;
    module: string | null;
    entity_type: string | null;
    entity_id: string | null;
    recipient_email: string;
    recipient_name: string | null;
    subject: string;
    provider: string | null;
    status: 'SENT' | 'FAILED' | 'SKIPPED_DISABLED' | 'TEST_SENT';
    provider_message_id: string | null;
    error_message: string | null;
    sent_at: string;
}

interface EmailQueueRow {
    id: string;
    event_type: string;
    module: string | null;
    recipient_email: string;
    recipient_name: string | null;
    subject: string;
    status: string;
    attempts: number;
    max_attempts: number;
    last_error: string | null;
    created_at: string;
}

const STANDARD_EVENT_TEMPLATES: Omit<EmailTemplateRow, 'id' | 'company_id'>[] = [
    {
        event_type: 'APPROVAL_PENDING',
        name: 'Pending Approval Notification',
        subject_template: '[KAA ERP] Action Required: {{title}}',
        body_html_template:
            '<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;padding:20px;border:1px solid #e2e8f0;border-radius:10px;"><h3 style="margin:0 0 10px;">{{title}}</h3><p>Hello {{employee_name}},</p><p>{{message}}</p><p style="margin-top:16px;"><a href="{{action_url}}" style="background:#4f46e5;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:bold;">Review Request</a></p></div>',
        available_variables: ['employee_name', 'title', 'message', 'remarks', 'action_url'],
        is_active: true,
    },
    {
        event_type: 'REQUEST_APPROVED',
        name: 'Request Approved Confirmation',
        subject_template: '[KAA ERP] Approved: {{title}}',
        body_html_template:
            '<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;padding:20px;border:1px solid #d1fae5;border-radius:10px;"><h3 style="margin:0 0 10px;color:#047857;">{{title}}</h3><p>Hello {{employee_name}},</p><p>{{message}}</p><p><strong>Remarks:</strong> {{remarks}}</p></div>',
        available_variables: ['employee_name', 'title', 'message', 'remarks', 'action_url'],
        is_active: true,
    },
    {
        event_type: 'REQUEST_RETURNED',
        name: 'Returned for Correction Notice',
        subject_template: '[KAA ERP] Returned for Correction: {{title}}',
        body_html_template:
            '<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;padding:20px;border:1px solid #fde68a;border-radius:10px;"><h3 style="margin:0 0 10px;color:#b45309;">{{title}}</h3><p>Hello {{employee_name}},</p><p>{{message}}</p><p><strong>Correction Required:</strong> {{remarks}}</p><p><a href="{{action_url}}">Open Application Status Center</a></p></div>',
        available_variables: ['employee_name', 'title', 'message', 'remarks', 'action_url'],
        is_active: true,
    },
    {
        event_type: 'REQUEST_REJECTED',
        name: 'Request Rejected Notice',
        subject_template: '[KAA ERP] Rejected: {{title}}',
        body_html_template:
            '<div style="font-family:Segoe UI,Arial,sans-serif;max-width:600px;padding:20px;border:1px solid #fecdd3;border-radius:10px;"><h3 style="margin:0 0 10px;color:#be123c;">{{title}}</h3><p>Hello {{employee_name}},</p><p>{{message}}</p><p><strong>Reason:</strong> {{remarks}}</p></div>',
        available_variables: ['employee_name', 'title', 'message', 'remarks', 'action_url'],
        is_active: true,
    },
];

interface EmailSettingsViewProps {
    mode: 'CONFIG' | 'LOGS';
}

export const EmailSettingsView: React.FC<EmailSettingsViewProps> = ({ mode }) => {
    const { currentCompanyId, canEdit, user } = useAuth();
    const [activeSection, setActiveSection] = useState<'SMTP' | 'TEMPLATES'>('SMTP');

    // Config state
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [showSecretInput, setShowSecretInput] = useState(false);
    const [secretInput, setSecretInput] = useState('');
    const [testRecipient, setTestRecipient] = useState(user?.email || '');
    const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    const [config, setConfig] = useState<OrgEmailSettingsRow>({
        company_id: currentCompanyId || '',
        is_enabled: false,
        provider: 'SMTP',
        smtp_host: '',
        smtp_port: 587,
        smtp_secure: false,
        smtp_username: '',
        sender_name: 'KAA ERP Notifications',
        sender_email: '',
        reply_to_email: '',
        daily_limit: 500,
        has_secret: false,
        secret_last4: null,
        last_tested_at: null,
        last_test_status: null,
        last_test_error: null,
    });

    // Templates state
    const [templates, setTemplates] = useState<EmailTemplateRow[]>([]);
    const [editingTemplate, setEditingTemplate] = useState<EmailTemplateRow | null>(null);
    const [savingTemplate, setSavingTemplate] = useState(false);

    // Logs & queue state
    const [logs, setLogs] = useState<EmailLogRow[]>([]);
    const [queueItems, setQueueItems] = useState<EmailQueueRow[]>([]);
    const [logStatusFilter, setLogStatusFilter] = useState<string>('ALL');
    const [logSearch, setLogSearch] = useState('');
    const [retryingQueueId, setRetryingQueueId] = useState<string | null>(null);

    useEffect(() => {
        if (currentCompanyId) {
            void loadAll();
        }
    }, [currentCompanyId, mode]);

    const loadAll = async () => {
        if (!currentCompanyId) return;
        setLoading(true);
        try {
            if (mode === 'CONFIG') {
                const [{ data: cfgData }, { data: tplData }] = await Promise.all([
                    (supabase as any)
                        .from('org_email_settings')
                        .select('*')
                        .eq('company_id', currentCompanyId)
                        .maybeSingle(),
                    (supabase as any)
                        .from('email_templates')
                        .select('*')
                        .eq('company_id', currentCompanyId)
                        .order('event_type', { ascending: true }),
                ]);

                if (cfgData) {
                    setConfig({
                        id: cfgData.id,
                        company_id: cfgData.company_id,
                        is_enabled: Boolean(cfgData.is_enabled),
                        provider: cfgData.provider === 'RESEND' ? 'RESEND' : 'SMTP',
                        smtp_host: cfgData.smtp_host || '',
                        smtp_port: Number(cfgData.smtp_port || 587),
                        smtp_secure: Boolean(cfgData.smtp_secure),
                        smtp_username: cfgData.smtp_username || '',
                        sender_name: cfgData.sender_name || '',
                        sender_email: cfgData.sender_email || '',
                        reply_to_email: cfgData.reply_to_email || '',
                        daily_limit: Number(cfgData.daily_limit || 500),
                        has_secret: Boolean(cfgData.has_secret),
                        secret_last4: cfgData.secret_last4 || null,
                        last_tested_at: cfgData.last_tested_at || null,
                        last_test_status: cfgData.last_test_status || null,
                        last_test_error: cfgData.last_test_error || null,
                    });
                }

                setTemplates(tplData || []);
            } else {
                const [{ data: logsData }, { data: qData }] = await Promise.all([
                    (supabase as any)
                        .from('email_logs')
                        .select('*')
                        .eq('company_id', currentCompanyId)
                        .order('sent_at', { ascending: false })
                        .limit(250),
                    (supabase as any)
                        .from('email_queue')
                        .select('*')
                        .eq('company_id', currentCompanyId)
                        .in('status', ['PENDING', 'FAILED', 'SKIPPED_DISABLED'])
                        .order('created_at', { ascending: false })
                        .limit(100),
                ]);

                setLogs(logsData || []);
                setQueueItems(qData || []);
            }
        } catch (err: any) {
            console.error('Failed to load email settings/logs:', err);
        } finally {
            setLoading(false);
        }
    };

    const handleSaveConfig = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!currentCompanyId || !canEdit) return;
        setSaving(true);
        setFeedbackMsg(null);
        try {
            const { data, error } = await supabase.functions.invoke('send-email', {
                body: {
                    action: 'save-config',
                    company_id: currentCompanyId,
                    config: {
                        is_enabled: config.is_enabled,
                        provider: config.provider,
                        smtp_host: config.smtp_host,
                        smtp_port: Number(config.smtp_port || 587),
                        smtp_secure: config.smtp_secure,
                        smtp_username: config.smtp_username,
                        sender_name: config.sender_name,
                        sender_email: config.sender_email,
                        reply_to_email: config.reply_to_email,
                        daily_limit: Number(config.daily_limit || 500),
                    },
                    secret: secretInput.trim() || undefined,
                },
            });

            if (error || data?.error) {
                throw new Error(data?.error || error?.message || 'Failed to save configuration');
            }

            setSecretInput('');
            setShowSecretInput(false);
            setFeedbackMsg({
                type: 'success',
                text: data?.message || 'Email configuration saved securely on the server.',
            });
            await loadAll();
        } catch (err: any) {
            setFeedbackMsg({ type: 'error', text: err?.message || 'Failed to save email settings.' });
        } finally {
            setSaving(false);
        }
    };

    const handleSendTestEmail = async () => {
        if (!currentCompanyId || !canEdit) return;
        const targetEmail = testRecipient.trim();
        if (!targetEmail || !targetEmail.includes('@')) {
            setFeedbackMsg({ type: 'error', text: 'Enter a valid recipient email address for the test email.' });
            return;
        }
        setTesting(true);
        setFeedbackMsg(null);
        try {
            const { data, error } = await supabase.functions.invoke('send-email', {
                body: {
                    action: 'test-email',
                    company_id: currentCompanyId,
                    to_email: targetEmail,
                },
            });

            if (error || !data?.success) {
                throw new Error(data?.error || error?.message || 'Test email delivery failed.');
            }

            setFeedbackMsg({ type: 'success', text: data?.message || `Test email sent to ${targetEmail}.` });
            await loadAll();
        } catch (err: any) {
            setFeedbackMsg({ type: 'error', text: err?.message || 'Failed to send test email.' });
            await loadAll();
        } finally {
            setTesting(false);
        }
    };

    const handleSaveTemplate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!currentCompanyId || !editingTemplate || !canEdit) return;
        setSavingTemplate(true);
        try {
            const payload = {
                company_id: currentCompanyId,
                event_type: editingTemplate.event_type.trim().toUpperCase(),
                name: editingTemplate.name.trim(),
                subject_template: editingTemplate.subject_template.trim(),
                body_html_template: editingTemplate.body_html_template,
                available_variables:
                    editingTemplate.available_variables || ['employee_name', 'title', 'message', 'remarks', 'action_url'],
                is_active: editingTemplate.is_active,
                updated_at: new Date().toISOString(),
            };
            const { error } = await (supabase as any)
                .from('email_templates')
                .upsert(payload, { onConflict: 'company_id,event_type' });

            if (error) throw error;
            setEditingTemplate(null);
            setFeedbackMsg({ type: 'success', text: `Template "${payload.event_type}" saved.` });
            await loadAll();
        } catch (err: any) {
            setFeedbackMsg({ type: 'error', text: err?.message || 'Could not save template.' });
        } finally {
            setSavingTemplate(false);
        }
    };

    const handleRetryQueueItem = async (queueId: string) => {
        if (!currentCompanyId || !canEdit) return;
        setRetryingQueueId(queueId);
        try {
            const { data, error } = await supabase.functions.invoke('send-email', {
                body: {
                    action: 'retry-failed',
                    company_id: currentCompanyId,
                    queue_id: queueId,
                },
            });
            if (error || data?.error) {
                throw new Error(data?.error || error?.message || 'Retry failed');
            }
            await loadAll();
        } catch (err: any) {
            alert(err?.message || 'Failed to retry email queue item.');
        } finally {
            setRetryingQueueId(null);
        }
    };

    const filteredLogs = useMemo(() => {
        const q = logSearch.trim().toLowerCase();
        return logs.filter((row) => {
            if (logStatusFilter !== 'ALL' && row.status !== logStatusFilter) return false;
            if (!q) return true;
            return (
                row.recipient_email.toLowerCase().includes(q) ||
                row.subject.toLowerCase().includes(q) ||
                row.event_type.toLowerCase().includes(q) ||
                (row.module || '').toLowerCase().includes(q)
            );
        });
    }, [logs, logStatusFilter, logSearch]);

    const logStats = useMemo(() => {
        return {
            sent: logs.filter((l) => l.status === 'SENT').length,
            failed: logs.filter((l) => l.status === 'FAILED').length,
            skipped: logs.filter((l) => l.status === 'SKIPPED_DISABLED').length,
            tests: logs.filter((l) => l.status === 'TEST_SENT').length,
            pendingQueue: queueItems.filter((q) => q.status === 'PENDING' || q.status === 'FAILED').length,
        };
    }, [logs, queueItems]);

    const statusBadge = (status: string) => {
        switch (status) {
            case 'SENT':
                return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300';
            case 'TEST_SENT':
                return 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-900/20 dark:text-indigo-300';
            case 'FAILED':
                return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/20 dark:text-rose-300';
            case 'SKIPPED_DISABLED':
                return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/20 dark:text-amber-300';
            default:
                return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-slate-300';
        }
    };

    if (loading) {
        return (
            <div className="p-8 flex items-center justify-center h-64">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
            </div>
        );
    }

    if (mode === 'LOGS') {
        return (
            <div className="p-8 h-full flex flex-col gap-6 overflow-y-auto animate-page-enter">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                    <div>
                        <h2 className="text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
                            Email Delivery Logs & Queue
                        </h2>
                        <p className="text-slate-500 dark:text-slate-400 mt-1 text-sm">
                            Audit trail for transactional emails, test dispatches, failed retries, and disabled-mode bypasses.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={loadAll}
                        className="flex items-center gap-2 px-4 py-2.5 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 transition-colors"
                    >
                        <RefreshCw className="w-4 h-4" />
                        Refresh
                    </button>
                </div>

                {/* KPI Strip */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                    <div className="p-4 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="text-xs font-bold text-slate-400 uppercase">Sent</div>
                        <div className="text-2xl font-extrabold text-emerald-600 mt-1">{logStats.sent}</div>
                    </div>
                    <div className="p-4 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="text-xs font-bold text-slate-400 uppercase">Failed</div>
                        <div className="text-2xl font-extrabold text-rose-600 mt-1">{logStats.failed}</div>
                    </div>
                    <div className="p-4 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="text-xs font-bold text-slate-400 uppercase">Skipped (Disabled)</div>
                        <div className="text-2xl font-extrabold text-amber-600 mt-1">{logStats.skipped}</div>
                    </div>
                    <div className="p-4 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="text-xs font-bold text-slate-400 uppercase">Test Emails</div>
                        <div className="text-2xl font-extrabold text-indigo-600 mt-1">{logStats.tests}</div>
                    </div>
                    <div className="p-4 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800">
                        <div className="text-xs font-bold text-slate-400 uppercase">Pending / Retryable</div>
                        <div className="text-2xl font-extrabold text-slate-800 dark:text-white mt-1">{logStats.pendingQueue}</div>
                    </div>
                </div>

                {/* Retry Queue */}
                {queueItems.length > 0 && (
                    <div className="bg-white/80 dark:bg-zinc-900/80 rounded-2xl border border-amber-200/70 dark:border-amber-900/40 overflow-hidden shadow-sm">
                        <div className="px-6 py-3.5 bg-amber-50/70 dark:bg-amber-950/20 border-b border-amber-100 dark:border-amber-900/30 flex items-center justify-between">
                            <div className="flex items-center gap-2 text-sm font-bold text-amber-800 dark:text-amber-300">
                                <Clock className="w-4 h-4" />
                                Active / Failed Email Queue ({queueItems.length})
                            </div>
                        </div>
                        <div className="divide-y divide-slate-100 dark:divide-zinc-800">
                            {queueItems.map((q) => (
                                <div key={q.id} className="px-6 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 text-sm">
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${statusBadge(q.status)}`}>
                                                {q.status}
                                            </span>
                                            <span className="font-bold text-slate-900 dark:text-white">{q.recipient_email}</span>
                                            <span className="text-xs text-slate-400 font-mono">{q.event_type}</span>
                                        </div>
                                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">{q.subject}</div>
                                        {q.last_error && (
                                            <div className="text-xs text-rose-600 mt-0.5">{q.last_error}</div>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-3">
                                        <span className="text-xs text-slate-400">
                                            Attempts: {q.attempts}/{q.max_attempts}
                                        </span>
                                        {canEdit && (
                                            <button
                                                type="button"
                                                disabled={retryingQueueId === q.id}
                                                onClick={() => handleRetryQueueItem(q.id)}
                                                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                                            >
                                                {retryingQueueId === q.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                                                Retry Send
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Filter Bar */}
                <div className="flex flex-col sm:flex-row gap-3 items-center justify-between bg-white/80 dark:bg-zinc-900/80 p-4 rounded-2xl border border-slate-200/70 dark:border-zinc-800">
                    <div className="relative w-full sm:w-80">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            value={logSearch}
                            onChange={(e) => setLogSearch(e.target.value)}
                            placeholder="Search recipient, subject, event..."
                            className="w-full pl-9 pr-3 py-2 text-sm rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700"
                        />
                    </div>
                    <div className="flex flex-wrap gap-2">
                        {['ALL', 'SENT', 'TEST_SENT', 'FAILED', 'SKIPPED_DISABLED'].map((st) => (
                            <button
                                key={st}
                                type="button"
                                onClick={() => setLogStatusFilter(st)}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                                    logStatusFilter === st
                                        ? 'bg-blue-600 text-white border-blue-600'
                                        : 'bg-white dark:bg-zinc-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-zinc-700'
                                }`}
                            >
                                {st}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Audit Log Table */}
                <div className="bg-white/80 dark:bg-zinc-900/80 rounded-2xl border border-slate-200/70 dark:border-zinc-800 overflow-hidden shadow-sm">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-sm">
                            <thead className="bg-slate-50 dark:bg-zinc-800/60 text-xs font-bold uppercase text-slate-500">
                                <tr>
                                    <th className="px-5 py-3.5">Sent At</th>
                                    <th className="px-5 py-3.5">Status</th>
                                    <th className="px-5 py-3.5">Recipient</th>
                                    <th className="px-5 py-3.5">Event / Module</th>
                                    <th className="px-5 py-3.5">Subject</th>
                                    <th className="px-5 py-3.5">Provider / Notes</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                                {filteredLogs.length === 0 ? (
                                    <tr>
                                        <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                                            No email delivery logs found for this filter.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredLogs.map((row) => (
                                        <tr key={row.id} className="hover:bg-slate-50/70 dark:hover:bg-zinc-800/40">
                                            <td className="px-5 py-3.5 text-xs text-slate-500 whitespace-nowrap">
                                                {new Date(row.sent_at).toLocaleString()}
                                            </td>
                                            <td className="px-5 py-3.5">
                                                <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${statusBadge(row.status)}`}>
                                                    {row.status}
                                                </span>
                                            </td>
                                            <td className="px-5 py-3.5">
                                                <div className="font-semibold text-slate-900 dark:text-white">{row.recipient_email}</div>
                                                {row.recipient_name && (
                                                    <div className="text-xs text-slate-400">{row.recipient_name}</div>
                                                )}
                                            </td>
                                            <td className="px-5 py-3.5">
                                                <div className="font-mono text-xs text-slate-700 dark:text-slate-200">{row.event_type}</div>
                                                <div className="text-[11px] text-slate-400">{row.module || 'GENERAL'}</div>
                                            </td>
                                            <td className="px-5 py-3.5 max-w-xs truncate" title={row.subject}>
                                                {row.subject}
                                            </td>
                                            <td className="px-5 py-3.5 text-xs">
                                                <div className="font-semibold text-slate-600 dark:text-slate-300">
                                                    {row.provider || 'SMTP'}
                                                </div>
                                                {row.error_message && (
                                                    <div className="text-rose-600 max-w-xs truncate" title={row.error_message}>
                                                        {row.error_message}
                                                    </div>
                                                )}
                                                {row.provider_message_id && (
                                                    <div className="text-[10px] text-slate-400 font-mono truncate max-w-[160px]">
                                                        ID: {row.provider_message_id}
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    ))
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className="p-8 h-full flex flex-col gap-6 overflow-y-auto animate-page-enter">
            {/* Header & Safe Mode Status Banner */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-slate-900 dark:text-white tracking-tight">
                        Email Notification Configuration
                    </h2>
                    <p className="text-slate-500 dark:text-slate-400 mt-1 text-sm">
                        Configure company-scoped SMTP or Resend delivery, manage secrets securely on the server, and customize notification templates.
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setActiveSection('SMTP')}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                            activeSection === 'SMTP'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'bg-white dark:bg-zinc-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-zinc-700'
                        }`}
                    >
                        <Mail className="w-4 h-4 inline mr-1.5" />
                        Provider & SMTP
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveSection('TEMPLATES')}
                        className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                            activeSection === 'TEMPLATES'
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'bg-white dark:bg-zinc-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-zinc-700'
                        }`}
                    >
                        <FileCode2 className="w-4 h-4 inline mr-1.5" />
                        Email Templates
                    </button>
                </div>
            </div>

            {/* Disabled-by-Default Guardrail Banner */}
            <div
                className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    config.is_enabled
                        ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900/40'
                        : 'bg-amber-50/80 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/40'
                }`}
            >
                <div className="flex items-start gap-3">
                    {config.is_enabled ? (
                        <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                        <Ban className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-white">
                            {config.is_enabled
                                ? 'Automatic Email Dispatch is ENABLED for future events'
                                : 'Email Notifications are DISABLED by default (Safe Mode)'}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                            {config.is_enabled
                                ? 'Only new workflow and notification events triggered going forward will dispatch emails. Historical records are never bulk-emailed.'
                                : 'You can configure SMTP/Resend settings and send a test email below without affecting users or triggering automatic emails.'}
                        </p>
                    </div>
                </div>
                {canEdit && (
                    <label className="flex items-center gap-2.5 cursor-pointer shrink-0 bg-white dark:bg-zinc-900 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-zinc-700">
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                            {config.is_enabled ? 'Enabled' : 'Disabled'}
                        </span>
                        <input
                            type="checkbox"
                            checked={config.is_enabled}
                            onChange={(e) => setConfig((prev) => ({ ...prev, is_enabled: e.target.checked }))}
                            className="w-4 h-4 accent-blue-600"
                        />
                    </label>
                )}
            </div>

            {feedbackMsg && (
                <div
                    className={`p-4 rounded-2xl border text-sm font-semibold flex items-center gap-2 ${
                        feedbackMsg.type === 'success'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300'
                            : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/20 dark:text-rose-300'
                    }`}
                >
                    {feedbackMsg.type === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                    ) : (
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                    )}
                    <span>{feedbackMsg.text}</span>
                </div>
            )}

            {activeSection === 'SMTP' ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    {/* Left 2 Columns: Provider Configuration Form */}
                    <form
                        onSubmit={handleSaveConfig}
                        className="lg:col-span-2 bg-white/80 dark:bg-zinc-900/80 p-6 rounded-2xl border border-slate-200/70 dark:border-zinc-800 shadow-sm space-y-5"
                    >
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                    Email Transport Provider
                                </label>
                                <select
                                    value={config.provider}
                                    disabled={!canEdit}
                                    onChange={(e) =>
                                        setConfig((prev) => ({
                                            ...prev,
                                            provider: e.target.value === 'RESEND' ? 'RESEND' : 'SMTP',
                                        }))
                                    }
                                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm font-semibold"
                                >
                                    <option value="SMTP">Custom SMTP Server (Office 365 / Gmail / cPanel)</option>
                                    <option value="RESEND">Resend HTTP API</option>
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                    Daily Safety Limit (Emails/Day)
                                </label>
                                <input
                                    type="number"
                                    min={1}
                                    max={5000}
                                    disabled={!canEdit}
                                    value={config.daily_limit}
                                    onChange={(e) =>
                                        setConfig((prev) => ({ ...prev, daily_limit: Number(e.target.value || 500) }))
                                    }
                                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                />
                            </div>
                        </div>

                        {config.provider === 'SMTP' && (
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 p-4 rounded-xl bg-slate-50/70 dark:bg-zinc-800/40 border border-slate-200/70 dark:border-zinc-700">
                                <div className="md:col-span-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                        SMTP Host
                                    </label>
                                    <input
                                        type="text"
                                        disabled={!canEdit}
                                        value={config.smtp_host}
                                        onChange={(e) => setConfig((prev) => ({ ...prev, smtp_host: e.target.value }))}
                                        placeholder="e.g. smtp.office365.com"
                                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-sm"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                        SMTP Port
                                    </label>
                                    <input
                                        type="number"
                                        disabled={!canEdit}
                                        value={config.smtp_port}
                                        onChange={(e) =>
                                            setConfig((prev) => ({ ...prev, smtp_port: Number(e.target.value || 587) }))
                                        }
                                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-sm"
                                    />
                                </div>
                                <div className="md:col-span-2">
                                    <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                        SMTP Username
                                    </label>
                                    <input
                                        type="text"
                                        disabled={!canEdit}
                                        value={config.smtp_username}
                                        onChange={(e) => setConfig((prev) => ({ ...prev, smtp_username: e.target.value }))}
                                        placeholder="e.g. erp-notifications@pec.com.qa"
                                        className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-sm"
                                    />
                                </div>
                                <div className="flex items-end pb-2">
                                    <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            disabled={!canEdit}
                                            checked={config.smtp_secure}
                                            onChange={(e) =>
                                                setConfig((prev) => ({ ...prev, smtp_secure: e.target.checked }))
                                            }
                                            className="w-4 h-4 accent-blue-600"
                                        />
                                        Use SSL/TLS (Port 465)
                                    </label>
                                </div>
                            </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                    Sender Display Name
                                </label>
                                <input
                                    type="text"
                                    disabled={!canEdit}
                                    value={config.sender_name}
                                    onChange={(e) => setConfig((prev) => ({ ...prev, sender_name: e.target.value }))}
                                    placeholder="KAA ERP / PEC HR"
                                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                    Sender Email Address *
                                </label>
                                <input
                                    type="email"
                                    disabled={!canEdit}
                                    value={config.sender_email}
                                    onChange={(e) => setConfig((prev) => ({ ...prev, sender_email: e.target.value }))}
                                    placeholder="noreply@pec.com.qa"
                                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                    Reply-To Email (Optional)
                                </label>
                                <input
                                    type="email"
                                    disabled={!canEdit}
                                    value={config.reply_to_email}
                                    onChange={(e) => setConfig((prev) => ({ ...prev, reply_to_email: e.target.value }))}
                                    placeholder="hr@pec.com.qa"
                                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                />
                            </div>
                        </div>

                        {/* Server-Side Secret Input */}
                        <div className="p-4 rounded-xl bg-slate-50 dark:bg-zinc-800/60 border border-slate-200 dark:border-zinc-700">
                            <div className="flex items-center justify-between mb-2">
                                <label className="text-xs font-bold text-slate-600 dark:text-slate-300 uppercase flex items-center gap-1.5">
                                    <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
                                    {config.provider === 'RESEND' ? 'Resend API Key' : 'SMTP Password / App Password'}
                                </label>
                                {config.has_secret && (
                                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/20 dark:text-emerald-300">
                                        Stored Server-Side (••••{config.secret_last4 || '****'})
                                    </span>
                                )}
                            </div>
                            <div className="relative">
                                <input
                                    type={showSecretInput ? 'text' : 'password'}
                                    disabled={!canEdit}
                                    value={secretInput}
                                    onChange={(e) => setSecretInput(e.target.value)}
                                    autoComplete="new-password"
                                    placeholder={
                                        config.has_secret
                                            ? 'Leave blank to keep existing server secret, or enter new credential to rotate'
                                            : 'Enter SMTP password or Resend API key'
                                    }
                                    className="w-full pr-10 pl-3.5 py-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 text-sm"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowSecretInput((v) => !v)}
                                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                                >
                                    {showSecretInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                </button>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1.5">
                                Credentials are transmitted over TLS directly to the Edge Function and stored strictly in server-side secret storage (`org_email_secrets`). They are never returned to the browser.
                            </p>
                        </div>

                        {canEdit && (
                            <div className="flex justify-end">
                                <button
                                    type="submit"
                                    disabled={saving}
                                    className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-sm shadow-sm flex items-center gap-2 disabled:opacity-50"
                                >
                                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                                    {saving ? 'Saving...' : 'Save Email Configuration'}
                                </button>
                            </div>
                        )}
                    </form>

                    {/* Right Column: Test Email & Diagnostic Card */}
                    <div className="bg-white/80 dark:bg-zinc-900/80 p-6 rounded-2xl border border-slate-200/70 dark:border-zinc-800 shadow-sm space-y-5 h-fit">
                        <div>
                            <h3 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                                <Send className="w-4 h-4 text-blue-600" />
                                Test Email Delivery
                            </h3>
                            <p className="text-xs text-slate-500 mt-1">
                                Verify server connectivity and SMTP/Resend credentials safely before turning on automatic notifications.
                            </p>
                        </div>

                        <div>
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1.5">
                                Recipient Test Address
                            </label>
                            <input
                                type="email"
                                disabled={!canEdit}
                                value={testRecipient}
                                onChange={(e) => setTestRecipient(e.target.value)}
                                placeholder="admin@pec.com.qa"
                                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                            />
                        </div>

                        {canEdit && (
                            <button
                                type="button"
                                disabled={testing}
                                onClick={handleSendTestEmail}
                                className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                            >
                                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                                {testing ? 'Sending Test...' : 'Send Test Email'}
                            </button>
                        )}

                        <div className="pt-4 border-t border-slate-100 dark:border-zinc-800 space-y-2 text-xs">
                            <div className="flex justify-between">
                                <span className="text-slate-500">Last Test Status</span>
                                <span
                                    className={`font-bold ${
                                        config.last_test_status === 'SUCCESS'
                                            ? 'text-emerald-600'
                                            : config.last_test_status === 'FAILED'
                                            ? 'text-rose-600'
                                            : 'text-slate-400'
                                    }`}
                                >
                                    {config.last_test_status || 'Never Tested'}
                                </span>
                            </div>
                            {config.last_tested_at && (
                                <div className="flex justify-between">
                                    <span className="text-slate-500">Last Tested At</span>
                                    <span className="text-slate-700 dark:text-slate-300">
                                        {new Date(config.last_tested_at).toLocaleString()}
                                    </span>
                                </div>
                            )}
                            {config.last_test_error && (
                                <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-900/20 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                                    {config.last_test_error}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            ) : (
                <div className="space-y-6">
                    <div className="flex items-center justify-between">
                        <p className="text-sm text-slate-500">
                            Customize subject lines and HTML bodies using{' '}
                            <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-xs">
                                {'{{employee_name}}'}
                            </code>
                            ,{' '}
                            <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-xs">
                                {'{{title}}'}
                            </code>
                            ,{' '}
                            <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-xs">
                                {'{{message}}'}
                            </code>
                            ,{' '}
                            <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-zinc-800 text-xs">
                                {'{{remarks}}'}
                            </code>
                            .
                        </p>
                        {canEdit && (
                            <button
                                type="button"
                                onClick={() =>
                                    setEditingTemplate({
                                        event_type: '',
                                        name: '',
                                        subject_template: '[KAA ERP] {{title}}',
                                        body_html_template:
                                            '<p>Hello {{employee_name}},</p><p>{{message}}</p>',
                                        is_active: true,
                                    })
                                }
                                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold"
                            >
                                + New Custom Template
                            </button>
                        )}
                    </div>

                    {/* Preset + Custom Templates List */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {[
                            ...templates,
                            ...STANDARD_EVENT_TEMPLATES.filter(
                                (std) => !templates.some((t) => t.event_type === std.event_type)
                            ),
                        ].map((tpl) => {
                            const isSavedInDb = 'id' in tpl && Boolean(tpl.id);
                            return (
                                <div
                                    key={tpl.event_type}
                                    className="p-5 rounded-2xl bg-white/80 dark:bg-zinc-900/80 border border-slate-200/70 dark:border-zinc-800 flex flex-col justify-between gap-3"
                                >
                                    <div>
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300">
                                                {tpl.event_type}
                                            </span>
                                            <span className="text-[11px] font-semibold text-slate-400">
                                                {isSavedInDb ? (tpl.is_active ? 'Custom Active' : 'Paused') : 'Default Fallback'}
                                            </span>
                                        </div>
                                        <h4 className="font-bold text-slate-900 dark:text-white mt-2">{tpl.name}</h4>
                                        <div className="text-xs text-slate-500 mt-1 truncate">{tpl.subject_template}</div>
                                    </div>
                                    {canEdit && (
                                        <div className="flex justify-end">
                                            <button
                                                type="button"
                                                onClick={() => setEditingTemplate({ ...tpl })}
                                                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-xs font-bold text-slate-700 dark:text-slate-200"
                                            >
                                                Customize Template
                                            </button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {editingTemplate && (
                        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
                            <form
                                onSubmit={handleSaveTemplate}
                                className="bg-white dark:bg-zinc-900 w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-2xl overflow-hidden"
                            >
                                <div className="px-6 py-4 border-b border-slate-100 dark:border-zinc-800 flex items-center justify-between">
                                    <h3 className="font-bold text-lg text-slate-900 dark:text-white">
                                        {editingTemplate.id ? `Edit ${editingTemplate.event_type}` : 'Create Email Template'}
                                    </h3>
                                    <button
                                        type="button"
                                        onClick={() => setEditingTemplate(null)}
                                        className="text-slate-400 hover:text-slate-600"
                                    >
                                        <XCircle className="w-5 h-5" />
                                    </button>
                                </div>
                                <div className="p-6 space-y-4">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                        <div>
                                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                                                Event Key *
                                            </label>
                                            <input
                                                required
                                                value={editingTemplate.event_type}
                                                onChange={(e) =>
                                                    setEditingTemplate((prev) =>
                                                        prev ? { ...prev, event_type: e.target.value.toUpperCase() } : prev
                                                    )
                                                }
                                                placeholder="LEAVE_APPROVED"
                                                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm font-mono"
                                            />
                                        </div>
                                        <div>
                                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                                                Template Name *
                                            </label>
                                            <input
                                                required
                                                value={editingTemplate.name}
                                                onChange={(e) =>
                                                    setEditingTemplate((prev) =>
                                                        prev ? { ...prev, name: e.target.value } : prev
                                                    )
                                                }
                                                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                                            Subject Template *
                                        </label>
                                        <input
                                            required
                                            value={editingTemplate.subject_template}
                                            onChange={(e) =>
                                                setEditingTemplate((prev) =>
                                                    prev ? { ...prev, subject_template: e.target.value } : prev
                                                )
                                            }
                                            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-sm"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-slate-500 uppercase mb-1">
                                            HTML Body Template *
                                        </label>
                                        <textarea
                                            required
                                            rows={6}
                                            value={editingTemplate.body_html_template}
                                            onChange={(e) =>
                                                setEditingTemplate((prev) =>
                                                    prev ? { ...prev, body_html_template: e.target.value } : prev
                                                )
                                            }
                                            className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 text-xs font-mono"
                                        />
                                    </div>
                                    <label className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-300">
                                        <input
                                            type="checkbox"
                                            checked={editingTemplate.is_active}
                                            onChange={(e) =>
                                                setEditingTemplate((prev) =>
                                                    prev ? { ...prev, is_active: e.target.checked } : prev
                                                )
                                            }
                                            className="w-4 h-4 accent-blue-600"
                                        />
                                        Template Active
                                    </label>
                                </div>
                                <div className="px-6 py-4 bg-slate-50 dark:bg-zinc-800/50 border-t border-slate-100 dark:border-zinc-800 flex justify-end gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setEditingTemplate(null)}
                                        className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 hover:bg-slate-200/70"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={savingTemplate}
                                        className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50"
                                    >
                                        {savingTemplate && <Loader2 className="w-4 h-4 animate-spin" />}
                                        Save Template
                                    </button>
                                </div>
                            </form>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default EmailSettingsView;
