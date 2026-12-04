import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer@6.9.16'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

interface EmailSendPayload {
  to: string
  subject: string
  html: string
  text?: string
}

const jsonResponse = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

const sanitizeError = (err: unknown): string => {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown email error')
  return raw.replace(/(pass|password|secret|token|apikey|authorization)\s*[:=]\s*\S+/gi, '$1=[REDACTED]').slice(0, 500)
}

async function sendViaProvider(
  settings: any,
  secretValue: string,
  mail: EmailSendPayload
): Promise<{ messageId: string }> {
  const fromAddress = settings.sender_name
    ? `"${String(settings.sender_name).replace(/"/g, '')}" <${settings.sender_email}>`
    : settings.sender_email

  if (settings.provider === 'RESEND') {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretValue}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [mail.to],
        reply_to: settings.reply_to_email || undefined,
        subject: mail.subject,
        html: mail.html,
        text: mail.text || undefined,
      }),
    })
    const resData = await res.json().catch(() => ({}))
    if (!res.ok) {
      throw new Error(resData?.message || `Resend HTTP ${res.status}`)
    }
    return { messageId: String(resData?.id || '') }
  }

  // Default: SMTP via nodemailer
  if (!settings.smtp_host) {
    throw new Error('SMTP host is not configured.')
  }
  const port = Number(settings.smtp_port || 587)
  const secure = Boolean(settings.smtp_secure || port === 465)

  const transporter = nodemailer.createTransport({
    host: settings.smtp_host,
    port,
    secure,
    auth: settings.smtp_username
      ? {
          user: settings.smtp_username,
          pass: secretValue,
        }
      : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  })

  const info = await transporter.sendMail({
    from: fromAddress,
    to: mail.to,
    replyTo: settings.reply_to_email || undefined,
    subject: mail.subject,
    html: mail.html,
    text: mail.text || mail.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
  })

  return { messageId: String(info?.messageId || '') }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse({ error: 'Server Supabase configuration missing' }, 500)
    }

    const authHeader = req.headers.get('Authorization')
    if (!authHeader) {
      return jsonResponse({ error: 'Missing Authorization header' }, 401)
    }
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey)
    const { data: { user: callerUser }, error: authErr } = await supabaseAdmin.auth.getUser(token)
    if (authErr || !callerUser) {
      return jsonResponse({ error: 'Unauthorized: Invalid authentication token' }, 401)
    }

    const body = await req.json().catch(() => ({}))
    const action = String(body.action || 'process-queue')

    const { data: callerProfile } = await supabaseAdmin
      .from('profiles')
      .select('id, role, company_id')
      .eq('id', callerUser.id)
      .maybeSingle()

    const companyId = body.company_id || callerProfile?.company_id
    if (!companyId) {
      return jsonResponse({ error: 'company_id is required' }, 400)
    }

    // Tenant boundary verification unless Super Admin
    const roleStr = String(callerProfile?.role || '').toLowerCase()
    const isSuperAdmin = ['super admin', 'superadmin'].includes(roleStr)
    if (!isSuperAdmin && callerProfile?.company_id && callerProfile.company_id !== companyId) {
      return jsonResponse({ error: 'Forbidden: Cross-company access denied' }, 403)
    }

    const checkEmailAdminPermission = async () => {
      if (['admin', 'super admin', 'superadmin', 'managing director', 'ceo', 'senior administrative officer'].includes(roleStr)) {
        return true
      }
      const { data: perms } = await supabaseAdmin
        .from('user_permissions')
        .select('permission')
        .eq('user_id', callerUser.id)
        .eq('granted', true)
        .in('permission', ['*', 'org.settings.manage', 'org.email.manage', 'org.email.logs.view'])
      return Boolean(perms && perms.length > 0)
    }

    // =========================================================================
    // ACTION 1: SAVE EMAIL CONFIGURATION & SERVER-SIDE SECRET
    // =========================================================================
    if (action === 'save-config') {
      const allowed = await checkEmailAdminPermission()
      if (!allowed) {
        return jsonResponse({ error: 'Forbidden: Email configuration permission required' }, 403)
      }

      const config = body.config || {}
      const secretInput = typeof body.secret === 'string' ? body.secret.trim() : ''

      const { data: existingSettings } = await supabaseAdmin
        .from('org_email_settings')
        .select('id, has_secret, secret_last4')
        .eq('company_id', companyId)
        .maybeSingle()

      const upsertPayload: Record<string, unknown> = {
        company_id: companyId,
        is_enabled: Boolean(config.is_enabled),
        provider: config.provider === 'RESEND' ? 'RESEND' : 'SMTP',
        smtp_host: config.smtp_host ? String(config.smtp_host).trim() : null,
        smtp_port: Number(config.smtp_port || 587),
        smtp_secure: Boolean(config.smtp_secure),
        smtp_username: config.smtp_username ? String(config.smtp_username).trim() : null,
        sender_name: config.sender_name ? String(config.sender_name).trim() : null,
        sender_email: config.sender_email ? String(config.sender_email).trim() : null,
        reply_to_email: config.reply_to_email ? String(config.reply_to_email).trim() : null,
        daily_limit: Math.max(1, Math.min(5000, Number(config.daily_limit || 500))),
        has_secret: secretInput ? true : Boolean(existingSettings?.has_secret),
        secret_last4: secretInput
          ? secretInput.slice(-4)
          : existingSettings?.secret_last4 || null,
        updated_at: new Date().toISOString(),
        updated_by: callerUser.id,
      }

      const { error: saveErr } = await supabaseAdmin
        .from('org_email_settings')
        .upsert(upsertPayload, { onConflict: 'company_id' })

      if (saveErr) {
        return jsonResponse({ error: saveErr.message }, 400)
      }

      if (secretInput) {
        const { error: secretErr } = await supabaseAdmin
          .from('org_email_secrets')
          .upsert(
            {
              company_id: companyId,
              secret_value: secretInput,
              updated_at: new Date().toISOString(),
              updated_by: callerUser.id,
            },
            { onConflict: 'company_id' }
          )
        if (secretErr) {
          return jsonResponse({ error: secretErr.message }, 400)
        }
      }

      return jsonResponse({ success: true, message: 'Email configuration saved securely.' })
    }

    // =========================================================================
    // ACTION 2: SEND TEST EMAIL (ADMIN ONLY, DOES NOT AUTO-ENABLE GLOBAL SWITCH)
    // =========================================================================
    if (action === 'test-email') {
      const allowed = await checkEmailAdminPermission()
      if (!allowed) {
        return jsonResponse({ error: 'Forbidden: Email configuration permission required' }, 403)
      }

      const testEmail = String(body.to_email || '').trim()
      if (!testEmail || !testEmail.includes('@')) {
        return jsonResponse({ error: 'Valid test recipient email address is required' }, 400)
      }

      const { data: settings } = await supabaseAdmin
        .from('org_email_settings')
        .select('*')
        .eq('company_id', companyId)
        .maybeSingle()

      const { data: secretRow } = await supabaseAdmin
        .from('org_email_secrets')
        .select('secret_value')
        .eq('company_id', companyId)
        .maybeSingle()

      if (!settings || !settings.sender_email) {
        return jsonResponse({ error: 'Configure Sender Email before running a test.' }, 400)
      }
      if (!secretRow?.secret_value) {
        return jsonResponse({ error: 'SMTP password or API key is not saved yet.' }, 400)
      }

      const subject = `[KAA ERP] Test Email Configuration — ${settings.sender_name || 'PEC'}`
      const html = `
        <div style="font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;">
          <h2 style="margin:0 0 12px;color:#0f172a;">KAA ERP Email Notification Test</h2>
          <p style="color:#475569;font-size:14px;line-height:1.6;">
            This test confirms your server-side email integration (${settings.provider}) is configured and able to send outbound notifications.
          </p>
          <p style="color:#64748b;font-size:12px;margin-top:16px;">
            Global Automatic Dispatch Status: <strong>${settings.is_enabled ? 'ENABLED' : 'DISABLED (Safe Test Mode)'}</strong><br/>
            Sent at: ${new Date().toISOString()}
          </p>
        </div>
      `

      try {
        const result = await sendViaProvider(settings, secretRow.secret_value, {
          to: testEmail,
          subject,
          html,
        })

        await supabaseAdmin.from('email_logs').insert({
          company_id: companyId,
          event_type: 'TEST_EMAIL',
          module: 'ORGANISATION',
          recipient_email: testEmail,
          subject,
          provider: settings.provider,
          status: 'TEST_SENT',
          provider_message_id: result.messageId || null,
          sent_by: callerUser.id,
        })

        await supabaseAdmin
          .from('org_email_settings')
          .update({
            last_tested_at: new Date().toISOString(),
            last_test_status: 'SUCCESS',
            last_test_error: null,
          })
          .eq('company_id', companyId)

        return jsonResponse({ success: true, messageId: result.messageId, message: `Test email sent to ${testEmail}` })
      } catch (sendErr) {
        const cleanErr = sanitizeError(sendErr)
        await supabaseAdmin.from('email_logs').insert({
          company_id: companyId,
          event_type: 'TEST_EMAIL',
          module: 'ORGANISATION',
          recipient_email: testEmail,
          subject,
          provider: settings.provider,
          status: 'FAILED',
          error_message: cleanErr,
          sent_by: callerUser.id,
        })
        await supabaseAdmin
          .from('org_email_settings')
          .update({
            last_tested_at: new Date().toISOString(),
            last_test_status: 'FAILED',
            last_test_error: cleanErr,
          })
          .eq('company_id', companyId)

        return jsonResponse({ success: false, error: cleanErr }, 400)
      }
    }

    // =========================================================================
    // ACTION 3: RETRY FAILED QUEUE ITEM
    // =========================================================================
    if (action === 'retry-failed') {
      const allowed = await checkEmailAdminPermission()
      if (!allowed) {
        return jsonResponse({ error: 'Forbidden: Email management permission required' }, 403)
      }
      const queueId = body.queue_id
      if (!queueId) {
        return jsonResponse({ error: 'queue_id is required' }, 400)
      }
      await supabaseAdmin
        .from('email_queue')
        .update({ status: 'PENDING', last_error: null, scheduled_for: new Date().toISOString() })
        .eq('id', queueId)
        .eq('company_id', companyId)
      // Fall through to process this queue item
    }

    // =========================================================================
    // ACTION 4: PROCESS EMAIL QUEUE (SAFE BYPASS IF DISABLED)
    // =========================================================================
    const { data: settings } = await supabaseAdmin
      .from('org_email_settings')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle()

    const queueFilterIds: string[] = Array.isArray(body.queue_ids)
      ? body.queue_ids
      : body.queue_id
      ? [body.queue_id]
      : []

    let pendingQuery = supabaseAdmin
      .from('email_queue')
      .select('*')
      .eq('company_id', companyId)
      .eq('status', 'PENDING')
      .lte('scheduled_for', new Date().toISOString())
      .order('created_at', { ascending: true })
      .limit(20)

    if (queueFilterIds.length > 0) {
      pendingQuery = pendingQuery.in('id', queueFilterIds)
    }

    const { data: pendingItems } = await pendingQuery
    if (!pendingItems || pendingItems.length === 0) {
      return jsonResponse({ success: true, processed: 0, sent: 0, skipped: 0, failed: 0 })
    }

    // If disabled globally for this company, safely mark queued items as SKIPPED_DISABLED
    if (!settings || !settings.is_enabled) {
      const ids = pendingItems.map((q: any) => q.id)
      await supabaseAdmin
        .from('email_queue')
        .update({ status: 'SKIPPED_DISABLED', last_error: 'Company email notifications are disabled' })
        .in('id', ids)

      await supabaseAdmin.from('email_logs').insert(
        pendingItems.map((q: any) => ({
          company_id: companyId,
          queue_id: q.id,
          event_type: q.event_type,
          module: q.module,
          entity_type: q.entity_type,
          entity_id: q.entity_id,
          recipient_email: q.recipient_email,
          recipient_name: q.recipient_name,
          subject: q.subject,
          provider: settings?.provider || 'SMTP',
          status: 'SKIPPED_DISABLED',
          error_message: 'Email dispatch skipped because company email setting is disabled',
          sent_by: callerUser.id,
        }))
      )

      return jsonResponse({
        success: true,
        processed: pendingItems.length,
        sent: 0,
        skipped: pendingItems.length,
        failed: 0,
        disabled: true,
      })
    }

    const { data: secretRow } = await supabaseAdmin
      .from('org_email_secrets')
      .select('secret_value')
      .eq('company_id', companyId)
      .maybeSingle()

    if (!settings.sender_email || !secretRow?.secret_value) {
      return jsonResponse({
        success: false,
        error: 'Email notifications are enabled but sender email or credentials are missing.',
      }, 400)
    }

    const startOfUtcDay = new Date()
    startOfUtcDay.setUTCHours(0, 0, 0, 0)
    const { count: sentTodayCount } = await supabaseAdmin
      .from('email_logs')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('status', 'SENT')
      .gte('sent_at', startOfUtcDay.toISOString())

    const dailyLimit = Math.max(1, Number(settings.daily_limit || 500))
    let remainingQuota = Math.max(0, dailyLimit - Number(sentTodayCount || 0))
    if (remainingQuota <= 0) {
      return jsonResponse({
        success: false,
        error: `Daily email safety limit (${dailyLimit}) reached for this company.`,
        processed: 0,
        sent: 0,
        failed: 0,
        limit_reached: true,
      }, 429)
    }

    let sent = 0
    let failed = 0

    for (const item of pendingItems) {
      if (remainingQuota <= 0) break
      // Atomic claim
      const { data: claimed } = await supabaseAdmin
        .from('email_queue')
        .update({ status: 'PROCESSING', attempts: (item.attempts || 0) + 1 })
        .eq('id', item.id)
        .eq('status', 'PENDING')
        .select('id')
        .maybeSingle()

      if (!claimed) continue

      try {
        const res = await sendViaProvider(settings, secretRow.secret_value, {
          to: item.recipient_email,
          subject: item.subject,
          html: item.body_html,
          text: item.body_text || undefined,
        })

        await supabaseAdmin
          .from('email_queue')
          .update({ status: 'SENT', sent_at: new Date().toISOString(), last_error: null })
          .eq('id', item.id)

        await supabaseAdmin.from('email_logs').insert({
          company_id: companyId,
          queue_id: item.id,
          event_type: item.event_type,
          module: item.module,
          entity_type: item.entity_type,
          entity_id: item.entity_id,
          recipient_email: item.recipient_email,
          recipient_name: item.recipient_name,
          subject: item.subject,
          provider: settings.provider,
          status: 'SENT',
          provider_message_id: res.messageId || null,
          sent_by: callerUser.id,
        })

        sent++
        remainingQuota--
      } catch (err) {
        const cleanErr = sanitizeError(err)
        const attempts = (item.attempts || 0) + 1
        const maxAttempts = item.max_attempts || 3
        const nextStatus = attempts >= maxAttempts ? 'FAILED' : 'FAILED'

        await supabaseAdmin
          .from('email_queue')
          .update({ status: nextStatus, last_error: cleanErr })
          .eq('id', item.id)

        await supabaseAdmin.from('email_logs').insert({
          company_id: companyId,
          queue_id: item.id,
          event_type: item.event_type,
          module: item.module,
          entity_type: item.entity_type,
          entity_id: item.entity_id,
          recipient_email: item.recipient_email,
          recipient_name: item.recipient_name,
          subject: item.subject,
          provider: settings.provider,
          status: 'FAILED',
          error_message: cleanErr,
          sent_by: callerUser.id,
        })

        failed++
      }
    }

    return jsonResponse({
      success: true,
      processed: sent + failed,
      sent,
      skipped: 0,
      failed,
    })
  } catch (err) {
    return jsonResponse({ error: sanitizeError(err) }, 500)
  }
})
