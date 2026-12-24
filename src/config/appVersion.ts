export const APP_VERSION = '0.0.11';
export const APP_VERSION_CODE = 11;

export const DEFAULT_ANDROID_UPDATE_URL =
  'https://github.com/Vinh-Tran-03/staffflow-app/releases/latest';
export const DEFAULT_IOS_UPDATE_URL =
  'https://vinh-tran-03.github.io/staffflow-app/';
export const DEFAULT_WEB_UPDATE_URL =
  'https://vinh-tran-03.github.io/staffflow-app/';

/**
 * Compares two semantic version strings (e.g. "0.0.11" vs "0.0.10").
 * Returns > 0 if a > b, < 0 if a < b, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const cleanA = (a || '0.0.0').replace(/^v/i, '').trim();
  const cleanB = (b || '0.0.0').replace(/^v/i, '').trim();
  const partsA = cleanA.split('.').map((n) => parseInt(n, 10) || 0);
  const partsB = cleanB.split('.').map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i++) {
    const numA = partsA[i] ?? 0;
    const numB = partsB[i] ?? 0;
    if (numA !== numB) return numA - numB;
  }
  return 0;
}

export function isNewerVersion(remoteVersion: string, currentVersion = APP_VERSION): boolean {
  return compareVersions(remoteVersion, currentVersion) > 0;
}
