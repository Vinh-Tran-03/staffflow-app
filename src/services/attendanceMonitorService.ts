import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AttendanceAnomalySummary,
  AttendanceRecord,
} from '../types/models';
import { formatVnDate } from '../utils/time';
import { notifyManagers } from './auditService';

const MONITOR_STATE_DOC_ID = 'attendance_monitor_state';

// Thresholds for automatic frequent attendance violation alerts
export const LATE_ALERT_THRESHOLD = 2;
export const EARLY_LEAVE_ALERT_THRESHOLD = 2;
export const MISSING_PUNCH_ALERT_THRESHOLD = 2;
export const COMBINED_VIOLATION_THRESHOLD = 3;

interface MonitorStateDoc {
  alertedSignatures: Record<string, string>; // key `${month}_${employeeId}` -> signature
  updatedAt: string;
}

function isMissingPunchRecord(rec: AttendanceRecord, todayYmd: string): boolean {
  if (rec.isOff) return false;
  if (rec.status === 'missing_punch') return true;
  // Past day where employee checked in but never checked out
  if (rec.date < todayYmd && rec.checkInAt && !rec.checkOutAt) return true;
  return false;
}

export function analyzeAttendanceAnomalies(
  records: AttendanceRecord[],
  month: string
): AttendanceAnomalySummary[] {
  const todayYmd = formatVnDate();
  const byEmp = new Map<string, AttendanceAnomalySummary>();

  for (const rec of records) {
    if (!rec.date.startsWith(month) || rec.isOff) continue;

    const isLate = (rec.lateMinutes || 0) > 0;
    const isEarly = (rec.earlyLeaveMinutes || 0) > 0;
    const isMissing = isMissingPunchRecord(rec, todayYmd);

    if (!isLate && !isEarly && !isMissing) continue;

    let entry = byEmp.get(rec.employeeId);
    if (!entry) {
      entry = {
        employeeId: rec.employeeId,
        employeeCode: rec.employeeCode,
        employeeName: rec.employeeName,
        position: rec.position,
        month,
        lateCount: 0,
        totalLateMinutes: 0,
        earlyLeaveCount: 0,
        totalEarlyMinutes: 0,
        missingPunchCount: 0,
        totalViolations: 0,
        severity: 'warning',
        latestViolationDate: rec.date,
      };
      byEmp.set(rec.employeeId, entry);
    }

    if (isLate) {
      entry.lateCount += 1;
      entry.totalLateMinutes += rec.lateMinutes || 0;
    }
    if (isEarly) {
      entry.earlyLeaveCount += 1;
      entry.totalEarlyMinutes += rec.earlyLeaveMinutes || 0;
    }
    if (isMissing) {
      entry.missingPunchCount += 1;
    }
    if (rec.date > entry.latestViolationDate) {
      entry.latestViolationDate = rec.date;
    }
  }

  const flagged: AttendanceAnomalySummary[] = [];
  for (const entry of byEmp.values()) {
    entry.totalViolations =
      entry.lateCount + entry.earlyLeaveCount + entry.missingPunchCount;
    const shouldFlag =
      entry.lateCount >= LATE_ALERT_THRESHOLD ||
      entry.earlyLeaveCount >= EARLY_LEAVE_ALERT_THRESHOLD ||
      entry.missingPunchCount >= MISSING_PUNCH_ALERT_THRESHOLD ||
      entry.totalViolations >= COMBINED_VIOLATION_THRESHOLD;

    if (!shouldFlag) continue;

    entry.severity =
      entry.lateCount >= 3 ||
      entry.earlyLeaveCount >= 3 ||
      entry.totalViolations >= 4
        ? 'high'
        : 'warning';
    flagged.push(entry);
  }

  return flagged.sort((a, b) =>
    b.totalViolations !== a.totalViolations
      ? b.totalViolations - a.totalViolations
      : b.totalLateMinutes + b.totalEarlyMinutes - (a.totalLateMinutes + a.totalEarlyMinutes)
  );
}

function buildViolationMessage(summary: AttendanceAnomalySummary): string {
  const parts: string[] = [];
  if (summary.lateCount > 0) {
    parts.push(`đi trễ ${summary.lateCount} lần (tổng ${summary.totalLateMinutes} phút)`);
  }
  if (summary.earlyLeaveCount > 0) {
    parts.push(`về sớm ${summary.earlyLeaveCount} lần (tổng ${summary.totalEarlyMinutes} phút)`);
  }
  if (summary.missingPunchCount > 0) {
    parts.push(`thiếu chấm công ${summary.missingPunchCount} lần`);
  }
  const [yyyy, mm] = summary.month.split('-');
  return `Tháng ${mm}/${yyyy}: ${summary.employeeName} (${summary.employeeCode}) đã ${parts.join(', ')}. Quản lý vui lòng kiểm tra và nhắc nhở.`;
}

/**
 * Automatically evaluates an employee's monthly attendance pattern right after
 * a late check-in or early check-out, and notifies Managers if frequent violations are detected.
 */
export async function evaluateEmployeeAttendancePattern(params: {
  employeeId: string;
  date: string;
}): Promise<void> {
  try {
    const month = params.date.slice(0, 7); // YYYY-MM
    const snap = await getDocs(
      query(
        collection(db, COLLECTIONS.ATTENDANCE_RECORDS),
        where('employeeId', '==', params.employeeId)
      )
    );
    const records = snap.docs
      .map((d) => d.data() as AttendanceRecord)
      .filter((r) => r.date.startsWith(month));

    const flagged = analyzeAttendanceAnomalies(records, month);
    if (flagged.length === 0) return;

    await notifyNewAnomalies(flagged);
  } catch {
    // Non-blocking background monitor
  }
}

/**
 * Scans all employees for the given month (YYYY-MM), returns flagged summaries,
 * and optionally pushes new manager notifications for newly crossed thresholds.
 */
export async function scanMonthAttendanceAnomalies(
  month: string,
  sendNotifications = false
): Promise<AttendanceAnomalySummary[]> {
  const startDate = `${month}-01`;
  const endDate = `${month}-31`;
  const snap = await getDocs(
    query(
      collection(db, COLLECTIONS.ATTENDANCE_RECORDS),
      where('date', '>=', startDate),
      where('date', '<=', endDate)
    )
  );
  const records = snap.docs.map((d) => d.data() as AttendanceRecord);
  const flagged = analyzeAttendanceAnomalies(records, month);

  if (sendNotifications && flagged.length > 0) {
    await notifyNewAnomalies(flagged);
  }
  return flagged;
}

async function notifyNewAnomalies(
  flagged: AttendanceAnomalySummary[]
): Promise<number> {
  const stateRef = doc(db, COLLECTIONS.SYSTEM_CONFIG, MONITOR_STATE_DOC_ID);
  const stateSnap = await getDoc(stateRef);
  const prevState: MonitorStateDoc = stateSnap.exists()
    ? (stateSnap.data() as MonitorStateDoc)
    : { alertedSignatures: {}, updatedAt: '' };

  const nextSignatures = { ...(prevState.alertedSignatures || {}) };
  let sentCount = 0;

  for (const item of flagged) {
    const key = `${item.month}_${item.employeeId}`;
    const signature = `${item.lateCount}_${item.earlyLeaveCount}_${item.missingPunchCount}`;
    if (nextSignatures[key] === signature) continue;

    nextSignatures[key] = signature;
    sentCount += 1;

    const severityTag = item.severity === 'high' ? 'Cảnh báo cao' : 'Theo dõi tự động';
    await notifyManagers({
      type: 'attendance_alert',
      title: `[${severityTag}] ${item.employeeName} thường xuyên vi phạm chấm công`,
      message: buildViolationMessage(item),
      relatedDate: item.latestViolationDate,
    });
  }

  if (sentCount > 0) {
    await setDoc(stateRef, {
      alertedSignatures: nextSignatures,
      updatedAt: new Date().toISOString(),
    });
  }

  return sentCount;
}
