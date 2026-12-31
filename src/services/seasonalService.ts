import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AuthSession,
  SeasonalEditRequest,
  SeasonalRegistration,
  SeasonalVisibilityConfig,
} from '../types/models';
import { generateId } from '../utils/crypto';
import { formatDisplayDate, parseShiftTimeRanges } from '../utils/time';
import { compareByExcelOrder } from '../utils/employeeOrder';
import { createNotification, notifyManagers, writeAuditLog } from './auditService';

const SEASONAL_SETTINGS_DOC_ID = 'seasonal_settings';

export function subscribeSeasonalVisibilityConfig(
  callback: (cfg: SeasonalVisibilityConfig) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, SEASONAL_SETTINGS_DOC_ID),
    (snap) => {
      if (!snap.exists()) {
        callback({
          allowSeasonalViewAll: false,
          updatedBy: '',
          updatedAt: '',
        });
        return;
      }
      const data = snap.data() as Partial<SeasonalVisibilityConfig>;
      callback({
        allowSeasonalViewAll: Boolean(data.allowSeasonalViewAll),
        updatedBy: data.updatedBy || '',
        updatedAt: data.updatedAt || '',
      });
    },
    () =>
      callback({
        allowSeasonalViewAll: false,
        updatedBy: '',
        updatedAt: '',
      })
  );
}

export async function setSeasonalViewAllPermission(params: {
  actor: AuthSession;
  allowSeasonalViewAll: boolean;
}): Promise<SeasonalVisibilityConfig> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền bật/tắt chế độ xem lịch toàn đội thời vụ.');
  }
  const payload: SeasonalVisibilityConfig = {
    allowSeasonalViewAll: params.allowSeasonalViewAll,
    updatedBy: params.actor.employee.fullName,
    updatedAt: new Date().toISOString(),
  };
  await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, SEASONAL_SETTINGS_DOC_ID), payload);
  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'TOGGLE_SEASONAL_VIEW_ALL',
    targetType: 'system_config',
    targetId: SEASONAL_SETTINGS_DOC_ID,
    afterSummary: params.allowSeasonalViewAll
      ? 'Bật: NV thời vụ được xem lịch tất cả NV thời vụ (Chỉ xem)'
      : 'Tắt: NV thời vụ chỉ xem lịch cá nhân',
  }).catch(() => {});
  return payload;
}

export const SELF_EDIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour (60 minutes)

export function getSelfEditStatus(reg: SeasonalRegistration | null | undefined): {
  canDirectEdit: boolean;
  remainingMinutes: number;
} {
  if (!reg) return { canDirectEdit: true, remainingMinutes: 60 };
  const elapsed = Date.now() - new Date(reg.createdAt).getTime();
  if (elapsed <= SELF_EDIT_WINDOW_MS) {
    const remainingMinutes = Math.max(1, Math.ceil((SELF_EDIT_WINDOW_MS - elapsed) / 60000));
    return { canDirectEdit: true, remainingMinutes };
  }
  return { canDirectEdit: false, remainingMinutes: 0 };
}

export async function saveSeasonalRegistration(params: {
  actor: AuthSession;
  date: string;
  timeText: string;
  isOff: boolean;
  note?: string;
}): Promise<SeasonalRegistration> {
  const id = `${params.date}_${params.actor.employee.id}`;
  const ref = doc(db, COLLECTIONS.SEASONAL_REGISTRATIONS, id);
  const existingSnap = await getDoc(ref);
  const existing = existingSnap.exists()
    ? (existingSnap.data() as SeasonalRegistration)
    : null;

  if (existing && params.actor.user.role !== 'manager') {
    const { canDirectEdit } = getSelfEditStatus(existing);
    if (!canDirectEdit) {
      throw new Error(
        'Đã quá 1 giờ kể từ khi đăng ký lịch ngày này. Vui lòng dùng nút "Gửi yêu cầu sửa lịch" để quản lý duyệt.'
      );
    }
  }

  const cleanTime = params.isOff ? 'OFF' : params.timeText.trim();
  if (!params.isOff) {
    const parsed = parseShiftTimeRanges(cleanTime);
    if (parsed.error) {
      throw new Error(parsed.error);
    }
  }

  const now = new Date().toISOString();
  const record: SeasonalRegistration = {
    id,
    date: params.date,
    employeeId: params.actor.employee.id,
    employeeCode: params.actor.employee.employeeCode,
    employeeName: params.actor.employee.fullName,
    position: params.actor.employee.position,
    timeText: cleanTime,
    isOff: params.isOff,
    note: (params.note ?? '').trim(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  await setDoc(ref, record);

  void notifyManagers({
    type: 'schedule_updated',
    title: `NV thời vụ ${record.employeeName} đã đăng ký lịch ngày ${formatDisplayDate(record.date)}`,
    message: `${record.isOff ? 'Đăng ký OFF' : `Khung giờ: ${record.timeText}`}${record.note ? ` • Ghi chú: ${record.note}` : ''}.`,
    relatedDate: record.date,
  }).catch(() => {});

  return record;
}

export async function saveWeeklySeasonalRegistrations(params: {
  actor: AuthSession;
  entries: Array<{ date: string; timeText: string; isOff: boolean; note?: string }>;
  existingMap: Map<string, SeasonalRegistration>;
}): Promise<{ saved: number; lockedSkipped: number }> {
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  let saved = 0;
  let lockedSkipped = 0;

  for (const entry of params.entries) {
    const existing = params.existingMap.get(entry.date);
    if (existing && params.actor.user.role !== 'manager') {
      if (!getSelfEditStatus(existing).canDirectEdit) {
        lockedSkipped++;
        continue;
      }
    }
    const cleanTime = entry.isOff ? 'OFF' : entry.timeText.trim();
    if (!entry.isOff && !cleanTime) continue;
    if (!entry.isOff) {
      const parsed = parseShiftTimeRanges(cleanTime);
      if (parsed.error) {
        throw new Error(`Ngày ${formatDisplayDate(entry.date)}: ${parsed.error}`);
      }
    }

    const id = `${entry.date}_${params.actor.employee.id}`;
    const record: SeasonalRegistration = {
      id,
      date: entry.date,
      employeeId: params.actor.employee.id,
      employeeCode: params.actor.employee.employeeCode,
      employeeName: params.actor.employee.fullName,
      position: params.actor.employee.position,
      timeText: cleanTime,
      isOff: entry.isOff,
      note: (entry.note ?? '').trim(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    batch.set(doc(db, COLLECTIONS.SEASONAL_REGISTRATIONS, id), record);
    saved++;
  }

  if (saved > 0) {
    await batch.commit();
    const firstDate = params.entries[0]?.date;
    const lastDate = params.entries[params.entries.length - 1]?.date;
    void notifyManagers({
      type: 'schedule_updated',
      title: `NV thời vụ ${params.actor.employee.fullName} vừa đăng ký lịch tuần`,
      message: `Đã đăng ký ${saved} ngày (${firstDate ? formatDisplayDate(firstDate) : ''} – ${lastDate ? formatDisplayDate(lastDate) : ''}).`,
      relatedDate: firstDate ?? null,
    }).catch(() => {});
  }
  return { saved, lockedSkipped };
}

export async function requestSeasonalEdit(params: {
  actor: AuthSession;
  registration: SeasonalRegistration;
  requestedTimeText: string;
  requestedIsOff: boolean;
  reason: string;
}): Promise<SeasonalEditRequest> {
  if (!params.reason.trim()) {
    throw new Error('Vui lòng nhập lý do xin sửa lịch đăng ký.');
  }
  const cleanTime = params.requestedIsOff ? 'OFF' : params.requestedTimeText.trim();
  if (!params.requestedIsOff) {
    const parsed = parseShiftTimeRanges(cleanTime);
    if (parsed.error) throw new Error(parsed.error);
  }

  const id = generateId('sreq');
  const item: SeasonalEditRequest = {
    id,
    registrationId: params.registration.id,
    date: params.registration.date,
    employeeId: params.actor.employee.id,
    employeeCode: params.actor.employee.employeeCode,
    employeeName: params.actor.employee.fullName,
    requestedTimeText: cleanTime,
    requestedIsOff: params.requestedIsOff,
    reason: params.reason.trim(),
    status: 'pending',
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    reviewNote: null,
    createdAt: new Date().toISOString(),
  };

  await setDoc(doc(db, COLLECTIONS.SEASONAL_EDIT_REQUESTS, id), item);

  void notifyManagers({
    type: 'adjustment_requested',
    title: `NV thời vụ ${item.employeeName} xin sửa lịch đăng ký`,
    message: `Ngày ${formatDisplayDate(item.date)} → ${cleanTime}. Lý do: ${item.reason}`,
    relatedDate: item.date,
  }).catch(() => {});

  return item;
}

export async function reviewSeasonalEditRequest(params: {
  actor: AuthSession;
  request: SeasonalEditRequest;
  approve: boolean;
  reviewNote?: string;
  employeeUserId?: string;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền duyệt yêu cầu sửa lịch.');
  }
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.SEASONAL_EDIT_REQUESTS, params.request.id), {
    status: params.approve ? 'approved' : 'rejected',
    reviewedBy: params.actor.user.id,
    reviewedByName: params.actor.employee.fullName,
    reviewedAt: now,
    reviewNote: (params.reviewNote ?? '').trim(),
  });

  if (params.approve) {
    batch.update(doc(db, COLLECTIONS.SEASONAL_REGISTRATIONS, params.request.registrationId), {
      timeText: params.request.requestedIsOff ? 'OFF' : params.request.requestedTimeText,
      isOff: params.request.requestedIsOff,
      updatedAt: now,
    });
  }

  await batch.commit();

  if (params.employeeUserId) {
    void createNotification({
      recipientUserId: params.employeeUserId,
      type: 'adjustment_reviewed',
      title: params.approve
        ? `Đã duyệt yêu cầu sửa lịch ngày ${formatDisplayDate(params.request.date)}`
        : `Từ chối yêu cầu sửa lịch ngày ${formatDisplayDate(params.request.date)}`,
      message: `Người xử lý: ${params.actor.employee.fullName}.`,
      relatedDate: params.request.date,
    }).catch(() => {});
  }
}

export async function getSeasonalRegistrationsForDate(
  date: string
): Promise<SeasonalRegistration[]> {
  const snap = await getDocs(
    query(collection(db, COLLECTIONS.SEASONAL_REGISTRATIONS), where('date', '==', date))
  );
  return snap.docs
    .map((d) => d.data() as SeasonalRegistration)
    .sort(compareByExcelOrder);
}

export function subscribeSeasonalRegistrations(
  employeeIdFilter: string | null,
  callback: (items: SeasonalRegistration[]) => void
): () => void {
  const q = employeeIdFilter
    ? query(
        collection(db, COLLECTIONS.SEASONAL_REGISTRATIONS),
        where('employeeId', '==', employeeIdFilter)
      )
    : collection(db, COLLECTIONS.SEASONAL_REGISTRATIONS);

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as SeasonalRegistration)
        .sort((a, b) =>
          a.date === b.date ? compareByExcelOrder(a, b) : a.date < b.date ? 1 : -1
        );
      callback(items);
    },
    () => callback([])
  );
}

export function subscribeSeasonalEditRequests(
  employeeIdFilter: string | null,
  callback: (items: SeasonalEditRequest[]) => void
): () => void {
  const q = employeeIdFilter
    ? query(
        collection(db, COLLECTIONS.SEASONAL_EDIT_REQUESTS),
        where('employeeId', '==', employeeIdFilter)
      )
    : collection(db, COLLECTIONS.SEASONAL_EDIT_REQUESTS);

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as SeasonalEditRequest)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      callback(items);
    },
    () => callback([])
  );
}

const SEASONAL_REMINDER_LOG_DOC = 'seasonal_reminder_log';

/**
 * Returns the target week to check seasonal registrations for:
 * - On Thursday (T5), Friday (T6), Saturday (T7), or Sunday (CN) -> targets NEXT week (T2 -> CN).
 * - On Mon–Wed -> targets the CURRENT week.
 */
export function getSeasonalReminderTargetWeek(todayStr?: string): {
  today: string;
  dayOfWeek: number; // 0=CN, 1=T2, ..., 4=T5, 5=T6, 6=T7
  isThuOrFri: boolean;
  targetWeekDates: string[];
  weekLabel: string;
} {
  const { formatVnDate, getWeekDates, shiftDateByDays } = require('../utils/time');
  const today: string = todayStr || formatVnDate();
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 4=Thu (T5), 5=Fri (T6)
  const isThuOrFri = dayOfWeek === 4 || dayOfWeek === 5;
  // From Thursday onward, remind for NEXT week's schedule
  const anchorDate = dayOfWeek === 0 || dayOfWeek >= 4 ? shiftDateByDays(today, 7) : today;
  const targetWeekDates: string[] = getWeekDates(anchorDate);
  const startLabel = formatDisplayDate(targetWeekDates[0]).slice(0, 5);
  const endLabel = formatDisplayDate(targetWeekDates[6]).slice(0, 5);
  return {
    today,
    dayOfWeek,
    isThuOrFri,
    targetWeekDates,
    weekLabel: `${startLabel} - ${endLabel}`,
  };
}

export function findUnregisteredSeasonalEmployees(
  employees: import('../types/models').EmployeeProfile[],
  registrations: SeasonalRegistration[],
  targetWeekDates: string[]
): import('../types/models').EmployeeProfile[] {
  const dateSet = new Set(targetWeekDates);
  const registeredEmpIds = new Set<string>();
  registrations.forEach((r) => {
    if (dateSet.has(r.date)) {
      registeredEmpIds.add(r.employeeId);
    }
  });
  return employees
    .filter((e) => e.isSeasonal && e.status === 'active' && !registeredEmpIds.has(e.id))
    .sort(compareByExcelOrder);
}

export async function sendSeasonalRegistrationReminders(params: {
  actor: AuthSession;
  unregistered: import('../types/models').EmployeeProfile[];
  weekLabel: string;
  targetStartDate: string;
  isAuto?: boolean;
}): Promise<number> {
  if (params.unregistered.length === 0) return 0;
  const { publishLatestChatNotificationPing } = require('./broadcastNotificationService');

  const title = `Nhắc đăng ký lịch thời vụ tuần ${params.weekLabel}`;
  const body = `Bạn chưa đăng ký lịch làm việc cho tuần ${params.weekLabel}. Vui lòng vào mục Thời vụ để đăng ký sớm!`;

  await Promise.all(
    params.unregistered.map(async (emp) => {
      if (!emp.userId) return;
      await createNotification({
        recipientUserId: emp.userId,
        type: 'schedule_updated',
        title,
        message: body,
        relatedDate: params.targetStartDate,
      }).catch(() => {});

      await publishLatestChatNotificationPing({
        senderUserId: params.actor.user.id,
        senderName: params.actor.employee.fullName,
        title,
        body,
        isDirect: true,
        recipientUserId: emp.userId,
        isCall: false,
      }).catch(() => {});
    })
  );

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: params.isAuto ? 'AUTO_SEASONAL_REMINDER' : 'MANUAL_SEASONAL_REMINDER',
    targetType: 'seasonal_registrations',
    targetId: params.targetStartDate,
    note: `Đã nhắc ${params.unregistered.length} NV thời vụ chưa đăng ký tuần ${params.weekLabel}: ${params.unregistered.map((e) => e.fullName).join(', ')}`,
  }).catch(() => {});

  return params.unregistered.length;
}

/**
 * Automatically reminds unregistered seasonal employees once per day on Thursday (T5) & Friday (T6)
 * for next week's schedule. Safe to call when Manager opens SeasonalScreen or app.
 */
export async function runAutoSeasonalReminderIfDue(params: {
  actor: AuthSession;
  employees: import('../types/models').EmployeeProfile[];
  registrations: SeasonalRegistration[];
}): Promise<{ sentCount: number; weekLabel: string }> {
  const info = getSeasonalReminderTargetWeek();
  if (!info.isThuOrFri || params.actor.user.role !== 'manager') {
    return { sentCount: 0, weekLabel: info.weekLabel };
  }
  const unregistered = findUnregisteredSeasonalEmployees(
    params.employees,
    params.registrations,
    info.targetWeekDates
  );
  if (unregistered.length === 0) {
    return { sentCount: 0, weekLabel: info.weekLabel };
  }

  const logRef = doc(db, COLLECTIONS.SYSTEM_CONFIG, SEASONAL_REMINDER_LOG_DOC);
  const logSnap = await getDoc(logRef);
  const lastDate = logSnap.exists()
    ? String((logSnap.data() as { lastRemindedDate?: string }).lastRemindedDate || '')
    : '';
  if (lastDate === info.today) {
    return { sentCount: 0, weekLabel: info.weekLabel };
  }

  await setDoc(logRef, {
    lastRemindedDate: info.today,
    weekLabel: info.weekLabel,
    count: unregistered.length,
    updatedAt: new Date().toISOString(),
  });

  const sentCount = await sendSeasonalRegistrationReminders({
    actor: params.actor,
    unregistered,
    weekLabel: info.weekLabel,
    targetStartDate: info.targetWeekDates[0],
    isAuto: true,
  });

  return { sentCount, weekLabel: info.weekLabel };
}
