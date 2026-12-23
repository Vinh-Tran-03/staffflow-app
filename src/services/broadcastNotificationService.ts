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

export const BG_NOTIFICATION_TASK = 'STAFFFLOW_BG_NOTIF_SYNC';
const BROADCAST_DOC_ID = 'schedule_broadcast';
const MANAGER_ACTIVITY_DOC_ID = 'manager_activity_broadcast';
const LAST_BROADCAST_KEY = '@staffflow_last_broadcast_id_v1';
const LAST_MANAGER_ACTIVITY_KEY = '@staffflow_last_mgr_activity_id_v1';
const LAST_DEVICE_ROLE_KEY = '@staffflow_last_device_role_v1';
const URGENT_CHANNEL_ID = 'staffflow_schedule_urgent';

export async function rememberDeviceRole(role: 'manager' | 'employee'): Promise<void> {
  await AsyncStorage.setItem(LAST_DEVICE_ROLE_KEY, role).catch(() => {});
}

export interface ScheduleBroadcastConfig {
  enabled: boolean;
  voiceEnabled: boolean;
  title: string;
  message: string;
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

// Configure foreground presentation so urgent schedule notifications always show heads-up banner + sound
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
 * checking Firestore REST endpoint for new high-priority schedule broadcasts & manager activity alerts.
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
              },
              trigger: null,
            });
            gotNewData = true;
          }
        }
      }

      // 2. If this device belongs to a Manager, also check manager activity stream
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
  createdAt: number;
}

const bannerListeners = new Set<(ev: InAppBannerEvent) => void>();

export function subscribeInAppBanner(
  listener: (ev: InAppBannerEvent) => void
): () => void {
  bannerListeners.add(listener);
  return () => bannerListeners.delete(listener);
}

function emitInAppBanner(title: string, body: string) {
  const ev: InAppBannerEvent = {
    id: `bn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    body,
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
    }

    const { status: existingStatus } = await Notifications.getPermissionsAsync();
    if (existingStatus !== 'granted') {
      await Notifications.requestPermissionsAsync();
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
        await fireLocalUrgentNotification(cfg.title, cfg.message, cfg.voiceEnabled);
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

  const payload: ScheduleBroadcastConfig = {
    enabled: params.enabled,
    voiceEnabled: params.voiceEnabled,
    title: params.title.trim() || 'StaffFlow – Thông báo lịch làm việc',
    message: params.message.trim() || 'Quản lý vừa cập nhật lịch làm việc mới.',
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
    const payload: ScheduleBroadcastConfig = {
      enabled: existing?.enabled ?? true,
      voiceEnabled: existing?.voiceEnabled ?? true,
      title: params.isUpdate
        ? `CẬP NHẬT LỊCH TRỰC NGÀY ${displayDate}`
        : `LỊCH TRỰC MỚI NGÀY ${displayDate}`,
      message:
        existing?.message?.trim() && existing.message.includes('{date}')
          ? existing.message.replace(/\{date\}/g, displayDate)
          : `Quản lý ${params.actor.employee.fullName} vừa công bố lịch trực ngày ${displayDate}. Mọi nhân viên vui lòng kiểm tra ca làm ngay.`,
      broadcastId: `bc_${Date.now()}`,
      date: params.date,
      updatedBy: params.actor.employee.fullName,
      updatedAt: new Date().toISOString(),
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
