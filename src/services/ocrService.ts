import { EmployeeProfile, ScheduleRow } from '../types/models';
import { generateId } from '../utils/crypto';
import { parseShiftTimeRanges } from '../utils/time';

function normalizeVietnamese(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractDateFromOcrText(rawText: string): string | null {
  // Match dd/mm/yyyy or dd-mm-yyyy
  const dmy = rawText.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    const y = dmy[3];
    return `${y}-${m}-${d}`;
  }
  // Match yyyy-mm-dd
  const ymd = rawText.match(/(20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (ymd) {
    const y = ymd[1];
    const m = ymd[2].padStart(2, '0');
    const d = ymd[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return null;
}

export function matchEmployeeByNameOrCode(
  rawName: string,
  employees: EmployeeProfile[]
): {
  employee: EmployeeProfile | null;
  confidence: 'exact' | 'ambiguous' | 'unmatched';
  warning: string | null;
} {
  const cleaned = rawName.trim();
  if (!cleaned) {
    return { employee: null, confidence: 'unmatched', warning: 'Thiếu tên nhân viên' };
  }

  // 1. Exact employeeCode match (e.g. "NV001" or "NV001 - Nguyễn Văn An")
  const byCode = employees.find((e) =>
    cleaned.toUpperCase().includes(e.employeeCode.toUpperCase())
  );
  if (byCode) {
    return { employee: byCode, confidence: 'exact', warning: null };
  }

  // 2. Exact normalized full name match
  const normInput = normalizeVietnamese(cleaned);
  const exactMatches = employees.filter(
    (e) => normalizeVietnamese(e.fullName) === normInput
  );
  if (exactMatches.length === 1) {
    return { employee: exactMatches[0], confidence: 'exact', warning: null };
  }
  if (exactMatches.length > 1) {
    return {
      employee: null,
      confidence: 'ambiguous',
      warning: `Có ${exactMatches.length} nhân viên trùng tên "${cleaned}". Vui lòng chọn đúng mã NV.`,
    };
  }

  // 3. Partial match check — never auto-assign if multiple candidates match
  const partialMatches = employees.filter((e) => {
    const normEmp = normalizeVietnamese(e.fullName);
    return normEmp.includes(normInput) || normInput.includes(normEmp);
  });
  if (partialMatches.length === 1) {
    return { employee: partialMatches[0], confidence: 'exact', warning: null };
  }
  if (partialMatches.length > 1) {
    return {
      employee: null,
      confidence: 'ambiguous',
      warning: `Tên "${cleaned}" khớp nhiều nhân viên. Vui lòng chọn thủ công.`,
    };
  }

  return {
    employee: null,
    confidence: 'unmatched',
    warning: `Không khớp tài khoản nhân viên cho "${cleaned}"`,
  };
}

export function validateScheduleRow(
  row: Omit<ScheduleRow, 'warnings' | 'parsedShifts' | 'calculatedTotalHours' | 'isOff'> & {
    isOff?: boolean;
  },
  employees: EmployeeProfile[]
): ScheduleRow {
  const warnings: string[] = [];

  let employeeId = row.employeeId;
  let employeeCode = row.employeeCode;
  let employeeName = row.employeeName;
  let matchedConfidence = row.matchedConfidence;

  if (employeeId) {
    const found = employees.find((e) => e.id === employeeId);
    if (found) {
      employeeCode = found.employeeCode;
      employeeName = found.fullName;
      matchedConfidence = 'exact';
    } else {
      employeeId = null;
      matchedConfidence = 'unmatched';
      warnings.push('Nhân viên được chọn không còn tồn tại.');
    }
  } else {
    const matched = matchEmployeeByNameOrCode(row.rawName || row.employeeName, employees);
    matchedConfidence = matched.confidence;
    if (matched.employee) {
      employeeId = matched.employee.id;
      employeeCode = matched.employee.employeeCode;
      employeeName = matched.employee.fullName;
    } else if (matched.warning) {
      warnings.push(matched.warning);
    }
  }

  const parsed = row.isOff
    ? { isOff: true, shifts: [], totalHours: 0, error: null }
    : parseShiftTimeRanges(row.rawTimeText);

  if (parsed.error) {
    warnings.push(parsed.error);
  }

  if (
    !parsed.isOff &&
    row.ocrTotalHours !== null &&
    Math.abs(row.ocrTotalHours - parsed.totalHours) > 0.1
  ) {
    warnings.push(
      `Tổng giờ OCR (${row.ocrTotalHours}h) khác tổng giờ tính từ ca (${parsed.totalHours}h)`
    );
  }

  return {
    ...row,
    employeeId,
    employeeCode,
    employeeName: employeeName || row.rawName,
    parsedShifts: parsed.shifts,
    calculatedTotalHours: parsed.totalHours,
    isOff: parsed.isOff,
    warnings,
    matchedConfidence,
  };
}

/**
 * Parses structured OCR text lines into ScheduleRow drafts.
 * Accepts pipe-separated, tab-separated, or space-delimited table rows:
 * e.g. `1 | Nguyễn Văn An | Pha chế | 04:00 - 11:00, 18:00 - 22:00 | 11`
 */
export function parseOcrTextToRows(
  rawText: string,
  scheduleId: string,
  date: string,
  employees: EmployeeProfile[]
): ScheduleRow[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rows: ScheduleRow[] = [];
  let sttCounter = 1;

  for (const line of lines) {
    // Skip header lines
    const norm = normalizeVietnamese(line);
    if (
      norm.includes('lich lam viec') ||
      (norm.includes('stt') && norm.includes('ho') && norm.includes('thoi gian'))
    ) {
      continue;
    }

    // Try pipe or tab split first
    let cols = line.includes('|')
      ? line.split('|').map((c) => c.trim())
      : line.includes('\t')
        ? line.split('\t').map((c) => c.trim())
        : [];

    if (cols.length >= 4) {
      // Format: STT | Họ tên | Vị trí | Thời gian | [Tổng giờ]
      const hasStt = /^\d+$/.test(cols[0]);
      const stt = hasStt ? Number(cols[0]) : sttCounter;
      const nameCol = hasStt ? cols[1] : cols[0];
      const posCol = hasStt ? cols[2] : cols[1];
      const timeCol = hasStt ? cols[3] : cols[2];
      const totalCol = hasStt ? cols[4] : cols[3];
      const ocrTotal =
        totalCol && !Number.isNaN(parseFloat(totalCol.replace(',', '.')))
          ? parseFloat(totalCol.replace(',', '.'))
          : null;

      rows.push(
        validateScheduleRow(
          {
            id: generateId('row'),
            scheduleId,
            date,
            stt,
            rawName: nameCol,
            employeeId: null,
            employeeCode: '',
            employeeName: nameCol,
            position: posCol || 'Nhân viên',
            rawTimeText: timeCol || 'OFF',
            ocrTotalHours: ocrTotal,
            matchedConfidence: 'unmatched',
          },
          employees
        )
      );
      sttCounter++;
      continue;
    }

    // Fallback regex for free-form OCR line containing time ranges or OFF
    const timeMatch = line.match(
      /(\d{1,2}[:hH]\d{2}\s*[-–—]\s*\d{1,2}[:hH]\d{2}(?:\s*[,;/]\s*\d{1,2}[:hH]\d{2}\s*[-–—]\s*\d{1,2}[:hH]\d{2})*|\bOFF\b)/i
    );
    if (timeMatch) {
      const rawTimeText = timeMatch[1];
      const beforeTime = line
        .slice(0, timeMatch.index)
        .replace(/^\d+[\.\)\-\s]+/, '')
        .trim();
      const afterTime = line.slice((timeMatch.index ?? 0) + rawTimeText.length).trim();
      const totalNumMatch = afterTime.match(/(\d+(?:[\.,]\d+)?)/);
      const ocrTotal = totalNumMatch ? parseFloat(totalNumMatch[1].replace(',', '.')) : null;

      rows.push(
        validateScheduleRow(
          {
            id: generateId('row'),
            scheduleId,
            date,
            stt: sttCounter++,
            rawName: beforeTime || `Nhân viên ${sttCounter}`,
            employeeId: null,
            employeeCode: '',
            employeeName: beforeTime || `Nhân viên ${sttCounter}`,
            position: 'Nhân viên',
            rawTimeText,
            ocrTotalHours: ocrTotal,
            matchedConfidence: 'unmatched',
          },
          employees
        )
      );
    }
  }

  return sortScheduleRows(rows);
}

/**
 * Automatically sorts schedule rows strictly in canonical Excel employee order
 * (matching Mau_Nhap_Tai_Khoan_Hang_Loat.xlsx), then by earliest shift start time,
 * and renumbers STT sequentially (1..N).
 */
export function sortScheduleRows(rows: ScheduleRow[]): ScheduleRow[] {
  const { compareByExcelOrder } = require('../utils/employeeOrder');
  const getFirstStartMinutes = (row: ScheduleRow): number => {
    if (row.isOff || row.parsedShifts.length === 0) return 9999;
    const [h, m] = row.parsedShifts[0].startTime.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  };

  return [...rows]
    .sort((a, b) => {
      const empCmp = compareByExcelOrder(
        { employeeCode: a.employeeCode, employeeName: a.employeeName || a.rawName },
        { employeeCode: b.employeeCode, employeeName: b.employeeName || b.rawName }
      );
      if (empCmp !== 0) return empCmp;
      return getFirstStartMinutes(a) - getFirstStartMinutes(b);
    })
    .map((row, idx) => ({ ...row, stt: idx + 1 }));
}


