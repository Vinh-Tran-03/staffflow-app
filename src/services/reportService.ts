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

function formatIsoClock(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  // Convert to Asia/Ho_Chi_Minh (UTC+7)
  const vn = new Date(dt.getTime() + 7 * 60 * 60 * 1000);
  const hh = String(vn.getUTCHours()).padStart(2, '0');
  const mm = String(vn.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatAttendanceStatusVi(r: AttendanceRecord): string {
  if (r.isOff) return 'OFF';
  if (r.status === 'missing_punch') return 'Thiếu chấm công';
  if (r.status === 'not_started') return 'Chưa chấm công';
  if (r.status === 'checked_in') return 'Đang trong ca';
  const flags: string[] = [];
  if (r.lateMinutes > 0) flags.push(`Trễ ${r.lateMinutes}p`);
  if (r.earlyLeaveMinutes > 0) flags.push(`Sớm ${r.earlyLeaveMinutes}p`);
  return flags.length > 0 ? flags.join(', ') : 'Đúng giờ';
}

function formatDisplayDateShort(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-');
  if (!y || !m || !d) return yyyyMmDd;
  return `${d}/${m}/${y}`;
}

function getDaysInMonth(yyyyMm: string): number {
  const [y, m] = yyyyMm.split('-').map(Number);
  if (!y || !m) return 31;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export async function exportDetailedMonthlyExcel(params: {
  actor: AuthSession;
  month: string; // YYYY-MM
  scopeLabel: string;
  summaries: EmployeeMonthlySummary[];
  records: AttendanceRecord[];
}): Promise<string> {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const orderedSummaries = [...params.summaries].sort(compareByExcelOrder);
  const visibleEmpIds = new Set(orderedSummaries.map((s) => s.employeeId));
  const filteredRecords = params.records.filter((r) => visibleEmpIds.has(r.employeeId));
  const exportedAt = formatVnDateTime(new Date());

  const wb = XLSX.utils.book_new();

  // ===== SHEET 1: TỔNG HỢP THÁNG =====
  const sumHeader = [
    [`STAFFFLOW - BÁO CÁO CHI TIẾT THÁNG ${params.month}`],
    [`Phạm vi dữ liệu: ${params.scopeLabel}`],
    [`Người xuất: ${params.actor.employee.fullName} • Thời gian: ${exportedAt}`],
    [],
    [
      'STT',
      'Họ và tên',
      'Ngày làm',
      'Ngày OFF',
      'Tổng ca',
      'Giờ dự kiến (h)',
      'Giờ thực tế (h)',
      'Đi trễ',
      'Về sớm',
      'Thiếu chấm công',
    ],
  ];
  const sumRows = orderedSummaries.map((s, idx) => [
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
  const totalSched =
    Math.round(orderedSummaries.reduce((acc, s) => acc + s.scheduledHours, 0) * 100) / 100;
  const totalActual =
    Math.round(orderedSummaries.reduce((acc, s) => acc + s.actualHours, 0) * 100) / 100;
  sumRows.push([
    '',
    'TỔNG CỘNG',
    orderedSummaries.reduce((a, s) => a + s.workingDays, 0),
    orderedSummaries.reduce((a, s) => a + s.offDays, 0),
    orderedSummaries.reduce((a, s) => a + s.totalShifts, 0),
    totalSched,
    totalActual,
    orderedSummaries.reduce((a, s) => a + s.lateCount, 0),
    orderedSummaries.reduce((a, s) => a + s.earlyLeaveCount, 0),
    orderedSummaries.reduce((a, s) => a + s.missingPunchCount, 0),
  ]);
  const wsSummary = XLSX.utils.aoa_to_sheet([...sumHeader, ...sumRows]);
  wsSummary['!cols'] = [
    { wch: 6 },
    { wch: 26 },
    { wch: 11 },
    { wch: 11 },
    { wch: 10 },
    { wch: 15 },
    { wch: 15 },
    { wch: 9 },
    { wch: 9 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'TongHop_Thang');

  // ===== SHEET 2: CHI TIẾT TỪNG NGÀY LÀM =====
  const detailHeader = [
    [`CHI TIẾT CÁC NGÀY LÀM & GIỜ LÀM TRONG THÁNG ${params.month}`],
    [`Phạm vi: ${params.scopeLabel} • Xuất lúc: ${exportedAt}`],
    [],
    [
      'STT',
      'Họ và tên',
      'Ngày',
      'Ca dự kiến',
      'Giờ vào',
      'Giờ ra',
      'Giờ dự kiến (h)',
      'Giờ thực tế (h)',
      'Trạng thái',
    ],
  ];
  const recordsByEmp = new Map<string, AttendanceRecord[]>();
  filteredRecords.forEach((r) => {
    const arr = recordsByEmp.get(r.employeeId) ?? [];
    arr.push(r);
    recordsByEmp.set(r.employeeId, arr);
  });

  const detailRows: (string | number)[][] = [];
  let rowSeq = 1;
  orderedSummaries.forEach((s) => {
    const empRecs = (recordsByEmp.get(s.employeeId) ?? []).sort((a, b) =>
      a.date === b.date ? a.shiftIndex - b.shiftIndex : a.date.localeCompare(b.date)
    );
    empRecs.forEach((r) => {
      const schedH = r.isOff ? 0 : Math.round((r.scheduledMinutes / 60) * 100) / 100;
      const actualH = r.isOff ? 0 : Math.round((r.actualMinutes / 60) * 100) / 100;
      detailRows.push([
        rowSeq++,
        s.employeeName,
        formatDisplayDateShort(r.date),
        r.isOff ? 'OFF' : `${r.scheduledStart} - ${r.scheduledEnd}`,
        r.isOff ? 'OFF' : formatIsoClock(r.checkInAt),
        r.isOff ? 'OFF' : formatIsoClock(r.checkOutAt),
        schedH,
        actualH,
        formatAttendanceStatusVi(r),
      ]);
    });
    detailRows.push([
      '',
      `Tổng tháng: ${s.employeeName}`,
      `${s.workingDays} ngày làm`,
      `${s.totalShifts} ca`,
      '',
      '',
      s.scheduledHours,
      s.actualHours,
      '',
    ]);
  });

  const wsDetail = XLSX.utils.aoa_to_sheet([...detailHeader, ...detailRows]);
  wsDetail['!cols'] = [
    { wch: 6 },
    { wch: 26 },
    { wch: 13 },
    { wch: 16 },
    { wch: 10 },
    { wch: 10 },
    { wch: 15 },
    { wch: 15 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(wb, wsDetail, 'ChiTiet_TungNgay');

  // ===== SHEET 3: BẢNG MA TRẬN GIỜ LÀM THEO NGÀY (01..31) =====
  const daysCount = getDaysInMonth(params.month);
  const dayCols = Array.from({ length: daysCount }, (_, i) =>
    String(i + 1).padStart(2, '0')
  );
  const matrixHeader = [
    [`BẢNG GIỜ LÀM CHI TIẾT TỪNG NGÀY TRONG THÁNG ${params.month}`],
    [],
    ['STT', 'Họ và tên', ...dayCols, 'Tổng giờ dự kiến', 'Tổng giờ thực tế'],
  ];
  const matrixRows = orderedSummaries.map((s, idx) => {
    const empRecs = recordsByEmp.get(s.employeeId) ?? [];
    const byDate = new Map<string, AttendanceRecord[]>();
    empRecs.forEach((r) => {
      const arr = byDate.get(r.date) ?? [];
      arr.push(r);
      byDate.set(r.date, arr);
    });
    const cells = dayCols.map((dd) => {
      const dateKey = `${params.month}-${dd}`;
      const list = byDate.get(dateKey);
      if (!list || list.length === 0) return '';
      if (list.every((r) => r.isOff)) return 'OFF';
      const actualMin = list.reduce((a, r) => a + (r.isOff ? 0 : r.actualMinutes), 0);
      const schedMin = list.reduce((a, r) => a + (r.isOff ? 0 : r.scheduledMinutes), 0);
      const hrs = Math.round(((actualMin > 0 ? actualMin : schedMin) / 60) * 100) / 100;
      return `${hrs}h`;
    });
    return [idx + 1, s.employeeName, ...cells, s.scheduledHours, s.actualHours];
  });
  const wsMatrix = XLSX.utils.aoa_to_sheet([...matrixHeader, ...matrixRows]);
  wsMatrix['!cols'] = [
    { wch: 5 },
    { wch: 24 },
    ...dayCols.map(() => ({ wch: 6 })),
    { wch: 15 },
    { wch: 15 },
  ];
  XLSX.utils.book_append_sheet(wb, wsMatrix, 'BangNgay_MaTran');

  const fileName = `StaffFlow_ChiTiet_Thang_${params.month}.xlsx`;
  const savedName = await saveAndShareExcelWorkbook(wb, fileName);

  void logReportExport({
    actor: params.actor,
    scope: `${params.scopeLabel} (Chi tiết ngày)`,
    period: params.month,
    format: 'xlsx',
  }).catch(() => {});

  return savedName;
}

export async function exportDetailedMonthlyPdf(params: {
  actor: AuthSession;
  month: string;
  scopeLabel: string;
  summaries: EmployeeMonthlySummary[];
  records: AttendanceRecord[];
}): Promise<void> {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const orderedSummaries = [...params.summaries].sort(compareByExcelOrder);
  const exportedAt = formatVnDateTime(new Date());

  const recordsByEmp = new Map<string, AttendanceRecord[]>();
  params.records.forEach((r) => {
    const arr = recordsByEmp.get(r.employeeId) ?? [];
    arr.push(r);
    recordsByEmp.set(r.employeeId, arr);
  });

  const sectionsHtml = orderedSummaries
    .map((s, empIdx) => {
      const empRecs = (recordsByEmp.get(s.employeeId) ?? []).sort((a, b) =>
        a.date === b.date ? a.shiftIndex - b.shiftIndex : a.date.localeCompare(b.date)
      );
      const rowsHtml = empRecs
        .map((r) => {
          const schedH = r.isOff ? 0 : Math.round((r.scheduledMinutes / 60) * 100) / 100;
          const actualH = r.isOff ? 0 : Math.round((r.actualMinutes / 60) * 100) / 100;
          return `<tr>
            <td style="text-align:center">${formatDisplayDateShort(r.date)}</td>
            <td style="text-align:center">${r.isOff ? 'OFF' : `${r.scheduledStart} - ${r.scheduledEnd}`}</td>
            <td style="text-align:center">${r.isOff ? 'OFF' : formatIsoClock(r.checkInAt)}</td>
            <td style="text-align:center">${r.isOff ? 'OFF' : formatIsoClock(r.checkOutAt)}</td>
            <td style="text-align:right">${schedH}h</td>
            <td style="text-align:right;font-weight:700">${actualH}h</td>
            <td style="text-align:center">${formatAttendanceStatusVi(r)}</td>
          </tr>`;
        })
        .join('');

      return `
        <div class="emp-section">
          <h3>${empIdx + 1}. ${s.employeeName} — ${s.workingDays} ngày làm • ${s.scheduledHours}h dự kiến • ${s.actualHours}h thực tế</h3>
          <table>
            <thead>
              <tr>
                <th>Ngày</th><th>Ca dự kiến</th><th>Giờ vào</th><th>Giờ ra</th>
                <th>Giờ dự kiến</th><th>Giờ thực tế</th><th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="7" style="text-align:center">Không có bản ghi ngày nào</td></tr>'}
              <tr class="total-row">
                <td colspan="4" style="text-align:right">TỔNG CỘNG THÁNG ${params.month}</td>
                <td style="text-align:right">${s.scheduledHours}h</td>
                <td style="text-align:right">${s.actualHours}h</td>
                <td style="text-align:center">${s.workingDays} ngày làm</td>
              </tr>
            </tbody>
          </table>
        </div>`;
    })
    .join('');

  const html = `<!DOCTYPE html>
  <html lang="vi">
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 20px; color: #0f172a; }
        h1 { font-size: 18px; margin: 0 0 6px 0; color: #1d4ed8; }
        h3 { font-size: 13px; margin: 16px 0 6px 0; color: #1e293b; }
        .meta { font-size: 11.5px; color: #475569; margin-bottom: 12px; line-height: 1.5; }
        .emp-section { page-break-inside: avoid; margin-bottom: 14px; }
        table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
        th, td { border: 1px solid #cbd5e1; padding: 5px 7px; }
        th { background: #eff6ff; color: #1e3a8a; font-weight: 700; }
        .total-row td { background: #f1f5f9; font-weight: 800; color: #0f172a; }
      </style>
    </head>
    <body>
      <h1>STAFFFLOW – BÁO CÁO CHI TIẾT NGÀY LÀM THÁNG ${params.month}</h1>
      <div class="meta">
        <div><strong>Phạm vi:</strong> ${params.scopeLabel}</div>
        <div><strong>Người xuất:</strong> ${params.actor.employee.fullName} • <strong>Thời gian:</strong> ${exportedAt}</div>
      </div>
      ${sectionsHtml || '<p>Không có dữ liệu chấm công trong tháng này.</p>'}
    </body>
  </html>`;

  if (Platform.OS === 'web') {
    await Print.printAsync({ html });
  } else {
    const { uri } = await Print.printToFileAsync({ html });
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(uri, {
        mimeType: 'application/pdf',
        dialogTitle: `StaffFlow_ChiTiet_Thang_${params.month}.pdf`,
      });
    }
  }

  void logReportExport({
    actor: params.actor,
    scope: `${params.scopeLabel} (Chi tiết ngày)`,
    period: params.month,
    format: 'pdf',
  }).catch(() => {});
}
