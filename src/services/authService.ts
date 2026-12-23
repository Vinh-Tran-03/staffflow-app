import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS, ensureFirebaseAuthReady } from '../config/firebase';
import {
  AccountStatus,
  AuthSession,
  EmployeeProfile,
  QrCredential,
  UserAccount,
  UserRole,
} from '../types/models';
import { generateId, generateSecureToken, hashPassword } from '../utils/crypto';
import { createNotification, writeAuditLog } from './auditService';

const DEFAULT_ADMIN_USER_ID = 'user_admin_default';
const DEFAULT_ADMIN_EMP_ID = 'emp_admin_default';

let adminSeededInMemory = false;

export async function ensureDefaultAdminSeeded(): Promise<void> {
  if (adminSeededInMemory) return;
  await ensureFirebaseAuthReady();

  const adminRef = doc(db, COLLECTIONS.USERS, DEFAULT_ADMIN_USER_ID);
  const adminSnap = await getDoc(adminRef);
  if (adminSnap.exists()) {
    adminSeededInMemory = true;
    return;
  }

  const existing = await getDocs(
    query(collection(db, COLLECTIONS.USERS), where('username', '==', 'Admin'))
  );
  if (!existing.empty) {
    adminSeededInMemory = true;
    return;
  }

  const now = new Date().toISOString();
  const adminUser: UserAccount = {
    id: DEFAULT_ADMIN_USER_ID,
    username: 'Admin',
    passwordHash: hashPassword('admin123'),
    role: 'manager',
    status: 'active',
    employeeId: DEFAULT_ADMIN_EMP_ID,
    sessionVersion: 1,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const adminEmp: EmployeeProfile = {
    id: DEFAULT_ADMIN_EMP_ID,
    employeeCode: 'QL001',
    fullName: 'Quản trị viên (Admin)',
    position: 'Quản lý',
    phone: '',
    email: 'admin@staffflow.vn',
    userId: DEFAULT_ADMIN_USER_ID,
    role: 'manager',
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  const batch = writeBatch(db);
  batch.set(adminRef, adminUser);
  batch.set(doc(db, COLLECTIONS.EMPLOYEES, DEFAULT_ADMIN_EMP_ID), adminEmp);
  await batch.commit();
  adminSeededInMemory = true;
}

export async function loginWithPassword(
  usernameInput: string,
  passwordInput: string
): Promise<AuthSession> {
  await ensureDefaultAdminSeeded();

  const username = usernameInput.trim();
  if (!username || !passwordInput) {
    throw new Error('Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
  }

  // Fast indexed query first (1 read instead of full collection scan)
  let user: UserAccount | null = null;
  const exactSnap = await getDocs(
    query(collection(db, COLLECTIONS.USERS), where('username', '==', username))
  );
  if (!exactSnap.empty) {
    user = exactSnap.docs[0].data() as UserAccount;
  } else {
    // Fallback case-insensitive lookup
    const allSnap = await getDocs(collection(db, COLLECTIONS.USERS));
    const found = allSnap.docs.find(
      (d) => (d.data() as UserAccount).username.toLowerCase() === username.toLowerCase()
    );
    if (found) user = found.data() as UserAccount;
  }

  if (!user) {
    throw new Error('Tên đăng nhập hoặc mật khẩu không đúng.');
  }
  if (user.status === 'locked') {
    throw new Error('Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản lý.');
  }
  if (user.passwordHash !== hashPassword(passwordInput)) {
    throw new Error('Tên đăng nhập hoặc mật khẩu không đúng.');
  }

  const empSnap = await getDoc(doc(db, COLLECTIONS.EMPLOYEES, user.employeeId));
  if (!empSnap.exists()) {
    throw new Error('Không tìm thấy hồ sơ nhân viên liên kết với tài khoản này.');
  }

  const now = new Date().toISOString();
  // Fire-and-forget lastLoginAt update so login returns in < 200ms
  void updateDoc(doc(db, COLLECTIONS.USERS, user.id), {
    lastLoginAt: now,
    updatedAt: now,
  }).catch(() => {});

  return {
    user: { ...user, lastLoginAt: now },
    employee: empSnap.data() as EmployeeProfile,
    loginMethod: 'password',
    loggedInAt: now,
  };
}

export async function loginWithQrToken(rawToken: string): Promise<AuthSession> {
  await ensureDefaultAdminSeeded();

  let token = rawToken.trim();
  if (token.startsWith('{')) {
    try {
      const parsed = JSON.parse(token);
      if (parsed.token) token = String(parsed.token);
    } catch {
      // Keep raw token
    }
  }
  if (!token) {
    throw new Error('Mã QR không hợp lệ.');
  }

  const q = query(
    collection(db, COLLECTIONS.QR_CREDENTIALS),
    where('token', '==', token),
    where('purpose', '==', 'login')
  );
  const snap = await getDocs(q);
  if (snap.empty) {
    throw new Error('Mã QR đăng nhập không tồn tại hoặc không hợp lệ.');
  }

  const qr = snap.docs[0].data() as QrCredential;
  if (qr.revoked) {
    throw new Error('Mã QR này đã bị thu hồi.');
  }
  if (qr.expiresAt && new Date(qr.expiresAt).getTime() < Date.now()) {
    throw new Error('Mã QR đã hết hạn. Vui lòng yêu cầu cấp lại.');
  }

  const [userSnap, empSnap] = await Promise.all([
    getDoc(doc(db, COLLECTIONS.USERS, qr.userId)),
    getDoc(doc(db, COLLECTIONS.EMPLOYEES, qr.employeeId)),
  ]);
  if (!userSnap.exists() || !empSnap.exists()) {
    throw new Error('Tài khoản liên kết với mã QR không tồn tại.');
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
    loginMethod: 'qr',
    loggedInAt: now,
  };
}

export async function refreshSession(userId: string): Promise<AuthSession | null> {
  const userSnap = await getDoc(doc(db, COLLECTIONS.USERS, userId));
  if (!userSnap.exists()) return null;
  const user = userSnap.data() as UserAccount;
  if (user.status === 'locked') return null;

  const empSnap = await getDoc(doc(db, COLLECTIONS.EMPLOYEES, user.employeeId));
  if (!empSnap.exists()) return null;

  return {
    user,
    employee: empSnap.data() as EmployeeProfile,
    loginMethod: 'password',
    loggedInAt: user.lastLoginAt ?? new Date().toISOString(),
  };
}

export async function changeOwnPassword(params: {
  userId: string;
  actorName: string;
  currentPassword: string;
  newPassword: string;
  revokeOldQr: boolean;
}): Promise<void> {
  if (params.newPassword.length < 6) {
    throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
  }
  const userRef = doc(db, COLLECTIONS.USERS, params.userId);
  const snap = await getDoc(userRef);
  if (!snap.exists()) throw new Error('Không tìm thấy tài khoản.');
  const user = snap.data() as UserAccount;

  if (user.passwordHash !== hashPassword(params.currentPassword)) {
    throw new Error('Mật khẩu hiện tại không đúng.');
  }

  const now = new Date().toISOString();
  await updateDoc(userRef, {
    passwordHash: hashPassword(params.newPassword),
    sessionVersion: (user.sessionVersion || 1) + 1,
    updatedAt: now,
  });

  if (params.revokeOldQr) {
    void revokeAllUserQrTokens(params.userId, params.userId, params.actorName).catch(() => {});
  }

  void writeAuditLog({
    actorUserId: params.userId,
    actorName: params.actorName,
    action: 'CHANGE_PASSWORD',
    targetType: 'user',
    targetId: params.userId,
    note: params.revokeOldQr ? 'Đổi mật khẩu và thu hồi QR cũ' : 'Đổi mật khẩu',
  }).catch(() => {});

  const { notifyManagers } = require('./auditService');
  void notifyManagers({
    type: 'account_updated',
    title: `${params.actorName} đã đổi mật khẩu`,
    message: params.revokeOldQr ? 'Đã đổi mật khẩu và thu hồi mã QR cũ.' : 'Tài khoản vừa cập nhật mật khẩu mới.',
  }).catch(() => {});
}

export async function createEmployeeAccount(params: {
  actor: AuthSession;
  employeeCode: string;
  fullName: string;
  position: string;
  phone: string;
  email: string;
  username: string;
  password: string;
  role: UserRole;
}): Promise<EmployeeProfile> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Bạn không có quyền tạo tài khoản nhân viên.');
  }

  const code = params.employeeCode.trim().toUpperCase();
  const username = params.username.trim();
  if (!code || !params.fullName.trim() || !username || params.password.length < 6) {
    throw new Error('Vui lòng nhập đầy đủ mã NV, họ tên, tên đăng nhập và mật khẩu (>= 6 ký tự).');
  }

  const [usersSnap, empsSnap] = await Promise.all([
    getDocs(query(collection(db, COLLECTIONS.USERS), where('username', '==', username))),
    getDocs(query(collection(db, COLLECTIONS.EMPLOYEES), where('employeeCode', '==', code))),
  ]);
  if (!usersSnap.empty) {
    throw new Error(`Tên đăng nhập "${username}" đã tồn tại.`);
  }
  if (!empsSnap.empty) {
    throw new Error(`Mã nhân viên "${code}" đã tồn tại.`);
  }

  const now = new Date().toISOString();
  const userId = generateId('user');
  const empId = generateId('emp');

  const userDoc: UserAccount = {
    id: userId,
    username,
    passwordHash: hashPassword(params.password),
    role: params.role,
    status: 'active',
    employeeId: empId,
    sessionVersion: 1,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const empDoc: EmployeeProfile = {
    id: empId,
    employeeCode: code,
    fullName: params.fullName.trim(),
    position: params.position.trim() || 'Nhân viên',
    phone: params.phone.trim(),
    email: params.email.trim(),
    userId,
    role: params.role,
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };

  const batch = writeBatch(db);
  batch.set(doc(db, COLLECTIONS.USERS, userId), userDoc);
  batch.set(doc(db, COLLECTIONS.EMPLOYEES, empId), empDoc);
  await batch.commit();

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'CREATE_EMPLOYEE',
    targetType: 'employee',
    targetId: empId,
    afterSummary: `${code} - ${empDoc.fullName} (${params.role})`,
  }).catch(() => {});

  return empDoc;
}

export async function updateOwnProfile(params: {
  actor: AuthSession;
  updates: {
    fullName?: string;
    position: string;
    phone: string;
    email: string;
  };
}): Promise<EmployeeProfile> {
  const isManager = params.actor.user.role === 'manager';
  const now = new Date().toISOString();
  // Employees are NOT allowed to change their fullName; Managers may edit their own fullName
  const nextFullName =
    isManager && params.updates.fullName?.trim()
      ? params.updates.fullName.trim()
      : params.actor.employee.fullName;

  const updatedEmp: EmployeeProfile = {
    ...params.actor.employee,
    fullName: nextFullName,
    position: params.updates.position.trim() || params.actor.employee.position,
    phone: params.updates.phone.trim(),
    email: params.updates.email.trim(),
    updatedAt: now,
  };

  await updateDoc(doc(db, COLLECTIONS.EMPLOYEES, params.actor.employee.id), {
    fullName: updatedEmp.fullName,
    position: updatedEmp.position,
    phone: updatedEmp.phone,
    email: updatedEmp.email,
    updatedAt: now,
  });

  const { notifyManagers } = require('./auditService');
  void notifyManagers({
    type: 'account_updated',
    title: `${updatedEmp.fullName} đã cập nhật thông tin cá nhân`,
    message: `Vị trí: ${updatedEmp.position} • SĐT: ${updatedEmp.phone || 'Chưa có'}.`,
  }).catch(() => {});

  return updatedEmp;
}

export async function updateEmployeeRoleOnly(params: {
  actor: AuthSession;
  employee: EmployeeProfile;
  role: UserRole;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền thay đổi quyền truy cập.');
  }
  if (params.employee.userId === params.actor.user.id) {
    throw new Error('Không thể tự thay đổi quyền của tài khoản đang đăng nhập.');
  }
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.EMPLOYEES, params.employee.id), {
    role: params.role,
    updatedAt: now,
  });
  batch.update(doc(db, COLLECTIONS.USERS, params.employee.userId), {
    role: params.role,
    updatedAt: now,
  });
  await batch.commit();

  void createNotification({
    recipientUserId: params.employee.userId,
    type: 'account_updated',
    title: 'Quyền truy cập đã được cập nhật',
    message: `Quản lý ${params.actor.employee.fullName} đã cập nhật vai trò của bạn thành ${params.role === 'manager' ? 'Quản lý' : 'Nhân viên'}.`,
  }).catch(() => {});
}

export async function deleteEmployeeAccount(params: {
  actor: AuthSession;
  employee: EmployeeProfile;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền xóa tài khoản.');
  }
  if (params.employee.userId === params.actor.user.id) {
    throw new Error('Không thể tự xóa tài khoản đang đăng nhập.');
  }

  const qrSnap = await getDocs(
    query(
      collection(db, COLLECTIONS.QR_CREDENTIALS),
      where('userId', '==', params.employee.userId)
    )
  );
  const batch = writeBatch(db);
  batch.delete(doc(db, COLLECTIONS.USERS, params.employee.userId));
  batch.delete(doc(db, COLLECTIONS.EMPLOYEES, params.employee.id));
  qrSnap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

export async function setEmployeeStatus(params: {
  actor: AuthSession;
  employee: EmployeeProfile;
  status: AccountStatus;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền khóa/mở tài khoản.');
  }
  if (params.employee.userId === params.actor.user.id && params.status === 'locked') {
    throw new Error('Không thể tự khóa tài khoản đang đăng nhập.');
  }

  const now = new Date().toISOString();
  const batch = writeBatch(db);
  batch.update(doc(db, COLLECTIONS.USERS, params.employee.userId), {
    status: params.status,
    updatedAt: now,
  });
  batch.update(doc(db, COLLECTIONS.EMPLOYEES, params.employee.id), {
    status: params.status,
    updatedAt: now,
  });
  await batch.commit();

  void createNotification({
    recipientUserId: params.employee.userId,
    type: 'account_updated',
    title: params.status === 'locked' ? 'Tài khoản bị khóa' : 'Tài khoản đã được mở khóa',
    message:
      params.status === 'locked'
        ? 'Tài khoản của bạn đã bị quản lý tạm khóa.'
        : 'Tài khoản của bạn đã được kích hoạt lại.',
  }).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: params.status === 'locked' ? 'LOCK_ACCOUNT' : 'UNLOCK_ACCOUNT',
    targetType: 'user',
    targetId: params.employee.userId,
    afterSummary: `${params.employee.employeeCode} - ${params.employee.fullName}: ${params.status}`,
  }).catch(() => {});
}

export async function resetEmployeePassword(params: {
  actor: AuthSession;
  employee: EmployeeProfile;
  newPassword: string;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền đặt lại mật khẩu.');
  }
  if (params.newPassword.length < 6) {
    throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
  }
  const now = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.USERS, params.employee.userId), {
    passwordHash: hashPassword(params.newPassword),
    updatedAt: now,
  });

  void createNotification({
    recipientUserId: params.employee.userId,
    type: 'account_updated',
    title: 'Mật khẩu đã được đặt lại',
    message: `Quản lý ${params.actor.employee.fullName} đã đặt lại mật khẩu cho tài khoản của bạn.`,
  }).catch(() => {});

  void writeAuditLog({
    actorUserId: params.actor.user.id,
    actorName: params.actor.employee.fullName,
    action: 'RESET_PASSWORD',
    targetType: 'user',
    targetId: params.employee.userId,
    note: `Đặt lại mật khẩu cho ${params.employee.employeeCode}`,
  }).catch(() => {});
}

export async function setEmployeeSeasonal(params: {
  actor: AuthSession;
  employee: EmployeeProfile;
  isSeasonal: boolean;
}): Promise<void> {
  if (params.actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới có quyền bật/tắt nhân viên thời vụ.');
  }
  const now = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.EMPLOYEES, params.employee.id), {
    isSeasonal: params.isSeasonal,
    updatedAt: now,
  });
}

export async function issueQrLoginToken(params: {
  actorUserId: string;
  actorName: string;
  employee: EmployeeProfile;
}): Promise<QrCredential> {
  const now = new Date();
  const id = generateId('qr');

  // MUST await revoking old tokens BEFORE writing the new QR token (otherwise race condition revokes the new token!)
  await revokeAllUserQrTokens(
    params.employee.userId,
    params.actorUserId,
    params.actorName,
    id
  ).catch(() => {});

  const credential: QrCredential = {
    id,
    userId: params.employee.userId,
    employeeId: params.employee.id,
    employeeCode: params.employee.employeeCode,
    employeeName: params.employee.fullName,
    token: generateSecureToken('SFQR'),
    purpose: 'login',
    expiresAt: null, // Permanent QR code — valid until revoked
    revoked: false,
    revokedAt: null,
    createdAt: now.toISOString(),
    createdBy: params.actorName,
  };

  await setDoc(doc(db, COLLECTIONS.QR_CREDENTIALS, id), credential);
  void writeAuditLog({
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    action: 'ISSUE_QR_TOKEN',
    targetType: 'qr_credential',
    targetId: id,
    afterSummary: `Cấp QR đăng nhập không thời hạn cho ${params.employee.employeeCode}`,
  }).catch(() => {});
  return credential;
}

export async function revokeQrToken(params: {
  qrId: string;
  actorUserId: string;
  actorName: string;
}): Promise<void> {
  const now = new Date().toISOString();
  await updateDoc(doc(db, COLLECTIONS.QR_CREDENTIALS, params.qrId), {
    revoked: true,
    revokedAt: now,
  });
  void writeAuditLog({
    actorUserId: params.actorUserId,
    actorName: params.actorName,
    action: 'REVOKE_QR_TOKEN',
    targetType: 'qr_credential',
    targetId: params.qrId,
  }).catch(() => {});
}

export async function revokeAllUserQrTokens(
  userId: string,
  actorUserId: string,
  actorName: string,
  excludeQrId?: string
): Promise<void> {
  const q = query(
    collection(db, COLLECTIONS.QR_CREDENTIALS),
    where('userId', '==', userId),
    where('revoked', '==', false)
  );
  const snap = await getDocs(q);
  const docsToRevoke = snap.docs.filter((d) => d.id !== excludeQrId);
  if (docsToRevoke.length === 0) return;
  const now = new Date().toISOString();
  const batch = writeBatch(db);
  docsToRevoke.forEach((d) => batch.update(d.ref, { revoked: true, revokedAt: now }));
  await batch.commit();

  void writeAuditLog({
    actorUserId,
    actorName,
    action: 'REVOKE_ALL_QR_TOKENS',
    targetType: 'user',
    targetId: userId,
    note: `Thu hồi ${docsToRevoke.length} mã QR cũ`,
  }).catch(() => {});
}

export function subscribeEmployees(
  callback: (employees: EmployeeProfile[]) => void
): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.EMPLOYEES),
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as EmployeeProfile)
        .sort((a, b) => {
          const { compareByExcelOrder } = require('../utils/employeeOrder');
          return compareByExcelOrder(a, b);
        });
      callback(list);
    },
    () => callback([])
  );
}

export function subscribeUsers(callback: (users: UserAccount[]) => void): () => void {
  return onSnapshot(
    collection(db, COLLECTIONS.USERS),
    (snap) => {
      callback(snap.docs.map((d) => d.data() as UserAccount));
    },
    () => callback([])
  );
}

export function subscribeUserQrCredentials(
  userId: string,
  callback: (qrs: QrCredential[]) => void
): () => void {
  const q = query(
    collection(db, COLLECTIONS.QR_CREDENTIALS),
    where('userId', '==', userId)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as QrCredential)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
      callback(list);
    },
    () => callback([])
  );
}
