import {
  arrayUnion,
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, CallMode, CallSession, EmployeeProfile } from '../types/models';
import { generateId } from '../utils/crypto';
import { createNotification } from './auditService';
import { publishLatestChatNotificationPing } from './broadcastNotificationService';

export const TEAM_CALL_TARGET = '__team__';

export async function startRealtimeCall(params: {
  actor: AuthSession;
  mode: CallMode;
  scope: 'direct' | 'team';
  callee?: EmployeeProfile | null;
}): Promise<CallSession> {
  const id = generateId('call');
  const now = new Date().toISOString();
  const isDirect = params.scope === 'direct' && Boolean(params.callee?.userId);
  const calleeUserId = isDirect ? params.callee!.userId : TEAM_CALL_TARGET;
  const calleeName = isDirect ? params.callee!.fullName : 'Nhóm toàn đội';

  const session: CallSession = {
    id,
    scope: isDirect ? 'direct' : 'team',
    mode: params.mode,
    callerUserId: params.actor.user.id,
    callerName: params.actor.employee.fullName,
    callerCode: params.actor.employee.employeeCode,
    calleeUserId,
    calleeName,
    status: 'ringing',
    offerSdp: null,
    answerSdp: null,
    callerCandidates: [],
    calleeCandidates: [],
    createdAt: now,
    answeredAt: null,
    endedAt: null,
  };

  await setDoc(doc(db, COLLECTIONS.CALL_SESSIONS, id), session);

  const modeLabel = params.mode === 'video' ? 'Cuộc gọi Video' : 'Cuộc gọi thoại';
  if (isDirect && params.callee) {
    void createNotification({
      recipientUserId: params.callee.userId,
      type: 'incoming_call',
      title: `${modeLabel} đến từ ${params.actor.employee.fullName}`,
      message: `${params.actor.employee.fullName} đang gọi cho bạn trong StaffFlow.`,
    }).catch(() => {});
  }

  void publishLatestChatNotificationPing({
    senderUserId: params.actor.user.id,
    senderName: params.actor.employee.fullName,
    title: `${modeLabel} đến • ${params.actor.employee.fullName}`,
    body: isDirect
      ? `${params.actor.employee.fullName} đang gọi riêng cho bạn. Mở StaffFlow để nghe máy!`
      : `${params.actor.employee.fullName} vừa mở cuộc gọi nhóm. Mở StaffFlow để tham gia!`,
    isDirect,
    recipientUserId: isDirect ? calleeUserId : '',
    isCall: true,
  }).catch(() => {});

  return session;
}

export async function answerRealtimeCall(callId: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    status: 'connected',
    answeredAt: new Date().toISOString(),
  });
}

export async function rejectRealtimeCall(callId: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    status: 'rejected',
    endedAt: new Date().toISOString(),
  });
}

export async function endRealtimeCall(callId: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    status: 'ended',
    endedAt: new Date().toISOString(),
  });
}

export async function saveCallOfferSdp(callId: string, offerSdp: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    offerSdp,
  });
}

export async function saveCallAnswerSdp(callId: string, answerSdp: string): Promise<void> {
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    answerSdp,
    status: 'connected',
    answeredAt: new Date().toISOString(),
  });
}

export async function addCallIceCandidate(
  callId: string,
  side: 'caller' | 'callee',
  candidateJson: string
): Promise<void> {
  const field = side === 'caller' ? 'callerCandidates' : 'calleeCandidates';
  await updateDoc(doc(db, COLLECTIONS.CALL_SESSIONS, callId), {
    [field]: arrayUnion(candidateJson),
  });
}

/**
 * Subscribes to active/ringing calls involving myUserId (as caller, direct callee, or team call).
 * Automatically ignores stale calls older than 10 minutes.
 */
export function subscribeActiveCallsForUser(
  myUserId: string,
  callback: (calls: CallSession[]) => void
): () => void {
  const q = query(
    collection(db, COLLECTIONS.CALL_SESSIONS),
    where('status', 'in', ['ringing', 'connected'])
  );

  return onSnapshot(
    q,
    (snap) => {
      const cutoff = Date.now() - 10 * 60 * 1000;
      const list = snap.docs
        .map((d) => d.data() as CallSession)
        .filter((c) => {
          const ts = new Date(c.createdAt).getTime();
          if (Number.isFinite(ts) && ts < cutoff) return false;
          return (
            c.callerUserId === myUserId ||
            c.calleeUserId === myUserId ||
            c.calleeUserId === TEAM_CALL_TARGET
          );
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      callback(list);
    },
    () => callback([])
  );
}
