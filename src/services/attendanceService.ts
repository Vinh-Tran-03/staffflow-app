import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AttendanceAdjustment,
  AttendanceRecord,
  AuthSession,
} from '../types/models';
import { generateId } from '../utils/crypto';
import {
  buildVnTimestamp,
  computeAttendanceMetrics,
  formatDisplayDate,
  formatVnTime,
} from '../utils/time';
import { createNotification, notifyManagers, writeAuditLog } from './auditService';
import { evaluateEmployeeAttendancePattern } from './attendanceMonitorService';

export async function checkInShift(
  record: AttendanceRecord,
  actor: AuthSession,
  verification?: { method: 'manual' | 'facenet512' | 'fingerprint'; score?: number | null }
): Promise<AttendanceRecord> {
  if (record.employeeId !== actor.employee.id) {
    throw new Error('Chỉ được phép chấm công cho đúng tài khoản đang đăng nhập.');
  }
  if (record.isOff) {
    throw new Error('Ngày này là ngày nghỉ (OFF), không cần chấm công.');
  }
  if (record.checkInAt) {
    throw new Error('Ca này đã được chấm công vào trước đó.');
  }

  const nowIso = new Date().toISOString();
  const method = verification?.method ?? 'manual';
  const score = verification?.score ?? null;
  const updatedBase: AttendanceRecord = {
    ...record,
    checkInAt: nowIso,
    verificationMethod: method,
    verificationScore: score,
    updatedAt: nowIso,
  };
  const metrics = computeAttendanceMetrics(updatedBase);
  const finalRecord: AttendanceRecord = { ...updatedBase, ...metrics };

  const writePromise = updateDoc(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, record.id), {
    checkInAt: finalRecord.checkInAt,
    actualMinutes: finalRecord.actualMinutes,
    lateMinutes: finalRecord.lateMinutes,
    earlyLeaveMinutes: finalRecord.earlyLeaveMinutes,
    status: finalRecord.status,
    verificationMethod: method,
    verificationScore: score,
    updatedAt: finalRecord.updatedAt,
  });

  const timeLabel = formatVnTime(nowIso);
  const lateNote =
    finalRecord.lateMinutes > 0 ? ` (đi trễ ${finalRecord.lateMinutes} phút)` : '';
  const methodLabel =
    method === 'facenet512'
      ? ` [Khuôn mặt FaceNet512${score ? ` ${Math.round(score * 100)}%` : ''}]`
      : method === 'fingerprint'
      ? ' [Vân tay]'
      : '';

  void Promise.all([
    createNotification({
      recipientUserId: actor.user.id,
      type: finalRecord.lateMinutes > 0 ? 'attendance_alert' : 'attendance_checkin',
      title: `Đã chấm công vào ca lúc ${timeLabel}${methodLabel}`,
      message: `Ca ${record.scheduledStart} - ${record.scheduledEnd} ngày ${formatDisplayDate(record.date)}${lateNote}.`,
      relatedDate: record.date,
      relatedShiftId: record.shiftId,
    }),
    notifyManagers({
      type: finalRecord.lateMinutes > 0 ? 'attendance_alert' : 'attendance_checkin',
      title: `${record.employeeName} đã vào ca lúc ${timeLabel}${lateNote}${methodLabel}`,
      message: `Ca ${record.scheduledStart} - ${record.scheduledEnd} (${record.position}).`,
      relatedDate: record.date,
      relatedShiftId: record.shiftId,
    }),
  ]).catch(() => {});

  void writePromise
    .then(() => {
      if (finalRecord.lateMinutes > 0) {
        return evaluateEmployeeAttendancePattern({
          employeeId: record.employeeId,
          date: record.date,
        });
      }
      return undefined;
    })
    .catch(() => {});
  return finalRecord;
}

export async function checkOutShift(
  record: AttendanceRecord,
  actor: AuthSession,
  verification?: { method: 'manual' | 'facenet512' | 'fingerprint'; score?: number | null }
): Promise<AttendanceRecord> {
  if (record.employeeId !== actor.employee.id) {
    throw new Error('Chỉ được phép chấm công cho đúng tài khoản đang đăng nhập.');
  }
  if (!record.checkInAt) {
    throw new Error('Bạn cần chấm công vào ca trước khi chấm công ra.');
  }
  if (record.checkOutAt) {
    throw new Error('Ca này đã được chấm công ra trước đó.');
  }

  const nowIso = new Date().toISOString();
  const method = verification?.method ?? record.verificationMethod ?? 'manual';
  const score = verification?.score ?? record.verificationScore ?? null;
  const updatedBase: AttendanceRecord = {
    ...record,
    checkOutAt: nowIso,
    verificationMethod: method,
    verificationScore: score,
    updatedAt: nowIso,
  };
  const metrics = computeAttendanceMetrics(updatedBase);
  const finalRecord: AttendanceRecord = { ...updatedBase, ...metrics };

  const writePromise = updateDoc(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, record.id), {
    checkOutAt: finalRecord.checkOutAt,
    actualMinutes: finalRecord.actualMinutes,
    lateMinutes: finalRecord.lateMinutes,
    earlyLeaveMinutes: finalRecord.earlyLeaveMinutes,
    status: finalRecord.status,
    verificationMethod: method,
    verificationScore: score,
    updatedAt: finalRecord.updatedAt,
  });

  const timeLabel = formatVnTime(nowIso);
  const earlyNote =
    finalRecord.earlyLeaveMinutes > 0
      ? ` (về sớm ${finalRecord.earlyLeaveMinutes} phút)`
      : '';
  const methodLabel =
    method === 'facenet512'
      ? ` [Khuôn mặt FaceNet512${score ? ` ${Math.round(score * 100)}%` : ''}]`
      : method === 'fingerprint'
      ? ' [Vân tay]'
      : '';

  void Promise.all([
    createNotification({
      recipientUserId: actor.user.id,
      type: 'attendance_checkout',
      title: `Đã chấm công ra ca lúc ${timeLabel}${methodLabel}`,
      message: `Hoàn thành ca ${record.scheduledStart} - ${record.scheduledEnd}${earlyNote}.`,
      relatedDate: record.date,
      relatedShiftId: record.shiftId,
    }),
    notifyManagers({
      type: 'attendance_checkout',
      title: `${record.employeeName} đã ra ca lúc ${timeLabel}${earlyNote}${methodLabel}`,
      message: `Mã NV: ${record.employeeCode} • Thực làm ${Math.round((finalRecord.actualMinutes / 60) * 100) / 100}h.`,
      relatedDate: record.date,
      relatedShiftId: record.shiftId,
    }),
  ]).catch(() => {});

  void writePromise
    .then(() => {
      if (finalRecord.earlyLeaveMinutes > 0) {
        return evaluateEmployeeAttendancePattern({
          employeeId: record.employeeId,
          date: record.date,
        });
      }
      return undefined;
    })
    .catch(() => {});
  return finalRecord;
}

export async function managerAdjustAttendance(params: {
  actor: AuthSession;
  record: AttendanceRecord;
  checkInHHmm: string | null;
  checkOutHHmm: string | null;
  reason: string;
}): Promise<AttendanceRecord> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền điều chỉnh công trực tiếp.');
  }
  if (!params.reason.trim()) {
    throw new Error('Bắt buộc nhập lý do khi điều chỉnh dữ liệu chấm công.');
  }

  const nowIso = new Date().toISOString();
  const newCheckIn = params.checkInHHmm
    ? buildVnTimestamp(params.record.date, params.checkInHHmm, false).toISOString()
    : null;
  const newCheckOut = params.checkOutHHmm
    ? buildVnTimestamp(
        params.record.date,
        params.checkOutHHmm,
        params.record.isOvernight
      ).toISOString()
    : null;

  const updatedBase: AttendanceRecord = {
    ...params.record,
    checkInAt: newCheckIn,
    checkOutAt: newCheckOut,
    adjustedBy: params.actor.user.id,
    adjustedByName: params.actor.employee.fullName,
    adjustedAt: nowIso,
    adjustReason: params.reason.trim(),
    updatedAt: nowIso,
  };
  const metrics = computeAttendanceMetrics(updatedBase);
  const finalRecord: AttendanceRecord = { ...updatedBase, ...metrics };

  void updateDoc(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, params.record.id), {
    checkInAt: newCheckIn,
    checkOutAt: newCheckOut,
    actualMinutes: metrics.actualMinutes,
    lateMinutes: metrics.lateMinutes,
    earlyLeaveMinutes: metrics.earlyLeaveMinutes,
    status: metrics.status,
    adjustedBy: params.actor.user.id,
    adjustedByName: params.actor.employee.fullName,
    adjustedAt: nowIso,
    adjustReason: params.reason.trim(),
    updatedAt: nowIso,
  }).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'ADJUST_ATTENDANCE',
    targetType: 'attendance',
    targetId: params.record.id,
    beforeSummary: `Vào: ${formatVnTime(params.record.checkInAt)}, Ra: ${formatVnTime(params.record.checkOutAt)}`,
    afterSummary: `Vào: ${params.checkInHHmm ?? '--:--'}, Ra: ${params.checkOutHHmm ?? '--:--'}`,
    note: params.reason.trim(),
  }).catch(() => {});

  return finalRecord;
}

export async function requestAttendanceAdjustment(params: {
  actor: AuthSession;
  record: AttendanceRecord;
  requestedCheckIn: string | null;
  requestedCheckOut: string | null;
  reason: string;
}): Promise<AttendanceAdjustment> {
  if (!params.reason.trim()) {
    throw new Error('Vui lòng nhập lý do điều chỉnh công.');
  }

  const id = generateId('adj');
  const item: AttendanceAdjustment = {
    id,
    attendanceId: params.record.id,
    shiftId: params.record.shiftId,
    date: params.record.date,
    employeeId: params.record.employeeId,
    employeeCode: params.record.employeeCode,
    employeeName: params.record.employeeName,
    requestedCheckIn: params.requestedCheckIn,
    requestedCheckOut: params.requestedCheckOut,
    reason: params.reason.trim(),
    status: 'pending',
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    reviewNote: null,
    createdAt: new Date().toISOString(),
  };

  void setDoc(doc(db, COLLECTIONS.ATTENDANCE_ADJUSTMENTS, id), item).catch(() => {});

  void notifyManagers({
    type: 'adjustment_requested',
    title: `Yêu cầu điều chỉnh công từ ${params.record.employeeName}`,
    message: `Ngày ${formatDisplayDate(params.record.date)} • Lý do: ${item.reason}`,
    relatedDate: params.record.date,
    relatedShiftId: params.record.shiftId,
  }).catch(() => {});

  return item;
}

export async function reviewAttendanceAdjustment(params: {
  actor: AuthSession;
  adjustment: AttendanceAdjustment;
  approve: boolean;
  reviewNote: string;
  employeeUserId?: string;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền duyệt yêu cầu điều chỉnh.');
  }

  const nowIso = new Date().toISOString();
  void updateDoc(doc(db, COLLECTIONS.ATTENDANCE_ADJUSTMENTS, params.adjustment.id), {
    status: params.approve ? 'approved' : 'rejected',
    reviewedBy: params.actor.user.id,
    reviewedByName: params.actor.employee.fullName,
    reviewedAt: nowIso,
    reviewNote: params.reviewNote.trim(),
  }).catch(() => {});

  if (params.approve) {
    void getDoc(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, params.adjustment.attendanceId))
      .then((recSnap) => {
        if (recSnap.exists()) {
          const rec = recSnap.data() as AttendanceRecord;
          return managerAdjustAttendance({
            actor: params.actor,
            record: rec,
            checkInHHmm: params.adjustment.requestedCheckIn,
            checkOutHHmm: params.adjustment.requestedCheckOut,
            reason: `Duyệt yêu cầu của NV: ${params.adjustment.reason}`,
          });
        }
        return undefined;
      })
      .catch(() => {});
  }

  if (params.employeeUserId) {
    void createNotification({
      recipientUserId: params.employeeUserId,
      type: 'adjustment_reviewed',
      title: params.approve
        ? `Yêu cầu điều chỉnh công ngày ${formatDisplayDate(params.adjustment.date)} đã được duyệt`
        : `Yêu cầu điều chỉnh công ngày ${formatDisplayDate(params.adjustment.date)} bị từ chối`,
      message: params.reviewNote.trim()
        ? `Ghi chú từ ${params.actor.employee.fullName}: ${params.reviewNote.trim()}`
        : `Người xử lý: ${params.actor.employee.fullName}.`,
      relatedDate: params.adjustment.date,
      relatedShiftId: params.adjustment.shiftId,
    }).catch(() => {});
  }
}

export function subscribeAttendanceByDate(
  date: string,
  employeeIdFilter: string | null,
  callback: (records: AttendanceRecord[]) => void
): () => void {
  const q = employeeIdFilter
    ? query(
        collection(db, COLLECTIONS.ATTENDANCE_RECORDS),
        where('date', '==', date),
        where('employeeId', '==', employeeIdFilter)
      )
    : query(collection(db, COLLECTIONS.ATTENDANCE_RECORDS), where('date', '==', date));

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as AttendanceRecord)
        .sort((a, b) =>
          a.employeeCode === b.employeeCode
            ? a.shiftIndex - b.shiftIndex
            : a.employeeCode.localeCompare(b.employeeCode)
        );
      callback(items);
    },
    () => callback([])
  );
}

export function subscribeAttendanceByMonth(
  yyyyMm: string,
  employeeIdFilter: string | null,
  callback: (records: AttendanceRecord[]) => void
): () => void {
  const startDate = `${yyyyMm}-01`;
  const endDate = `${yyyyMm}-31`;
  const q = employeeIdFilter
    ? query(
        collection(db, COLLECTIONS.ATTENDANCE_RECORDS),
        where('employeeId', '==', employeeIdFilter)
      )
    : query(
        collection(db, COLLECTIONS.ATTENDANCE_RECORDS),
        where('date', '>=', startDate),
        where('date', '<=', endDate)
      );

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as AttendanceRecord)
        .filter((r) => r.date.startsWith(yyyyMm))
        .sort((a, b) =>
          a.date === b.date
            ? a.employeeCode.localeCompare(b.employeeCode)
            : a.date < b.date
              ? 1
              : -1
        );
      callback(items);
    },
    () => callback([])
  );
}

export function subscribeAdjustments(
  employeeIdFilter: string | null,
  callback: (items: AttendanceAdjustment[]) => void
): () => void {
  const q = employeeIdFilter
    ? query(
        collection(db, COLLECTIONS.ATTENDANCE_ADJUSTMENTS),
        where('employeeId', '==', employeeIdFilter)
      )
    : collection(db, COLLECTIONS.ATTENDANCE_ADJUSTMENTS);

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as AttendanceAdjustment)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      callback(items);
    },
    () => callback([])
  );
}
