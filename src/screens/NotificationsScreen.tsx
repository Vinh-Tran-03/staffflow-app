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
import { AppNotification } from '../types/models';
import {
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/auditService';
import {
  ScheduleBroadcastConfig,
  getWebNotificationPermission,
  requestWebNotificationPermission,
  saveBroadcastSettings,
  subscribeGlobalBroadcastNotifications,
} from '../services/broadcastNotificationService';
import { COLORS, SHADOWS } from '../theme/colors';
import { formatVnDateTime } from '../utils/time';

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

  useEffect(() => {
    if (!isManager) return;
    return subscribeGlobalBroadcastNotifications((cfg) => {
      if (!cfg) return;
      setBcConfig(cfg);
      setBcEnabled(cfg.enabled);
      setBcVoice(cfg.voiceEnabled);
      setBcTitle(cfg.title);
      setBcMessage(cfg.message);
    });
  }, [isManager]);

  if (!session) return null;

  const unreadCount = notifications.filter((n) => !n.isRead).length;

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
            Gửi thông báo mức cao đến tất cả máy (Android, iOS, Desktop và bản Web, kể cả khi đã đăng xuất). Quản lý có thể sửa nội dung hoặc tắt bất cứ lúc nào.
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
});
