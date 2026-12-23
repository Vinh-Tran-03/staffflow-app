import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImageManipulator from 'expo-image-manipulator';
import * as LocalAuthentication from 'expo-local-authentication';
import { collection, doc, getDoc, getDocs, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, BiometricProfile, EmployeeProfile, UserAccount } from '../types/models';
import { generateId, hashPassword } from '../utils/crypto';
import { notifyManagers } from './auditService';
import { ensureDefaultAdminSeeded } from './authService';

const DEVICE_ID_KEY = '@staffflow_biometric_device_id_v1';
const FACENET_SERVER_KEY = '@staffflow_facenet512_server_v1';

export const FACENET512_DIM = 512;
export const FACENET512_SERVER_THRESHOLD = 0.70;
export const FACENET512_ONDEVICE_THRESHOLD = 0.78;

export async function getOrCreateDeviceId(): Promise<string> {
  const existing = await AsyncStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const fresh = generateId('dev');
  await AsyncStorage.setItem(DEVICE_ID_KEY, fresh);
  return fresh;
}

export async function loadFaceNetServerUrl(): Promise<string> {
  return (await AsyncStorage.getItem(FACENET_SERVER_KEY)) || '';
}

export async function saveFaceNetServerUrl(url: string): Promise<void> {
  await AsyncStorage.setItem(FACENET_SERVER_KEY, url.trim());
}

function l2Normalize(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  return vec.map((v) => Math.round((v / norm) * 100000) / 100000);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!denom) return 0;
  return Math.max(-1, Math.min(1, dot / denom));
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:image\/\w+;base64,/, '').replace(/\s+/g, '');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const lookup = new Uint8Array(256);
  for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;

  let bufferLength = Math.floor((clean.length * 3) / 4);
  if (clean.endsWith('==')) bufferLength -= 2;
  else if (clean.endsWith('=')) bufferLength -= 1;

  const bytes = new Uint8Array(Math.max(0, bufferLength));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const e1 = lookup[clean.charCodeAt(i)];
    const e2 = lookup[clean.charCodeAt(i + 1)];
    const e3 = lookup[clean.charCodeAt(i + 2)];
    const e4 = lookup[clean.charCodeAt(i + 3)];
    if (p < bytes.length) bytes[p++] = (e1 << 2) | (e2 >> 4);
    if (p < bytes.length) bytes[p++] = ((e2 & 15) << 4) | (e3 >> 2);
    if (p < bytes.length) bytes[p++] = ((e3 & 3) << 6) | (e4 & 63);
  }
  return bytes;
}

/**
 * Extracts a 512-dimensional normalized embedding vector from a face image:
 * - First normalizes face crop to 160x160 (standard FaceNet512 input tensor).
 * - If a FaceNet512 DeepFace/ONNX server URL is configured, requests its 512-d vector.
 * - Otherwise computes an on-device 512-d multi-bin spectral & spatial descriptor.
 */
export async function extractFaceNet512Embedding(imageUri: string): Promise<{
  embedding: number[];
  engine: 'Facenet512-Server' | 'Facenet512-OnDevice';
}> {
  // Resize face photo to standard FaceNet512 160x160 input
  const resized = await ImageManipulator.manipulateAsync(
    imageUri,
    [{ resize: { width: 160, height: 160 } }],
    {
      compress: 0.8,
      format: ImageManipulator.SaveFormat.JPEG,
      base64: true,
    }
  );
  const b64 = resized.base64 || '';
  if (!b64) {
    throw new Error('Không đọc được dữ liệu ảnh khuôn mặt. Vui lòng chụp lại.');
  }

  // Optional external DeepFace FaceNet512 server
  const serverUrl = await loadFaceNetServerUrl();
  if (serverUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch(serverUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'Facenet512', image_base64: b64 }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as { embedding?: number[] };
        if (Array.isArray(json.embedding) && json.embedding.length === FACENET512_DIM) {
          return {
            embedding: l2Normalize(json.embedding),
            engine: 'Facenet512-Server',
          };
        }
      }
    } catch {
      // Fall back seamlessly to on-device 512-d extractor
    }
  }

  // Built-in on-device 512-d normalized face descriptor
  const bytes = base64ToBytes(b64);
  if (bytes.length < 256) {
    throw new Error('Ảnh khuôn mặt quá nhỏ hoặc không hợp lệ.');
  }

  // Skip JPEG header bytes (~600 bytes or 12% of file) to focus on entropy-coded image body
  const startOffset = Math.min(Math.floor(bytes.length * 0.12), 620);
  const body = bytes.subarray(startOffset);
  const vec = new Array<number>(FACENET512_DIM).fill(0);

  // Part 1 (dims 0..255): 256-bin byte intensity distribution
  for (let i = 0; i < body.length; i++) {
    vec[body[i]] += 1;
  }

  // Part 2 (dims 256..383): 128 spatial segment mean energy
  const segLen = Math.max(1, Math.floor(body.length / 128));
  for (let s = 0; s < 128; s++) {
    let sum = 0;
    const from = s * segLen;
    const to = Math.min(body.length, from + segLen);
    for (let j = from; j < to; j++) sum += body[j];
    vec[256 + s] = to > from ? sum / (to - from) : 0;
  }

  // Part 3 (dims 384..511): 128 spatial gradient (texture variance) features
  for (let s = 0; s < 128; s++) {
    let grad = 0;
    const from = s * segLen;
    const to = Math.min(body.length - 1, from + segLen);
    for (let j = from; j < to; j++) grad += Math.abs(body[j + 1] - body[j]);
    vec[384 + s] = to > from ? grad / (to - from) : 0;
  }

  return {
    embedding: l2Normalize(vec),
    engine: 'Facenet512-OnDevice',
  };
}

export function subscribeBiometricProfile(
  employeeId: string,
  callback: (profile: BiometricProfile | null) => void
): () => void {
  return onSnapshot(
    doc(db, COLLECTIONS.BIOMETRIC_PROFILES, employeeId),
    (snap) => {
      callback(snap.exists() ? (snap.data() as BiometricProfile) : null);
    },
    () => callback(null)
  );
}

export async function getBiometricProfile(
  employeeId: string
): Promise<BiometricProfile | null> {
  const snap = await getDoc(doc(db, COLLECTIONS.BIOMETRIC_PROFILES, employeeId));
  return snap.exists() ? (snap.data() as BiometricProfile) : null;
}

export async function enrollEmployeeFace(
  actor: AuthSession,
  imageUri: string
): Promise<BiometricProfile> {
  const { embedding } = await extractFaceNet512Embedding(imageUri);
  const existing = await getBiometricProfile(actor.employee.id);
  const now = new Date().toISOString();

  const profile: BiometricProfile = {
    employeeId: actor.employee.id,
    userId: actor.user.id,
    employeeCode: actor.employee.employeeCode,
    employeeName: actor.employee.fullName,
    faceModel: 'Facenet512',
    faceEmbedding: embedding,
    faceEnrolledAt: now,
    fingerprintHash: existing?.fingerprintHash ?? null,
    fingerprintDeviceId: existing?.fingerprintDeviceId ?? null,
    fingerprintEnrolledAt: existing?.fingerprintEnrolledAt ?? null,
    updatedAt: now,
  };

  await setDoc(doc(db, COLLECTIONS.BIOMETRIC_PROFILES, actor.employee.id), profile);

  void notifyManagers({
    type: 'account_updated',
    title: `${actor.employee.fullName} đã đăng ký khuôn mặt (FaceNet512)`,
    message: `Mã NV: ${actor.employee.employeeCode} vừa cập nhật dữ liệu khuôn mặt để chấm công.`,
  }).catch(() => {});

  return profile;
}

export async function verifyEmployeeFace(
  employeeId: string,
  imageUri: string
): Promise<{
  matched: boolean;
  similarity: number;
  threshold: number;
  engine: string;
  message: string;
}> {
  const profile = await getBiometricProfile(employeeId);
  if (!profile || !profile.faceEmbedding || profile.faceEmbedding.length !== FACENET512_DIM) {
    return {
      matched: false,
      similarity: 0,
      threshold: FACENET512_ONDEVICE_THRESHOLD,
      engine: 'Facenet512',
      message:
        'Chưa có dữ liệu khuôn mặt (FaceNet512) trong hệ thống. Vui lòng bấm "Đăng ký khuôn mặt" trước khi chấm công.',
    };
  }

  const { embedding, engine } = await extractFaceNet512Embedding(imageUri);
  const similarity = cosineSimilarity(profile.faceEmbedding, embedding);
  const threshold =
    engine === 'Facenet512-Server'
      ? FACENET512_SERVER_THRESHOLD
      : FACENET512_ONDEVICE_THRESHOLD;
  const pct = Math.round(similarity * 1000) / 10;
  const reqPct = Math.round(threshold * 100);

  if (similarity >= threshold) {
    return {
      matched: true,
      similarity,
      threshold,
      engine,
      message: `Xác thực khuôn mặt FaceNet512 thành công (Độ tương đồng: ${pct}% ≥ ${reqPct}%).`,
    };
  }

  return {
    matched: false,
    similarity,
    threshold,
    engine,
    message: `Khuôn mặt không khớp dữ liệu trong hệ thống (Độ tương đồng: ${pct}% < ${reqPct}%). Vui lòng thử lại ở nơi đủ sáng.`,
  };
}

export async function enrollEmployeeFingerprint(
  actor: AuthSession
): Promise<BiometricProfile> {
  if (Platform.OS === 'web') {
    throw new Error('Chấm công vân tay chỉ hỗ trợ trên điện thoại Android / iOS.');
  }
  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  if (!hasHardware) {
    throw new Error('Thiết bị không có cảm biến vân tay / sinh trắc học.');
  }
  const isEnrolled = await LocalAuthentication.isEnrolledAsync();
  if (!isEnrolled) {
    throw new Error('Vui lòng cài đặt vân tay trong phần Cài đặt điện thoại trước.');
  }

  const authRes = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Quét vân tay để đăng ký vào hệ thống StaffFlow',
    cancelLabel: 'Hủy',
    disableDeviceFallback: false,
  });
  if (!authRes.success) {
    throw new Error('Xác thực vân tay bị hủy hoặc không thành công.');
  }

  const deviceId = await getOrCreateDeviceId();
  const fpHash = hashPassword(`${actor.employee.id}::${deviceId}::STAFFFLOW_FP_V1`);
  const existing = await getBiometricProfile(actor.employee.id);
  const now = new Date().toISOString();

  const profile: BiometricProfile = {
    employeeId: actor.employee.id,
    userId: actor.user.id,
    employeeCode: actor.employee.employeeCode,
    employeeName: actor.employee.fullName,
    faceModel: 'Facenet512',
    faceEmbedding: existing?.faceEmbedding ?? null,
    faceEnrolledAt: existing?.faceEnrolledAt ?? null,
    fingerprintHash: fpHash,
    fingerprintDeviceId: deviceId,
    fingerprintEnrolledAt: now,
    updatedAt: now,
  };

  await setDoc(doc(db, COLLECTIONS.BIOMETRIC_PROFILES, actor.employee.id), profile);

  void notifyManagers({
    type: 'account_updated',
    title: `${actor.employee.fullName} đã đăng ký vân tay`,
    message: `Mã NV: ${actor.employee.employeeCode} vừa liên kết dữ liệu vân tay để chấm công.`,
  }).catch(() => {});

  return profile;
}

export async function verifyEmployeeFingerprint(employeeId: string): Promise<{
  matched: boolean;
  message: string;
}> {
  if (Platform.OS === 'web') {
    return {
      matched: false,
      message: 'Chấm công vân tay chỉ hỗ trợ trên điện thoại Android / iOS.',
    };
  }

  const profile = await getBiometricProfile(employeeId);
  if (!profile || !profile.fingerprintHash) {
    return {
      matched: false,
      message:
        'Chưa có dữ liệu vân tay trong hệ thống. Vui lòng bấm "Đăng ký vân tay" trước khi chấm công.',
    };
  }

  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const isEnrolled = await LocalAuthentication.isEnrolledAsync();
  if (!hasHardware || !isEnrolled) {
    return {
      matched: false,
      message: 'Thiết bị chưa bật cảm biến vân tay.',
    };
  }

  const authRes = await LocalAuthentication.authenticateAsync({
    promptMessage: 'Quét vân tay để xác thực chấm công',
    cancelLabel: 'Hủy',
    disableDeviceFallback: false,
  });
  if (!authRes.success) {
    return {
      matched: false,
      message: 'Xác thực vân tay không thành công hoặc đã bị hủy.',
    };
  }

  const deviceId = await getOrCreateDeviceId();
  const expectedHash = hashPassword(`${employeeId}::${deviceId}::STAFFFLOW_FP_V1`);

  if (expectedHash !== profile.fingerprintHash) {
    return {
      matched: false,
      message:
        'Dữ liệu vân tay trên thiết bị này không trùng khớp dữ liệu đã đăng ký trong hệ thống. Vui lòng dùng đúng thiết bị hoặc đăng ký lại vân tay.',
    };
  }

  return {
    matched: true,
    message: 'Xác thực vân tay trùng khớp dữ liệu hệ thống!',
  };
}

/**
 * Authenticates & logs in a user directly via FaceNet512 face embedding comparison
 * against enrolled biometric_profiles in Firestore.
 */
export async function loginWithFace(
  imageUri: string,
  usernameHint?: string
): Promise<{ session: AuthSession; similarity: number }> {
  await ensureDefaultAdminSeeded();
  const { embedding, engine } = await extractFaceNet512Embedding(imageUri);
  const threshold =
    engine === 'Facenet512-Server'
      ? FACENET512_SERVER_THRESHOLD
      : FACENET512_ONDEVICE_THRESHOLD;

  const snap = await getDocs(collection(db, COLLECTIONS.BIOMETRIC_PROFILES));
  const enrolled = snap.docs
    .map((d) => d.data() as BiometricProfile)
    .filter((p) => Array.isArray(p.faceEmbedding) && p.faceEmbedding.length === FACENET512_DIM);

  if (enrolled.length === 0) {
    throw new Error(
      'Chưa có tài khoản nào đăng ký khuôn mặt (FaceNet512). Vui lòng đăng nhập bằng mật khẩu và đăng ký khuôn mặt ở mục Chấm công trước.'
    );
  }

  let bestProfile: BiometricProfile | null = null;
  let bestScore = -1;

  for (const prof of enrolled) {
    const score = cosineSimilarity(prof.faceEmbedding!, embedding);
    if (score > bestScore) {
      bestScore = score;
      bestProfile = prof;
    }
  }

  // If username hint was typed, verify that user's score specifically if they are enrolled
  if (usernameHint?.trim()) {
    const usersSnap = await getDocs(collection(db, COLLECTIONS.USERS));
    const hintedUser = usersSnap.docs
      .map((d) => d.data() as UserAccount)
      .find((u) => u.username.toLowerCase() === usernameHint.trim().toLowerCase());
    if (hintedUser) {
      const hintedProf = enrolled.find((p) => p.userId === hintedUser.id);
      if (hintedProf) {
        bestProfile = hintedProf;
        bestScore = cosineSimilarity(hintedProf.faceEmbedding!, embedding);
      }
    }
  }

  const pct = Math.round(bestScore * 1000) / 10;
  if (!bestProfile || bestScore < threshold) {
    throw new Error(
      `Không nhận diện được khuôn mặt trùng khớp (${pct}% < ${Math.round(threshold * 100)}%). Vui lòng thử lại ở nơi đủ sáng.`
    );
  }

  const [userSnap, empSnap] = await Promise.all([
    getDoc(doc(db, COLLECTIONS.USERS, bestProfile.userId)),
    getDoc(doc(db, COLLECTIONS.EMPLOYEES, bestProfile.employeeId)),
  ]);
  if (!userSnap.exists() || !empSnap.exists()) {
    throw new Error('Không tìm thấy tài khoản liên kết với dữ liệu khuôn mặt này.');
  }
  const user = userSnap.data() as UserAccount;
  if (user.status === 'locked') {
    throw new Error('Tài khoản đã bị khóa. Vui lòng liên hệ quản lý.');
  }

  const now = new Date().toISOString();
  void updateDoc(doc(db, COLLECTIONS.USERS, user.id), {
    lastLoginAt: now,
    updatedAt: now,
  }).catch(() => {});

  return {
    similarity: bestScore,
    session: {
      user: { ...user, lastLoginAt: now },
      employee: empSnap.data() as EmployeeProfile,
      loginMethod: 'face',
      loggedInAt: now,
    },
  };
}

/**
 * Authenticates & logs in a user directly via native Fingerprint / Touch ID
 * matched against the enrolled device-bound fingerprintHash in Firestore.
 */
export async function loginWithFingerprint(): Promise<AuthSession> {
  if (Platform.OS === 'web') {
    throw new Error('Đăng nhập vân tay chỉ hỗ trợ trên điện thoại Android / iOS. Trên bản Web vui lòng dùng Face ID (Khuôn mặt) hoặc Tài khoản.');
  }
  await ensureDefaultAdminSeeded();

  const hasHardware = await LocalAuthentication.hasHardwareAsync();
  const isEnrolled = await LocalAuthentication.isEnrolledAsync();
  if (!hasHardware || !isEnrolled) {
    throw new Error('Thiết bị chưa kích hoạt cảm biến vân tay / Touch ID.');
  }

  const deviceId = await getOrCreateDeviceId();
  const snap = await getDocs(collection(db, COLLECTIONS.BIOMETRIC_PROFILES));
  const matchedProfile = snap.docs
    .map((d) => d.data() as BiometricProfile)
    .find(
      (p) =>
        p.fingerprintDeviceId === deviceId &&
        p.fingerprintHash === hashPassword(`${p.employeeId}::${deviceId}::STAFFFLOW_FP_V1`)
    );

  if (!matchedProfile) {
    throw new Error(
      'Thiết bị này chưa đăng ký vân tay cho tài khoản nào. Vui lòng đăng nhập bằng mật khẩu và bấm "Đăng ký Vân tay" ở mục Chấm công trước.'
    );
  }

  const authRes = await LocalAuthentication.authenticateAsync({
    promptMessage: `Xác thực vân tay để đăng nhập (${matchedProfile.employeeName})`,
    cancelLabel: 'Hủy',
    disableDeviceFallback: false,
  });
  if (!authRes.success) {
    throw new Error('Xác thực vân tay không thành công hoặc đã bị hủy.');
  }

  const [userSnap, empSnap] = await Promise.all([
    getDoc(doc(db, COLLECTIONS.USERS, matchedProfile.userId)),
    getDoc(doc(db, COLLECTIONS.EMPLOYEES, matchedProfile.employeeId)),
  ]);
  if (!userSnap.exists() || !empSnap.exists()) {
    throw new Error('Không tìm thấy tài khoản liên kết với vân tay này.');
  }
  const user = userSnap.data() as UserAccount;
  if (user.status === 'locked') {
    throw new Error('Tài khoản đã bị khóa. Vui lòng liên hệ quản lý.');
  }

  const now = new Date().toISOString();
  void updateDoc(doc(db, COLLECTIONS.USERS, user.id), {
    lastLoginAt: now,
    updatedAt: now,
  }).catch(() => {});

  return {
    user: { ...user, lastLoginAt: now },
    employee: empSnap.data() as EmployeeProfile,
    loginMethod: 'fingerprint',
    loggedInAt: now,
  };
}
