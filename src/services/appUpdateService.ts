import { Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  APP_VERSION,
  DEFAULT_ANDROID_UPDATE_URL,
  DEFAULT_IOS_UPDATE_URL,
  DEFAULT_WEB_UPDATE_URL,
  isNewerVersion,
} from '../config/appVersion';
import { AppUpdateRelease, AuthSession } from '../types/models';
import { createNotification, writeAuditLog } from './auditService';
import { fireLocalUrgentNotification } from './broadcastNotificationService';

const UPDATE_RELEASE_DOC_ID = 'app_update_release';
const LAST_NOTIFIED_RELEASE_KEY = '@staffflow_last_notified_release_v1';

export function subscribeAppUpdateRelease(
  onUpdate: (release: AppUpdateRelease | null, needsUpdate: boolean) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, UPDATE_RELEASE_DOC_ID),
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null, false);
        return;
      }
      const release = snap.data() as AppUpdateRelease;
      const needsUpdate = Boolean(
        release?.latestVersion && isNewerVersion(release.latestVersion, APP_VERSION)
      );
      onUpdate(release, needsUpdate);

      if (needsUpdate && release.releaseId) {
        void (async () => {
          const lastId = await AsyncStorage.getItem(LAST_NOTIFIED_RELEASE_KEY);
          if (lastId === release.releaseId) return;
          await AsyncStorage.setItem(LAST_NOTIFIED_RELEASE_KEY, release.releaseId);
          await fireLocalUrgentNotification(
            `Yêu cầu cập nhật StaffFlow v${release.latestVersion}`,
            `Phiên bản hiện tại: v${APP_VERSION}. ${release.changelog || 'Quản lý yêu cầu cập nhật toàn bộ hệ thống lên phiên bản mới.'}`,
            true
          );
        })();
      }
    },
    () => onUpdate(null, false)
  );
}

export async function publishAppUpdateRelease(params: {
  actor: AuthSession;
  latestVersion: string;
  downloadUrl: string;
  iosUrl?: string;
  webUrl?: string;
  changelog: string;
  forceUpdate: boolean;
}): Promise<AppUpdateRelease> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền phát hành yêu cầu cập nhật hệ thống.');
  }

  const cleanVersion = params.latestVersion.replace(/^v/i, '').trim();
  if (!cleanVersion) {
    throw new Error('Vui lòng nhập số phiên bản mới (VD: 0.0.12).');
  }

  const release: AppUpdateRelease = {
    releaseId: `rel_${Date.now()}`,
    latestVersion: cleanVersion,
    changelog:
      params.changelog.trim() ||
      'Cập nhật tính năng mới, tối ưu hiệu năng và sửa lỗi hệ thống.',
    downloadUrl: params.downloadUrl.trim() || DEFAULT_ANDROID_UPDATE_URL,
    iosUrl: params.iosUrl?.trim() || DEFAULT_IOS_UPDATE_URL,
    webUrl: params.webUrl?.trim() || DEFAULT_WEB_UPDATE_URL,
    forceUpdate: params.forceUpdate,
    publishedBy: params.actor.employee.fullName,
    publishedAt: new Date().toISOString(),
  };

  await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, UPDATE_RELEASE_DOC_ID), release);

  // Notify all active user accounts in-app
  void (async () => {
    try {
      const usersSnap = await getDocs(
        query(collection(db, COLLECTIONS.USERS), where('status', '==', 'active'))
      );
      await Promise.all(
        usersSnap.docs.map((u) =>
          createNotification({
            recipientUserId: u.id,
            type: 'app_update',
            title: `Yêu cầu cập nhật StaffFlow v${release.latestVersion}`,
            message: `Quản lý ${params.actor.employee.fullName} yêu cầu cập nhật hệ thống. ${release.changelog}`,
          })
        )
      );
    } catch {
      // Non-blocking
    }
  })();

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'PUBLISH_APP_UPDATE',
    targetType: 'system_config',
    targetId: UPDATE_RELEASE_DOC_ID,
    afterSummary: `v${release.latestVersion} (${release.forceUpdate ? 'Bắt buộc' : 'Tùy chọn'})`,
    note: release.changelog,
  }).catch(() => {});

  return release;
}

export interface AutoUpdateResult {
  status: 'updated' | 'opened_installer' | 'opened_url';
  message: string;
}

/**
 * Automatically updates StaffFlow when an employee taps "Cập nhật":
 * - Web / PWA: Clears Service Worker caches, updates SW registration, and reloads to latest version.
 * - Android: Downloads direct .apk with live progress and launches installer (or opens release URL).
 * - iOS: Opens iOS PWA / OTA update link directly.
 */
export async function performAutoUpdate(params: {
  targetVersion: string;
  downloadUrl?: string;
  iosUrl?: string;
  webUrl?: string;
  onProgress?: (percent: number, stage: string) => void;
}): Promise<AutoUpdateResult> {
  const { targetVersion, onProgress } = params;

  if (Platform.OS === 'web') {
    onProgress?.(25, 'Đang kiểm tra bộ nhớ đệm...');
    try {
      if (typeof window !== 'undefined' && 'caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k)));
      }
      onProgress?.(60, 'Đang cập nhật Service Worker...');
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
    } catch {
      // Continue with reload
    }
    onProgress?.(100, `Đang tải phiên bản v${targetVersion}...`);
    if (typeof window !== 'undefined') {
      const targetUrl = params.webUrl?.trim();
      if (targetUrl && targetUrl.startsWith('http') && !window.location.href.startsWith(targetUrl)) {
        window.location.href = `${targetUrl}${targetUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(targetVersion)}&t=${Date.now()}`;
      } else {
        const url = new URL(window.location.href);
        url.searchParams.set('v', targetVersion);
        url.searchParams.set('t', String(Date.now()));
        window.location.replace(url.toString());
      }
    }
    return {
      status: 'updated',
      message: `Đang tải lại hệ thống lên phiên bản v${targetVersion}.`,
    };
  }

  if (Platform.OS === 'ios') {
    const url = params.iosUrl?.trim() || params.downloadUrl?.trim() || DEFAULT_IOS_UPDATE_URL;
    onProgress?.(100, 'Đang mở liên kết cập nhật iOS...');
    await Linking.openURL(url);
    return {
      status: 'opened_url',
      message: `Đã mở trang cập nhật phiên bản v${targetVersion} cho iOS.`,
    };
  }

  // Android: attempt direct APK download if URL looks like a direct APK, else open URL
  const url = params.downloadUrl?.trim() || DEFAULT_ANDROID_UPDATE_URL;
  const looksLikeDirectApk = /\.apk(\?|$)/i.test(url) || url.includes('export=download');

  if (looksLikeDirectApk && FileSystem.cacheDirectory) {
    try {
      onProgress?.(10, `Đang tải StaffFlow v${targetVersion}...`);
      const safeVer = targetVersion.replace(/[^0-9a-zA-Z._-]/g, '_');
      const localPath = `${FileSystem.cacheDirectory}StaffFlow-v${safeVer}.apk`;
      const downloadResumable = FileSystem.createDownloadResumable(
        url,
        localPath,
        {},
        (prog) => {
          if (prog.totalBytesExpectedToWrite > 0) {
            const pct = Math.min(
              95,
              Math.max(10, Math.round((prog.totalBytesWritten / prog.totalBytesExpectedToWrite) * 95))
            );
            onProgress?.(pct, `Đang tải gói cài đặt (${pct}%)...`);
          }
        }
      );
      const res = await downloadResumable.downloadAsync();
      if (res?.uri) {
        onProgress?.(100, 'Đang mở trình cài đặt Android...');
        try {
          const contentUri = await FileSystem.getContentUriAsync(res.uri);
          const canOpen = await Linking.canOpenURL(contentUri);
          if (canOpen) {
            await Linking.openURL(contentUri);
            return {
              status: 'opened_installer',
              message: `Đã tải xong StaffFlow v${targetVersion}. Nhấn "Cài đặt" trên màn hình hệ thống để hoàn tất.`,
            };
          }
        } catch {
          // Fallback to sharing / opening APK file
        }
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(res.uri, {
            mimeType: 'application/vnd.android.package-archive',
            dialogTitle: `Cài đặt StaffFlow v${targetVersion}`,
          });
          return {
            status: 'opened_installer',
            message: `Đã tải xong StaffFlow v${targetVersion}. Chọn "Trình cài đặt gói" để cập nhật.`,
          };
        }
      }
    } catch {
      // Fallback to opening download URL in browser
    }
  }

  onProgress?.(100, 'Đang mở liên kết tải phiên bản mới...');
  await Linking.openURL(url);
  return {
    status: 'opened_url',
    message: `Đã mở liên kết tải StaffFlow v${targetVersion}. Hãy tải và cài đặt tệp cập nhật.`,
  };
}
