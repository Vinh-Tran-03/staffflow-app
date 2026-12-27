import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  setDoc,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, ChatMessage } from '../types/models';
import { generateId } from '../utils/crypto';
import { publishAppUpdateRelease } from './appUpdateService';
import { publishLatestChatNotificationPing } from './broadcastNotificationService';

export function subscribeChatMessages(
  callback: (messages: ChatMessage[]) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.CHAT_MESSAGES),
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as ChatMessage)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
      callback(items);
    },
    () => callback([])
  );
}

export async function sendTextChatMessage(params: {
  actor: AuthSession;
  text: string;
}): Promise<ChatMessage> {
  const clean = params.text.trim();
  if (!clean) {
    throw new Error('Vui lòng nhập nội dung tin nhắn.');
  }
  const id = generateId('msg');
  const msg: ChatMessage = {
    id,
    senderUserId: params.actor.user.id,
    senderEmployeeId: params.actor.employee.id,
    senderName: params.actor.employee.fullName,
    senderCode: params.actor.employee.employeeCode,
    senderRole: params.actor.user.role,
    type: 'text',
    text: clean,
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(db, COLLECTIONS.CHAT_MESSAGES, id), msg);
  void publishLatestChatNotificationPing({
    senderUserId: params.actor.user.id,
    senderName: params.actor.employee.fullName,
    title: `Tin nhắn nhóm • ${params.actor.employee.fullName}`,
    body: clean.length > 140 ? `${clean.slice(0, 140)}...` : clean,
    isDirect: false,
    recipientUserId: '',
  }).catch(() => {});
  return msg;
}

export async function sendManagerUpdateRequestInChat(params: {
  actor: AuthSession;
  targetVersion: string;
  downloadUrl: string;
  iosUrl?: string;
  webUrl?: string;
  changelog: string;
  forceUpdate: boolean;
}): Promise<ChatMessage> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được gửi yêu cầu cập nhật toàn hệ thống.');
  }

  const release = await publishAppUpdateRelease({
    actor: params.actor,
    latestVersion: params.targetVersion,
    downloadUrl: params.downloadUrl,
    iosUrl: params.iosUrl,
    webUrl: params.webUrl,
    changelog: params.changelog,
    forceUpdate: params.forceUpdate,
  });

  const id = generateId('msg_upd');
  const msg: ChatMessage = {
    id,
    senderUserId: params.actor.user.id,
    senderEmployeeId: params.actor.employee.id,
    senderName: params.actor.employee.fullName,
    senderCode: params.actor.employee.employeeCode,
    senderRole: params.actor.user.role,
    type: 'app_update',
    text: `Yêu cầu cập nhật hệ thống StaffFlow lên phiên bản v${release.latestVersion}`,
    targetVersion: release.latestVersion,
    downloadUrl: release.downloadUrl,
    iosUrl: release.iosUrl,
    webUrl: release.webUrl,
    changelog: release.changelog,
    forceUpdate: release.forceUpdate,
    createdAt: new Date().toISOString(),
  };

  await setDoc(doc(db, COLLECTIONS.CHAT_MESSAGES, id), msg);
  return msg;
}

export async function deleteChatMessage(params: {
  actor: AuthSession;
  message: ChatMessage;
}): Promise<void> {
  const canDelete =
    params.actor.user.role === 'manager' ||
    params.message.senderUserId === params.actor.user.id;
  if (!canDelete) {
    throw new Error('Bạn không có quyền xóa tin nhắn này.');
  }
  await deleteDoc(doc(db, COLLECTIONS.CHAT_MESSAGES, params.message.id));
}
