import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  setDoc,
  writeBatch,
  Firestore,
  initializeFirestore,
  memoryLocalCache,
} from 'firebase/firestore';
import { initializeApp } from 'firebase/app';
import {
  db,
  COLLECTIONS,
  FirebaseConfigData,
  getActiveConfig,
  switchActiveFirebaseConfig,
  flushPendingWritesSafe,
} from '../config/firebase';
import { AuthSession } from '../types/models';

export interface DbSyncControlDoc {
  dbSyncEnabled: boolean;
  configVersion: number;
  activeConfig: FirebaseConfigData;
  updatedBy: string;
  updatedAt: string;
  statusNote: string;
}

export interface CollectionOverview {
  key: string;
  label: string;
  docIds: string[];
  count: number;
  isUserCollection: boolean;
}

const SYNC_CONTROL_DOC_ID = 'sync_control';

const ALL_MANAGEABLE_COLLECTIONS: { key: string; label: string; isUserCollection: boolean }[] = [
  { key: COLLECTIONS.SCHEDULES, label: 'Lịch làm việc theo ngày (schedules)', isUserCollection: false },
  { key: COLLECTIONS.SCHEDULE_ROWS, label: 'Dòng lịch OCR / Sắp lịch (schedule_rows)', isUserCollection: false },
  { key: COLLECTIONS.SHIFTS, label: 'Ca làm việc (shifts)', isUserCollection: false },
  { key: COLLECTIONS.ATTENDANCE_RECORDS, label: 'Dữ liệu chấm công (attendance_records)', isUserCollection: false },
  { key: COLLECTIONS.ATTENDANCE_ADJUSTMENTS, label: 'Yêu cầu điều chỉnh công (attendance_adjustments)', isUserCollection: false },
  { key: COLLECTIONS.SEASONAL_REGISTRATIONS, label: 'Đăng ký lịch NV thời vụ (seasonal_registrations)', isUserCollection: false },
  { key: COLLECTIONS.SEASONAL_EDIT_REQUESTS, label: 'Yêu cầu sửa lịch thời vụ (seasonal_edit_requests)', isUserCollection: false },
  { key: COLLECTIONS.NOTIFICATIONS, label: 'Thông báo hệ thống (notifications)', isUserCollection: false },
  { key: COLLECTIONS.QR_CREDENTIALS, label: 'Mã QR đăng nhập (qr_credentials)', isUserCollection: false },
  { key: COLLECTIONS.AUDIT_LOGS, label: 'Nhật ký hệ thống (audit_logs)', isUserCollection: false },
  { key: COLLECTIONS.REPORT_EXPORTS, label: 'Lịch sử xuất báo cáo (report_exports)', isUserCollection: false },
  { key: COLLECTIONS.IMPORTED_FILES, label: 'Dữ liệu nhập từ tệp (imported_files)', isUserCollection: false },
  { key: COLLECTIONS.SYSTEM_CONFIG, label: 'Cấu hình & Thông báo phát sóng (system_config)', isUserCollection: false },
  { key: COLLECTIONS.BIOMETRIC_PROFILES, label: 'Dữ liệu khuôn mặt FaceNet512 & vân tay (biometric_profiles)', isUserCollection: false },
  { key: COLLECTIONS.CHAT_MESSAGES, label: 'Tin nhắn trò chuyện & Yêu cầu cập nhật (chat_messages)', isUserCollection: false },
  { key: COLLECTIONS.DIRECT_MESSAGES, label: 'Tin nhắn riêng 1-1 (direct_messages)', isUserCollection: false },
  { key: COLLECTIONS.CALL_SESSIONS, label: 'Lịch sử cuộc gọi thời gian thực (call_sessions)', isUserCollection: false },
  { key: COLLECTIONS.UNINSTALL_REQUESTS, label: 'Yêu cầu duyệt xóa ứng dụng (uninstall_requests)', isUserCollection: false },
  { key: COLLECTIONS.EMPLOYEES, label: 'Hồ sơ nhân viên (employees)', isUserCollection: true },
  { key: COLLECTIONS.USERS, label: 'Tài khoản đăng nhập (users)', isUserCollection: true },
];

/**
 * Parses Firebase connection info from JSON, google-services.json, Service Account JSON,
 * or code snippets from Node.js, Java, Python, or Go.
 */
export function parseFirebaseConnectionInput(raw: string): {
  detectedFormat: 'JSON' | 'Node.js' | 'Java' | 'Python' | 'Go';
  config: FirebaseConfigData;
} {
  const text = raw.trim();
  if (!text) {
    throw new Error('Vui lòng nhập chuỗi kết nối hoặc chọn tệp .json.');
  }

  // 1. Try direct JSON parse (firebaseConfig JSON, google-services.json, or Admin Service Account JSON)
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      // Standard Firebase Web/JS JSON
      if (typeof obj.projectId === 'string' && typeof obj.apiKey === 'string') {
        return {
          detectedFormat: 'JSON',
          config: {
            apiKey: obj.apiKey,
            projectId: obj.projectId,
            authDomain: typeof obj.authDomain === 'string' ? obj.authDomain : `${obj.projectId}.firebaseapp.com`,
            databaseURL: typeof obj.databaseURL === 'string' ? obj.databaseURL : undefined,
            storageBucket: typeof obj.storageBucket === 'string' ? obj.storageBucket : `${obj.projectId}.firebasestorage.app`,
            messagingSenderId: typeof obj.messagingSenderId === 'string' ? obj.messagingSenderId : undefined,
            appId: typeof obj.appId === 'string' ? obj.appId : undefined,
          },
        };
      }
      // Android google-services.json
      const projInfo = obj.project_info as Record<string, unknown> | undefined;
      const clients = obj.client as Array<Record<string, unknown>> | undefined;
      if (projInfo?.project_id && Array.isArray(clients) && clients[0]) {
        const apiKeys = clients[0].api_key as Array<{ current_key?: string }> | undefined;
        const clientInfo = clients[0].client_info as { mobilesdk_app_id?: string } | undefined;
        const projectId = String(projInfo.project_id);
        return {
          detectedFormat: 'JSON',
          config: {
            projectId,
            apiKey: apiKeys?.[0]?.current_key || getActiveConfig().apiKey,
            authDomain: `${projectId}.firebaseapp.com`,
            databaseURL: typeof projInfo.firebase_url === 'string' ? projInfo.firebase_url : undefined,
            storageBucket: typeof projInfo.storage_bucket === 'string' ? projInfo.storage_bucket : `${projectId}.firebasestorage.app`,
            messagingSenderId: typeof projInfo.project_number === 'string' ? projInfo.project_number : undefined,
            appId: clientInfo?.mobilesdk_app_id,
          },
        };
      }
      // Firebase Admin Service Account JSON (Python / Go / Java / Node.js)
      if (typeof obj.project_id === 'string') {
        const projectId = obj.project_id;
        return {
          detectedFormat: 'JSON',
          config: {
            projectId,
            apiKey: typeof obj.apiKey === 'string' ? obj.apiKey : getActiveConfig().apiKey,
            authDomain: `${projectId}.firebaseapp.com`,
            storageBucket: `${projectId}.firebasestorage.app`,
          },
        };
      }
    } catch {
      // Fall through to multi-language snippet parser
    }
  }

  // 2. Detect language snippet: Node.js, Java, Python, Go
  let detectedFormat: 'JSON' | 'Node.js' | 'Java' | 'Python' | 'Go' = 'Node.js';
  if (/FirebaseOptions|setProjectId|setDatabaseUrl/i.test(text)) detectedFormat = 'Java';
  else if (/firebase_admin|credentials\.Certificate|project_id/i.test(text)) detectedFormat = 'Python';
  else if (/&firebase\.Config|ProjectID\s*:|firebase\.NewApp/i.test(text)) detectedFormat = 'Go';

  const extractField = (patterns: RegExp[]): string | undefined => {
    for (const re of patterns) {
      const m = text.match(re);
      if (m?.[1]) return m[1].trim();
    }
    return undefined;
  };

  const projectId = extractField([
    /projectId\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /project_id\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /ProjectID\s*:\s*"([^"]+)"/,
    /setProjectId\(\s*"([^"]+)"\s*\)/,
  ]);

  const apiKey = extractField([
    /apiKey\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /api_key\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /ApiKey\s*:\s*"([^"]+)"/,
  ]);

  const authDomain = extractField([
    /authDomain\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
  ]);
  const databaseURL = extractField([
    /databaseURL\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /DatabaseURL\s*:\s*"([^"]+)"/,
    /setDatabaseUrl\(\s*"([^"]+)"\s*\)/,
  ]);
  const storageBucket = extractField([
    /storageBucket\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
    /StorageBucket\s*:\s*"([^"]+)"/,
    /setStorageBucket\(\s*"([^"]+)"\s*\)/,
  ]);
  const messagingSenderId = extractField([
    /messagingSenderId\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
  ]);
  const appId = extractField([
    /appId\s*[:=]\s*["'`]([^"'`]+)["'`]/i,
  ]);

  if (!projectId) {
    throw new Error(
      'Không tìm thấy projectId hợp lệ. Vui lòng dán cấu hình Firebase (JSON, Node.js, Java, Python hoặc Go).'
    );
  }

  return {
    detectedFormat,
    config: {
      projectId,
      apiKey: apiKey || getActiveConfig().apiKey,
      authDomain: authDomain || `${projectId}.firebaseapp.com`,
      databaseURL,
      storageBucket: storageBucket || `${projectId}.firebasestorage.app`,
      messagingSenderId,
      appId,
    },
  };
}

async function deleteCollectionInBatches(
  targetDb: Firestore,
  collectionName: string,
  specificDocIds?: string[]
): Promise<number> {
  const snap = await getDocs(collection(targetDb, collectionName));
  const docsToDelete = specificDocIds
    ? snap.docs.filter((d) => specificDocIds.includes(d.id))
    : snap.docs;

  let deleted = 0;
  for (let i = 0; i < docsToDelete.length; i += 400) {
    const chunk = docsToDelete.slice(i, i + 400);
    const batch = writeBatch(targetDb);
    chunk.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    deleted += chunk.length;
  }
  return deleted;
}

/**
 * Deletes ALL operational data in Firebase (including imported file data),
 * while PRESERVING all created users (`users` and `employees`).
 */
export async function wipeAllOperationalDataKeepUsers(actor: AuthSession): Promise<number> {
  if (actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền xóa cơ sở dữ liệu.');
  }
  const targets = ALL_MANAGEABLE_COLLECTIONS.filter((c) => !c.isUserCollection);
  let totalDeleted = 0;
  for (const col of targets) {
    totalDeleted += await deleteCollectionInBatches(db, col.key);
  }
  return totalDeleted;
}

/**
 * Inspects every collection in Firestore for the Partial Delete tool.
 */
export async function inspectDatabaseCollections(): Promise<CollectionOverview[]> {
  const results = await Promise.all(
    ALL_MANAGEABLE_COLLECTIONS.map(async (c) => {
      try {
        const snap = await getDocs(collection(db, c.key));
        return {
          key: c.key,
          label: c.label,
          docIds: snap.docs.map((d) => d.id),
          count: snap.size,
          isUserCollection: c.isUserCollection,
        };
      } catch {
        return {
          key: c.key,
          label: c.label,
          docIds: [],
          count: 0,
          isUserCollection: c.isUserCollection,
        };
      }
    })
  );
  return results;
}

/**
 * Deletes selected collections (or specific documents) chosen by Manager.
 * Protects the currently logged-in manager account from accidental deletion.
 */
export async function deleteSelectedCollections(
  actor: AuthSession,
  selectedKeys: string[]
): Promise<number> {
  if (actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền xóa cơ sở dữ liệu.');
  }
  let totalDeleted = 0;
  for (const key of selectedKeys) {
    if (key === COLLECTIONS.USERS) {
      const snap = await getDocs(collection(db, key));
      const deletable = snap.docs
        .filter((d) => d.id !== actor.user.id)
        .map((d) => d.id);
      totalDeleted += await deleteCollectionInBatches(db, key, deletable);
    } else if (key === COLLECTIONS.EMPLOYEES) {
      const snap = await getDocs(collection(db, key));
      const deletable = snap.docs
        .filter((d) => d.id !== actor.employee.id)
        .map((d) => d.id);
      totalDeleted += await deleteCollectionInBatches(db, key, deletable);
    } else {
      totalDeleted += await deleteCollectionInBatches(db, key);
    }
  }
  return totalDeleted;
}

/**
 * Subscribes all devices to `system_config/sync_control` so that:
 * - While DB sync switch is ON, every device monitors updates continuously.
 * - When Manager switches DB or toggles sync off after migration, other devices detect
 *   the new config version, flush pending writes, and switch safely with zero data loss.
 */
export function subscribeDbSyncControl(
  callback: (control: DbSyncControlDoc | null) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.SYSTEM_CONFIG, SYNC_CONTROL_DOC_ID),
    (snap) => {
      callback(snap.exists() ? (snap.data() as DbSyncControlDoc) : null);
    },
    () => callback(null)
  );
}

export async function setDbSyncSwitch(
  actor: AuthSession,
  enabled: boolean,
  currentVersion = 1
): Promise<DbSyncControlDoc> {
  if (actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền bật/tắt đồng bộ cơ sở dữ liệu.');
  }
  await flushPendingWritesSafe();
  const payload: DbSyncControlDoc = {
    dbSyncEnabled: enabled,
    configVersion: currentVersion + 1,
    activeConfig: getActiveConfig(),
    updatedBy: actor.employee.fullName,
    updatedAt: new Date().toISOString(),
    statusNote: enabled
      ? 'Đang bật theo dõi & đồng bộ cơ sở dữ liệu trên toàn bộ thiết bị'
      : 'Quản lý đã tạm tắt công cụ cập nhật — các thiết bị đang đồng bộ chốt dữ liệu an toàn',
  };
  await setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, SYNC_CONTROL_DOC_ID), payload);
  return payload;
}

/**
 * Switches to a new Firebase Firestore database, migrates all created `users` & `employees`
 * to the new DB, broadcasts the new connection config to all other devices via sync_control,
 * and activates the new connection locally.
 */
export async function migrateUsersAndSwitchDatabase(params: {
  actor: AuthSession;
  newConfig: FirebaseConfigData;
  currentVersion: number;
  dbSyncEnabled: boolean;
}): Promise<{ migratedUsers: number; migratedEmployees: number }> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền đổi cơ sở dữ liệu.');
  }

  // 1. Read all existing users & employees from current DB
  const [usersSnap, empsSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.USERS)),
    getDocs(collection(db, COLLECTIONS.EMPLOYEES)),
  ]);

  // 2. Connect to new DB and copy users & employees so no account is lost
  const tempApp = initializeApp(
    params.newConfig,
    `migrate_${params.newConfig.projectId}_${Date.now()}`
  );
  const targetDb = initializeFirestore(tempApp, {
    experimentalForceLongPolling: true,
    localCache: memoryLocalCache(),
  });

  const userDocs = usersSnap.docs;
  const empDocs = empsSnap.docs;

  for (let i = 0; i < userDocs.length; i += 400) {
    const batch = writeBatch(targetDb);
    userDocs.slice(i, i + 400).forEach((d) => {
      batch.set(doc(targetDb, COLLECTIONS.USERS, d.id), d.data());
    });
    await batch.commit();
  }

  for (let i = 0; i < empDocs.length; i += 400) {
    const batch = writeBatch(targetDb);
    empDocs.slice(i, i + 400).forEach((d) => {
      batch.set(doc(targetDb, COLLECTIONS.EMPLOYEES, d.id), d.data());
    });
    await batch.commit();
  }

  const nextControl: DbSyncControlDoc = {
    dbSyncEnabled: params.dbSyncEnabled,
    configVersion: params.currentVersion + 1,
    activeConfig: params.newConfig,
    updatedBy: params.actor.employee.fullName,
    updatedAt: new Date().toISOString(),
    statusNote: `Đã chuyển sang cơ sở dữ liệu ${params.newConfig.projectId} và đồng bộ ${userDocs.length} tài khoản`,
  };

  // Write sync handoff signal to BOTH old DB (so other devices follow) and new DB
  await Promise.all([
    setDoc(doc(db, COLLECTIONS.SYSTEM_CONFIG, SYNC_CONTROL_DOC_ID), nextControl).catch(() => {}),
    setDoc(doc(targetDb, COLLECTIONS.SYSTEM_CONFIG, SYNC_CONTROL_DOC_ID), nextControl),
  ]);

  // 3. Switch active app connection to new DB
  await switchActiveFirebaseConfig(params.newConfig);

  return {
    migratedUsers: userDocs.length,
    migratedEmployees: empDocs.length,
  };
}
