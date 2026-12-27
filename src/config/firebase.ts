import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getAuth, signInAnonymously, Auth } from 'firebase/auth';
import {
  Firestore,
  initializeFirestore,
  getFirestore,
  waitForPendingWrites,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
} from 'firebase/firestore';

export interface FirebaseConfigData {
  apiKey: string;
  authDomain?: string;
  databaseURL?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  measurementId?: string;
}

const ACTIVE_DB_CONFIG_KEY = '@staffflow_active_firebase_config_v1';

export const firebaseConfig: FirebaseConfigData = {
  apiKey: "AIzaSyC7wkLpylbl-94uiMcR7VjRU_Xewn-Ol1c",
  authDomain: "dtdmb1.firebaseapp.com",
  databaseURL: "https://dtdmb1-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "dtdmb1",
  storageBucket: "dtdmb1.firebasestorage.app",
  messagingSenderId: "261034573947",
  appId: "1:261034573947:web:087fe6d7f951fc9cba22de",
  measurementId: "G-DYZV17SDRL"
};

function createOptimizedFirestore(targetApp: FirebaseApp): Firestore {
  try {
    if (Platform.OS === 'web') {
      return initializeFirestore(targetApp, {
        experimentalAutoDetectLongPolling: true,
        ignoreUndefinedProperties: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      });
    }
    // Auto-detect long polling: uses fast direct transport on normal Wi-Fi/4G,
    // and automatically falls back to HTTP long-polling on strict/proxy/public Wi-Fi
    // WITHOUT flooding the Android JS thread with unnecessary polling loops.
    return initializeFirestore(targetApp, {
      experimentalAutoDetectLongPolling: true,
      ignoreUndefinedProperties: true,
      localCache: memoryLocalCache(),
    });
  } catch {
    return getFirestore(targetApp);
  }
}

let activeConfig: FirebaseConfigData = { ...firebaseConfig };
let activeApp: FirebaseApp = getApps().length > 0 ? getApp() : initializeApp(activeConfig);
export let auth: Auth = getAuth(activeApp);
export let db: Firestore = createOptimizedFirestore(activeApp);

const configListeners = new Set<(cfg: FirebaseConfigData) => void>();

export function getActiveConfig(): FirebaseConfigData {
  return activeConfig;
}

export function getActiveProjectId(): string {
  return activeConfig.projectId || 'dtdmb1';
}

export function onActiveConfigChange(listener: (cfg: FirebaseConfigData) => void): () => void {
  configListeners.add(listener);
  return () => configListeners.delete(listener);
}

export async function switchActiveFirebaseConfig(
  newCfg: FirebaseConfigData
): Promise<{ app: FirebaseApp; firestore: Firestore }> {
  if (newCfg.projectId === activeConfig.projectId && newCfg.apiKey === activeConfig.apiKey) {
    return { app: activeApp, firestore: db };
  }

  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise((resolve) => setTimeout(resolve, 2000)),
    ]);
  } catch {
    // Proceed safely
  }

  const appName = `staffflow_${newCfg.projectId}_${Date.now()}`;
  const nextApp = initializeApp(newCfg, appName);
  const nextFirestore = createOptimizedFirestore(nextApp);
  const nextAuth = getAuth(nextApp);

  activeConfig = { ...newCfg };
  activeApp = nextApp;
  auth = nextAuth;
  db = nextFirestore;

  try {
    await AsyncStorage.setItem(ACTIVE_DB_CONFIG_KEY, JSON.stringify(activeConfig));
  } catch {
    // Ignore storage errors
  }

  configListeners.forEach((fn) => fn(activeConfig));
  return { app: nextApp, firestore: nextFirestore };
}

export async function restoreSavedFirebaseConfig(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_DB_CONFIG_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as FirebaseConfigData;
    if (saved?.projectId && saved.projectId !== activeConfig.projectId && saved.apiKey) {
      await switchActiveFirebaseConfig(saved);
    }
  } catch {
    // Keep default config
  }
}

let authReadyPromise: Promise<void> | null = null;
let authCheckedOnce = false;

export async function ensureFirebaseAuthReady(): Promise<void> {
  if (auth.currentUser || authCheckedOnce) return;
  if (!authReadyPromise) {
    authReadyPromise = signInAnonymously(auth)
      .then(() => undefined)
      .catch(() => {
        // Anonymous Auth may not be enabled; don't retry on every call
      })
      .finally(() => {
        authCheckedOnce = true;
        authReadyPromise = null;
      });
  }
  await authReadyPromise;
}

/**
 * Lightweight, non-destructive pending write flush (never tears down active streams!).
 */
export async function flushPendingWritesSafe(): Promise<boolean> {
  try {
    await Promise.race([
      waitForPendingWrites(db),
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
    return true;
  } catch {
    return false;
  }
}

export const COLLECTIONS = {
  USERS: 'users',
  EMPLOYEES: 'employees',
  SCHEDULES: 'schedules',
  SCHEDULE_ROWS: 'schedule_rows',
  SHIFTS: 'shifts',
  ATTENDANCE_RECORDS: 'attendance_records',
  ATTENDANCE_ADJUSTMENTS: 'attendance_adjustments',
  NOTIFICATIONS: 'notifications',
  QR_CREDENTIALS: 'qr_credentials',
  AUDIT_LOGS: 'audit_logs',
  REPORT_EXPORTS: 'report_exports',
  IMPORTED_FILES: 'imported_files',
  SEASONAL_REGISTRATIONS: 'seasonal_registrations',
  SEASONAL_EDIT_REQUESTS: 'seasonal_edit_requests',
  SYSTEM_CONFIG: 'system_config',
  BIOMETRIC_PROFILES: 'biometric_profiles',
  CHAT_MESSAGES: 'chat_messages',
  DIRECT_MESSAGES: 'direct_messages',
  CALL_SESSIONS: 'call_sessions',
  UNINSTALL_REQUESTS: 'uninstall_requests',
} as const;
