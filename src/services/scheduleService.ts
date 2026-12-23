import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AttendanceRecord,
  AuthSession,
  DailySchedule,
  EmployeeProfile,
  ScheduleRow,
  ShiftItem,
} from '../types/models';
import { generateId } from '../utils/crypto';
import { computeAttendanceMetrics, formatDisplayDate } from '../utils/time';
import { createNotification, writeAuditLog } from './auditService';
import { broadcastSchedulePublished } from './broadcastNotificationService';

/**
 * Resolves which overall schedule image to display to all accounts:
 * Priority: systemGeneratedImageUri (exported from app) > externalImageUri > legacy imageUri.
 */
export function resolveScheduleDisplayImage(schedule: DailySchedule | null): {
  uri: string | null;
  source: 'system' | 'external' | null;
} {
  if (!schedule) return { uri: null, source: null };
  if (schedule.systemGeneratedImageUri) {
    return { uri: schedule.systemGeneratedImageUri, source: 'system' };
  }
  const ext = schedule.externalImageUri || schedule.imageUri;
  if (ext) {
    return { uri: ext, source: 'external' };
  }
  return { uri: null, source: null };
}

export async function saveScheduleDraft(params: {
  actor: AuthSession;
  date: string;
  imageUri: string | null;
  externalImageUri?: string | null;
  systemGeneratedImageUri?: string | null;
  rawOcrText: string;
  rows: ScheduleRow[];
}): Promise<DailySchedule> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được phép cập nhật lịch.');
  }

  const scheduleId = params.date;
  const existingSnap = await getDoc(doc(db, COLLECTIONS.SCHEDULES, scheduleId));
  const existing = existingSnap.exists() ? (existingSnap.data() as DailySchedule) : null;
  const now = new Date().toISOString();
  const warningCount = params.rows.reduce((sum, r) => sum + r.warnings.length, 0);

  const extImg =
    params.externalImageUri !== undefined
      ? params.externalImageUri
      : (existing?.externalImageUri ?? params.imageUri);
  const sysImg =
    params.systemGeneratedImageUri !== undefined
      ? params.systemGeneratedImageUri
      : (existing?.systemGeneratedImageUri ?? null);

  const schedule: DailySchedule = {
    id: scheduleId,
    date: params.date,
    imageUri: sysImg || extImg || params.imageUri,
    externalImageUri: extImg ?? null,
    systemGeneratedImageUri: sysImg ?? null,
    rawOcrText: params.rawOcrText,
    status: warningCount > 0 ? 'error' : 'draft',
    version: existing ? existing.version : 1,
    createdBy: existing?.createdBy ?? params.actor.user.id,
    createdByName: existing?.createdByName ?? params.actor.employee.fullName,
    publishedBy: existing?.publishedBy ?? null,
    publishedByName: existing?.publishedByName ?? null,
    publishedAt: existing?.publishedAt ?? null,
    updatedAt: now,
    rowCount: params.rows.length,
    warningCount,
  };

  await setDoc(doc(db, COLLECTIONS.SCHEDULES, scheduleId), schedule);

  // Replace draft rows for this schedule
  const oldRowsSnap = await getDocs(
    query(collection(db, COLLECTIONS.SCHEDULE_ROWS), where('scheduleId', '==', scheduleId))
  );
  const batch = writeBatch(db);
  oldRowsSnap.docs.forEach((d) => batch.delete(d.ref));
  params.rows.forEach((row) => {
    const cleanRow: ScheduleRow = { ...row, scheduleId, date: params.date };
    batch.set(doc(db, COLLECTIONS.SCHEDULE_ROWS, cleanRow.id), cleanRow);
  });
  await batch.commit();

  await writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'SAVE_SCHEDULE_DRAFT',
    targetType: 'schedule',
    targetId: scheduleId,
    afterSummary: `${params.rows.length} dòng lịch (${warningCount} cảnh báo)`,
  });

  return schedule;
}

export async function publishSchedule(params: {
  actor: AuthSession;
  date: string;
  imageUri: string | null;
  externalImageUri?: string | null;
  systemGeneratedImageUri?: string | null;
  rawOcrText: string;
  rows: ScheduleRow[];
  employees: EmployeeProfile[];
}): Promise<DailySchedule> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được công bố lịch làm việc.');
  }

  if (params.rows.length === 0) {
    throw new Error('Chưa có dòng lịch nào để công bố.');
  }

  // Validate every row has a matched employee and valid shifts (or OFF)
  const unmatched = params.rows.filter((r) => !r.employeeId);
  if (unmatched.length > 0) {
    throw new Error(
      `Còn ${unmatched.length} dòng chưa khớp nhân viên (${unmatched
        .map((u) => u.rawName)
        .join(', ')}). Vui lòng đối chiếu trước khi công bố.`
    );
  }
  const invalidTimes = params.rows.filter((r) => !r.isOff && r.parsedShifts.length === 0);
  if (invalidTimes.length > 0) {
    throw new Error(
      `Còn ${invalidTimes.length} dòng có thời gian ca không hợp lệ. Vui lòng chỉnh sửa trước khi công bố.`
    );
  }

  const scheduleId = params.date;
  const existingSnap = await getDoc(doc(db, COLLECTIONS.SCHEDULES, scheduleId));
  const existing = existingSnap.exists() ? (existingSnap.data() as DailySchedule) : null;
  const isUpdate = existing?.status === 'published';
  const nextVersion = existing ? existing.version + (isUpdate ? 1 : 0) : 1;
  const now = new Date().toISOString();

  const extImg =
    params.externalImageUri !== undefined
      ? params.externalImageUri
      : (existing?.externalImageUri ?? params.imageUri);
  const sysImg =
    params.systemGeneratedImageUri !== undefined
      ? params.systemGeneratedImageUri
      : (existing?.systemGeneratedImageUri ?? null);

  const schedule: DailySchedule = {
    id: scheduleId,
    date: params.date,
    imageUri: sysImg || extImg || params.imageUri,
    externalImageUri: extImg ?? null,
    systemGeneratedImageUri: sysImg ?? null,
    rawOcrText: params.rawOcrText,
    status: 'published',
    version: nextVersion,
    createdBy: existing?.createdBy ?? params.actor.user.id,
    createdByName: existing?.createdByName ?? params.actor.employee.fullName,
    publishedBy: params.actor.user.id,
    publishedByName: params.actor.employee.fullName,
    publishedAt: now,
    updatedAt: now,
    rowCount: params.rows.length,
    warningCount: 0,
  };

  await setDoc(doc(db, COLLECTIONS.SCHEDULES, scheduleId), schedule);

  // Load existing attendance records so we NEVER overwrite already punched check-ins/check-outs
  const existingAttSnap = await getDocs(
    query(collection(db, COLLECTIONS.ATTENDANCE_RECORDS), where('date', '==', params.date))
  );
  const existingAttMap = new Map<string, AttendanceRecord>();
  existingAttSnap.docs.forEach((d) => {
    const rec = d.data() as AttendanceRecord;
    existingAttMap.set(`${rec.employeeId}_${rec.shiftIndex}`, rec);
  });

  // Delete old rows & shifts for this date, keep punched attendance records
  const [oldRowsSnap, oldShiftsSnap] = await Promise.all([
    getDocs(query(collection(db, COLLECTIONS.SCHEDULE_ROWS), where('scheduleId', '==', scheduleId))),
    getDocs(query(collection(db, COLLECTIONS.SHIFTS), where('scheduleId', '==', scheduleId))),
  ]);

  const batch = writeBatch(db);
  oldRowsSnap.docs.forEach((d) => batch.delete(d.ref));
  oldShiftsSnap.docs.forEach((d) => batch.delete(d.ref));

  // Delete unpunched old attendance records that will be regenerated
  const newAttendanceIds = new Set<string>();
  const notifiedEmpIds = new Set<string>();

  for (const row of params.rows) {
    const cleanRow: ScheduleRow = { ...row, scheduleId, date: params.date };
    batch.set(doc(db, COLLECTIONS.SCHEDULE_ROWS, cleanRow.id), cleanRow);
    if (!cleanRow.employeeId) continue;
    notifiedEmpIds.add(cleanRow.employeeId);

    if (cleanRow.isOff) {
      const shiftId = `shift_${params.date}_${cleanRow.employeeId}_off`;
      const attId = `att_${params.date}_${cleanRow.employeeId}_off`;
      newAttendanceIds.add(attId);

      const shiftItem: ShiftItem = {
        id: shiftId,
        scheduleId,
        scheduleRowId: cleanRow.id,
        date: params.date,
        employeeId: cleanRow.employeeId,
        employeeCode: cleanRow.employeeCode,
        employeeName: cleanRow.employeeName,
        position: cleanRow.position,
        shiftIndex: 0,
        startTime: '--:--',
        endTime: '--:--',
        isOvernight: false,
        scheduledMinutes: 0,
        isOff: true,
        createdAt: now,
      };
      const attRecord: AttendanceRecord = {
        id: attId,
        shiftId,
        scheduleId,
        date: params.date,
        employeeId: cleanRow.employeeId,
        employeeCode: cleanRow.employeeCode,
        employeeName: cleanRow.employeeName,
        position: cleanRow.position,
        shiftIndex: 0,
        scheduledStart: '--:--',
        scheduledEnd: '--:--',
        isOvernight: false,
        scheduledMinutes: 0,
        isOff: true,
        checkInAt: null,
        checkOutAt: null,
        actualMinutes: 0,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
        status: 'off',
        adjustedBy: null,
        adjustedByName: null,
        adjustedAt: null,
        adjustReason: null,
        updatedAt: now,
      };
      batch.set(doc(db, COLLECTIONS.SHIFTS, shiftId), shiftItem);
      batch.set(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, attId), attRecord);
      continue;
    }

    cleanRow.parsedShifts.forEach((s, idx) => {
      const shiftIndex = idx + 1;
      const shiftId = `shift_${params.date}_${cleanRow.employeeId}_${shiftIndex}`;
      const attId = `att_${params.date}_${cleanRow.employeeId}_${shiftIndex}`;
      newAttendanceIds.add(attId);

      const shiftItem: ShiftItem = {
        id: shiftId,
        scheduleId,
        scheduleRowId: cleanRow.id,
        date: params.date,
        employeeId: cleanRow.employeeId!,
        employeeCode: cleanRow.employeeCode,
        employeeName: cleanRow.employeeName,
        position: cleanRow.position,
        shiftIndex,
        startTime: s.startTime,
        endTime: s.endTime,
        isOvernight: s.isOvernight,
        scheduledMinutes: s.minutes,
        isOff: false,
        createdAt: now,
      };
      batch.set(doc(db, COLLECTIONS.SHIFTS, shiftId), shiftItem);

      const prev = existingAttMap.get(`${cleanRow.employeeId}_${shiftIndex}`);
      const baseRecord: AttendanceRecord = {
        id: attId,
        shiftId,
        scheduleId,
        date: params.date,
        employeeId: cleanRow.employeeId!,
        employeeCode: cleanRow.employeeCode,
        employeeName: cleanRow.employeeName,
        position: cleanRow.position,
        shiftIndex,
        scheduledStart: s.startTime,
        scheduledEnd: s.endTime,
        isOvernight: s.isOvernight,
        scheduledMinutes: s.minutes,
        isOff: false,
        checkInAt: prev?.checkInAt ?? null,
        checkOutAt: prev?.checkOutAt ?? null,
        actualMinutes: prev?.actualMinutes ?? 0,
        lateMinutes: prev?.lateMinutes ?? 0,
        earlyLeaveMinutes: prev?.earlyLeaveMinutes ?? 0,
        status: 'not_started',
        adjustedBy: prev?.adjustedBy ?? null,
        adjustedByName: prev?.adjustedByName ?? null,
        adjustedAt: prev?.adjustedAt ?? null,
        adjustReason: prev?.adjustReason ?? null,
        updatedAt: now,
      };
      const metrics = computeAttendanceMetrics(baseRecord);
      batch.set(doc(db, COLLECTIONS.ATTENDANCE_RECORDS, attId), {
        ...baseRecord,
        ...metrics,
      });
    });
  }

  // Remove obsolete unpunched attendance records for this date
  existingAttSnap.docs.forEach((d) => {
    const rec = d.data() as AttendanceRecord;
    if (!newAttendanceIds.has(d.id) && !rec.checkInAt && !rec.checkOutAt) {
      batch.delete(d.ref);
    }
  });

  await batch.commit();

  // Fire-and-forget notifications and audit logs so publish returns in < 300ms
  const empById = new Map(params.employees.map((e) => [e.id, e]));
  void Promise.all(
    Array.from(notifiedEmpIds).map((empId) => {
      const emp = empById.get(empId);
      if (!emp) return Promise.resolve();
      return createNotification({
        recipientUserId: emp.userId,
        type: isUpdate ? 'schedule_updated' : 'schedule_published',
        title: isUpdate
          ? `Lịch ngày ${formatDisplayDate(params.date)} đã được cập nhật`
          : `Lịch làm việc ngày ${formatDisplayDate(params.date)} đã công bố`,
        message: isUpdate
          ? `Quản lý ${params.actor.employee.fullName} vừa cập nhật lịch làm việc (phiên bản v${nextVersion}). Vui lòng kiểm tra ca của bạn.`
          : `Lịch làm việc mới ngày ${formatDisplayDate(params.date)} đã sẵn sàng để chấm công.`,
        relatedDate: params.date,
      });
    })
  ).catch(() => {});

  void broadcastSchedulePublished({
    actor: params.actor,
    date: params.date,
    isUpdate,
  }).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: isUpdate ? 'UPDATE_PUBLISHED_SCHEDULE' : 'PUBLISH_SCHEDULE',
    targetType: 'schedule',
    targetId: scheduleId,
    beforeSummary: existing ? `v${existing.version} (${existing.rowCount} dòng)` : 'Chưa có',
    afterSummary: `v${nextVersion} (${params.rows.length} dòng, ${notifiedEmpIds.size} nhân viên)`,
  }).catch(() => {});

  return schedule;
}

export async function deleteSchedule(params: {
  actor: AuthSession;
  date: string;
  employees: EmployeeProfile[];
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền xóa lịch.');
  }

  const scheduleId = params.date;
  const [rowsSnap, shiftsSnap, attSnap] = await Promise.all([
    getDocs(query(collection(db, COLLECTIONS.SCHEDULE_ROWS), where('scheduleId', '==', scheduleId))),
    getDocs(query(collection(db, COLLECTIONS.SHIFTS), where('scheduleId', '==', scheduleId))),
    getDocs(query(collection(db, COLLECTIONS.ATTENDANCE_RECORDS), where('scheduleId', '==', scheduleId))),
  ]);

  const affectedEmpIds = new Set<string>();
  const batch = writeBatch(db);
  rowsSnap.docs.forEach((d) => {
    const r = d.data() as ScheduleRow;
    if (r.employeeId) affectedEmpIds.add(r.employeeId);
    batch.delete(d.ref);
  });
  shiftsSnap.docs.forEach((d) => batch.delete(d.ref));
  attSnap.docs.forEach((d) => {
    const rec = d.data() as AttendanceRecord;
    if (!rec.checkInAt && !rec.checkOutAt) {
      batch.delete(d.ref);
    }
  });
  batch.delete(doc(db, COLLECTIONS.SCHEDULES, scheduleId));
  await batch.commit();

  const empById = new Map(params.employees.map((e) => [e.id, e]));
  void Promise.all(
    Array.from(affectedEmpIds).map((empId) => {
      const emp = empById.get(empId);
      if (!emp) return Promise.resolve();
      return createNotification({
        recipientUserId: emp.userId,
        type: 'schedule_deleted',
        title: `Lịch ngày ${formatDisplayDate(params.date)} đã bị hủy`,
        message: `Quản lý ${params.actor.employee.fullName} đã xóa lịch làm việc ngày ${formatDisplayDate(params.date)}.`,
        relatedDate: params.date,
      });
    })
  ).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'DELETE_SCHEDULE',
    targetType: 'schedule',
    targetId: scheduleId,
    note: `Đã xóa lịch ngày ${params.date} (${rowsSnap.size} dòng)`,
  }).catch(() => {});
}

export function subscribeScheduleByDate(
  date: string,
  onSchedule: (schedule: DailySchedule | null) => void,
  onRows: (rows: ScheduleRow[]) => void
): () => void {
  const unsub1 = onSnapshot(
    doc(db, COLLECTIONS.SCHEDULES, date),
    (snap) => {
      onSchedule(snap.exists() ? (snap.data() as DailySchedule) : null);
    },
    () => onSchedule(null)
  );
  const unsub2 = onSnapshot(
    query(collection(db, COLLECTIONS.SCHEDULE_ROWS), where('scheduleId', '==', date)),
    (snap) => {
      const rows = snap.docs
        .map((d) => d.data() as ScheduleRow)
        .sort((a, b) => a.stt - b.stt);
      onRows(rows);
    },
    () => onRows([])
  );
  return () => {
    unsub1();
    unsub2();
  };
}

export function createBlankScheduleRow(
  scheduleId: string,
  date: string,
  stt: number
): ScheduleRow {
  return {
    id: generateId('row'),
    scheduleId,
    date,
    stt,
    rawName: '',
    employeeId: null,
    employeeCode: '',
    employeeName: '',
    position: 'Nhân viên',
    rawTimeText: '08:00 - 16:00',
    parsedShifts: [
      { startTime: '08:00', endTime: '16:00', isOvernight: false, minutes: 480 },
    ],
    ocrTotalHours: 8,
    calculatedTotalHours: 8,
    isOff: false,
    warnings: ['Chưa chọn nhân viên'],
    matchedConfidence: 'unmatched',
  };
}
