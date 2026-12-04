import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../../../lib/supabase';
import { useAuth } from '../../../../contexts/AuthContext';
import {
    Clock, Calendar, Download, Search, Loader2, ChevronRight, ChevronDown,
    Printer, Filter, RefreshCw, Users, AlertCircle, CheckCircle2,
    XCircle, Award, FileSpreadsheet, Building2, DollarSign, ShieldAlert
} from 'lucide-react';
import { utils, write } from 'xlsx';

export const OvertimeReport: React.FC = () => {
    const { currentCompanyId } = useAuth();
    const [loading, setLoading] = useState(true);

    // Filters
    const [startDate, setStartDate] = useState(() => {
        const now = new Date();
        const y = now.getFullYear();
        const m = String(now.getMonth() + 1).padStart(2, '0');
        return `${y}-${m}-01`;
    });
    const [endDate, setEndDate] = useState(() => {
        const now = new Date();
        const y = now.getFullYear();
        const m = now.getMonth() + 1;
        const lastDay = new Date(y, m, 0).getDate();
        return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    });

    const [searchTerm, setSearchTerm] = useState('');
    const [selectedDept, setSelectedDept] = useState<string>('');
    const [selectedLocation, setSelectedLocation] = useState<string>('');
    const [selectedStatus, setSelectedStatus] = useState<string>('');
    const [selectedOtType, setSelectedOtType] = useState<string>('ALL');
    const [showPrintMenu, setShowPrintMenu] = useState(false);

    // Master Data
    const [departments, setDepartments] = useState<any[]>([]);
    const [locations, setLocations] = useState<any[]>([]);
    const [reportData, setReportData] = useState<any>(null);
    const [companyInfo, setCompanyInfo] = useState<{ name: string; display_name: string; logo_url: string | null } | null>(null);

    useEffect(() => {
        if (currentCompanyId) {
            fetchDepartments();
            supabase.from('locations').select('id, name').eq('company_id', currentCompanyId).order('name').then(({ data }) => {
                setLocations(data || []);
            });
            supabase.from('companies').select('name, display_name, logo_url').eq('id', currentCompanyId).maybeSingle().then(({ data }) => {
                if (data) setCompanyInfo(data);
            });
        }
    }, [currentCompanyId]);

    useEffect(() => {
        if (currentCompanyId) {
            fetchReport();
        }
    }, [currentCompanyId, startDate, endDate, selectedDept, selectedLocation, selectedStatus]);

    const fetchDepartments = async () => {
        const { data } = await supabase.from('departments').select('id, name').eq('company_id', currentCompanyId).order('name');
        setDepartments(data || []);
    };

    const fetchReport = async () => {
        if (!currentCompanyId) return;
        setLoading(true);
        try {
            const { data, error } = await (supabase as any).rpc('rpc_get_overtime_report', {
                p_company_id: currentCompanyId,
                p_start_date: startDate,
                p_end_date: endDate,
                p_employee_id: null,
                p_department_id: selectedDept ? Number(selectedDept) : null,
                p_approval_status: selectedStatus || null,
                p_location_id: selectedLocation ? Number(selectedLocation) : null
            });

            if (error) throw error;
            setReportData(data);
        } catch (err: any) {
            console.error('Error fetching Overtime Report:', err);
            alert('Failed to load Overtime Report: ' + err.message);
        } finally {
            setLoading(false);
        }
    };

    // Filtered Records
    const filteredRecords = useMemo(() => {
        if (!reportData?.records) return [];
        return reportData.records.filter((r: any) => {
            const matchesSearch = !searchTerm ||
                r.employee_name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
                r.employee_code?.toLowerCase().includes(searchTerm.toLowerCase()) ||
                r.department_name?.toLowerCase().includes(searchTerm.toLowerCase());

            if (!matchesSearch) return false;
            if (selectedOtType !== 'ALL' && r.ot_type !== selectedOtType) return false;
            return true;
        });
    }, [reportData, searchTerm, selectedOtType]);

    // Format Currency
    const formatQar = (amount: number) => {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'QAR' }).format(amount || 0);
    };

    // Export Excel
    const handleExportExcel = () => {
        if (!filteredRecords.length) return alert('No overtime records to export.');

        // Main Overtime Sheet
        const rows = filteredRecords.map((r: any) => ({
            'Employee Code': r.employee_code || '—',
            'Employee Name': r.employee_name || '—',
            'Department': r.department_name || '—',
            'Worksite': r.worksite_name || 'Not Recorded',
            'Date': r.date,
            'Shift': r.shift_name || 'Standard',
            'Scheduled Start': r.scheduled_start || '08:00',
            'Scheduled End': r.scheduled_end || '16:00',
            'Check In': r.check_in ? new Date(r.check_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—',
            'Check Out': r.check_out ? new Date(r.check_out).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—',
            'Attendance Status': r.attendance_status || 'Present',
            'Total Worked Hours': Number(r.total_worked_hours || 0).toFixed(1),
            'Regular Hours': r.regular_hours || 8,
            'Raw OT Hours': Number(r.raw_ot_hours || 0).toFixed(1),
            'Eligible OT Hours': Number(r.eligible_ot_hours || 0).toFixed(1),
            'Approved OT Hours': Number(r.approved_ot_hours_display ?? 0).toFixed(1),
            'OT Type': r.ot_type || 'Regular Day OT',
            'Multiplier': `${r.multiplier || 1.5}x`,
            'Estimated OT Amount (QAR)': r.estimated_ot_amount || 0,
            'OT Approval Status': r.ot_approval_status || r.final_approval_status || 'Not Applied',
            'Approver': r.pending_approver_name || r.approver_name || '—',
            'Approved At': r.approved_at ? new Date(r.approved_at).toLocaleDateString() : '—',
            'Remarks': r.ot_reason || '—'
        }));

        // Department Summary Sheet
        const deptRows = (reportData?.department_summary || []).map((d: any) => ({
            'Department': d.department,
            'Employees with OT': d.employees_count,
            'OT Days': d.ot_days,
            'Total OT Hours': d.total_ot_hours,
            'Approved OT Hours': d.approved_ot_hours,
            'Total OT Cost (QAR)': d.total_ot_cost
        }));

        const wb = utils.book_new();
        const wsMain = utils.json_to_sheet(rows);
        const wsDept = utils.json_to_sheet(deptRows);

        utils.book_append_sheet(wb, wsMain, 'Overtime Details');
        utils.book_append_sheet(wb, wsDept, 'Department Summary');

        const wbout = write(wb, { bookType: 'xlsx', type: 'array' });
        const blob = new Blob([wbout], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Overtime_Report_${startDate}_to_${endDate}.xlsx`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleExportCSV = () => {
        if (!filteredRecords.length) return alert('No overtime records to export.');
        const headers = [
            'Employee Code', 'Employee Name', 'Department', 'Worksite', 'Date', 'Shift',
            'Attendance Status', 'Worked Hours', 'Eligible OT Hours', 'Approved OT Hours',
            'OT Type', 'Est. Amount (QAR)', 'OT Approval Status', 'Approver', 'Remarks'
        ];
        const rows = filteredRecords.map((r: any) => [
            `"${r.employee_code || ''}"`,
            `"${r.employee_name || ''}"`,
            `"${r.department_name || ''}"`,
            `"${r.worksite_name || 'Not Recorded'}"`,
            r.date,
            `"${r.shift_name || 'Standard'}"`,
            `"${r.attendance_status || 'Present'}"`,
            Number(r.total_worked_hours || 0).toFixed(1),
            Number(r.eligible_ot_hours || 0).toFixed(1),
            Number(r.approved_ot_hours_display ?? 0).toFixed(1),
            `"${r.ot_type || 'Regular Day OT'}"`,
            r.estimated_ot_amount || 0,
            `"${r.ot_approval_status || r.final_approval_status || 'Not Applied'}"`,
            `"${r.pending_approver_name || r.approver_name || ''}"`,
            `"${String(r.ot_reason || '').replace(/"/g, '""')}"`
        ].join(','));
        const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows].join('\n');
        const link = document.createElement('a');
        link.setAttribute('href', encodeURI(csvContent));
        link.setAttribute('download', `Overtime_Report_${startDate}_to_${endDate}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    // ==========================================
    // Standalone Clean Multi-Page Print Generator
    // ==========================================
    const generatePrintHTML = (mode: 'detailed_all' | 'summary' | 'current') => {
        const recordsToPrint = mode === 'current'
            ? filteredRecords
            : (reportData?.records || []);

        const generatedDate = new Date().toLocaleString('en-US', {
            dateStyle: 'medium',
            timeStyle: 'short'
        });

        const summary = reportData?.summary || {
            total_employees: 0,
            total_ot_days: 0,
            total_ot_hours: 0,
            approved_ot_hours: 0,
            pending_ot_hours: 0,
            rejected_ot_hours: 0,
            total_estimated_cost: 0
        };

        const deptSummary = reportData?.department_summary || [];

        // Build Department Summary Table HTML
        let deptHtml = '';
        if (deptSummary.length > 0 && (mode === 'summary' || mode === 'detailed_all')) {
            deptHtml = `
                <div style="margin-bottom: 12px;">
                    <div style="font-weight: 800; font-size: 8.5pt; text-transform: uppercase; color: #1e293b; margin-bottom: 4px;">
                        Department-Level Overtime Summary
                    </div>
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th>Department</th>
                                <th style="text-align: center;">Employees with OT</th>
                                <th style="text-align: center;">OT Days</th>
                                <th style="text-align: center;">Total OT Hours</th>
                                <th style="text-align: center;">Approved OT Hours</th>
                                <th style="text-align: right;">Total Estimated Cost (QAR)</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${deptSummary.map((d: any) => `
                                <tr>
                                    <td style="font-weight: bold;">${d.department}</td>
                                    <td style="text-align: center;">${d.employees_count}</td>
                                    <td style="text-align: center;">${d.ot_days}</td>
                                    <td style="text-align: center; font-weight: bold; color: #b45309;">${d.total_ot_hours}h</td>
                                    <td style="text-align: center; font-weight: bold; color: #047857;">${d.approved_ot_hours}h</td>
                                    <td style="text-align: right; font-weight: bold;">${formatQar(d.total_ot_cost)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            `;
        }

        // Build Detailed Table HTML
        let detailsHtml = '';
        if (mode === 'detailed_all' || mode === 'current') {
            detailsHtml = `
                <div>
                    <div style="font-weight: 800; font-size: 8.5pt; text-transform: uppercase; color: #1e293b; margin-bottom: 4px; display: flex; justify-content: space-between;">
                        <span>Detailed Overtime Statement (${recordsToPrint.length} Records)</span>
                        <span style="font-size: 7.5pt; color: #64748b;">Daily Cap: ${reportData?.rules?.max_daily_cap || 4.0}h • Regular: ${reportData?.rules?.standard_multiplier || 1.5}x • Weekend/Holiday: ${reportData?.rules?.weekend_multiplier || 2.0}x</span>
                    </div>
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th style="width: 25px;">#</th>
                                <th>Employee</th>
                                <th>Department</th>
                                <th>Worksite</th>
                                <th>Date</th>
                                <th>Shift</th>
                                <th>Actual In / Out</th>
                                <th style="text-align: center;">Worked</th>
                                <th style="text-align: center;">Eligible OT</th>
                                <th style="text-align: center;">Appr OT</th>
                                <th>OT Type</th>
                                <th style="text-align: right;">Est. Pay</th>
                                <th style="text-align: center;">OT Approval</th>
                                <th>Approver / Reason</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${recordsToPrint.map((r: any, idx: number) => {
                                const inTime = r.check_in ? new Date(r.check_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
                                const outTime = r.check_out ? new Date(r.check_out).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
                                const dayName = new Date(r.date).toLocaleDateString('en-US', { weekday: 'short' });
                                const otStatus = r.ot_approval_status || r.final_approval_status || 'Not Applied';

                                const statusClass = 
                                    otStatus === 'Approved' ? 'badge-approved' :
                                    otStatus === 'Pending Approval' || otStatus === 'Pending' ? 'badge-pending' :
                                    otStatus === 'Rejected' ? 'badge-rejected' : 'badge-default';

                                const otTypeClass = 
                                    r.ot_type === 'Holiday OT' ? 'badge-ot-holiday' :
                                    r.ot_type === 'Weekend OT' ? 'badge-ot-weekend' : 'badge-ot-regular';

                                return `
                                    <tr>
                                        <td style="color: #64748b; text-align: center;">${idx + 1}</td>
                                        <td>
                                            <div style="font-weight: bold; color: #0f172a;">${r.employee_name || '—'}</div>
                                            <div style="font-size: 7pt; color: #64748b; font-family: monospace;">${r.employee_code || ''}</div>
                                        </td>
                                        <td style="color: #334155;">${r.department_name || '—'}</td>
                                        <td style="color: #334155; font-weight: 600;">${r.worksite_name || 'Not Recorded'}</td>
                                        <td style="white-space: nowrap; font-weight: 600;">
                                            ${r.date} <span style="font-size: 6.5pt; color: #64748b;">(${dayName})</span>
                                        </td>
                                        <td>
                                            <div style="font-weight: 500;">${r.shift_name || 'Standard'}</div>
                                            <div style="font-size: 6.5pt; color: #64748b; font-family: monospace;">
                                                ${r.scheduled_start ? `${r.scheduled_start.slice(0, 5)} - ${r.scheduled_end.slice(0, 5)}` : '08:00 - 16:00'}
                                            </div>
                                        </td>
                                        <td style="font-family: monospace; font-size: 7pt;">
                                            <div>In: ${inTime}</div>
                                            <div>Out: ${outTime}</div>
                                        </td>
                                        <td style="text-align: center; font-weight: 600;">${Number(r.total_worked_hours || 0).toFixed(1)}h</td>
                                        <td style="text-align: center; font-weight: 800; color: #b45309; background: #fffbeb;">
                                            ${Number(r.eligible_ot_hours || 0).toFixed(1)}h
                                        </td>
                                        <td style="text-align: center; font-weight: 800; color: #047857; background: #ecfdf5;">
                                            ${Number(r.approved_ot_hours_display ?? 0).toFixed(1)}h
                                        </td>
                                        <td>
                                            <span class="badge ${otTypeClass}">
                                                ${r.ot_type || 'Regular'} (${r.multiplier || 1.5}x)
                                            </span>
                                        </td>
                                        <td style="text-align: right; font-weight: bold; font-family: monospace;">
                                            ${formatQar(r.estimated_ot_amount)}
                                        </td>
                                        <td style="text-align: center;">
                                            <span class="badge ${statusClass}">${otStatus}</span>
                                        </td>
                                        <td style="font-size: 7pt; color: #475569;">
                                            <div>${r.pending_approver_name || r.approver_name || '—'}</div>
                                            ${r.ot_reason ? `<div style="font-style: italic; color: #64748b;">${r.ot_reason}</div>` : ''}
                                        </td>
                                    </tr>
                                `;
                            }).join('')}
                            ${recordsToPrint.length === 0 ? `
                                <tr>
                                    <td colspan="14" style="text-align: center; padding: 16px; color: #64748b;">
                                        No overtime records found for this period and filter selection.
                                    </td>
                                </tr>
                            ` : ''}
                        </tbody>
                    </table>
                </div>
            `;
        }

        return `
            <!DOCTYPE html>
            <html>
            <head>
                <title>Overtime Statement — ${companyInfo?.display_name || companyInfo?.name || 'KAA ERP'}</title>
                <meta charset="utf-8" />
                <style>
                    @page {
                        size: A4 landscape;
                        margin: 8mm 6mm 8mm 6mm;
                    }
                    * { box-sizing: border-box; }
                    body {
                        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
                        color: #0f172a;
                        background: white;
                        margin: 0;
                        padding: 0;
                        font-size: 7.5pt;
                        -webkit-print-color-adjust: exact !important;
                        print-color-adjust: exact !important;
                    }
                    .report-header {
                        display: flex;
                        justify-content: space-between;
                        align-items: flex-start;
                        border-bottom: 2px solid #0f172a;
                        padding-bottom: 6px;
                        margin-bottom: 6px;
                    }
                    .company-name {
                        font-size: 13pt;
                        font-weight: 900;
                        text-transform: uppercase;
                        letter-spacing: -0.3px;
                        color: #0f172a;
                        margin: 0;
                    }
                    .report-subtitle {
                        font-size: 8.5pt;
                        font-weight: 700;
                        color: #475569;
                        margin-top: 2px;
                    }
                    .header-meta {
                        text-align: right;
                        font-size: 7.5pt;
                        color: #64748b;
                        font-family: monospace;
                    }
                    .kpi-strip {
                        display: grid;
                        grid-template-columns: repeat(6, 1fr);
                        gap: 6px;
                        background: #f8fafc;
                        border: 1px solid #cbd5e1;
                        border-radius: 4px;
                        padding: 4px 8px;
                        margin-bottom: 8px;
                        font-size: 7.5pt;
                    }
                    .kpi-item span { color: #64748b; font-size: 7pt; display: block; }
                    .kpi-item strong { color: #0f172a; font-size: 8.5pt; }

                    table.data-table {
                        width: 100%;
                        border-collapse: collapse;
                        font-size: 7.2pt;
                        margin-bottom: 8px;
                    }
                    table.data-table thead {
                        display: table-header-group;
                    }
                    table.data-table tr {
                        page-break-inside: avoid;
                    }
                    table.data-table th {
                        background-color: #f1f5f9;
                        color: #1e293b;
                        font-weight: 700;
                        font-size: 7pt;
                        text-transform: uppercase;
                        padding: 3px 4px;
                        border: 1px solid #cbd5e1;
                        text-align: left;
                    }
                    table.data-table td {
                        padding: 2px 4px;
                        border: 1px solid #e2e8f0;
                        color: #0f172a;
                    }
                    table.data-table tbody tr:nth-child(even) {
                        background-color: #f8fafc;
                    }

                    .badge {
                        display: inline-block;
                        padding: 1px 4px;
                        border-radius: 3px;
                        font-size: 6.5pt;
                        font-weight: bold;
                        text-transform: uppercase;
                    }
                    .badge-approved { background: #d1fae5; color: #065f46; border: 1px solid #a7f3d0; }
                    .badge-pending { background: #fef3c7; color: #92400e; border: 1px solid #fde68a; }
                    .badge-rejected { background: #ffe4e6; color: #9f1239; border: 1px solid #fecdd3; }
                    .badge-default { background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; }
                    .badge-ot-regular { background: #fef3c7; color: #92400e; border: 1px solid #fde68a; }
                    .badge-ot-weekend { background: #ede9fe; color: #5b21b6; border: 1px solid #ddd6fe; }
                    .badge-ot-holiday { background: #ffe4e6; color: #9f1239; border: 1px solid #fecdd3; }

                    .signature-block {
                        display: flex;
                        justify-content: space-between;
                        align-items: flex-end;
                        padding-top: 25px;
                        margin-top: 15px;
                        border-top: 1px solid #cbd5e1;
                        page-break-inside: avoid;
                    }
                    .sig-box {
                        text-align: center;
                        width: 180px;
                    }
                    .sig-line {
                        border-bottom: 1px solid #475569;
                        padding-bottom: 20px;
                        margin-bottom: 4px;
                    }
                    .sig-title {
                        font-size: 7.5pt;
                        font-weight: bold;
                        color: #1e293b;
                    }
                </style>
            </head>
            <body>
                <div class="report-header">
                    <div style="display: flex; align-items: center; gap: 10px;">
                        ${companyInfo?.logo_url ? `<img src="${companyInfo.logo_url}" alt="Logo" style="height: 36px; width: auto; max-width: 140px; object-fit: contain; border-radius: 4px; background: white; padding: 1px;" />` : ''}
                        <div>
                            <div class="company-name">${companyInfo?.display_name || companyInfo?.name || 'POWER ENGINEERING CORPORATION'}</div>
                            <div class="report-subtitle">Overtime Statement & Authorization — Period: ${startDate} to ${endDate}</div>
                        </div>
                    </div>
                    <div class="header-meta">
                        <div>Generated: ${generatedDate}</div>
                        <div>Total Records: ${recordsToPrint.length} | Format: ${mode.toUpperCase()}</div>
                    </div>
                </div>

                <div class="kpi-strip">
                    <div class="kpi-item"><span>OT Personnel:</span> <strong>${summary.total_employees} staff</strong></div>
                    <div class="kpi-item"><span>Total OT Hours:</span> <strong style="color: #b45309;">${summary.total_ot_hours} hrs</strong></div>
                    <div class="kpi-item"><span>Approved OT:</span> <strong style="color: #059669;">${summary.approved_ot_hours} hrs</strong></div>
                    <div class="kpi-item"><span>Pending Review:</span> <strong style="color: #d97706;">${summary.pending_ot_hours} hrs</strong></div>
                    <div class="kpi-item"><span>Declined / Rejected:</span> <strong style="color: #dc2626;">${summary.rejected_ot_hours} hrs</strong></div>
                    <div class="kpi-item"><span>Total Est. Cost:</span> <strong style="color: #4f46e5;">${formatQar(summary.total_estimated_cost)}</strong></div>
                </div>

                ${deptHtml}
                ${detailsHtml}

                <div class="signature-block">
                    <div class="sig-box">
                        <div class="sig-line"></div>
                        <div class="sig-title">Prepared By (Timekeeper / HR)</div>
                    </div>
                    <div class="sig-box">
                        <div class="sig-line"></div>
                        <div class="sig-title">Verified By (Department Head)</div>
                    </div>
                    <div class="sig-box">
                        <div class="sig-line"></div>
                        <div class="sig-title">Approved By (Operations / MD)</div>
                    </div>
                </div>
            </body>
            </html>
        `;
    };

    // Print Execution using Clean Isolated Iframe (Generates Full Multi-Page Document)
    const handlePrintAction = (mode: 'detailed_all' | 'summary' | 'current') => {
        setShowPrintMenu(false);
        const html = generatePrintHTML(mode);

        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow?.document || iframe.contentDocument;
        if (doc) {
            doc.open();
            doc.write(html);
            doc.close();

            setTimeout(() => {
                iframe.contentWindow?.focus();
                iframe.contentWindow?.print();
                setTimeout(() => {
                    if (document.body.contains(iframe)) {
                        document.body.removeChild(iframe);
                    }
                }, 2000);
            }, 300);
        }
    };

    return (
        <div className="space-y-6 animate-page-enter print:space-y-3 print:m-0 print:p-0">
            {/* Embedded Print Stylesheet for Landscape Full A4 Layout */}
            <style>{`
                @media print {
                    @page {
                        size: A4 landscape;
                        margin: 8mm 6mm 8mm 6mm;
                    }
                    html, body {
                        background: white !important;
                        color: #0f172a !important;
                        font-size: 8pt !important;
                        -webkit-print-color-adjust: exact !important;
                        print-color-adjust: exact !important;
                    }
                    aside, nav, header, .no-print, button, input, select {
                        display: none !important;
                    }
                    .print-only {
                        display: block !important;
                    }
                }
            `}</style>

            {/* Header */}
            <div className="no-print bg-white dark:bg-zinc-900 p-6 rounded-[2rem] border border-slate-200 dark:border-zinc-800 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <div className="flex items-center gap-3">
                        {companyInfo?.logo_url ? (
                            <img
                                src={companyInfo.logo_url}
                                alt="Company Logo"
                                className="h-10 w-auto max-w-[140px] object-contain rounded-xl border border-slate-200 dark:border-zinc-700 bg-white p-1 shadow-sm"
                            />
                        ) : (
                            <div className="p-2 bg-amber-50 dark:bg-amber-950/30 text-amber-600 rounded-xl">
                                <Clock className="w-6 h-6" />
                            </div>
                        )}
                        <div>
                            <div className="text-[11px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-wider">
                                {companyInfo?.display_name || companyInfo?.name || 'POWER ENGINEERING CORPORATION'}
                            </div>
                            <h2 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">Overtime Report</h2>
                        </div>
                    </div>
                    <p className="text-slate-500 dark:text-slate-400 text-sm mt-1">
                        Employee-wise & date-wise overtime statements calculated with company multipliers (1.5x/2.0x), daily caps, and approval workflows.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto">
                    <div className="flex items-center gap-2 bg-slate-50 dark:bg-zinc-800 p-1.5 rounded-xl border border-slate-200 dark:border-zinc-700">
                        <input
                            type="date"
                            value={startDate}
                            onChange={e => setStartDate(e.target.value)}
                            className="bg-transparent text-xs font-bold text-slate-700 dark:text-slate-200 outline-none px-2"
                        />
                        <span className="text-xs text-slate-400">to</span>
                        <input
                            type="date"
                            value={endDate}
                            onChange={e => setEndDate(e.target.value)}
                            className="bg-transparent text-xs font-bold text-slate-700 dark:text-slate-200 outline-none px-2"
                        />
                    </div>

                    <button
                        onClick={fetchReport}
                        disabled={loading}
                        className="p-2.5 bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 rounded-xl transition-all font-bold text-sm"
                        title="Refresh"
                    >
                        <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                    </button>

                    <button
                        onClick={handleExportExcel}
                        className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold shadow-lg shadow-emerald-500/20 transition-all flex items-center gap-2"
                    >
                        <FileSpreadsheet className="w-4 h-4" /> Export Excel
                    </button>

                    {/* Print Dropdown Menu */}
                    <div className="relative">
                        <button
                            onClick={() => setShowPrintMenu(!showPrintMenu)}
                            className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-bold shadow-lg shadow-indigo-500/20 transition-all flex items-center gap-2"
                        >
                            <Printer className="w-4 h-4" />
                            <span>Print Report</span>
                            <ChevronDown className="w-3.5 h-3.5 opacity-80" />
                        </button>

                        {showPrintMenu && (
                            <>
                                <div className="fixed inset-0 z-40" onClick={() => setShowPrintMenu(false)} />
                                <div className="absolute right-0 mt-2 w-80 bg-white dark:bg-zinc-800 rounded-2xl shadow-2xl border border-slate-200 dark:border-zinc-700 py-2 z-50 animate-in fade-in zoom-in-95">
                                    <div className="px-4 py-2 border-b border-slate-100 dark:border-zinc-700 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                                        Select Print Format
                                    </div>

                                    <button
                                        onClick={() => handlePrintAction('detailed_all')}
                                        className="w-full px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-zinc-700/50 flex items-start gap-3 transition-colors"
                                    >
                                        <div className="p-2 bg-indigo-50 dark:bg-indigo-950/30 text-indigo-600 rounded-xl mt-0.5">
                                            <Clock className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-xs font-bold text-slate-800 dark:text-white">Print Full Overtime Dossier</div>
                                            <div className="text-[11px] text-slate-500">Full multi-page statement for all {reportData?.records?.length || 0} records</div>
                                        </div>
                                    </button>

                                    <button
                                        onClick={() => handlePrintAction('summary')}
                                        className="w-full px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-zinc-700/50 flex items-start gap-3 transition-colors"
                                    >
                                        <div className="p-2 bg-purple-50 dark:bg-purple-950/30 text-purple-600 rounded-xl mt-0.5">
                                            <Building2 className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-xs font-bold text-slate-800 dark:text-white">Print Department Summary Only</div>
                                            <div className="text-[11px] text-slate-500">Executive breakdown by department & cost</div>
                                        </div>
                                    </button>

                                    <button
                                        onClick={() => handlePrintAction('current')}
                                        className="w-full px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-zinc-700/50 flex items-start gap-3 transition-colors"
                                    >
                                        <div className="p-2 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 rounded-xl mt-0.5">
                                            <Printer className="w-4 h-4" />
                                        </div>
                                        <div>
                                            <div className="text-xs font-bold text-slate-800 dark:text-white">Print Filtered Screen Selection</div>
                                            <div className="text-[11px] text-slate-500">Full multi-page list for current filters ({filteredRecords.length} records)</div>
                                        </div>
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* Filter Bar */}
            <div className="no-print bg-slate-50 dark:bg-zinc-900/60 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                        type="text"
                        placeholder="Search employee / code / dept..."
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        className="w-full pl-9 pr-3 py-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none focus:ring-2 focus:ring-amber-500/20"
                    />
                </div>

                <select
                    value={selectedDept}
                    onChange={(e) => setSelectedDept(e.target.value)}
                    className="p-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                >
                    <option value="">All Departments</option>
                    {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>

                <select
                    value={selectedLocation}
                    onChange={(e) => setSelectedLocation(e.target.value)}
                    className="p-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                >
                    <option value="">All Worksites / Locations</option>
                    {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>

                <select
                    value={selectedOtType}
                    onChange={(e) => setSelectedOtType(e.target.value)}
                    className="p-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                >
                    <option value="ALL">All OT Types</option>
                    <option value="Regular Day OT">Regular Day OT (1.5x)</option>
                    <option value="Weekend OT">Weekend OT (2.0x)</option>
                    <option value="Holiday OT">Holiday OT (2.0x)</option>
                </select>

                <div className="flex gap-2">
                    <select
                        value={selectedStatus}
                        onChange={(e) => setSelectedStatus(e.target.value)}
                        className="flex-1 p-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 rounded-xl text-xs font-semibold outline-none"
                    >
                        <option value="">All Approval Statuses</option>
                        <option value="Approved">Approved</option>
                        <option value="Partially Approved">Partially Approved</option>
                        <option value="Pending">Pending</option>
                        <option value="Returned for Correction">Returned for Correction</option>
                        <option value="Rejected">Rejected</option>
                        <option value="Cancelled">Cancelled</option>
                        <option value="Not Applied">Not Applied</option>
                    </select>
                    <button
                        type="button"
                        onClick={handleExportCSV}
                        className="px-2.5 py-2 bg-white dark:bg-zinc-800 border border-slate-200 dark:border-zinc-700 hover:border-emerald-400 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200"
                        title="Export CSV"
                    >
                        CSV
                    </button>
                </div>
            </div>

            {/* Summary KPI Cards */}
            <div className="no-print grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">OT Staff</p>
                    <h3 className="text-2xl font-black text-slate-900 dark:text-white mt-1">
                        {reportData?.summary?.total_employees || 0}
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">{reportData?.summary?.total_ot_days || 0} OT shifts</p>
                </div>

                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-amber-500 uppercase tracking-wider">Total OT Hours</p>
                    <h3 className="text-2xl font-black text-amber-500 mt-1">
                        {reportData?.summary?.total_ot_hours || 0} hrs
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">Eligible capped OT</p>
                </div>

                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-emerald-600 uppercase tracking-wider">Approved OT</p>
                    <h3 className="text-2xl font-black text-emerald-600 mt-1">
                        {reportData?.summary?.approved_ot_hours || 0} hrs
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">Ready for payroll</p>
                </div>

                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-amber-600 uppercase tracking-wider">Pending OT</p>
                    <h3 className="text-2xl font-black text-amber-600 mt-1">
                        {reportData?.summary?.pending_ot_hours || 0} hrs
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">Awaiting manager approval</p>
                </div>

                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-rose-600 uppercase tracking-wider">Rejected OT</p>
                    <h3 className="text-2xl font-black text-rose-600 mt-1">
                        {reportData?.summary?.rejected_ot_hours || 0} hrs
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">Declined requests</p>
                </div>

                <div className="bg-white dark:bg-zinc-900 p-4 rounded-2xl border border-slate-200 dark:border-zinc-800 shadow-sm">
                    <p className="text-[11px] font-bold text-indigo-600 uppercase tracking-wider">Est. OT Cost</p>
                    <h3 className="text-2xl font-black text-indigo-600 mt-1">
                        {formatQar(reportData?.summary?.total_estimated_cost || 0)}
                    </h3>
                    <p className="text-[11px] text-slate-500 mt-0.5">Salary-linked estimate</p>
                </div>
            </div>

            {/* Department Summary Table (Collapsible) */}
            {reportData?.department_summary && reportData.department_summary.length > 0 && (
                <div className="no-print bg-white dark:bg-zinc-900 rounded-2xl border border-slate-200 dark:border-zinc-800 p-5 shadow-sm space-y-3">
                    <h3 className="font-bold text-sm text-slate-800 dark:text-white flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-indigo-500" /> Department-Level Overtime Summary
                    </h3>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                            <thead>
                                <tr className="bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-slate-300 font-bold uppercase border-b border-slate-200 dark:border-zinc-700">
                                    <th className="p-2.5">Department</th>
                                    <th className="p-2.5 text-center">Employees with OT</th>
                                    <th className="p-2.5 text-center">OT Days</th>
                                    <th className="p-2.5 text-center">Total OT Hours</th>
                                    <th className="p-2.5 text-center text-emerald-600">Approved OT Hours</th>
                                    <th className="p-2.5 text-right font-black">Estimated Cost (QAR)</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                                {reportData.department_summary.map((d: any) => (
                                    <tr key={d.department} className="hover:bg-slate-50 dark:hover:bg-zinc-800/50">
                                        <td className="p-2.5 font-bold text-slate-900 dark:text-white">{d.department}</td>
                                        <td className="p-2.5 text-center font-medium">{d.employees_count}</td>
                                        <td className="p-2.5 text-center font-medium">{d.ot_days}</td>
                                        <td className="p-2.5 text-center font-bold text-amber-500">{d.total_ot_hours}h</td>
                                        <td className="p-2.5 text-center font-bold text-emerald-600">{d.approved_ot_hours}h</td>
                                        <td className="p-2.5 text-right font-black text-slate-900 dark:text-white">{formatQar(d.total_ot_cost)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* Detailed Table */}
            <div className="bg-white dark:bg-zinc-900 rounded-[2rem] border border-slate-200 dark:border-zinc-800 shadow-sm overflow-hidden print:border-none print:shadow-none print:rounded-none">
                <div className="no-print p-4 border-b border-slate-100 dark:border-zinc-800 bg-slate-50/50 dark:bg-zinc-800/30 flex justify-between items-center">
                    <span className="text-sm font-bold text-slate-700 dark:text-slate-300">
                        Showing {filteredRecords.length} Overtime Records
                    </span>
                    <span className="text-xs text-slate-400">
                        Cap: Max {reportData?.rules?.max_daily_cap || 4.0}h/day • Standard: {reportData?.rules?.standard_multiplier || 1.5}x • Weekend/Holiday: {reportData?.rules?.weekend_multiplier || 2.0}x
                    </span>
                </div>

                {loading ? (
                    <div className="flex flex-col items-center justify-center py-20">
                        <Loader2 className="w-8 h-8 text-amber-500 animate-spin mb-3" />
                        <p className="text-sm font-bold text-slate-500">Calculating overtime statement...</p>
                    </div>
                ) : filteredRecords.length === 0 ? (
                    <div className="text-center py-20 text-slate-400 font-semibold">
                        No overtime hours recorded for the selected date range and filters.
                    </div>
                ) : (
                    <div className="overflow-x-auto print:overflow-visible">
                        <table className="w-full text-left text-xs border-collapse">
                            <thead>
                                <tr className="bg-slate-100/70 dark:bg-zinc-800 text-slate-600 dark:text-slate-300 font-bold uppercase border-b border-slate-200 dark:border-zinc-700">
                                    <th className="p-3">Employee</th>
                                    <th className="p-3">Department</th>
                                    <th className="p-3">Worksite</th>
                                    <th className="p-3">Date</th>
                                    <th className="p-3">Shift & Hours</th>
                                    <th className="p-3 font-mono">Actual In / Out</th>
                                    <th className="p-3 text-center">Worked</th>
                                    <th className="p-3 text-center">Raw OT</th>
                                    <th className="p-3 text-center text-amber-500 font-black">Eligible OT</th>
                                    <th className="p-3 text-center text-emerald-600 font-black">Appr OT</th>
                                    <th className="p-3">OT Type</th>
                                    <th className="p-3 text-right">Est. Pay</th>
                                    <th className="p-3 text-center">OT Approval Status</th>
                                    <th className="p-3">Approver / Reason</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-zinc-800">
                                {filteredRecords.map((r: any) => (
                                    <tr key={r.id || `${r.employee_id}_${r.date}`} className="hover:bg-slate-50 dark:hover:bg-zinc-800/50">
                                        <td className="p-3">
                                            <div className="font-bold text-slate-900 dark:text-white">{r.employee_name}</div>
                                            <div className="text-[11px] text-slate-400 font-mono">{r.employee_code}</div>
                                        </td>
                                        <td className="p-3 font-medium text-slate-600 dark:text-slate-300">{r.department_name}</td>
                                        <td className="p-3">
                                            <span className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold ${
                                                !r.worksite_name || r.worksite_name === 'Not Recorded'
                                                    ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800'
                                                    : 'bg-amber-50 text-amber-700 dark:bg-amber-900/20 dark:text-amber-300'
                                            }`}>
                                                {r.worksite_name || 'Not Recorded'}
                                            </span>
                                        </td>
                                        <td className="p-3 font-bold whitespace-nowrap">
                                            {r.date} <span className="text-[10px] text-slate-400 font-normal">({new Date(r.date).toLocaleDateString('en-US', { weekday: 'short' })})</span>
                                        </td>
                                        <td className="p-3">
                                            <div className="font-medium text-slate-800 dark:text-slate-200">{r.shift_name || 'Standard'}</div>
                                            <div className="text-[11px] text-slate-400 font-mono">
                                                {r.scheduled_start ? `${r.scheduled_start.slice(0, 5)} - ${r.scheduled_end.slice(0, 5)}` : '08:00 - 16:00'}
                                            </div>
                                        </td>
                                        <td className="p-3 font-mono text-[11px]">
                                            <div>In: <strong className="text-slate-800 dark:text-slate-200">{r.check_in ? new Date(r.check_in).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</strong></div>
                                            <div>Out: <strong className="text-slate-800 dark:text-slate-200">{r.check_out ? new Date(r.check_out).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}</strong></div>
                                        </td>
                                        <td className="p-3 text-center font-bold text-slate-700 dark:text-slate-300">{Number(r.total_worked_hours || 0).toFixed(1)}h</td>
                                        <td className="p-3 text-center font-semibold text-slate-500">{Number(r.raw_ot_hours || 0).toFixed(1)}h</td>
                                        <td className="p-3 text-center font-black text-amber-500 bg-amber-50/50 dark:bg-amber-950/20 rounded-lg">
                                            {Number(r.eligible_ot_hours || 0).toFixed(1)}h
                                        </td>
                                        <td className="p-3 text-center font-black text-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-lg">
                                            {Number(r.approved_ot_hours_display ?? 0).toFixed(1)}h
                                        </td>
                                        <td className="p-3">
                                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                                r.ot_type === 'Holiday OT' ? 'bg-rose-50 text-rose-600 dark:bg-rose-950/30' :
                                                r.ot_type === 'Weekend OT' ? 'bg-purple-50 text-purple-600 dark:bg-purple-950/30' :
                                                'bg-amber-50 text-amber-600 dark:bg-amber-950/30'
                                            }`}>
                                                {r.ot_type} ({r.multiplier}x)
                                            </span>
                                        </td>
                                        <td className="p-3 text-right font-black text-slate-900 dark:text-white">
                                            {formatQar(r.estimated_ot_amount)}
                                        </td>
                                        <td className="p-3 text-center">
                                            <span className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border ${
                                                (r.ot_approval_status || r.final_approval_status) === 'Approved' ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950/20' :
                                                (r.ot_approval_status || r.final_approval_status) === 'Partially Approved' ? 'bg-sky-50 text-sky-600 border-sky-200 dark:bg-sky-950/20' :
                                                (r.ot_approval_status || r.final_approval_status) === 'Pending Approval' || r.final_approval_status === 'Pending' ? 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-950/20' :
                                                (r.ot_approval_status || r.final_approval_status) === 'Rejected' ? 'bg-rose-50 text-rose-600 border-rose-200 dark:bg-rose-950/20' :
                                                'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800'
                                            }`}>
                                                {r.ot_approval_status || r.final_approval_status}
                                            </span>
                                        </td>
                                        <td className="p-3 text-slate-500 text-[11px]">
                                            <div>{r.pending_approver_name || r.approver_name || '—'}</div>
                                            {r.ot_reason && <div className="text-[10px] text-slate-400 italic truncate max-w-[140px]">{r.ot_reason}</div>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
};
