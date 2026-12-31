import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import * as Speech from 'expo-speech';
import * as TaskManager from 'expo-task-manager';
import * as BackgroundFetch from 'expo-background-fetch';
import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { db, COLLECTIONS, getActiveProjectId } from '../config/firebase';
import { AuthSession } from '../types/models';
import { formatDisplayDate } from '../utils/time';
import { playMessageNotificationTone } from '../utils/ringtone';
import {
  startAndroidBgPushService,
  syncAndroidBgPushConfig,
} from './uninstallGuardService';

export const BG_NOTIFICATION_TASK = 'STAFFFLOW_BG_NOTIF_SYNC';
const BROADCAST_DOC_ID = 'schedule_broadcast';
const MANAGER_ACTIVITY_DOC_ID = 'manager_activity_broadcast';
const CHAT_BROADCAST_DOC_ID = 'latest_chat_broadcast';
const LAST_BROADCAST_KEY = '@staffflow_last_broadcast_id_v1';
const LAST_MANAGER_ACTIVITY_KEY = '@staffflow_last_mgr_activity_id_v1';
const LAST_CHAT_PING_KEY = '@staffflow_last_chat_ping_id_v1';
const LAST_DEVICE_ROLE_KEY = '@staffflow_last_device_role_v1';
const LAST_DEVICE_USER_ID_KEY = '@staffflow_last_device_user_id_v1';
const URGENT_CHANNEL_ID = 'staffflow_schedule_urgent';
const CHAT_CHANNEL_ID = 'staffflow_chat_messages';
const CALL_CHANNEL_ID = 'staffflow_incoming_calls';

function syncConfigToWebServiceWorker(projectId: string, userId: string, role: string) {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  void navigator.serviceWorker.ready
    .then((reg) => {
      reg.active?.postMessage({
        type: 'STAFFFLOW_SYNC_CONFIG',
        projectId,
        userId,
        role,
      });
    })
    .catch(() => {});
}

export async function rememberDeviceRole(role: 'manager' | 'employee'): Promise<void> {
  await AsyncStorage.setItem(LAST_DEVICE_ROLE_KEY, role).catch(() => {});
}

export async function rememberDeviceUser(
  userId: string,
  role: 'manager' | 'employee'
): Promise<void> {
  const projectId = getActiveProjectId();
  await Promise.all([
    AsyncStorage.setItem(LAST_DEVICE_USER_ID_KEY, userId).catch(() => {}),
    AsyncStorage.setItem(LAST_DEVICE_ROLE_KEY, role).catch(() => {}),
    syncAndroidBgPushConfig(projectId, userId, role),
  ]);
  syncConfigToWebServiceWorker(projectId, userId, role);
}

export interface ScheduleBroadcastConfig {
  enabled: boolean;
  voiceEnabled: boolean;
  title: string;
  message: string;
  dispatchTitle?: string;
  dispatchMessage?: string;
  broadcastId: string;
  date: string | null;
  updatedBy: string;
  updatedAt: string;
}

export interface ManagerActivityBroadcast {
  activityId: string;
  title: string;
  message: string;
  updatedAt: string;
}

export interface ChatBroadcastPing {
  pingId: string;
  senderUserId: string;
  senderName: string;
  title: string;
  body: string;
  isDirect: boolean;
  recipientUserId: string; // '' for team chat
  isCall: boolean;
  updatedAt: string;
}

// Configure foreground presentation so urgent schedule & chat notifications always show heads-up banner + sound
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

/**
 * Defines background task that runs even when the app is closed or user is logged out,
 * checking Firestore REST endpoint for new high-priority schedule broadcasts, chat pings, & manager alerts.
 */
if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(BG_NOTIFICATION_TASK)) {
  TaskManager.defineTask(BG_NOTIFICATION_TASK, async () => {
    try {
      const projectId = getActiveProjectId();
      let gotNewData = false;

      // 1. Check global schedule broadcast for all devices
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${COLLECTIONS.SYSTEM_CONFIG}/${BROADCAST_DOC_ID}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = (await res.json()) as {
          fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
        };
        const fields = json?.fields;
        if (fields) {
          const enabled = fields.enabled?.booleanValue ?? true;
          const broadcastId = fields.broadcastId?.stringValue ?? '';
          const title = fields.title?.stringValue ?? 'StaffFlow – Lịch làm việc mới';
          const message = fields.message?.stringValue ?? 'Quản lý vừa cập nhật lịch làm việc mới.';
          const lastSeen = await AsyncStorage.getItem(LAST_BROADCAST_KEY);
          if (enabled && broadcastId && lastSeen !== broadcastId) {
            await AsyncStorage.setItem(LAST_BROADCAST_KEY, broadcastId);
            await Notifications.scheduleNotificationAsync({
              content: {
                title,
                body: message,
                sound: true,
                priority: Notifications.AndroidNotificationPriority.MAX,
                ...(Platform.OS === 'android' ? { channelId: URGENT_CHANNEL_ID } : {}),
              },
              trigger: null,
            });
            gotNewData = true;
          }
        }
      }

      // 2. Check latest chat / call ping (even when app is closed or logged out!)
      const lastUserId = await AsyncStorage.getItem(LAST_DEVICE_USER_ID_KEY);
      const chatUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${COLLECTIONS.SYSTEM_CONFIG}/${CHAT_BROADCAST_DOC_ID}`;
      const chatRes = await fetch(chatUrl);
      if (chatRes.ok) {
        const chatJson = (await chatRes.json()) as {
          fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
        };
        const cf = chatJson?.fields;
        if (cf) {
          const pingId = cf.pingId?.stringValue ?? '';
          const senderUserId = cf.senderUserId?.stringValue ?? '';
          const isDirect = cf.isDirect?.booleanValue ?? false;
          const isCall = cf.isCall?.booleanValue ?? false;
          const recipientUserId = cf.recipientUserId?.stringValue ?? '';
          const lastPing = await AsyncStorage.getItem(LAST_CHAT_PING_KEY);
          const targetedToMe =
            (!lastUserId || senderUserId !== lastUserId) &&
            (!isDirect || !lastUserId || recipientUserId === lastUserId);
          if (pingId && lastPing !== pingId && targetedToMe) {
            await AsyncStorage.setItem(LAST_CHAT_PING_KEY, pingId);
            await Notifications.scheduleNotificationAsync({
              content: {
                title: cf.title?.stringValue || 'Tin nhắn trò chuyện mới',
                body: cf.body?.stringValue || '',
                sound: true,
                priority: Notifications.AndroidNotificationPriority.MAX,
                ...(Platform.OS === 'android'
                  ? { channelId: isCall ? CALL_CHANNEL_ID : CHAT_CHANNEL_ID }
                  : {}),
              },
              trigger: null,
            });
            gotNewData = true;
          }
        }
      }

      // 3. If this device belongs to a Manager, also check manager activity stream
      const lastRole = await AsyncStorage.getItem(LAST_DEVICE_ROLE_KEY);
      if (lastRole === 'manager') {
        const actUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${COLLECTIONS.SYSTEM_CONFIG}/${MANAGER_ACTIVITY_DOC_ID}`;
        const actRes = await fetch(actUrl);
        if (actRes.ok) {
          const actJson = (await actRes.json()) as {
            fields?: Record<string, { stringValue?: string }>;
          };
          const f = actJson?.fields;
          const actId = f?.activityId?.stringValue ?? '';
          const lastAct = await AsyncStorage.getItem(LAST_MANAGER_ACTIVITY_KEY);
          if (actId && lastAct !== actId) {
            await AsyncStorage.setItem(LAST_MANAGER_ACTIVITY_KEY, actId);
            await Notifications.scheduleNotificationAsync({
              content: {
                title: f?.title?.stringValue || 'Hoạt động nhân sự mới',
                body: f?.message?.stringValue || '',
                sound: true,
                priority: Notifications.AndroidNotificationPriority.HIGH,
              },
              trigger: null,
            });
            gotNewData = true;
          }
        }
      }

      return gotNewData
        ? BackgroundFetch.BackgroundFetchResult.NewData
        : BackgroundFetch.BackgroundFetchResult.NoData;
    } catch {
      return BackgroundFetch.BackgroundFetchResult.Failed;
    }
  });
}

export interface InAppBannerEvent {
  id: string;
  title: string;
  body: string;
  targetTab?: 'chat' | 'notifications' | 'account';
  createdAt: number;
}

const bannerListeners = new Set<(ev: InAppBannerEvent) => void>();

export function subscribeInAppBanner(
  listener: (ev: InAppBannerEvent) => void
): () => void {
  bannerListeners.add(listener);
  return () => bannerListeners.delete(listener);
}

function emitInAppBanner(
  title: string,
  body: string,
  targetTab?: InAppBannerEvent['targetTab']
) {
  const ev: InAppBannerEvent = {
    id: `bn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    body,
    targetTab,
    createdAt: Date.now(),
  };
  bannerListeners.forEach((fn) => {
    try {
      fn(ev);
    } catch {
      // Ignore
    }
  });
}

export function getWebNotificationPermission(): 'granted' | 'denied' | 'default' | 'unsupported' {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return window.Notification.permission;
}

export async function requestWebNotificationPermission(): Promise<
  'granted' | 'denied' | 'default' | 'unsupported'
> {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

function playWebNotificationChime() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1174.66, now + 0.11);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.36);
  } catch {
    // Autoplay policy may block before user gesture
  }
}

export async function initDeviceNotificationSystem(): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'default') {
      void window.Notification.requestPermission().catch(() => {});
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.ready
        .then(async (reg) => {
          const savedUserId = (await AsyncStorage.getItem(LAST_DEVICE_USER_ID_KEY)) || '';
          const savedRole = (await AsyncStorage.getItem(LAST_DEVICE_ROLE_KEY)) || '';
          reg.active?.postMessage({
            type: 'STAFFFLOW_SYNC_CONFIG',
            projectId: getActiveProjectId(),
            userId: savedUserId,
            role: savedRole,
          });
          const periodicSync = (reg as unknown as { periodicSync?: { register: (tag: string, opts: { minInterval: number }) => Promise<void> } }).periodicSync;
          if (periodicSync) {
            await periodicSync.register('staffflow-bg-check', { minInterval: 60 * 1000 }).catch(() => {});
          }
        })
        .catch(() => {});
    }
    return;
  }
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(URGENT_CHANNEL_ID, {
        name: 'Thông báo Lịch làm việc (Quan trọng)',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 300, 150, 300],
        lightColor: '#1D4ED8',
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        sound: 'default',
      });
      await Notifications.setNotificationChannelAsync(CHAT_CHANNEL_ID, {
        name: 'Tin nhắn trò chuyện (Nhóm & Riêng 1-1)',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 220, 100, 220],
        lightColor: '#2563EB',
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        sound: 'default',
      });
      await Notifications.setNotificationChannelAsync(CALL_CHANNEL_ID, {
        name: 'Cuộc gọi đến thời gian thực',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 500, 250, 500, 250, 500],
        lightColor: '#16A34A',
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        sound: 'default',
      });
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    if (existingStatus !== 'granted') {
      await Notifications.requestPermissionsAsync();
    }

    if (Platform.OS === 'android') {
      const savedUserId = (await AsyncStorage.getItem(LAST_DEVICE_USER_ID_KEY)) || '';
      const savedRole = (await AsyncStorage.getItem(LAST_DEVICE_ROLE_KEY)) || '';
      await syncAndroidBgPushConfig(getActiveProjectId(), savedUserId, savedRole);
      await startAndroidBgPushService();
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BG_NOTIFICATION_TASK);
    if (!isRegistered) {
      await BackgroundFetch.registerTaskAsync(BG_NOTIFICATION_TASK, {
        minimumInterval: 60 * 15, // Android OS minimum periodic background interval
        stopOnTerminate: false,   // Keep running after app is closed!
        startOnBoot: true,        // Resume after phone restart!
      });
    }
  } catch {
    // Graceful fallback on devices restricting background tasks
  }
}

export async function fireLocalUrgentNotification(
  title: string,
  body: string,
  speakVoice = false
): Promise<void> {
  // Always surface an immediate floating heads-up banner in-app (Web, iOS PWA, Android, Desktop)
  emitInAppBanner(title, body);

  if (Platform.OS === 'web') {
    playWebNotificationChime();

    // Native Browser / PWA Notification (works on Desktop Chrome/Edge, Android Chrome, and iOS 16.4+ PWA)
    if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
      try {
        if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
          const reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
          ]);
          if (reg && 'showNotification' in reg) {
            await reg.showNotification(title, {
              body,
              icon: './apple-touch-icon.png',
              badge: './icon-192.png',
            });
          } else {
            new window.Notification(title, { body, icon: './apple-touch-icon.png' });
          }
        } else {
          new window.Notification(title, { body, icon: './apple-touch-icon.png' });
        }
      } catch {
        // Fallback already shown via floating heads-up banner
      }
    }

    if (speakVoice && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(`${title}. ${body}`);
        utter.lang = 'vi-VN';
        utter.rate = 0.98;
        window.speechSynthesis.speak(utter);
      } catch {
        // Ignore web TTS failure
      }
    }
    return;
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title,
        body,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.MAX,
        ...(Platform.OS === 'android' ? { channelId: URGENT_CHANNEL_ID } : {}),
      },
      trigger: null,
    });
  } catch {
    // Ignore notification scheduling error
  }

  if (speakVoice) {
    try {
      Speech.stop();
      Speech.speak(`${title}. ${body}`, {
        language: 'vi-VN',
        rate: 0.98,
      });
    } catch {
      // Ignore TTS error on devices without Vietnamese voice pack
    }
  }
}

/**
 * Global broadcast listener — runs at App root OUTSIDE login so EVERY device
 * receives high-priority schedule & manager announcements even when logged out!
 */
export function subscribeGlobalBroadcastNotifications(
  onConfigUpdate?: (cfg: ScheduleBroadcastConfig | null) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, BROADCAST_DOC_ID),
    (snap) => {
      if (!snap.exists()) {
        onConfigUpdate?.(null);
        return;
      }
      const cfg = snap.data() as ScheduleBroadcastConfig;
      onConfigUpdate?.(cfg);

      if (!cfg.enabled || !cfg.broadcastId) return;

      void (async () => {
        const lastSeen = await AsyncStorage.getItem(LAST_BROADCAST_KEY);
        if (lastSeen === cfg.broadcastId) return;
        await AsyncStorage.setItem(LAST_BROADCAST_KEY, cfg.broadcastId);
        await fireLocalUrgentNotification(
          cfg.dispatchTitle || cfg.title,
          cfg.dispatchMessage || cfg.message,
          cfg.voiceEnabled
        );
      })();
    },
    () => onConfigUpdate?.(null)
  );
}

export async function saveBroadcastSettings(params: {
  actor: AuthSession;
  enabled: boolean;
  voiceEnabled: boolean;
  title: string;
  message: string;
  sendNow: boolean;
}): Promise<ScheduleBroadcastConfig> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được cấu hình thông báo phát sóng.');
  }
  const existingSnap = await getDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, BROADCAST_DOC_ID));
  const prev = existingSnap.exists()
    ? (existingSnap.data() as ScheduleBroadcastConfig)
    : null;

  const broadcastId = params.sendNow
    ? `bc_${Date.now()}`
    : prev?.broadcastId || `bc_init`;

  const fixedTitle = params.title.trim() || 'THÔNG BÁO LỊCH TRỰC MỚI';
  const fixedMessage =
    params.message.trim() ||
    'Quản lý vừa công bố lịch trực mới. Mọi nhân viên vui lòng kiểm tra ca làm ngay.';

  const payload: ScheduleBroadcastConfig = {
    enabled: params.enabled,
    voiceEnabled: params.voiceEnabled,
    title: fixedTitle,
    message: fixedMessage,
    dispatchTitle: fixedTitle,
    dispatchMessage: fixedMessage,
    broadcastId,
    date: prev?.date ?? null,
    updatedBy: params.actor.employee.fullName,
    updatedAt: new Date().toISOString(),
  };

  await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, BROADCAST_DOC_ID), payload);
  return payload;
}

export async function broadcastSchedulePublished(params: {
  actor: AuthSession;
  date: string;
  isUpdate: boolean;
}): Promise<void> {
  try {
    const snap = await getDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, BROADCAST_DOC_ID));
    const existing = snap.exists() ? (snap.data() as ScheduleBroadcastConfig) : null;
    if (existing && existing.enabled === false) {
      return; // Manager explicitly disabled broadcast alerts
    }
    const displayDate = formatDisplayDate(params.date);
    // Keep Manager's saved fixed title & message completely intact — only Manager can change them!
    const savedTitle =
      existing?.title?.trim() || 'THÔNG BÁO LỊCH TRỰC MỚI';
    const savedMessage =
      existing?.message?.trim() ||
      'Quản lý vừa công bố lịch trực mới ({date}). Mọi nhân viên vui lòng kiểm tra ca làm ngay.';

    const dispatchTitle = savedTitle.includes('{date}')
      ? savedTitle.replace(/\{date\}/g, displayDate)
      : savedTitle;
    const dispatchMessage = savedMessage.includes('{date}')
      ? savedMessage.replace(/\{date\}/g, displayDate)
      : savedMessage;

    const payload: ScheduleBroadcastConfig = {
      enabled: existing?.enabled ?? true,
      voiceEnabled: existing?.voiceEnabled ?? true,
      title: savedTitle,
      message: savedMessage,
      dispatchTitle,
      dispatchMessage,
      broadcastId: `bc_${Date.now()}`,
      date: params.date,
      updatedBy: existing?.updatedBy || params.actor.employee.fullName,
      updatedAt: existing?.updatedAt || new Date().toISOString(),
    };
    await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, BROADCAST_DOC_ID), payload);
  } catch {
    // Non-blocking broadcast
  }
}

/**
 * Publishes an activity alert to all Manager devices (check-in/out, seasonal registration,
 * schedule change requests, profile/biometric updates, etc.).
 */
export async function publishManagerActivityAlert(
  title: string,
  message: string
): Promise<void> {
  try {
    const payload: ManagerActivityBroadcast = {
      activityId: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      message,
      updatedAt: new Date().toISOString(),
    };
    await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, MANAGER_ACTIVITY_DOC_ID), payload);
  } catch {
    // Non-blocking
  }
}

/**
 * Subscribes Manager devices to real-time external notifications for all account activities
 * (works even after logout if the device last signed in as Manager).
 */
export function subscribeManagerActivityNotifications(): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, MANAGER_ACTIVITY_DOC_ID),
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() as ManagerActivityBroadcast;
      if (!data.activityId) return;

      void (async () => {
        const lastRole = await AsyncStorage.getItem(LAST_DEVICE_ROLE_KEY);
        if (lastRole !== 'manager') return;
        const lastSeen = await AsyncStorage.getItem(LAST_MANAGER_ACTIVITY_KEY);
        if (lastSeen === data.activityId) return;
        await AsyncStorage.setItem(LAST_MANAGER_ACTIVITY_KEY, data.activityId);
        await fireLocalUrgentNotification(data.title, data.message, false);
      })();
    },
    () => {}
  );
}

/**
 * Publishes a lightweight chat/call ping document so devices (including background/logged-out)
 * receive immediate external OS & Web notifications for new messages or incoming calls.
 */
export async function publishLatestChatNotificationPing(params: {
  senderUserId: string;
  senderName: string;
  title: string;
  body: string;
  isDirect: boolean;
  recipientUserId: string;
  isCall?: boolean;
}): Promise<void> {
  try {
    const payload: ChatBroadcastPing = {
      pingId: `cp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      senderUserId: params.senderUserId,
      senderName: params.senderName,
      title: params.title,
      body: params.body,
      isDirect: params.isDirect,
      recipientUserId: params.recipientUserId,
      isCall: Boolean(params.isCall),
      updatedAt: new Date().toISOString(),
    };
    await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, CHAT_BROADCAST_DOC_ID), payload);
  } catch {
    // Non-blocking
  }
}

/**
 * Fires both an in-app tappable banner (jumping straight to Chat) AND an external OS / Web push
 * notification with sound & vibration so users never miss chat messages or incoming calls.
 */
export async function fireChatMessageNotification(params: {
  title: string;
  body: string;
  isCall?: boolean;
  showInAppBanner?: boolean;
}): Promise<void> {
  if (params.showInAppBanner !== false) {
    emitInAppBanner(params.title, params.body, 'chat');
  }

  if (Platform.OS === 'web') {
    playMessageNotificationTone();
    if (
      typeof window !== 'undefined' &&
      'Notification' in window &&
      window.Notification.permission === 'granted'
    ) {
      try {
        if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
          const reg = await Promise.race([
            navigator.serviceWorker.ready,
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1000)),
          ]);
          if (reg && 'showNotification' in reg) {
            await reg.showNotification(params.title, {
              body: params.body,
              icon: './apple-touch-icon.png',
              badge: './icon-192.png',
              tag: params.isCall ? 'staffflow-call' : `staffflow-chat-${Date.now()}`,
              renotify: true,
              requireInteraction: Boolean(params.isCall),
            } as NotificationOptions);
          } else {
            new window.Notification(params.title, {
              body: params.body,
              icon: './apple-touch-icon.png',
            });
          }
        } else {
          new window.Notification(params.title, {
            body: params.body,
            icon: './apple-touch-icon.png',
          });
        }
      } catch {
        // Fallback already shown via floating banner
      }
    }
    return;
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: params.title,
        body: params.body,
        sound: true,
        priority: Notifications.AndroidNotificationPriority.MAX,
        ...(Platform.OS === 'android'
          ? { channelId: params.isCall ? CALL_CHANNEL_ID : CHAT_CHANNEL_ID }
          : {}),
      },
      trigger: null,
    });
  } catch {
    // Ignore scheduling error
  }
}

/**
 * Subscribes the device to real-time chat/call pings even when logged out (LoginScreen).
 */
export function subscribeGlobalChatPingNotifications(): () => void {
  let initialized = false;
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, CHAT_BROADCAST_DOC_ID),
    (snap) => {
      if (!snap.exists()) return;
      const data = snap.data() as ChatBroadcastPing;
      if (!data.pingId) return;

      void (async () => {
        const lastSeen = await AsyncStorage.getItem(LAST_CHAT_PING_KEY);
        if (!initialized) {
          initialized = true;
          if (!lastSeen) {
            await AsyncStorage.setItem(LAST_CHAT_PING_KEY, data.pingId);
            return;
          }
        }
        if (lastSeen === data.pingId) return;
        const myUserId = await AsyncStorage.getItem(LAST_DEVICE_USER_ID_KEY);
        if (myUserId && data.senderUserId === myUserId) {
          await AsyncStorage.setItem(LAST_CHAT_PING_KEY, data.pingId);
          return;
        }
        if (data.isDirect && myUserId && data.recipientUserId !== myUserId) {
          return;
        }
        await AsyncStorage.setItem(LAST_CHAT_PING_KEY, data.pingId);
        await fireChatMessageNotification({
          title: data.title,
          body: data.body,
          isCall: data.isCall,
        });
      })();
    },
    () => {}
  );
}
