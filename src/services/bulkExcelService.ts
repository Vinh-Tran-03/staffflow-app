import * as XLSX from 'xlsx';
import {
  collection,
  doc,
  getDocs,
  query,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import { AuthSession, EmployeeProfile, UserAccount, UserRole } from '../types/models';
import { generateId, hashPassword } from '../utils/crypto';
import {
  pickAndParseExcelFile,
  saveAndShareExcelWorkbook,
} from '../utils/excelFileHelper';

/**
 * Generates & shares the Excel template for bulk account creation.
 */
export async function downloadBulkImportTemplate(): Promise<string> {
  const rows = [
    [
      'Mã NV',
      'Họ và tên',
      'Vị trí',
      'Số điện thoại',
      'Email',
      'Tên đăng nhập',
      'Mật khẩu',
      'Vai trò (employee/manager)',
    ],
    ['NV101', 'Họ tên mẫu 1', 'Thu ngân', '0900000001', 'nv101@company.vn', 'nv101', '123456', 'employee'],
    ['NV102', 'Họ tên mẫu 2', 'Pha chế', '0900000002', 'nv102@company.vn', 'nv102', '123456', 'employee'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 24 },
    { wch: 16 },
    { wch: 15 },
    { wch: 24 },
    { wch: 16 },
    { wch: 14 },
    { wch: 24 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'NhapTaiKhoan');
  return saveAndShareExcelWorkbook(wb, 'Mau_Nhap_Tai_Khoan_Hang_Loat.xlsx');
}

/**
 * Generates & shares the Excel template for bulk account deletion.
 */
export async function downloadBulkDeleteTemplate(): Promise<string> {
  const rows = [
    ['Mã NV', 'Tên đăng nhập'],
    ['NV101', 'nv101'],
    ['NV102', 'nv102'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 14 }, { wch: 20 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'XoaTaiKhoan');
  return saveAndShareExcelWorkbook(wb, 'Mau_Xoa_Tai_Khoan_Hang_Loat.xlsx');
}

/**
 * Bulk creates accounts from an Excel (.xlsx) file and logs the import in `imported_files`.
 */
export async function importAccountsFromExcel(
  actor: AuthSession
): Promise<{ created: number; skipped: number; fileName: string } | null> {
  if (actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được nhập tài khoản hàng loạt.');
  }

  const picked = await pickAndParseExcelFile();
  if (!picked) return null;

  const [existingUsersSnap, existingEmpsSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.USERS)),
    getDocs(collection(db, COLLECTIONS.EMPLOYEES)),
  ]);
  const existingUsernames = new Set(
    existingUsersSnap.docs.map((d) => (d.data() as UserAccount).username.toLowerCase())
  );
  const existingCodes = new Set(
    existingEmpsSnap.docs.map((d) => (d.data() as EmployeeProfile).employeeCode.toUpperCase())
  );

  const now = new Date().toISOString();
  const dataRows = picked.rows.slice(1).filter((r) => r.some(Boolean));
  let created = 0;
  let skipped = 0;

  const batch = writeBatch(db);
  for (let rowIdx = 0; rowIdx < dataRows.length; rowIdx++) {
    const cols = dataRows[rowIdx];
    const code = (cols[0] || '').toUpperCase();
    const fullName = cols[1] || '';
    const position = cols[2] || 'Nhân viên';
    const phone = cols[3] || '';
    const email = cols[4] || '';
    const username = cols[5] || code.toLowerCase();
    const password = cols[6] || '123456';
    const roleRaw = (cols[7] || 'employee').toLowerCase();
    const role: UserRole =
      roleRaw === 'manager' || roleRaw === 'quản lý' ? 'manager' : 'employee';
    const seasonalRaw = (cols[8] || '').toLowerCase();
    const isSeasonal =
      seasonalRaw === 'true' || seasonalRaw === '1' || seasonalRaw === 'có' || seasonalRaw === 'co' || seasonalRaw === 'yes';

    if (!code || !fullName || !username || password.length < 6) {
      skipped++;
      continue;
    }
    if (existingUsernames.has(username.toLowerCase()) || existingCodes.has(code)) {
      skipped++;
      continue;
    }

    existingUsernames.add(username.toLowerCase());
    existingCodes.add(code);

    const userId = generateId('user');
    const empId = generateId('emp');

    const userDoc: UserAccount = {
      id: userId,
      username,
      passwordHash: hashPassword(password),
      role,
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
      fullName,
      position,
      phone,
      email,
      userId,
      role,
      status: 'active',
      isSeasonal,
      sortOrder: rowIdx + 1,
      createdAt: now,
      updatedAt: now,
    };

    batch.set(doc(db, COLLECTIONS.USERS, userId), userDoc);
    batch.set(doc(db, COLLECTIONS.EMPLOYEES, empId), empDoc);
    created++;
  }

  const importId = generateId('imp');
  batch.set(doc(db, COLLECTIONS.IMPORTED_FILES, importId), {
    id: importId,
    fileName: picked.fileName,
    type: 'bulk_import_accounts',
    createdCount: created,
    skippedCount: skipped,
    actorName: actor.employee.fullName,
    createdAt: now,
  });

  await batch.commit();
  return { created, skipped, fileName: picked.fileName };
}

/**
 * Bulk deletes accounts listed in an Excel (.xlsx) file (by Mã NV or Tên đăng nhập).
 * Never deletes the currently logged-in manager account.
 */
export async function deleteAccountsFromExcel(
  actor: AuthSession
): Promise<{ deleted: number; skipped: number; fileName: string } | null> {
  if (actor.user.role !== 'manager') {
    throw new Error('Chỉ quản lý mới được xóa tài khoản hàng loạt.');
  }

  const picked = await pickAndParseExcelFile();
  if (!picked) return null;

  const [usersSnap, empsSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.USERS)),
    getDocs(collection(db, COLLECTIONS.EMPLOYEES)),
  ]);

  const usersByUsername = new Map<string, UserAccount>();
  usersSnap.docs.forEach((d) => {
    const u = d.data() as UserAccount;
    usersByUsername.set(u.username.toLowerCase(), u);
  });

  const empsByCode = new Map<string, EmployeeProfile>();
  empsSnap.docs.forEach((d) => {
    const e = d.data() as EmployeeProfile;
    empsByCode.set(e.employeeCode.toUpperCase(), e);
  });

  const dataRows = picked.rows.slice(1).filter((r) => r.some(Boolean));
  const targetUserIds = new Set<string>();
  const targetEmpIds = new Set<string>();
  let skipped = 0;

  for (const cols of dataRows) {
    const code = (cols[0] || '').toUpperCase();
    const username = (cols[1] || '').toLowerCase();

    const emp = code ? empsByCode.get(code) : undefined;
    const user = username ? usersByUsername.get(username) : undefined;

    const resolvedUserId = emp?.userId ?? user?.id;
    const resolvedEmpId = emp?.id ?? user?.employeeId;

    if (!resolvedUserId || !resolvedEmpId || resolvedUserId === actor.user.id) {
      skipped++;
      continue;
    }
    targetUserIds.add(resolvedUserId);
    targetEmpIds.add(resolvedEmpId);
  }

  if (targetUserIds.size > 0) {
    const batch = writeBatch(db);
    targetUserIds.forEach((uid) => batch.delete(doc(db, COLLECTIONS.USERS, uid)));
    targetEmpIds.forEach((eid) => batch.delete(doc(db, COLLECTIONS.EMPLOYEES, eid)));

    const qrSnaps = await Promise.all(
      Array.from(targetUserIds).map((uid) =>
        getDocs(query(collection(db, COLLECTIONS.QR_CREDENTIALS), where('userId', '==', uid)))
      )
    );
    qrSnaps.forEach((s) => s.docs.forEach((d) => batch.delete(d.ref)));

    await batch.commit();
  }

  return {
    deleted: targetUserIds.size,
    skipped,
    fileName: picked.fileName,
  };
}
