import { AttendanceRecord, AttendanceStatus, ParsedShiftRange } from '../types/models';

export const VN_TIMEZONE = 'Asia/Ho_Chi_Minh';
export const LATE_GRACE_MINUTES = 5;
export const EARLY_LEAVE_GRACE_MINUTES = 5;

export function getVnNow(): Date {
  return new Date();
}

export function formatVnDate(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: VN_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function formatVnMonth(date: Date = new Date()): string {
  return formatVnDate(date).slice(0, 7);
}

export function formatVnTime(isoOrDate: string | Date | null): string {
  if (!isoOrDate) return '--:--';
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '--:--';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: VN_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatVnDateTime(isoOrDate: string | Date | null): string {
  if (!isoOrDate) return '—';
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: VN_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function formatDisplayDate(yyyyMmDd: string): string {
  const [y, m, d] = yyyyMmDd.split('-');
  if (!y || !m || !d) return yyyyMmDd;
  return `${d}/${m}/${y}`;
}

export function shiftDateByDays(yyyyMmDd: string, deltaDays: number): string {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(dt.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export function getWeekDates(centerDate: string): string[] {
  const [y, m, d] = centerDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 1=Mon
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = shiftDateByDays(centerDate, mondayOffset);
  return Array.from({ length: 7 }, (_, idx) => shiftDateByDays(monday, idx));
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const match = hhmm.trim().match(/^(\d{1,2})[:hH](\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const min = Number(match[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function normalizeTime(hhmm: string): string | null {
  const mins = parseTimeToMinutes(hhmm);
  if (mins === null) return null;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function parseShiftTimeRanges(rawText: string): {
  isOff: boolean;
  shifts: ParsedShiftRange[];
  totalHours: number;
  error: string | null;
} {
  const trimmed = rawText.trim();
  if (!trimmed || /^off$/i.test(trimmed) || /^ngh[iỉ]$/i.test(trimmed)) {
    return { isOff: true, shifts: [], totalHours: 0, error: null };
  }

  const parts = trimmed
    .split(/[,;\n/|]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const shifts: ParsedShiftRange[] = [];
  for (const part of parts) {
    const match = part.match(/(\d{1,2}[:hH]\d{2})\s*[-–—~to]+\s*(\d{1,2}[:hH]\d{2})/i);
    if (!match) {
      return {
        isOff: false,
        shifts: [],
        totalHours: 0,
        error: `Không đọc được khung giờ "${part}" (định dạng chuẩn: HH:mm - HH:mm)`,
      };
    }
    const startNorm = normalizeTime(match[1]);
    const endNorm = normalizeTime(match[2]);
    const startMins = parseTimeToMinutes(match[1]);
    const endMins = parseTimeToMinutes(match[2]);
    if (!startNorm || !endNorm || startMins === null || endMins === null) {
      return {
        isOff: false,
        shifts: [],
        totalHours: 0,
        error: `Giờ không hợp lệ trong "${part}"`,
      };
    }
    const isOvernight = endMins <= startMins;
    const duration = isOvernight ? 24 * 60 - startMins + endMins : endMins - startMins;
    if (duration <= 0 || duration > 20 * 60) {
      return {
        isOff: false,
        shifts: [],
        totalHours: 0,
        error: `Thời lượng ca bất thường trong "${part}"`,
      };
    }
    shifts.push({
      startTime: startNorm,
      endTime: endNorm,
      isOvernight,
      minutes: duration,
    });
  }

  const totalMinutes = shifts.reduce((acc, s) => acc + s.minutes, 0);
  return {
    isOff: false,
    shifts,
    totalHours: Math.round((totalMinutes / 60) * 100) / 100,
    error: null,
  };
}

export function buildVnTimestamp(dateStr: string, hhmm: string, addDay = false): Date {
  const targetDate = addDay ? shiftDateByDays(dateStr, 1) : dateStr;
  return new Date(`${targetDate}T${hhmm}:00+07:00`);
}

export function computeAttendanceMetrics(
  record: Pick<
    AttendanceRecord,
    'date' | 'scheduledStart' | 'scheduledEnd' | 'isOvernight' | 'isOff' | 'checkInAt' | 'checkOutAt'
  >
): {
  actualMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  status: AttendanceStatus;
} {
  if (record.isOff) {
    return { actualMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 0, status: 'off' };
  }

  const schedStart = buildVnTimestamp(record.date, record.scheduledStart, false);
  const schedEnd = buildVnTimestamp(record.date, record.scheduledEnd, record.isOvernight);

  if (!record.checkInAt && !record.checkOutAt) {
    const now = new Date();
    if (now.getTime() > schedEnd.getTime()) {
      return { actualMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 0, status: 'missing_punch' };
    }
    return { actualMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 0, status: 'not_started' };
  }

  if (record.checkInAt && !record.checkOutAt) {
    const checkIn = new Date(record.checkInAt);
    const lateMs = checkIn.getTime() - schedStart.getTime();
    const lateMinutes = lateMs > LATE_GRACE_MINUTES * 60000 ? Math.round(lateMs / 60000) : 0;
    const now = new Date();
    const isPastGraceEnd = now.getTime() > schedEnd.getTime() + 2 * 3600000;
    return {
      actualMinutes: 0,
      lateMinutes,
      earlyLeaveMinutes: 0,
      status: isPastGraceEnd ? 'missing_punch' : lateMinutes > 0 ? 'late' : 'checked_in',
    };
  }

  if (!record.checkInAt && record.checkOutAt) {
    return { actualMinutes: 0, lateMinutes: 0, earlyLeaveMinutes: 0, status: 'missing_punch' };
  }

  const checkIn = new Date(record.checkInAt!);
  const checkOut = new Date(record.checkOutAt!);
  const actualMinutes = Math.max(0, Math.round((checkOut.getTime() - checkIn.getTime()) / 60000));
  const lateMs = checkIn.getTime() - schedStart.getTime();
  const lateMinutes = lateMs > LATE_GRACE_MINUTES * 60000 ? Math.round(lateMs / 60000) : 0;
  const earlyMs = schedEnd.getTime() - checkOut.getTime();
  const earlyLeaveMinutes = earlyMs > EARLY_LEAVE_GRACE_MINUTES * 60000 ? Math.round(earlyMs / 60000) : 0;

  let status: AttendanceStatus = 'checked_out';
  if (lateMinutes > 0) status = 'late';
  else if (earlyLeaveMinutes > 0) status = 'early_leave';

  return { actualMinutes, lateMinutes, earlyLeaveMinutes, status };
}

export function formatMinutesToHours(minutes: number): string {
  const h = Math.round((minutes / 60) * 100) / 100;
  return `${h}h`;
}

export function getAttendanceStatusLabel(status: AttendanceStatus): string {
  switch (status) {
    case 'not_started':
      return 'Chưa vào ca';
    case 'checked_in':
      return 'Đã vào ca';
    case 'checked_out':
      return 'Đã ra ca';
    case 'late':
      return 'Đi trễ';
    case 'early_leave':
      return 'Về sớm';
    case 'missing_punch':
      return 'Thiếu chấm công';
    case 'off':
      return 'Nghỉ (OFF)';
  }
}
