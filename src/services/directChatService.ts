import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, DirectMessage, EmployeeProfile } from '../types/models';
import { generateId } from '../utils/crypto';
import { createNotification } from './auditService';
import {
  publishLatestChatNotificationPing,
  publishManagerActivityAlert,
} from './broadcastNotificationService';

export function buildConversationId(userIdA: string, userIdB: string): string {
  return [userIdA, userIdB].sort().join('__');
}

export async function sendDirectMessage(params: {
  actor: AuthSession;
  recipient: EmployeeProfile;
  text: string;
}): Promise<DirectMessage> {
  const trimmed = params.text.trim();
  if (!trimmed) {
    throw new Error('Vui lòng nhập nội dung tin nhắn.');
  }
  if (!params.recipient.userId) {
    throw new Error('Người nhận không có tài khoản đăng nhập hợp lệ.');
  }

  const now = new Date().toISOString();
  const id = generateId('dm');
  const conversationId = buildConversationId(params.actor.user.id, params.recipient.userId);

  const msg: DirectMessage = {
    id,
    conversationId,
    senderUserId: params.actor.user.id,
    senderEmployeeId: params.actor.employee.id,
    senderName: params.actor.employee.fullName,
    recipientUserId: params.recipient.userId,
    recipientEmployeeId: params.recipient.id,
    recipientName: params.recipient.fullName,
    text: trimmed,
    isRead: false,
    createdAt: now,
  };

  await setDoc(doc(db, COLLECTIONS.DIRECT_MESSAGES, id), msg);

  const preview = trimmed.length > 140 ? `${trimmed.slice(0, 140)}...` : trimmed;
  void createNotification({
    recipientUserId: params.recipient.userId,
    type: 'direct_message',
    title: `Tin nhắn riêng từ ${params.actor.employee.fullName}`,
    message: preview,
  }).catch(() => {});

  void publishLatestChatNotificationPing({
    senderUserId: params.actor.user.id,
    senderName: params.actor.employee.fullName,
    title: `Tin nhắn riêng • ${params.actor.employee.fullName}`,
    body: preview,
    isDirect: true,
    recipientUserId: params.recipient.userId,
  }).catch(() => {});

  if (params.recipient.role === 'manager') {
    void publishManagerActivityAlert(
      `Tin nhắn riêng từ ${params.actor.employee.fullName}`,
      preview
    ).catch(() => {});
  }

  return msg;
}

export function subscribeUserDirectMessages(
  userId: string,
  callback: (messages: DirectMessage[]) => void
): () => void {
  const sentMap = new Map<string, DirectMessage>();
  const recvMap = new Map<string, DirectMessage>();

  const emit = () => {
    const merged = new Map<string, DirectMessage>();
    sentMap.forEach((v, k) => merged.set(k, v));
    recvMap.forEach((v, k) => merged.set(k, v));
    const list = Array.from(merged.values()).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    callback(list);
  };

  const qSent = query(
    collection(db, COLLECTIONS.DIRECT_MESSAGES),
    where('senderUserId', '==', userId)
  );
  const qRecv = query(
    collection(db, COLLECTIONS.DIRECT_MESSAGES),
    where('recipientUserId', '==', userId)
  );

  const unsubSent = onSnapshot(
    qSent,
    (snap) => {
      sentMap.clear();
      snap.docs.forEach((d) => {
        const data = d.data() as DirectMessage;
        sentMap.set(data.id || d.id, { ...data, id: data.id || d.id });
      });
      emit();
    },
    () => {}
  );

  const unsubRecv = onSnapshot(
    qRecv,
    (snap) => {
      recvMap.clear();
      snap.docs.forEach((d) => {
        const data = d.data() as DirectMessage;
        recvMap.set(data.id || d.id, { ...data, id: data.id || d.id });
      });
      emit();
    },
    () => {}
  );

  return () => {
    unsubSent();
    unsubRecv();
  };
}

export async function markConversationRead(
  myUserId: string,
  messages: DirectMessage[]
): Promise<void> {
  const unread = messages.filter(
    (m) => m.recipientUserId === myUserId && !m.isRead
  );
  if (unread.length === 0) return;

  const chunkSize = 400;
  for (let i = 0; i < unread.length; i += chunkSize) {
    const batch = writeBatch(db);
    unread.slice(i, i + chunkSize).forEach((m) => {
      batch.update(doc(db, COLLECTIONS.DIRECT_MESSAGES, m.id), { isRead: true });
    });
    await batch.commit();
  }
}
