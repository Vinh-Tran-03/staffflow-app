import { NativeModules, Platform } from 'react-native';
import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, UninstallRequest } from '../types/models';
import { generateId } from '../utils/crypto';
import { createNotification, notifyManagers, writeAuditLog } from './auditService';
import { publishManagerActivityAlert } from './broadcastNotificationService';

interface UninstallGuardNative {
  isAdminActive(): Promise<boolean>;
  requestActivateAdmin(): Promise<boolean>;
  deactivateAdmin(): Promise<boolean>;
  launchUninstall(): Promise<boolean>;
  openAppSettings?: () => Promise<boolean>;
  syncBgPushConfig?: (projectId: string, userId: string, role: string) => Promise<boolean>;
  startBgPushService?: () => Promise<boolean>;
}

const nativeGuard = NativeModules.UninstallGuard as UninstallGuardNative | undefined;

export function isAndroidGuardSupported(): boolean {
  return Platform.OS === 'android' && Boolean(nativeGuard);
}

export async function syncAndroidBgPushConfig(
  projectId: string,
  userId: string,
  role: string
): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard?.syncBgPushConfig) return false;
  try {
    return Boolean(await nativeGuard.syncBgPushConfig(projectId, userId, role));
  } catch {
    return false;
  }
}

export async function startAndroidBgPushService(): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard?.startBgPushService) return false;
  try {
    return Boolean(await nativeGuard.startBgPushService());
  } catch {
    return false;
  }
}

export async function checkUninstallProtectionActive(): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard) return false;
  try {
    return Boolean(await nativeGuard.isAdminActive());
  } catch {
    return false;
  }
}

export async function activateUninstallProtection(): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard) return false;
  return Boolean(await nativeGuard.requestActivateAdmin());
}

export async function openAndroidAppSettings(): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard?.openAppSettings) return false;
  return Boolean(await nativeGuard.openAppSettings());
}

export async function unlockAndLaunchUninstall(): Promise<boolean> {
  if (!isAndroidGuardSupported() || !nativeGuard) return false;
  await nativeGuard.deactivateAdmin();
  return Boolean(await nativeGuard.launchUninstall());
}

export async function submitUninstallRequest(params: {
  actor: AuthSession;
  reason: string;
}): Promise<UninstallRequest> {
  const cleanReason = params.reason.trim();
  if (!cleanReason) {
    throw new Error('Vui lòng nhập lý do xin xóa ứng dụng.');
  }

  const id = generateId('uninst');
  const now = new Date().toISOString();
  const req: UninstallRequest = {
    id,
    userId: params.actor.user.id,
    employeeId: params.actor.employee.id,
    employeeCode: params.actor.employee.employeeCode,
    employeeName: params.actor.employee.fullName,
    devicePlatform: Platform.OS,
    reason: cleanReason,
    status: 'pending',
    reviewedBy: null,
    reviewedByName: null,
    reviewedAt: null,
    reviewNote: null,
    createdAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, COLLECTIONS.UNINSTALL_REQUESTS, id), req);

  const title = `Yêu cầu xóa ứng dụng • ${params.actor.employee.fullName}`;
  const msg = `${params.actor.employee.fullName} (${params.actor.employee.employeeCode}) xin phép xóa app. Lý do: ${cleanReason}`;

  void notifyManagers({
    type: 'uninstall_request',
    title,
    message: msg,
  }).catch(() => {});

  void publishManagerActivityAlert(title, msg).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'SUBMIT_UNINSTALL_REQUEST',
    targetType: 'uninstall_request',
    targetId: id,
    note: cleanReason,
  }).catch(() => {});

  return req;
}

export async function reviewUninstallRequest(params: {
  actor: AuthSession;
  request: UninstallRequest;
  decision: 'approved' | 'rejected';
  reviewNote?: string;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ Quản lý mới có quyền duyệt yêu cầu xóa ứng dụng.');
  }

  const now = new Date().toISOString();
  const note = (params.reviewNote || '').trim();
  await updateDoc(doc(db, COLLECTIONS.UNINSTALL_REQUESTS, params.request.id), {
    status: params.decision,
    reviewedBy: params.actor.user.id,
    reviewedByName: params.actor.employee.fullName,
    reviewedAt: now,
    reviewNote: note || null,
    updatedAt: now,
  });

  const approved = params.decision === 'approved';
  void createNotification({
    recipientUserId: params.request.userId,
    type: 'uninstall_request',
    title: approved
      ? 'Đã duyệt yêu cầu xóa ứng dụng'
      : 'Yêu cầu xóa ứng dụng bị từ chối',
    message: approved
      ? `Quản lý ${params.actor.employee.fullName} đã duyệt cho phép bạn gỡ StaffFlow. Vào mục Tài khoản để mở khóa & gỡ cài đặt.${note ? ` Ghi chú: ${note}` : ''}`
      : `Quản lý ${params.actor.employee.fullName} đã từ chối yêu cầu xóa app.${note ? ` Lý do: ${note}` : ''}`,
  }).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: approved ? 'APPROVE_UNINSTALL_REQUEST' : 'REJECT_UNINSTALL_REQUEST',
    targetType: 'uninstall_request',
    targetId: params.request.id,
    note,
  }).catch(() => {});
}

export function subscribeMyUninstallRequests(
  userId: string,
  callback: (items: UninstallRequest[]) => void
): () => void {
  const q = query(
    collection(db, COLLECTIONS.UNINSTALL_REQUESTS),
    where('userId', '==', userId)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as UninstallRequest)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      callback(items);
    },
    () => callback([])
  );
}

export function subscribeAllUninstallRequests(
  callback: (items: UninstallRequest[]) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.UNINSTALL_REQUESTS),
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as UninstallRequest)
        .sort((a, b) => {
          if (a.status === 'pending' && b.status !== 'pending') return -1;
          if (a.status !== 'pending' && b.status === 'pending') return 1;
          return b.createdAt.localeCompare(a.createdAt);
        });
      callback(items);
    },
    () => callback([])
  );
}
