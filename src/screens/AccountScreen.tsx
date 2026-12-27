import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Modal,
  Alert,
  Platform,
  Switch,
  ActivityIndicator,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons } from '@expo/vector-icons';
import { readTextFileSafe } from '../utils/excelFileHelper';
import { useAuth } from '../context/AuthContext';
import {
  EmployeeProfile,
  QrCredential,
  UserAccount,
  UserRole,
} from '../types/models';
import {
  changeOwnPassword,
  createEmployeeAccount,
  deleteEmployeeAccount,
  issueQrLoginToken,
  resetEmployeePassword,
  revokeQrToken,
  setEmployeeSeasonal,
  setEmployeeStatus,
  subscribeEmployees,
  subscribeUserQrCredentials,
  subscribeUsers,
  updateEmployeeRoleOnly,
  updateOwnProfile,
} from '../services/authService';
import {
  deleteAccountsFromExcel,
  downloadBulkDeleteTemplate,
  downloadBulkImportTemplate,
  importAccountsFromExcel,
} from '../services/bulkExcelService';
import {
  CollectionOverview,
  deleteSelectedCollections,
  inspectDatabaseCollections,
  migrateUsersAndSwitchDatabase,
  parseFirebaseConnectionInput,
  setDbSyncSwitch,
  wipeAllOperationalDataKeepUsers,
} from '../services/dbAdminService';
import { getActiveProjectId } from '../config/firebase';
import { COLORS, SHADOWS } from '../theme/colors';
import { RoleBadge } from '../components/StatusBadge';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { UninstallGuardSection } from '../components/UninstallGuardSection';
import { formatVnDateTime } from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

function confirmAction(message: string): boolean {
  if (Platform.OS === 'web') {
    return window.confirm(message);
  }
  return true;
}

export function AccountScreen() {
  const { session, signOut, reloadSession, dbSyncControl } = useAuth();
  const isManager = session?.user.role === 'manager';

  const [myQrs, setMyQrs] = useState<QrCredential[]>([]);
  const [localIssuedQr, setLocalIssuedQr] = useState<QrCredential | null>(null);
  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);
  const [users, setUsers] = useState<UserAccount[]>([]);

  // Edit Own Profile Modal (Manager can edit name; Employee cannot edit name)
  const [ownModalOpen, setOwnModalOpen] = useState(false);
  const [ownName, setOwnName] = useState('');
  const [ownPos, setOwnPos] = useState('');
  const [ownPhone, setOwnPhone] = useState('');
  const [ownEmail, setOwnEmail] = useState('');

  // Change Password Modal
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [revokeOldQr, setRevokeOldQr] = useState(true);

  // Create Employee Modal (Manager only)
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [fCode, setFCode] = useState('');
  const [fName, setFName] = useState('');
  const [fPos, setFPos] = useState('');
  const [fPhone, setFPhone] = useState('');
  const [fEmail, setFEmail] = useState('');
  const [fUsername, setFUsername] = useState('');
  const [fPassword, setFPassword] = useState('');
  const [fRole, setFRole] = useState<UserRole>('employee');

  // Role-Only Edit Modal (Manager changing created account access role)
  const [roleEditEmp, setRoleEditEmp] = useState<EmployeeProfile | null>(null);
  const [roleEditVal, setRoleEditVal] = useState<UserRole>('employee');

  // Inspect QR Modal
  const [qrModalEmp, setQrModalEmp] = useState<EmployeeProfile | null>(null);
  const [qrModalToken, setQrModalToken] = useState<QrCredential | null>(null);

  // Reset Password Modal
  const [resetEmp, setResetEmp] = useState<EmployeeProfile | null>(null);
  const [resetPwVal, setResetPwVal] = useState('');

  // Partial DB Delete Modal
  const [partialModalOpen, setPartialModalOpen] = useState(false);
  const [dbCollections, setDbCollections] = useState<CollectionOverview[]>([]);
  const [selectedCols, setSelectedCols] = useState<Record<string, boolean>>({});
  const [dbBusy, setDbBusy] = useState(false);

  // Multi-language Firebase Connection Modal (Node.js, Java, Python, Go, JSON)
  const [dbConnectOpen, setDbConnectOpen] = useState(false);
  const [dbConnInput, setDbConnInput] = useState('');
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    const unsubQr = subscribeUserQrCredentials(session.user.id, setMyQrs);
    const unsubEmp = isManager ? subscribeEmployees(setEmployees) : () => {};
    const unsubUsers = isManager ? subscribeUsers(setUsers) : () => {};
    return () => {
      unsubQr();
      unsubEmp();
      unsubUsers();
    };
  }, [session, isManager]);

  if (!session) return null;

  const activeMyQr =
    myQrs.find(
      (q) => !q.revoked && (!q.expiresAt || new Date(q.expiresAt).getTime() > Date.now())
    ) ??
    (localIssuedQr && !localIssuedQr.revoked ? localIssuedQr : undefined);

  const openOwnProfileEdit = () => {
    setOwnName(session.employee.fullName);
    setOwnPos(session.employee.position);
    setOwnPhone(session.employee.phone);
    setOwnEmail(session.employee.email);
    setOwnModalOpen(true);
  };

  const handleSaveOwnProfile = async () => {
    try {
      await updateOwnProfile({
        actor: session,
        updates: {
          fullName: isManager ? ownName : undefined,
          position: ownPos,
          phone: ownPhone,
          email: ownEmail,
        },
      });
      await reloadSession();
      setOwnModalOpen(false);
      showAlert('Thành công', 'Đã cập nhật thông tin tài khoản của bạn.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể cập nhật');
    }
  };

  const handleIssueMyQr = async () => {
    try {
      const cred = await issueQrLoginToken({
        actorUserId: session.user.id,
        actorName: session.employee.fullName,
        employee: session.employee,
      });
      setLocalIssuedQr(cred);
      showAlert('Đã cấp mã QR mới', 'Mã QR không thời hạn đã sẵn sàng hiển thị bên dưới.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể tạo QR');
    }
  };

  const handleRevokeMyQr = async (qrId: string) => {
    try {
      await revokeQrToken({
        qrId,
        actorUserId: session.user.id,
        actorName: session.employee.fullName,
      });
      if (localIssuedQr?.id === qrId) setLocalIssuedQr(null);
      showAlert('Đã thu hồi QR', 'Mã QR này không còn hiệu lực.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể thu hồi QR');
    }
  };

  const handleChangePassword = async () => {
    try {
      await changeOwnPassword({
        userId: session.user.id,
        actorName: session.employee.fullName,
        currentPassword: curPw,
        newPassword: newPw,
        revokeOldQr,
      });
      setPwModalOpen(false);
      setCurPw('');
      setNewPw('');
      showAlert('Thành công', 'Đã đổi mật khẩu thành công.');
    } catch (err: unknown) {
      showAlert('Lỗi đổi mật khẩu', err instanceof Error ? err.message : 'Thất bại');
    }
  };

  const openCreateEmployee = () => {
    setFCode('');
    setFName('');
    setFPos('Nhân viên');
    setFPhone('');
    setFEmail('');
    setFUsername('');
    setFPassword('');
    setFRole('employee');
    setCreateModalOpen(true);
  };

  const handleCreateEmployee = async () => {
    try {
      await createEmployeeAccount({
        actor: session,
        employeeCode: fCode,
        fullName: fName,
        position: fPos,
        phone: fPhone,
        email: fEmail,
        username: fUsername,
        password: fPassword,
        role: fRole,
      });
      setCreateModalOpen(false);
      showAlert('Thành công', `Đã tạo tài khoản "${fUsername}" cho ${fName}.`);
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể tạo tài khoản');
    }
  };

  const handleSaveRoleOnly = async () => {
    if (!roleEditEmp) return;
    try {
      await updateEmployeeRoleOnly({
        actor: session,
        employee: roleEditEmp,
        role: roleEditVal,
      });
      setRoleEditEmp(null);
      showAlert('Thành công', 'Đã cập nhật quyền truy cập.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể đổi quyền');
    }
  };

  const handleDeleteEmployee = async (emp: EmployeeProfile) => {
    if (!confirmAction(`Xóa vĩnh viễn tài khoản ${emp.employeeCode} - ${emp.fullName}?`)) return;
    try {
      await deleteEmployeeAccount({ actor: session, employee: emp });
      showAlert('Đã xóa tài khoản', `Tài khoản ${emp.employeeCode} đã bị xóa.`);
    } catch (err: unknown) {
      showAlert('Lỗi xóa tài khoản', err instanceof Error ? err.message : 'Không thể xóa');
    }
  };

  const handleBulkImportExcel = async () => {
    setDbBusy(true);
    try {
      const res = await importAccountsFromExcel(session);
      if (res) {
        showAlert(
          'Nhập Excel hoàn tất',
          `Tệp: ${res.fileName}\n• Đã tạo mới: ${res.created} tài khoản\n• Bỏ qua (trùng/thiếu): ${res.skipped}`
        );
      }
    } catch (err: unknown) {
      showAlert('Lỗi nhập Excel', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setDbBusy(false);
    }
  };

  const handleBulkDeleteExcel = async () => {
    setDbBusy(true);
    try {
      const res = await deleteAccountsFromExcel(session);
      if (res) {
        showAlert(
          'Xóa hàng loạt hoàn tất',
          `Tệp: ${res.fileName}\n• Đã xóa: ${res.deleted} tài khoản\n• Bỏ qua: ${res.skipped}`
        );
      }
    } catch (err: unknown) {
      showAlert('Lỗi xóa hàng loạt', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setDbBusy(false);
    }
  };

  const handleWipeAllKeepUsers = async () => {
    if (
      !confirmAction(
        'Xóa toàn bộ dữ liệu lịch, chấm công, thông báo, tệp nhập trong Firebase? (Các tài khoản người dùng đã tạo sẽ được GIỮ LẠI)'
      )
    ) {
      return;
    }
    setDbBusy(true);
    try {
      const deletedCount = await wipeAllOperationalDataKeepUsers(session);
      showAlert(
        'Đã xóa sạch cơ sở dữ liệu',
        `Đã xóa ${deletedCount} bản ghi nghiệp vụ & tệp nhập. Toàn bộ người dùng đã tạo vẫn được giữ nguyên.`
      );
    } catch (err: unknown) {
      showAlert('Lỗi xóa CSDL', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setDbBusy(false);
    }
  };

  const openPartialDeleteTool = async () => {
    setPartialModalOpen(true);
    setDbBusy(true);
    try {
      const list = await inspectDatabaseCollections();
      setDbCollections(list);
      setSelectedCols({});
    } finally {
      setDbBusy(false);
    }
  };

  const handleConfirmPartialDelete = async () => {
    const keys = Object.keys(selectedCols).filter((k) => selectedCols[k]);
    if (keys.length === 0) {
      showAlert('Chưa chọn mục nào', 'Vui lòng chọn ít nhất 1 bảng dữ liệu cần xóa.');
      return;
    }
    if (!confirmAction(`Xác nhận xóa dữ liệu trong ${keys.length} mục đã chọn?`)) return;
    setDbBusy(true);
    try {
      const count = await deleteSelectedCollections(session, keys);
      setPartialModalOpen(false);
      showAlert('Xóa một phần thành công', `Đã xóa ${count} bản ghi trong các mục đã chọn.`);
    } catch (err: unknown) {
      showAlert('Lỗi xóa', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setDbBusy(false);
    }
  };

  const handleToggleDbSync = async (nextVal: boolean) => {
    setDbBusy(true);
    try {
      await setDbSyncSwitch(session, nextVal, dbSyncControl?.configVersion ?? 1);
      showAlert(
        nextVal ? 'Đã BẬT đồng bộ CSDL' : 'Đã TẮT công cụ đồng bộ CSDL',
        nextVal
          ? 'Tất cả thiết bị đang hoạt động và thiết bị mới cài đặt sẽ theo dõi & đồng bộ liên tục.'
          : 'Các thiết bị khác đã nhận tín hiệu chốt & lưu an toàn dữ liệu đang chờ.'
      );
    } catch (err: unknown) {
      showAlert('Lỗi công tắc đồng bộ', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setDbBusy(false);
    }
  };

  const handlePickJsonConfigFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/plain', '*/*'],
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets[0]) return;
      const asset = res.assets[0];
      const content = await readTextFileSafe(asset.uri);
      setDbConnInput(content);
      const parsed = parseFirebaseConnectionInput(content);
      setDetectedFormat(`${parsed.detectedFormat} • Project: ${parsed.config.projectId}`);
    } catch (err: unknown) {
      showAlert('Lỗi đọc tệp JSON', err instanceof Error ? err.message : 'Tệp không hợp lệ');
    }
  };

  const handleSwitchDatabase = async () => {
    setDbBusy(true);
    try {
      const parsed = parseFirebaseConnectionInput(dbConnInput);
      setDetectedFormat(`${parsed.detectedFormat} • Project: ${parsed.config.projectId}`);
      const migrated = await migrateUsersAndSwitchDatabase({
        actor: session,
        newConfig: parsed.config,
        currentVersion: dbSyncControl?.configVersion ?? 1,
        dbSyncEnabled: dbSyncControl?.dbSyncEnabled ?? true,
      });
      setDbConnectOpen(false);
      showAlert(
        'Chuyển cơ sở dữ liệu thành công',
        `Định dạng nhận diện: ${parsed.detectedFormat}\nProject mới: ${parsed.config.projectId}\nĐã đồng bộ ${migrated.migratedUsers} tài khoản sang CSDL mới và gửi tín hiệu cập nhật cho các thiết bị khác.`
      );
    } catch (err: unknown) {
      showAlert('Lỗi kết nối CSDL mới', err instanceof Error ? err.message : 'Cấu hình không hợp lệ');
    } finally {
      setDbBusy(false);
    }
  };

  const handleIssueQrForEmployee = async (emp: EmployeeProfile) => {
    try {
      const cred = await issueQrLoginToken({
        actorUserId: session.user.id,
        actorName: session.employee.fullName,
        employee: emp,
      });
      setQrModalEmp(emp);
      setQrModalToken(cred);
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể cấp QR');
    }
  };

  const handleResetPassword = async () => {
    if (!resetEmp) return;
    try {
      await resetEmployeePassword({
        actor: session,
        employee: resetEmp,
        newPassword: resetPwVal,
      });
      setResetEmp(null);
      setResetPwVal('');
      showAlert('Thành công', 'Đã đặt lại mật khẩu cho nhân viên.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể đặt lại mật khẩu');
    }
  };

  const userById = new Map(users.map((u) => [u.id, u]));

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {/* Profile Card */}
      <View style={styles.card}>
        <View style={styles.profileTop}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {session.employee.fullName.slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.name}>{session.employee.fullName}</Text>
            <Text style={styles.meta}>
              {session.employee.employeeCode} • {session.employee.position}
            </Text>
            <View style={{ marginTop: 6 }}>
              <RoleBadge role={session.user.role} />
            </View>
          </View>
        </View>

        <View style={styles.infoList}>
          <Text style={styles.infoLine}>Tên đăng nhập: {session.user.username}</Text>
          {session.employee.phone ? (
            <Text style={styles.infoLine}>SĐT: {session.employee.phone}</Text>
          ) : null}
          {session.employee.email ? (
            <Text style={styles.infoLine}>Email: {session.employee.email}</Text>
          ) : null}
          <Text style={styles.infoLine}>
            Đăng nhập gần nhất: {formatVnDateTime(session.user.lastLoginAt)}
          </Text>
        </View>

        <View style={styles.profileActions}>
          <TouchableOpacity style={styles.secondaryBtn} onPress={openOwnProfileEdit}>
            <Ionicons name="create-outline" size={16} color={COLORS.primary} />
            <Text style={styles.secondaryBtnText}>Sửa thông tin</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => setPwModalOpen(true)}>
            <Ionicons name="key-outline" size={16} color={COLORS.primary} />
            <Text style={styles.secondaryBtnText}>Đổi mật khẩu</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.logoutBtn} onPress={signOut}>
            <Ionicons name="log-out-outline" size={16} color={COLORS.danger} />
            <Text style={styles.logoutBtnText}>Đăng xuất</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Anti-Uninstall Protection & Manager Approval Queue */}
      <UninstallGuardSection />

      {/* Personal QR Login Section */}
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>QR đăng nhập nhanh (Token bảo mật)</Text>
        <Text style={styles.sectionSub}>
          Token ngẫu nhiên có thời hạn và có thể thu hồi, không chứa mật khẩu.
        </Text>

        {activeMyQr ? (
          <View style={styles.qrBlock}>
            <QrCodeMatrix value={activeMyQr.token} size={170} />
            <Text style={styles.qrTokenText} selectable>
              {activeMyQr.token}
            </Text>
            <Text style={styles.qrExp}>
              Hiệu lực: Không thời hạn (dùng lâu dài đến khi thu hồi)
            </Text>
            <View style={styles.qrBtns}>
              <TouchableOpacity style={styles.secondaryBtn} onPress={handleIssueMyQr}>
                <Text style={styles.secondaryBtnText}>Tạo lại QR</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.logoutBtn}
                onPress={() => handleRevokeMyQr(activeMyQr.id)}
              >
                <Text style={styles.logoutBtnText}>Thu hồi QR</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <TouchableOpacity style={styles.primaryBtn} onPress={handleIssueMyQr}>
            <Ionicons name="qr-code-outline" size={18} color="#FFFFFF" />
            <Text style={styles.primaryBtnText}>Cấp mã QR đăng nhập cá nhân</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Manager-only Employee Management + Bulk Excel */}
      {isManager ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>
            Quản lý tài khoản nhân viên ({employees.length})
          </Text>
          <Text style={styles.sectionSub}>
            Tài khoản đã tạo chỉ được thay đổi quyền truy cập, bật/tắt thời vụ, khóa/mở, đặt lại MK hoặc xóa.
          </Text>

          <View style={styles.mgrToolbar}>
            <TouchableOpacity style={styles.addBtn} onPress={openCreateEmployee}>
              <Ionicons name="person-add-outline" size={16} color="#FFFFFF" />
              <Text style={styles.addBtnText}>Tạo tài khoản</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: '#15803D' }]}
              onPress={handleBulkImportExcel}
              disabled={dbBusy}
            >
              <Ionicons name="cloud-upload-outline" size={16} color="#FFFFFF" />
              <Text style={styles.addBtnText}>Nhập Excel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.addBtn, { backgroundColor: COLORS.danger }]}
              onPress={handleBulkDeleteExcel}
              disabled={dbBusy}
            >
              <Ionicons name="trash-outline" size={16} color="#FFFFFF" />
              <Text style={styles.addBtnText}>Xóa Excel</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.templateRow}>
            <TouchableOpacity
              style={styles.templateBtn}
              onPress={() => void downloadBulkImportTemplate()}
            >
              <Ionicons name="download-outline" size={14} color={COLORS.primary} />
              <Text style={styles.templateBtnText}>Tải file mẫu nhập (.xlsx)</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.templateBtn}
              onPress={() => void downloadBulkDeleteTemplate()}
            >
              <Ionicons name="download-outline" size={14} color={COLORS.danger} />
              <Text style={[styles.templateBtnText, { color: COLORS.danger }]}>
                Tải file mẫu xóa (.xlsx)
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.empListScrollBox}>
            <ScrollView
              style={styles.empListScrollInner}
              nestedScrollEnabled
              showsVerticalScrollIndicator
              persistentScrollbar
            >
              {employees.map((emp) => {
                const u = userById.get(emp.userId);
                const isLocked = emp.status === 'locked';
                const isSelf = emp.userId === session.user.id;
                return (
                  <View key={emp.id} style={styles.empRow}>
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.empName}>
                          {emp.employeeCode} • {emp.fullName}
                        </Text>
                        <Text style={styles.empSub}>
                          @{u?.username ?? '...'} • {emp.position} •{' '}
                          {isLocked ? 'ĐÃ KHÓA' : 'Hoạt động'}
                          {emp.isSeasonal ? ' • THỜI VỤ' : ''}
                        </Text>
                      </View>
                      <RoleBadge role={emp.role} />
                    </View>

                    {/* Seasonal Employee Toggle Switch (works for both employees & managers!) */}
                    <View style={styles.seasonalToggleRow}>
                      <Text style={styles.seasonalToggleLabel}>Nhân viên thời vụ</Text>
                      <Switch
                        value={Boolean(emp.isSeasonal)}
                        onValueChange={async (val) => {
                          await setEmployeeSeasonal({
                            actor: session,
                            employee: emp,
                            isSeasonal: val,
                          });
                          if (isSelf) {
                            await reloadSession();
                          }
                        }}
                        trackColor={{ true: COLORS.purple }}
                      />
                    </View>

                    <View style={styles.empActions}>
                      {isSelf ? (
                        <TouchableOpacity style={styles.miniAction} onPress={openOwnProfileEdit}>
                          <Text style={styles.miniActionText}>Sửa thông tin của tôi</Text>
                        </TouchableOpacity>
                      ) : (
                        <>
                          <TouchableOpacity
                            style={styles.miniAction}
                            onPress={() => {
                              setRoleEditEmp(emp);
                              setRoleEditVal(emp.role);
                            }}
                          >
                            <Text style={styles.miniActionText}>Đổi quyền</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.miniAction}
                            onPress={() => {
                              setResetEmp(emp);
                              setResetPwVal('123456');
                            }}
                          >
                            <Text style={styles.miniActionText}>Đặt lại MK</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={styles.miniAction}
                            onPress={() => handleIssueQrForEmployee(emp)}
                          >
                            <Text style={styles.miniActionText}>Cấp QR</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[
                              styles.miniAction,
                              { backgroundColor: isLocked ? COLORS.successBg : COLORS.warningBg },
                            ]}
                            onPress={() =>
                              setEmployeeStatus({
                                actor: session,
                                employee: emp,
                                status: isLocked ? 'active' : 'locked',
                              })
                            }
                          >
                            <Text
                              style={[
                                styles.miniActionText,
                                { color: isLocked ? COLORS.successText : COLORS.warningText },
                              ]}
                            >
                              {isLocked ? 'Mở khóa' : 'Khóa TK'}
                            </Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.miniAction, { backgroundColor: COLORS.dangerBg }]}
                            onPress={() => handleDeleteEmployee(emp)}
                          >
                            <Text style={[styles.miniActionText, { color: COLORS.dangerText }]}>
                              Xóa TK
                            </Text>
                          </TouchableOpacity>
                        </>
                      )}
                    </View>
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      ) : null}

      {/* Manager-only Firebase Database Administration & Multi-SDK Connection */}
      {isManager ? (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Quản trị & Kết nối Cơ sở dữ liệu Firebase</Text>
          <Text style={styles.sectionSub}>
            Dự án đang kết nối: <Text style={{ fontWeight: '800', color: COLORS.primary }}>{getActiveProjectId()}</Text>
          </Text>

          {/* DB Sync Switch */}
          <View style={styles.syncSwitchBox}>
            <View style={{ flex: 1 }}>
              <Text style={styles.syncSwitchTitle}>Công tắc đồng bộ cơ sở dữ liệu</Text>
              <Text style={styles.syncSwitchSub}>
                {dbSyncControl?.dbSyncEnabled ?? true
                  ? 'ĐANG MỞ: Mọi thiết bị đã cài & mới cài đều được theo dõi đồng bộ liên tục.'
                  : 'ĐANG TẮT: Các thiết bị tự chốt & lưu an toàn dữ liệu chờ tránh trôi/mất.'}
              </Text>
            </View>
            <Switch
              value={dbSyncControl?.dbSyncEnabled ?? true}
              onValueChange={handleToggleDbSync}
              trackColor={{ true: COLORS.success }}
              disabled={dbBusy}
            />
          </View>

          {/* 2 Database Delete Buttons */}
          <View style={styles.dbBtnRow}>
            <TouchableOpacity
              style={[styles.dbActionBtn, { backgroundColor: COLORS.danger }]}
              onPress={handleWipeAllKeepUsers}
              disabled={dbBusy}
            >
              <Ionicons name="nuclear-outline" size={17} color="#FFFFFF" />
              <Text style={styles.dbActionText}>Xóa hết CSDL (giữ người dùng)</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.dbActionBtn, { backgroundColor: COLORS.warning }]}
              onPress={openPartialDeleteTool}
              disabled={dbBusy}
            >
              <Ionicons name="options-outline" size={17} color="#FFFFFF" />
              <Text style={styles.dbActionText}>Xóa một phần CSDL</Text>
            </TouchableOpacity>
          </View>

          {/* Switch / Connect Multi-SDK Firebase DB */}
          <TouchableOpacity
            style={styles.connectDbBtn}
            onPress={() => {
              setDetectedFormat(null);
              setDbConnectOpen(true);
            }}
          >
            <Ionicons name="server-outline" size={18} color={COLORS.primary} />
            <Text style={styles.connectDbText}>
              Kết nối / Đổi CSDL Firebase (JSON, Node.js, Java, Python, Go)
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Edit Own Profile Modal */}
      <Modal visible={ownModalOpen} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Cập nhật thông tin cá nhân</Text>
            <Text style={styles.modalLabel}>
              Họ và tên {!isManager ? '(Không được phép chỉnh sửa)' : ''}
            </Text>
            <TextInput
              style={[styles.modalInput, !isManager && styles.inputLocked]}
              value={ownName}
              onChangeText={setOwnName}
              editable={isManager}
            />
            <Text style={styles.modalLabel}>Vị trí công việc</Text>
            <TextInput style={styles.modalInput} value={ownPos} onChangeText={setOwnPos} />
            <Text style={styles.modalLabel}>Số điện thoại</Text>
            <TextInput style={styles.modalInput} value={ownPhone} onChangeText={setOwnPhone} />
            <Text style={styles.modalLabel}>Email</Text>
            <TextInput
              style={styles.modalInput}
              value={ownEmail}
              onChangeText={setOwnEmail}
              autoCapitalize="none"
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setOwnModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={handleSaveOwnProfile}>
                <Text style={styles.modalConfirmText}>Lưu</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Change Password Modal */}
      <Modal visible={pwModalOpen} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Đổi mật khẩu</Text>
            <Text style={styles.modalLabel}>Mật khẩu hiện tại</Text>
            <TextInput
              style={styles.modalInput}
              value={curPw}
              onChangeText={setCurPw}
              secureTextEntry
            />
            <Text style={styles.modalLabel}>Mật khẩu mới (tối thiểu 6 ký tự)</Text>
            <TextInput
              style={styles.modalInput}
              value={newPw}
              onChangeText={setNewPw}
              secureTextEntry
            />
            <View style={styles.switchRow}>
              <Text style={styles.switchLabel}>Thu hồi mã QR đăng nhập cũ</Text>
              <Switch value={revokeOldQr} onValueChange={setRevokeOldQr} />
            </View>
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setPwModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={handleChangePassword}>
                <Text style={styles.modalConfirmText}>Cập nhật</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Create Employee Modal */}
      <Modal visible={createModalOpen} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <ScrollView contentContainerStyle={{ justifyContent: 'center', flexGrow: 1 }}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Tạo tài khoản nhân viên mới</Text>
              <Text style={styles.modalLabel}>Mã nhân viên (duy nhất)</Text>
              <TextInput
                style={styles.modalInput}
                value={fCode}
                onChangeText={setFCode}
                autoCapitalize="characters"
                placeholder="VD: NV001"
              />
              <Text style={styles.modalLabel}>Họ và tên</Text>
              <TextInput style={styles.modalInput} value={fName} onChangeText={setFName} />
              <Text style={styles.modalLabel}>Vị trí công việc</Text>
              <TextInput style={styles.modalInput} value={fPos} onChangeText={setFPos} />
              <Text style={styles.modalLabel}>Số điện thoại</Text>
              <TextInput style={styles.modalInput} value={fPhone} onChangeText={setFPhone} />
              <Text style={styles.modalLabel}>Email</Text>
              <TextInput
                style={styles.modalInput}
                value={fEmail}
                onChangeText={setFEmail}
                autoCapitalize="none"
              />
              <Text style={styles.modalLabel}>Tên đăng nhập</Text>
              <TextInput
                style={styles.modalInput}
                value={fUsername}
                onChangeText={setFUsername}
                autoCapitalize="none"
              />
              <Text style={styles.modalLabel}>Mật khẩu ban đầu (tối thiểu 6 ký tự)</Text>
              <TextInput
                style={styles.modalInput}
                value={fPassword}
                onChangeText={setFPassword}
              />
              <Text style={styles.modalLabel}>Vai trò</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                {(['employee', 'manager'] as const).map((r) => (
                  <TouchableOpacity
                    key={r}
                    style={[
                      styles.roleOption,
                      fRole === r && { backgroundColor: COLORS.primary },
                    ]}
                    onPress={() => setFRole(r)}
                  >
                    <Text
                      style={[
                        styles.roleOptionText,
                        fRole === r && { color: '#FFFFFF' },
                      ]}
                    >
                      {r === 'manager' ? 'Quản lý' : 'Nhân viên'}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={styles.modalBtns}>
                <TouchableOpacity
                  style={styles.modalCancel}
                  onPress={() => setCreateModalOpen(false)}
                >
                  <Text style={styles.modalCancelText}>Hủy</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.modalConfirm} onPress={handleCreateEmployee}>
                  <Text style={styles.modalConfirmText}>Tạo mới</Text>
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </View>
      </Modal>

      {/* Role-Only Edit Modal */}
      <Modal visible={Boolean(roleEditEmp)} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              Đổi quyền truy cập: {roleEditEmp?.employeeCode} - {roleEditEmp?.fullName}
            </Text>
            <Text style={styles.sectionSub}>
              Quản lý chỉ được điều chỉnh quyền truy cập của tài khoản đã tạo.
            </Text>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              {(['employee', 'manager'] as const).map((r) => (
                <TouchableOpacity
                  key={r}
                  style={[
                    styles.roleOption,
                    roleEditVal === r && { backgroundColor: COLORS.primary },
                  ]}
                  onPress={() => setRoleEditVal(r)}
                >
                  <Text
                    style={[
                      styles.roleOptionText,
                      roleEditVal === r && { color: '#FFFFFF' },
                    ]}
                  >
                    {r === 'manager' ? 'Quản lý' : 'Nhân viên'}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setRoleEditEmp(null)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={handleSaveRoleOnly}>
                <Text style={styles.modalConfirmText}>Lưu quyền</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Partial DB Delete Modal */}
      <Modal visible={partialModalOpen} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Xóa một phần cơ sở dữ liệu</Text>
            <Text style={styles.sectionSub}>
              Chọn các mục trong Firestore bạn muốn xóa (tài khoản đang đăng nhập luôn được bảo vệ).
            </Text>
            {dbBusy ? (
              <ActivityIndicator style={{ marginVertical: 20 }} color={COLORS.primary} />
            ) : (
              <ScrollView style={{ maxHeight: 340, marginTop: 10 }}>
                {dbCollections.map((col) => {
                  const checked = Boolean(selectedCols[col.key]);
                  return (
                    <TouchableOpacity
                      key={col.key}
                      style={styles.colCheckRow}
                      onPress={() =>
                        setSelectedCols((prev) => ({ ...prev, [col.key]: !prev[col.key] }))
                      }
                    >
                      <Ionicons
                        name={checked ? 'checkbox' : 'square-outline'}
                        size={20}
                        color={checked ? COLORS.danger : COLORS.textMuted}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.colLabel}>{col.label}</Text>
                        <Text style={styles.colCount}>{col.count} bản ghi</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            )}
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setPartialModalOpen(false)}
              >
                <Text style={styles.modalCancelText}>Đóng</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalConfirm, { backgroundColor: COLORS.danger }]}
                onPress={handleConfirmPartialDelete}
                disabled={dbBusy}
              >
                <Text style={styles.modalConfirmText}>Xóa mục đã chọn</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Multi-SDK Firebase Connection & Migration Modal */}
      <Modal visible={dbConnectOpen} transparent animationType="slide">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Kết nối & Chuyển đổi CSDL Firebase</Text>
            <Text style={styles.sectionSub}>
              Hỗ trợ tự nhận diện cấu hình từ Node.js, Java, Python, Go hoặc tệp .json. Toàn bộ người dùng đã tạo sẽ được chuyển sang CSDL mới.
            </Text>

            <TouchableOpacity style={styles.pickJsonBtn} onPress={handlePickJsonConfigFile}>
              <Ionicons name="document-attach-outline" size={17} color={COLORS.primary} />
              <Text style={styles.pickJsonText}>Chọn tệp cấu hình (.json)</Text>
            </TouchableOpacity>

            <Text style={styles.modalLabel}>Hoặc dán chuỗi / mã cấu hình Firebase</Text>
            <TextInput
              style={[styles.modalInput, { height: 130, textAlignVertical: 'top' }]}
              value={dbConnInput}
              onChangeText={(txt) => {
                setDbConnInput(txt);
                try {
                  const p = parseFirebaseConnectionInput(txt);
                  setDetectedFormat(`${p.detectedFormat} • Project: ${p.config.projectId}`);
                } catch {
                  setDetectedFormat(null);
                }
              }}
              multiline
              placeholder="Dán cấu hình JSON, Node.js, Java, Python hoặc Go..."
            />

            {detectedFormat ? (
              <Text style={styles.detectedTag}>✓ Nhận diện: {detectedFormat}</Text>
            ) : null}

            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setDbConnectOpen(false)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalConfirm}
                onPress={handleSwitchDatabase}
                disabled={dbBusy}
              >
                <Text style={styles.modalConfirmText}>
                  {dbBusy ? 'Đang chuyển...' : 'Kết nối & Đồng bộ'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Employee QR Modal */}
      <Modal visible={Boolean(qrModalToken)} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { alignItems: 'center' }]}>
            <Text style={styles.modalTitle}>
              QR đăng nhập: {qrModalEmp?.employeeCode} - {qrModalEmp?.fullName}
            </Text>
            {qrModalToken ? (
              <>
                <View style={{ marginVertical: 14 }}>
                  <QrCodeMatrix value={qrModalToken.token} size={180} />
                </View>
                <Text style={styles.qrTokenText} selectable>
                  {qrModalToken.token}
                </Text>
                <Text style={styles.qrExp}>
                  Hiệu lực: Không thời hạn (dùng lâu dài đến khi thu hồi)
                </Text>
              </>
            ) : null}
            <TouchableOpacity
              style={[styles.modalConfirm, { marginTop: 14 }]}
              onPress={() => {
                setQrModalEmp(null);
                setQrModalToken(null);
              }}
            >
              <Text style={styles.modalConfirmText}>Đóng</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Reset Password Modal */}
      <Modal visible={Boolean(resetEmp)} transparent animationType="fade">
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              Đặt lại mật khẩu cho {resetEmp?.fullName}
            </Text>
            <Text style={styles.modalLabel}>Mật khẩu mới</Text>
            <TextInput
              style={styles.modalInput}
              value={resetPwVal}
              onChangeText={setResetPwVal}
            />
            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setResetEmp(null)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={handleResetPassword}>
                <Text style={styles.modalConfirmText}>Xác nhận</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 36, maxWidth: 860, width: '100%', alignSelf: 'center' },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  profileTop: { flexDirection: 'row', gap: 14, alignItems: 'center' },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 18,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 22, fontWeight: '800', color: '#FFFFFF' },
  name: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  meta: { fontSize: 13, color: COLORS.textSecondary, marginTop: 2 },
  infoList: {
    marginTop: 14,
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  infoLine: { fontSize: 13, color: COLORS.textSecondary },
  profileActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  secondaryBtn: {
    flex: 1,
    minWidth: 100,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  secondaryBtnText: { fontSize: 12.5, fontWeight: '700', color: COLORS.primary },
  logoutBtn: {
    flex: 1,
    minWidth: 96,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: COLORS.dangerBg,
  },
  logoutBtnText: { fontSize: 12.5, fontWeight: '700', color: COLORS.dangerText },
  sectionTitle: { fontSize: 16, fontWeight: '800', color: COLORS.text },
  sectionSub: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 3, lineHeight: 18 },
  qrBlock: { alignItems: 'center', marginTop: 14 },
  qrTokenText: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    marginTop: 10,
  },
  qrExp: { fontSize: 12, color: COLORS.textMuted, marginTop: 6 },
  qrBtns: { flexDirection: 'row', gap: 10, marginTop: 12, width: '100%' },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 12,
    marginTop: 14,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 },
  mgrToolbar: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  addBtnText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  templateRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, marginBottom: 6 },
  templateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: COLORS.surfaceMuted,
  },
  templateBtnText: { fontSize: 12, fontWeight: '700', color: COLORS.primary },
  empRow: {
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: 10,
  },
  empName: { fontSize: 14.5, fontWeight: '800', color: COLORS.text },
  empSub: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 2 },
  seasonalToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  seasonalToggleLabel: { fontSize: 12.5, fontWeight: '700', color: COLORS.purpleText },
  empActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  miniAction: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  miniActionText: { fontSize: 12, fontWeight: '700', color: COLORS.text },
  syncSwitchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: 12,
  },
  syncSwitchTitle: { fontSize: 13.5, fontWeight: '800', color: COLORS.text },
  syncSwitchSub: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  dbBtnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  dbActionBtn: {
    flex: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  dbActionText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  connectDbBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  connectDbText: { fontSize: 13, fontWeight: '700', color: COLORS.primary, textAlign: 'center' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 18,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: COLORS.text },
  modalLabel: { fontSize: 12, fontWeight: '600', color: COLORS.textSecondary, marginTop: 10, marginBottom: 4 },
  modalInput: {
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.bg,
  },
  inputLocked: {
    backgroundColor: COLORS.surfaceMuted,
    color: COLORS.textMuted,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  switchLabel: { fontSize: 13, color: COLORS.text, fontWeight: '600' },
  roleOption: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: 'center',
  },
  roleOptionText: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  modalCancel: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.surfaceMuted },
  modalCancelText: { fontWeight: '700', color: COLORS.textSecondary },
  modalConfirm: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.primary },
  modalConfirmText: { fontWeight: '700', color: '#FFFFFF' },
  colCheckRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  colLabel: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  colCount: { fontSize: 11.5, color: COLORS.textSecondary },
  pickJsonBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: 10,
    paddingVertical: 10,
    marginTop: 12,
  },
  pickJsonText: { fontSize: 13, fontWeight: '700', color: COLORS.primary },
  detectedTag: {
    marginTop: 8,
    fontSize: 12.5,
    fontWeight: '700',
    color: COLORS.successText,
    backgroundColor: COLORS.successBg,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  empListScrollBox: {
    marginTop: 10,
    maxHeight: 460,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    backgroundColor: COLORS.bg,
    paddingHorizontal: 10,
    overflow: 'hidden',
  },
  empListScrollInner: {
    maxHeight: 448,
  },
});
