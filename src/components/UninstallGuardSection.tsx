import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Alert,
  Platform,
  AppState,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { UninstallRequest } from '../types/models';
import {
  activateUninstallProtection,
  checkUninstallProtectionActive,
  isAndroidGuardSupported,
  openAndroidAppSettings,
  reviewUninstallRequest,
  subscribeAllUninstallRequests,
  subscribeMyUninstallRequests,
  submitUninstallRequest,
  unlockAndLaunchUninstall,
} from '../services/uninstallGuardService';
import { COLORS, SHADOWS } from '../theme/colors';
import { formatVnDateTime } from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

export function UninstallGuardSection() {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';
  const androidSupported = isAndroidGuardSupported();

  const [guardActive, setGuardActive] = useState(false);
  const [myRequests, setMyRequests] = useState<UninstallRequest[]>([]);
  const [allRequests, setAllRequests] = useState<UninstallRequest[]>([]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});

  const refreshGuardState = () => {
    if (!androidSupported) return;
    void checkUninstallProtectionActive().then(setGuardActive);
  };

  useEffect(() => {
    refreshGuardState();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshGuardState();
    });
    return () => sub.remove();
  }, [androidSupported]);

  useEffect(() => {
    if (!session) return;
    const unsubMy = subscribeMyUninstallRequests(session.user.id, setMyRequests);
    const unsubAll = isManager ? subscribeAllUninstallRequests(setAllRequests) : () => {};
    return () => {
      unsubMy();
      unsubAll();
    };
  }, [session, isManager]);

  if (!session) return null;

  const latestMyReq = myRequests[0] ?? null;
  const hasPendingReq = latestMyReq?.status === 'pending';
  const hasApprovedReq = latestMyReq?.status === 'approved';
  const pendingManagerCount = allRequests.filter((r) => r.status === 'pending').length;

  const handleActivateGuard = async () => {
    try {
      await activateUninstallProtection();
      setTimeout(refreshGuardState, 1200);
    } catch (err: unknown) {
      showAlert('Không thể bật bảo vệ', err instanceof Error ? err.message : 'Thất bại');
    }
  };

  const handleSubmitRequest = async () => {
    if (!reason.trim()) {
      showAlert('Thiếu lý do', 'Vui lòng nhập lý do xin xóa ứng dụng để gửi Quản lý duyệt.');
      return;
    }
    setBusy(true);
    try {
      await submitUninstallRequest({ actor: session, reason });
      setReason('');
      showAlert(
        'Đã gửi yêu cầu xóa app',
        'Yêu cầu của bạn đã được gửi tới Quản lý. Khi Quản lý duyệt, nút Mở khóa & Gỡ ứng dụng sẽ được kích hoạt.'
      );
    } catch (err: unknown) {
      showAlert('Lỗi gửi yêu cầu', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockAndUninstall = async () => {
    if (!hasApprovedReq && !isManager) {
      showAlert(
        'Chưa được phép xóa ứng dụng',
        'Bạn cần gửi yêu cầu xóa app và được Quản lý phê duyệt trước khi mở khóa gỡ cài đặt.'
      );
      return;
    }
    try {
      await unlockAndLaunchUninstall();
      setTimeout(refreshGuardState, 1000);
    } catch (err: unknown) {
      showAlert('Lỗi mở khóa gỡ app', err instanceof Error ? err.message : 'Thất bại');
    }
  };

  const handleReview = async (req: UninstallRequest, decision: 'approved' | 'rejected') => {
    setBusy(true);
    try {
      await reviewUninstallRequest({
        actor: session,
        request: req,
        decision,
        reviewNote: reviewNotes[req.id] || '',
      });
      showAlert(
        decision === 'approved' ? 'Đã duyệt xóa ứng dụng' : 'Đã từ chối yêu cầu',
        decision === 'approved'
          ? `Nhân viên ${req.employeeName} đã được cấp quyền mở khóa và gỡ StaffFlow.`
          : `Đã từ chối yêu cầu xóa app của ${req.employeeName}.`
      );
    } catch (err: unknown) {
      showAlert('Lỗi duyệt yêu cầu', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.iconWrap}>
          <Ionicons name="shield-checkmark" size={20} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Bảo vệ chống gỡ cài đặt & Duyệt xóa app</Text>
          <Text style={styles.sub}>
            Khóa chống xóa ứng dụng trên Android. Nhân viên chỉ được xóa app khi Quản lý phê duyệt.
          </Text>
        </View>
      </View>

      {/* Android Device Admin Protection Status */}
      {androidSupported ? (
        <View style={{ gap: 8 }}>
          <View
            style={[
              styles.statusBox,
              guardActive ? styles.statusBoxProtected : styles.statusBoxWarn,
            ]}
          >
            <Ionicons
              name={guardActive ? 'lock-closed' : 'lock-open-outline'}
              size={18}
              color={guardActive ? COLORS.success : COLORS.warning}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.statusTitle,
                  { color: guardActive ? COLORS.successText : COLORS.warningText },
                ]}
              >
                {guardActive
                  ? 'Đang bật khóa chống gỡ ứng dụng (Android Device Admin)'
                  : 'Chưa kích hoạt khóa chống gỡ trên máy này'}
              </Text>
              <Text style={styles.statusSub}>
                {guardActive
                  ? 'Android sẽ chặn thao tác Gỡ cài đặt cho đến khi Quản lý duyệt mở khóa.'
                  : 'Nhấn "Bật khóa". Nếu máy Xiaomi/Android 13+ báo "Cài đặt bị hạn chế", hãy bấm nút "Mở Cài đặt app" bên dưới → chọn ⋮ → Cho phép cài đặt bị hạn chế.'}
              </Text>
            </View>
            {!guardActive ? (
              <TouchableOpacity style={styles.activateBtn} onPress={handleActivateGuard}>
                <Text style={styles.activateBtnText}>Bật khóa</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {!guardActive ? (
            <TouchableOpacity
              style={styles.settingsHelpBtn}
              onPress={() => {
                void openAndroidAppSettings().catch(() => {});
              }}
            >
              <Ionicons name="settings-outline" size={15} color={COLORS.primary} />
              <Text style={styles.settingsHelpBtnText}>
                Mở Cài đặt app (cho phép Cài đặt bị hạn chế trên Android 13+/Xiaomi)
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : (
        <View style={styles.infoNote}>
          <Ionicons name="information-circle-outline" size={16} color={COLORS.primary} />
          <Text style={styles.infoNoteText}>
            Chức năng khóa gỡ cài đặt cấp hệ điều hành hoạt động trực tiếp trên bản Android APK. Yêu cầu xin xóa app & phê duyệt quản lý vẫn đồng bộ trên mọi thiết bị.
          </Text>
        </View>
      )}

      {/* Employee Request Uninstall Form */}
      {!isManager ? (
        <View style={styles.sectionBlock}>
          <Text style={styles.sectionLabel}>Yêu cầu xin xóa ứng dụng của bạn</Text>

          {latestMyReq ? (
            <View style={styles.reqStatusCard}>
              <View style={styles.reqTopRow}>
                <Text style={styles.reqStatusBadge}>
                  {latestMyReq.status === 'pending'
                    ? '⏳ Đang chờ Quản lý duyệt'
                    : latestMyReq.status === 'approved'
                      ? '✅ Quản lý đã duyệt cho phép xóa'
                      : '❌ Quản lý đã từ chối'}
                </Text>
                <Text style={styles.reqTime}>{formatVnDateTime(latestMyReq.createdAt)}</Text>
              </View>
              <Text style={styles.reqReason}>Lý do: {latestMyReq.reason}</Text>
              {latestMyReq.reviewNote ? (
                <Text style={styles.reqReviewNote}>
                  Ghi chú QL ({latestMyReq.reviewedByName}): {latestMyReq.reviewNote}
                </Text>
              ) : null}
            </View>
          ) : null}

          {hasApprovedReq && androidSupported ? (
            <TouchableOpacity
              style={styles.unlockBtn}
              onPress={handleUnlockAndUninstall}
            >
              <Ionicons name="trash-outline" size={17} color="#FFFFFF" />
              <Text style={styles.unlockBtnText}>Mở khóa bảo vệ & Gỡ ứng dụng</Text>
            </TouchableOpacity>
          ) : !hasPendingReq ? (
            <View style={styles.formBox}>
              <TextInput
                style={styles.input}
                value={reason}
                onChangeText={setReason}
                placeholder="Nhập lý do xin xóa ứng dụng (VD: đổi máy, nghỉ việc...)"
                placeholderTextColor={COLORS.textMuted}
                multiline
              />
              <TouchableOpacity
                style={[styles.submitBtn, busy && { opacity: 0.6 }]}
                onPress={handleSubmitRequest}
                disabled={busy}
              >
                <Ionicons name="paper-plane-outline" size={16} color="#FFFFFF" />
                <Text style={styles.submitBtnText}>
                  {busy ? 'Đang gửi...' : 'Gửi yêu cầu xin xóa ứng dụng'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      ) : (
        /* Manager Approval Queue */
        <View style={styles.sectionBlock}>
          <View style={styles.mgrHeader}>
            <Text style={styles.sectionLabel}>
              Danh sách nhân viên xin xóa ứng dụng
            </Text>
            {pendingManagerCount > 0 ? (
              <View style={styles.countPill}>
                <Text style={styles.countPillText}>{pendingManagerCount} chờ duyệt</Text>
              </View>
            ) : null}
          </View>

          {allRequests.length === 0 ? (
            <Text style={styles.emptyMgrText}>
              Chưa có nhân viên nào gửi yêu cầu xin xóa ứng dụng.
            </Text>
          ) : (
            allRequests.slice(0, 15).map((req) => (
              <View key={req.id} style={styles.mgrReqItem}>
                <View style={styles.reqTopRow}>
                  <Text style={styles.mgrEmpName}>
                    {req.employeeName} ({req.employeeCode})
                  </Text>
                  <Text style={styles.reqTime}>{formatVnDateTime(req.createdAt)}</Text>
                </View>
                <Text style={styles.reqReason}>
                  Thiết bị: {req.devicePlatform.toUpperCase()} • Lý do: {req.reason}
                </Text>

                {req.status === 'pending' ? (
                  <>
                    <TextInput
                      style={styles.noteInput}
                      value={reviewNotes[req.id] || ''}
                      onChangeText={(v) =>
                        setReviewNotes((prev) => ({ ...prev, [req.id]: v }))
                      }
                      placeholder="Ghi chú phản hồi (không bắt buộc)..."
                      placeholderTextColor={COLORS.textMuted}
                    />
                    <View style={styles.mgrBtnRow}>
                      <TouchableOpacity
                        style={styles.rejectBtn}
                        onPress={() => handleReview(req, 'rejected')}
                        disabled={busy}
                      >
                        <Text style={styles.rejectBtnText}>Từ chối</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={styles.approveBtn}
                        onPress={() => handleReview(req, 'approved')}
                        disabled={busy}
                      >
                        <Text style={styles.approveBtnText}>Duyệt cho xóa app</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <Text
                    style={[
                      styles.reviewedTag,
                      { color: req.status === 'approved' ? COLORS.successText : COLORS.danger },
                    ]}
                  >
                    {req.status === 'approved' ? '✅ Đã duyệt' : '❌ Đã từ chối'} bởi{' '}
                    {req.reviewedByName}
                    {req.reviewNote ? ` — ${req.reviewNote}` : ''}
                  </Text>
                )}
              </View>
            ))
          )}

          {androidSupported && guardActive ? (
            <TouchableOpacity
              style={styles.mgrUnlockBtn}
              onPress={handleUnlockAndUninstall}
            >
              <Ionicons name="lock-open-outline" size={16} color={COLORS.danger} />
              <Text style={styles.mgrUnlockBtnText}>
                Quản lý: Tắt khóa chống gỡ & Gỡ ứng dụng trên máy này
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 12,
    ...SHADOWS.card,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.text,
  },
  sub: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  statusBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  statusBoxProtected: {
    backgroundColor: COLORS.successBg,
    borderColor: '#86EFAC',
  },
  statusBoxWarn: {
    backgroundColor: COLORS.warningBg,
    borderColor: '#FDE68A',
  },
  statusTitle: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  statusSub: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  activateBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 9,
  },
  activateBtnText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  settingsHelpBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  settingsHelpBtnText: {
    flex: 1,
    color: COLORS.primary,
    fontSize: 11.5,
    fontWeight: '700',
  },
  infoNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: COLORS.infoBg,
    padding: 10,
    borderRadius: 10,
  },
  infoNoteText: {
    flex: 1,
    fontSize: 11.5,
    color: COLORS.infoText,
    lineHeight: 16,
  },
  sectionBlock: {
    gap: 8,
  },
  mgrHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionLabel: {
    fontSize: 13.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  countPill: {
    backgroundColor: COLORS.danger,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  countPillText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  reqStatusCard: {
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 4,
  },
  reqTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  reqStatusBadge: {
    fontSize: 12.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  reqTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  reqReason: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
  },
  reqReviewNote: {
    fontSize: 12,
    color: COLORS.primary,
    fontWeight: '600',
  },
  formBox: {
    gap: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    minHeight: 54,
    fontSize: 13,
    color: COLORS.text,
    backgroundColor: COLORS.bg,
    textAlignVertical: 'top',
  },
  submitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    paddingVertical: 11,
    borderRadius: 11,
  },
  submitBtnText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  unlockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.danger,
    paddingVertical: 12,
    borderRadius: 11,
  },
  unlockBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
  emptyMgrText: {
    fontSize: 12.5,
    color: COLORS.textMuted,
    fontStyle: 'italic',
  },
  mgrReqItem: {
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    gap: 6,
  },
  mgrEmpName: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.text,
  },
  noteInput: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 12.5,
    color: COLORS.text,
    backgroundColor: COLORS.surface,
  },
  mgrBtnRow: {
    flexDirection: 'row',
    gap: 8,
  },
  rejectBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.danger,
    alignItems: 'center',
  },
  rejectBtnText: {
    color: COLORS.danger,
    fontSize: 12.5,
    fontWeight: '800',
  },
  approveBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 9,
    backgroundColor: '#16A34A',
    alignItems: 'center',
  },
  approveBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
  },
  reviewedTag: {
    fontSize: 12,
    fontWeight: '700',
  },
  mgrUnlockBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.danger,
    backgroundColor: COLORS.surface,
    marginTop: 4,
  },
  mgrUnlockBtnText: {
    color: COLORS.danger,
    fontSize: 12.5,
    fontWeight: '700',
  },
});
