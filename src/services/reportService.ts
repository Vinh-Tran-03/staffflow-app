import { Platform } from 'react-native';
import { doc, setDoc } from 'firebase/firestore';
import * as XLSX from 'xlsx';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AttendanceRecord,
  AuthSession,
  EmployeeMonthlySummary,
  ReportExportLog,
} from '../types/models';
import { generateId } from '../utils/crypto';
import { formatVnDateTime } from '../utils/time';
import { saveAndShareExcelWorkbook } from '../utils/excelFileHelper';

export function buildMonthlySummaries(
  records: AttendanceRecord[]
): EmployeeMonthlySummary[] {
  const map = new Map<
    string,
    EmployeeMonthlySummary & { workDates: Set<string>; offDates: Set<string> }
  >();

  for (const r of records) {
    let entry = map.get(r.employeeId);
    if (!entry) {
      entry = {
        employeeId: r.employeeId,
        employeeCode: r.employeeCode,
        employeeName: r.employeeName,
        position: r.position,
        workingDays: 0,
        offDays: 0,
        totalShifts: 0,
        scheduledHours: 0,
        actualHours: 0,
        lateCount: 0,
        earlyLeaveCount: 0,
        missingPunchCount: 0,
        workDates: new Set<string>(),
        offDates: new Set<string>(),
      };
      map.set(r.employeeId, entry);
    }

    if (r.isOff) {
      entry.offDates.add(r.date);
    } else {
      entry.workDates.add(r.date);
      entry.totalShifts += 1;
      entry.scheduledHours += r.scheduledMinutes / 60;
      entry.actualHours += r.actualMinutes / 60;
      if (r.lateMinutes > 0 || r.status === 'late') entry.lateCount += 1;
      if (r.earlyLeaveMinutes > 0 || r.status === 'early_leave') entry.earlyLeaveCount += 1;
      if (r.status === 'missing_punch') entry.missingPunchCount += 1;
    }
  }

  const { compareByExcelOrder } = require('../utils/employeeOrder');
  return Array.from(map.values())
    .map(({ workDates, offDates, ...rest }) => ({
      ...rest,
      workingDays: workDates.size,
      offDays: offDates.size,
      scheduledHours: Math.round(rest.scheduledHours * 100) / 100,
      actualHours: Math.round(rest.actualHours * 100) / 100,
    }))
    .sort(compareByExcelOrder);
}

async function logReportExport(params: {
  actor: AuthSession;
  scope: string;
  period: string;
  format: 'xlsx' | 'pdf';
}): Promise<void> {
  const id = generateId('exp');
  const log: ReportExportLog = {
    id,
    exportedBy: params.actor.user.id,
    exportedByName: params.actor.employee.fullName,
    role: params.actor.user.role,
    scope: params.scope,
    period: params.period,
    format: params.format,
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(db, COLLECTIONS.REPORT_EXPORTS, id), log);
}

export async function exportMonthlyExcel(params: {
  actor: AuthSession;
  period: string;
  periodMode: 'day' | 'month';
  scopeLabel: string;
  summaries: EmployeeMonthlySummary[];
}): Promise<string> {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const ordered = [...params.summaries].sort(compareByExcelOrder);
  const exportedAt = formatVnDateTime(new Date());
  const titleLabel =
    params.periodMode === 'day'
      ? `STAFFFLOW - BÁO CÁO CHẤM CÔNG NGÀY ${params.period}`
      : `STAFFFLOW - BÁO CÁO CHẤM CÔNG THÁNG ${params.period}`;
  const headerRows = [
    [titleLabel],
    [`Kỳ báo cáo: ${params.periodMode === 'day' ? 'Theo ngày' : 'Theo tháng'} (${params.period})`],
    [`Phạm vi dữ liệu: ${params.scopeLabel}`],
    [`Người xuất: ${params.actor.employee.fullName}`],
    [`Thời gian xuất: ${exportedAt}`],
    [],
    [
      'STT',
      'Họ và tên',
      'Ngày làm',
      'Ngày OFF',
      'Tổng ca',
      'Giờ dự kiến',
      'Giờ thực tế',
      'Đi trễ',
      'Về sớm',
      'Thiếu chấm công',
    ],
  ];

  const dataRows = ordered.map((s, idx) => [
    idx + 1,
    s.employeeName,
    s.workingDays,
    s.offDays,
    s.totalShifts,
    s.scheduledHours,
    s.actualHours,
    s.lateCount,
    s.earlyLeaveCount,
    s.missingPunchCount,
  ]);

  const ws = XLSX.utils.aoa_to_sheet([...headerRows, ...dataRows]);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 26 },
    { wch: 11 },
    { wch: 11 },
    { wch: 10 },
    { wch: 13 },
    { wch: 13 },
    { wch: 10 },
    { wch: 10 },
    { wch: 15 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `BaoCao_${params.period}`.slice(0, 31));

  const fileName = `StaffFlow_BaoCao_${params.periodMode === 'day' ? 'Ngay' : 'Thang'}_${params.period}.xlsx`;
  const savedName = await saveAndShareExcelWorkbook(wb, fileName);

  void logReportExport({
    actor: params.actor,
    scope: params.scopeLabel,
    period: params.period,
    format: 'xlsx',
  }).catch(() => {});

  return savedName;
}

export async function exportMonthlyPdf(params: {
  actor: AuthSession;
  period: string;
  periodMode: 'day' | 'month';
  scopeLabel: string;
  summaries: EmployeeMonthlySummary[];
}): Promise<void> {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const ordered = [...params.summaries].sort(compareByExcelOrder);
  const exportedAt = formatVnDateTime(new Date());
  const heading =
    params.periodMode === 'day'
      ? `STAFFFLOW – BÁO CÁO CHẤM CÔNG NGÀY ${params.period}`
      : `STAFFFLOW – BÁO CÁO CHẤM CÔNG THÁNG ${params.period}`;

  const rowsHtml = ordered
    .map(
      (s, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td>${s.employeeName}</td>
        <td style="text-align:center">${s.workingDays}</td>
        <td style="text-align:center">${s.offDays}</td>
        <td style="text-align:center">${s.totalShifts}</td>
        <td style="text-align:right">${s.scheduledHours}h</td>
        <td style="text-align:right">${s.actualHours}h</td>
        <td style="text-align:center">${s.lateCount}</td>
        <td style="text-align:center">${s.earlyLeaveCount}</td>
        <td style="text-align:center">${s.missingPunchCount}</td>
      </tr>`
    )
    .join('');

  const html = `<!DOCTYPE html>
  <html lang="vi">
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 24px; color: #0f172a; }
        h1 { font-size: 20px; margin: 0 0 8px 0; color: #1d4ed8; }
        .meta { font-size: 12px; color: #475569; margin-bottom: 16px; line-height: 1.6; }
        table { width: 100%; border-collapse: collapse; font-size: 11px; }
        th, td { border: 1px solid #cbd5e1; padding: 6px 8px; }
        th { background: #eff6ff; color: #1e3a8a; font-weight: 600; }
        .sign { margin-top: 32px; display: flex; justify-content: space-between; font-size: 12px; }
      </style>
    </head>
    <body>
      <h1>${heading}</h1>
      <div class="meta">
        <div><strong>Phạm vi:</strong> ${params.scopeLabel}</div>
        <div><strong>Người xuất:</strong> ${params.actor.employee.fullName}</div>
        <div><strong>Thời gian xuất:</strong> ${exportedAt} (Asia/Ho_Chi_Minh)</div>
      </div>
      <table>
        <thead>
          <tr>
            <th>STT</th><th>Họ & tên</th>
            <th>Ngày làm</th><th>OFF</th><th>Số ca</th>
            <th>Giờ lịch</th><th>Giờ thực</th>
            <th>Trễ</th><th>Sớm</th><th>Thiếu</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || '<tr><td colspan="10" style="text-align:center">Không có dữ liệu</td></tr>'}
        </tbody>
      </table>
      <div class="sign">
        <div>Người lập báo cáo<br/><br/><br/>______________________</div>
        <div>Quản lý xác nhận<br/><br/><br/>______________________</div>
      </div>
    </body>
  </html>`;

  if (Platform.OS === 'web') {
    await Print.printAsync({ html });
  } else {
    const { uri } = await Print.printToFileAsync({ html });
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        dialogTitle: `StaffFlow_BaoCao_${params.period}.pdf`,
      });
    }
  }

  void logReportExport({
    actor: params.actor,
    scope: params.scopeLabel,
    period: params.period,
    format: 'pdf',
  }).catch(() => {});
}
