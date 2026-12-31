import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Switch,
  Alert,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { AppNotification, AttendanceAnomalySummary } from '../types/models';
import {
  createNotification,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/auditService';
import { scanMonthAttendanceAnomalies } from '../services/attendanceMonitorService';
import { subscribeEmployees } from '../services/authService';
import {
  ScheduleBroadcastConfig,
  getWebNotificationPermission,
  requestWebNotificationPermission,
  saveBroadcastSettings,
  subscribeGlobalBroadcastNotifications,
} from '../services/broadcastNotificationService';
import { COLORS, SHADOWS } from '../theme/colors';
import { formatVnDate, formatVnDateTime } from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

interface Props {
  notifications: AppNotification[];
  onNavigateToDate: (date: string) => void;
}

export function NotificationsScreen({ notifications, onNavigateToDate }: Props) {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';

  const [bcConfig, setBcConfig] = useState<ScheduleBroadcastConfig | null>(null);
  const [bcEnabled, setBcEnabled] = useState(true);
  const [bcVoice, setBcVoice] = useState(true);
  const [bcTitle, setBcTitle] = useState('THÔNG BÁO LỊCH TRỰC MỚI');
  const [bcMessage, setBcMessage] = useState(
    'Quản lý vừa công bố lịch trực mới. Mọi nhân viên vui lòng kiểm tra ca làm ngay.'
  );
  const [bcBusy, setBcBusy] = useState(false);
  const [webPerm, setWebPerm] = useState(getWebNotificationPermission());

  // Automatic attendance discipline monitor (Manager)
  const currentMonth = formatVnDate().slice(0, 7);
  const [anomalies, setAnomalies] = useState<AttendanceAnomalySummary[]>([]);
  const [scanningAnomalies, setScanningAnomalies] = useState(false);
  const [empUserIdMap, setEmpUserIdMap] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isManager) return;
    const unsubBc = subscribeGlobalBroadcastNotifications((cfg) => {
      if (!cfg) return;
      setBcConfig(cfg);
      setBcEnabled(cfg.enabled);
      setBcVoice(cfg.voiceEnabled);
      setBcTitle(cfg.title);
      setBcMessage(cfg.message);
    });
    const unsubEmp = subscribeEmployees((emps) => {
      const map: Record<string, string> = {};
      emps.forEach((e) => {
        map[e.id] = e.userId;
      });
      setEmpUserIdMap(map);
    });

    setScanningAnomalies(true);
    void scanMonthAttendanceAnomalies(currentMonth, true)
      .then((list) => setAnomalies(list))
      .catch(() => {})
      .finally(() => setScanningAnomalies(false));

    return () => {
      unsubBc();
      unsubEmp();
    };
  }, [isManager, currentMonth]);

  if (!session) return null;

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const handleRescanAnomalies = async () => {
    setScanningAnomalies(true);
    try {
      const list = await scanMonthAttendanceAnomalies(currentMonth, true);
      setAnomalies(list);
      showAlert(
        'Đã hoàn tất quét tự động',
        list.length > 0
          ? `Phát hiện ${list.length} nhân viên thường xuyên đi trễ, về sớm hoặc thiếu chấm công trong tháng này.`
          : 'Không phát hiện nhân viên nào vi phạm chấm công thường xuyên trong tháng này.'
      );
    } catch {
      showAlert('Lỗi', 'Không thể quét dữ liệu chấm công lúc này.');
    } finally {
      setScanningAnomalies(false);
    }
  };

  const handleRemindEmployee = async (item: AttendanceAnomalySummary) => {
    const userId = empUserIdMap[item.employeeId];
    if (!userId) {
      showAlert('Không tìm thấy tài khoản', `Chưa liên kết tài khoản cho ${item.employeeName}.`);
      return;
    }
    try {
      await createNotification({
        recipientUserId: userId,
        type: 'attendance_alert',
        title: 'Nhắc nhở kỷ luật chấm công từ Quản lý',
        message: `Tháng ${item.month.slice(5)}/${item.month.slice(0, 4)}: Bạn đã đi trễ ${item.lateCount} lần, về sớm ${item.earlyLeaveCount} lần, thiếu chấm công ${item.missingPunchCount} lần. Vui lòng chú ý chấm công đúng giờ.`,
        relatedDate: item.latestViolationDate,
      });
      showAlert('Đã gửi nhắc nhở', `Đã gửi thông báo nhắc nhở đến ${item.employeeName}.`);
    } catch {
      showAlert('Lỗi', 'Không thể gửi nhắc nhở lúc này.');
    }
  };

  const handleEnableWebNotif = async () => {
    const res = await requestWebNotificationPermission();
    setWebPerm(res);
    if (res === 'granted') {
      showAlert('Đã bật thông báo Web', 'Trình duyệt sẽ tự động hiển thị thông báo nổi & chuông báo khi có lịch mới hoặc hoạt động nhân sự.');
    } else if (res === 'denied') {
      showAlert('Trình duyệt đang chặn thông báo', 'Vui lòng mở Cài đặt trang web trên trình duyệt để cho phép Thông báo (Notifications).');
    }
  };

  const handleSaveBroadcast = async (sendNow: boolean) => {
    setBcBusy(true);
    try {
      await saveBroadcastSettings({
        actor: session,
        enabled: bcEnabled,
        voiceEnabled: bcVoice,
        title: bcTitle,
        message: bcMessage,
        sendNow,
      });
      showAlert(
        sendNow ? 'Đã phát thông báo tới mọi thiết bị' : 'Đã lưu cấu hình thông báo',
        sendNow
          ? 'Thông báo mức cao đã gửi đến tất cả máy (kể cả bản Web, iOS, Android và máy đang đăng xuất).'
          : 'Cài đặt thông báo đã được cập nhật.'
      );
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setBcBusy(false);
    }
  };

  const getIcon = (type: AppNotification['type']): keyof typeof Ionicons.glyphMap => {
    if (type === 'app_update') return 'cloud-download-outline';
    if (type === 'chat_message') return 'chatbubbles-outline';
    if (type === 'direct_message') return 'chatbubble-ellipses-outline';
    if (type === 'incoming_call') return 'call-outline';
    if (type === 'uninstall_request') return 'shield-checkmark-outline';
    if (type.startsWith('schedule')) return 'calendar-outline';
    if (type === 'attendance_alert') return 'warning-outline';
    if (type.startsWith('attendance')) return 'finger-print-outline';
    if (type.startsWith('adjustment')) return 'create-outline';
    return 'person-circle-outline';
  };

  return (
    <ScrollView
      style={styles.root}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator
      persistentScrollbar
    >
      {/* Web Notification Permission Banner */}
      {Platform.OS === 'web' ? (
        <View style={styles.webNotifBar}>
          <Ionicons
            name={webPerm === 'granted' ? 'notifications' : 'notifications-outline'}
            size={18}
            color={webPerm === 'granted' ? COLORS.success : COLORS.primary}
          />
          <Text style={styles.webNotifText}>
            {webPerm === 'granted'
              ? 'Đã bật thông báo trình duyệt Web & âm thanh nổi'
              : 'Bật thông báo trình duyệt để nhận thông báo lịch mới ngay cả khi dùng bản Web'}
          </Text>
          {webPerm !== 'granted' && webPerm !== 'unsupported' ? (
            <TouchableOpacity style={styles.webNotifBtn} onPress={handleEnableWebNotif}>
              <Text style={styles.webNotifBtnText}>Bật ngay</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      {/* Manager Global High-Priority Broadcast & Voice Settings */}
      {isManager ? (
        <View style={styles.bcCard}>
          <View style={styles.bcHeader}>
            <Ionicons name="megaphone-outline" size={20} color={COLORS.primary} />
            <Text style={styles.bcTitle}>
              Thông báo quan trọng ngoài ứng dụng & Giọng nói
            </Text>
          </View>
          <Text style={styles.bcSub}>
            Tiêu đề và nội dung bên dưới được lưu cố định — khi công bố lịch mới hệ thống sẽ giữ nguyên mẫu bạn đã lưu (chỉ thay đổi khi Quản lý chủ động sửa & bấm Lưu).
          </Text>

          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Bật thông báo lịch toàn hệ thống</Text>
            <Switch
              value={bcEnabled}
              onValueChange={setBcEnabled}
              trackColor={{ true: COLORS.primary }}
            />
          </View>
          <View style={styles.switchRow}>
            <Text style={styles.switchLabel}>Thông báo giọng nói (đọc loa tiếng Việt)</Text>
            <Switch
              value={bcVoice}
              onValueChange={setBcVoice}
              trackColor={{ true: COLORS.purple }}
            />
          </View>

          <Text style={styles.inputLabel}>Tiêu đề thông báo</Text>
          <TextInput
            style={styles.input}
            value={bcTitle}
            onChangeText={setBcTitle}
            placeholder="THÔNG BÁO LỊCH TRỰC MỚI"
          />

          <Text style={styles.inputLabel}>Nội dung thông báo (dùng {'{date}'} để chèn ngày lịch)</Text>
          <TextInput
            style={[styles.input, { height: 68, textAlignVertical: 'top' }]}
            value={bcMessage}
            onChangeText={setBcMessage}
            multiline
          />

          {bcConfig?.updatedAt ? (
            <Text style={styles.bcMeta}>
              Cập nhật cuối: {formatVnDateTime(bcConfig.updatedAt)} ({bcConfig.updatedBy})
            </Text>
          ) : null}

          <View style={styles.bcBtnRow}>
            <TouchableOpacity
              style={styles.bcSaveBtn}
              onPress={() => handleSaveBroadcast(false)}
              disabled={bcBusy}
            >
              <Text style={styles.bcSaveText}>Lưu cài đặt</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.bcSendBtn}
              onPress={() => handleSaveBroadcast(true)}
              disabled={bcBusy}
            >
              <Ionicons name="send-outline" size={15} color="#FFFFFF" />
              <Text style={styles.bcSendText}>Phát thông báo ngay</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* Manager Automatic Attendance Discipline Monitor */}
      {isManager ? (
        <View style={styles.monitorCard}>
          <View style={styles.monitorHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <Ionicons name="shield-checkmark-outline" size={20} color={COLORS.danger} />
              <Text style={styles.monitorTitle}>
                Theo dõi tự động chấm công (Tháng {currentMonth.slice(5)}/{currentMonth.slice(0, 4)})
              </Text>
            </View>
            <TouchableOpacity
              style={styles.rescanBtn}
              onPress={handleRescanAnomalies}
              disabled={scanningAnomalies}
            >
              <Ionicons name="refresh-outline" size={14} color={COLORS.primary} />
              <Text style={styles.rescanBtnText}>
                {scanningAnomalies ? 'Đang quét...' : 'Quét ngay'}
              </Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.monitorSub}>
            Hệ thống tự động phát hiện và báo cho quản lý khi nhân viên thường xuyên đi trễ (≥2 lần), về sớm (≥2 lần) hoặc thiếu chấm công.
          </Text>

          {anomalies.length === 0 ? (
            <View style={styles.monitorEmpty}>
              <Ionicons name="checkmark-circle-outline" size={18} color={COLORS.success} />
              <Text style={styles.monitorEmptyText}>
                Chưa phát hiện nhân viên nào vi phạm chấm công thường xuyên trong tháng này.
              </Text>
            </View>
          ) : (
            anomalies.map((a) => (
              <View key={a.employeeId} style={styles.anomalyRow}>
                <View style={{ flex: 1 }}>
                  <View style={styles.anomalyNameRow}>
                    <Text style={styles.anomalyName}>
                      {a.employeeName} ({a.employeeCode})
                    </Text>
                    <View
                      style={[
                        styles.sevBadge,
                        a.severity === 'high'
                          ? { backgroundColor: COLORS.dangerBg }
                          : { backgroundColor: COLORS.warningBg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.sevBadgeText,
                          a.severity === 'high'
                            ? { color: COLORS.dangerText }
                            : { color: COLORS.warningText },
                        ]}
                      >
                        {a.severity === 'high' ? 'Cảnh báo cao' : 'Cần theo dõi'}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.anomalyStats}>
                    Đi trễ: {a.lateCount} lần ({a.totalLateMinutes}p) • Về sớm: {a.earlyLeaveCount} lần ({a.totalEarlyMinutes}p)
                    {a.missingPunchCount > 0 ? ` • Thiếu công: ${a.missingPunchCount} lần` : ''}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.remindBtn}
                  onPress={() => handleRemindEmployee(a)}
                >
                  <Ionicons name="notifications-outline" size={14} color="#FFFFFF" />
                  <Text style={styles.remindBtnText}>Nhắc nhở</Text>
                </TouchableOpacity>
              </View>
            ))
          )}
        </View>
      ) : null}

      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>Thông báo ({notifications.length})</Text>
          <Text style={styles.subtitle}>{unreadCount} thông báo chưa đọc • Cuộn con lăn để xem thêm</Text>
        </View>
        {unreadCount > 0 ? (
          <TouchableOpacity
            style={styles.markAllBtn}
            onPress={() => markAllNotificationsRead(session.user.id)}
          >
            <Ionicons name="checkmark-done-outline" size={16} color={COLORS.primary} />
            <Text style={styles.markAllText}>Đọc tất cả</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {notifications.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="notifications-off-outline" size={40} color={COLORS.textMuted} />
          <Text style={styles.emptyTitle}>Chưa có thông báo nào</Text>
          <Text style={styles.emptySub}>
            Thông báo lịch mới, chấm công và điều chỉnh sẽ hiển thị tức thời tại đây.
          </Text>
        </View>
      ) : (
        <View style={styles.scrollListBox}>
          <ScrollView
            style={styles.scrollListInner}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            persistentScrollbar
          >
            {notifications.map((item) => (
              <TouchableOpacity
                key={item.id}
                style={[styles.card, !item.isRead && styles.cardUnread]}
                onPress={async () => {
                  if (!item.isRead) {
                    await markNotificationRead(item.id);
                  }
                  if (item.relatedDate) {
                    onNavigateToDate(item.relatedDate);
                  }
                }}
              >
                <View
                  style={[
                    styles.iconWrap,
                    !item.isRead && { backgroundColor: COLORS.primaryLight },
                  ]}
                >
                  <Ionicons
                    name={getIcon(item.type)}
                    size={20}
                    color={!item.isRead ? COLORS.primary : COLORS.textSecondary}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <View style={styles.titleRow}>
                    <Text style={[styles.itemTitle, !item.isRead && { color: COLORS.primaryDark }]}>
                      {item.title}
                    </Text>
                    {!item.isRead ? <View style={styles.unreadDot} /> : null}
                  </View>
                  <Text style={styles.itemMsg}>{item.message}</Text>
                  <Text style={styles.itemTime}>{formatVnDateTime(item.createdAt)}</Text>
                </View>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, maxWidth: 860, width: '100%', alignSelf: 'center' },
  webNotifBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.primaryLight,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  webNotifText: { flex: 1, fontSize: 12.5, fontWeight: '600', color: COLORS.primaryDark },
  webNotifBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  webNotifBtnText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  scrollListBox: {
    maxHeight: 460,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 16,
    backgroundColor: COLORS.surface,
    padding: 8,
    overflow: 'hidden',
  },
  scrollListInner: {
    maxHeight: 444,
  },
  bcCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    marginBottom: 16,
    ...SHADOWS.card,
  },
  bcHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bcTitle: { fontSize: 15, fontWeight: '800', color: COLORS.primaryDark, flex: 1 },
  bcSub: { fontSize: 12, color: COLORS.textSecondary, marginTop: 4, lineHeight: 17 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
  },
  switchLabel: { fontSize: 13, fontWeight: '700', color: COLORS.text, flex: 1 },
  inputLabel: { fontSize: 12, fontWeight: '600', color: COLORS.textSecondary, marginTop: 10, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
    fontSize: 13.5,
    color: COLORS.text,
    backgroundColor: COLORS.bg,
  },
  bcMeta: { fontSize: 11, color: COLORS.textMuted, marginTop: 6 },
  bcBtnRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  bcSaveBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: 'center',
  },
  bcSaveText: { fontSize: 13, fontWeight: '700', color: COLORS.text },
  bcSendBtn: {
    flex: 1.4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
  },
  bcSendText: { fontSize: 13, fontWeight: '700', color: '#FFFFFF' },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  title: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  subtitle: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 2 },
  markAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  markAllText: { fontSize: 13, fontWeight: '700', color: COLORS.primary },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginTop: 10 },
  emptySub: { fontSize: 13, color: COLORS.textSecondary, textAlign: 'center', marginTop: 4 },
  card: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 10,
    ...SHADOWS.card,
  },
  cardUnread: {
    borderColor: COLORS.primaryBorder,
    backgroundColor: '#F8FAFF',
  },
  iconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  itemTitle: { flex: 1, fontSize: 14, fontWeight: '700', color: COLORS.text },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: COLORS.primary },
  itemMsg: { fontSize: 13, color: COLORS.textSecondary, marginTop: 3, lineHeight: 18 },
  itemTime: { fontSize: 11.5, color: COLORS.textMuted, marginTop: 6 },
  monitorCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#FECACA',
    marginBottom: 16,
    ...SHADOWS.card,
  },
  monitorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  monitorTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    color: COLORS.dangerText,
    flex: 1,
  },
  monitorSub: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 4,
    lineHeight: 17,
  },
  rescanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  rescanBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
  },
  monitorEmpty: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    backgroundColor: COLORS.successBg,
    borderRadius: 10,
    padding: 10,
  },
  monitorEmptyText: {
    flex: 1,
    fontSize: 12.5,
    color: COLORS.successText,
    fontWeight: '600',
  },
  anomalyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  anomalyNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  anomalyName: {
    fontSize: 13.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  sevBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  sevBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  anomalyStats: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 3,
  },
  remindBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.danger,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 9,
  },
  remindBtnText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '700',
  },
});
