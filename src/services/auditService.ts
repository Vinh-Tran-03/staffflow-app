import {
  collection,
  doc,
  setDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  updateDoc,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AppNotification, AuditLog, NotificationType } from '../types/models';
import { generateId } from '../utils/crypto';

export async function writeAuditLog(params: {
  actorUserId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  beforeSummary?: string;
  afterSummary?: string;
  note?: string;
}): Promise<void> {
  const id = generateId('audit');
  const log: AuditLog = {
    id,
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId,
    beforeSummary: params.beforeSummary ?? '',
    afterSummary: params.afterSummary ?? '',
    note: params.note ?? '',
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(db, COLLECTIONS.AUDIT_LOGS, id), log);
}

export function subscribeAuditLogs(
  callback: (logs: AuditLog[]) => void,
  maxItems = 50
): () => void {
  const q = query(
    collection(db, COLLECTIONS.AUDIT_LOGS),
    orderBy('createdAt', 'desc'),
    limit(maxItems)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => d.data() as AuditLog);
      callback(items);
    },
    () => callback([])
  );
}

export async function createNotification(params: {
  recipientUserId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedDate?: string | null;
  relatedShiftId?: string | null;
}): Promise<void> {
  const id = generateId('notif');
  const item: AppNotification = {
    id,
    recipientUserId: params.recipientUserId,
    type: params.type,
    title: params.title,
    message: params.message,
    relatedDate: params.relatedDate ?? null,
    relatedShiftId: params.relatedShiftId ?? null,
    isRead: false,
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(db, COLLECTIONS.NOTIFICATIONS, id), item);
}

export async function notifyManagers(params: {
  type: NotificationType;
  title: string;
  message: string;
  relatedDate?: string | null;
  relatedShiftId?: string | null;
}): Promise<void> {
  const q = query(
    collection(db, COLLECTIONS.USERS),
    where('role', '==', 'manager'),
    where('status', '==', 'active')
  );
  const snap = await getDocs(q);
  await Promise.all(
    snap.docs.map((d) =>
      createNotification({
        recipientUserId: d.id,
        type: params.type,
        title: params.title,
        message: params.message,
        relatedDate: params.relatedDate,
        relatedShiftId: params.relatedShiftId,
      })
    )
  );
  // Also trigger external push/local alert on Manager devices
  try {
    const { publishManagerActivityAlert } = require('./broadcastNotificationService');
    void publishManagerActivityAlert(params.title, params.message);
  } catch {
    // Non-blocking
  }
}

export function subscribeUserNotifications(
  userId: string,
  callback: (items: AppNotification[]) => void
): () => void {
  const q = query(
    collection(db, COLLECTIONS.NOTIFICATIONS),
    where('recipientUserId', '==', userId)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as AppNotification)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      callback(items);
    },
    () => callback([])
  );
}

export async function markNotificationRead(id: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.NOTIFICATIONS, id), { isRead: true });
}

export async function markAllNotificationsRead(userId: string): Promise<void> {
  const q = query(
    collection(db, COLLECTIONS.NOTIFICATIONS),
    where('recipientUserId', '==', userId),
    where('isRead', '==', false)
  );
  const snap = await getDocs(q);
  if (snap.empty) return;
  const batch = writeBatch(db);
  snap.docs.forEach((d) => batch.update(d.ref, { isRead: true }));
  await batch.commit();
}
