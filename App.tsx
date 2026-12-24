import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import { LoginScreen } from './src/screens/LoginScreen';
import { AttendanceScreen } from './src/screens/AttendanceScreen';
import { ScheduleScreen } from './src/screens/ScheduleScreen';
import { ReportsScreen } from './src/screens/ReportsScreen';
import { NotificationsScreen } from './src/screens/NotificationsScreen';
import { AccountScreen } from './src/screens/AccountScreen';
import { SeasonalScreen } from './src/screens/SeasonalScreen';
import { ChatScreen } from './src/screens/ChatScreen';
import { AppUpdatePromptModal } from './src/components/AppUpdatePromptModal';
import { AppNotification, AppUpdateRelease } from './src/types/models';
import { subscribeUserNotifications } from './src/services/auditService';
import { subscribeAppUpdateRelease } from './src/services/appUpdateService';
import { subscribeChatMessages } from './src/services/chatService';
import {
  InAppBannerEvent,
  initDeviceNotificationSystem,
  rememberDeviceRole,
  subscribeGlobalBroadcastNotifications,
  subscribeInAppBanner,
  subscribeManagerActivityNotifications,
} from './src/services/broadcastNotificationService';
import { useWifiSyncMonitor } from './src/services/syncService';
import { COLORS } from './src/theme/colors';
import { formatVnDate } from './src/utils/time';

type TabKey = 'attendance' | 'schedule' | 'seasonal' | 'chat' | 'reports' | 'notifications' | 'account';
const LAST_CHAT_SEEN_KEY = '@staffflow_last_chat_seen_v1';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Lỗi không xác định' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.errorBoundary}>
          <Ionicons name="warning-outline" size={44} color={COLORS.danger} />
          <Text style={styles.errTitle}>Ứng dụng vừa tự phục hồi lỗi</Text>
          <Text style={styles.errDesc}>{this.state.message}</Text>
          <TouchableOpacity
            style={styles.errBtn}
            onPress={() => this.setState({ hasError: false, message: '' })}
          >
            <Text style={styles.errBtnText}>Tải lại màn hình</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

function SyncStatusPill() {
  const sync = useWifiSyncMonitor();
  const syncColors =
    sync.state === 'online'
      ? { bg: COLORS.successBg, fg: COLORS.successText, dot: COLORS.success, label: sync.networkType }
      : sync.state === 'syncing'
        ? { bg: COLORS.infoBg, fg: COLORS.infoText, dot: COLORS.info, label: 'Đang đồng bộ' }
        : { bg: COLORS.warningBg, fg: COLORS.warningText, dot: COLORS.warning, label: 'Ngoại tuyến' };

  return (
    <TouchableOpacity
      style={[styles.syncPill, { backgroundColor: syncColors.bg }]}
      onPress={sync.triggerSync}
    >
      <View style={[styles.syncDot, { backgroundColor: syncColors.dot }]} />
      <Text style={[styles.syncText, { color: syncColors.fg }]}>
        {syncColors.label}
      </Text>
    </TouchableOpacity>
  );
}

function MainShell() {
  const { session, loading } = useAuth();
  const [activeTab, setActiveTab] = useState<TabKey>('attendance');
  const [selectedDate, setSelectedDate] = useState(formatVnDate());
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [activeBanner, setActiveBanner] = useState<InAppBannerEvent | null>(null);
  const [updateRelease, setUpdateRelease] = useState<AppUpdateRelease | null>(null);
  const [needsAppUpdate, setNeedsAppUpdate] = useState(false);
  const [dismissedReleaseId, setDismissedReleaseId] = useState<string | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState(0);

  // Always active even when logged out or on LoginScreen!
  useEffect(() => {
    void initDeviceNotificationSystem();
    const unsubBroadcast = subscribeGlobalBroadcastNotifications();
    const unsubManagerAct = subscribeManagerActivityNotifications();
    const unsubAppUpdate = subscribeAppUpdateRelease((rel, needs) => {
      setUpdateRelease(rel);
      setNeedsAppUpdate(needs);
    });
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubBanner = subscribeInAppBanner((ev) => {
      setActiveBanner(ev);
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => setActiveBanner(null), 6500);
    });
    return () => {
      unsubBroadcast();
      unsubManagerAct();
      unsubAppUpdate();
      unsubBanner();
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    if (!session) {
      setNotifications([]);
      setUnreadChatCount(0);
      return;
    }
    void rememberDeviceRole(session.user.role);
    const unsubNotif = subscribeUserNotifications(session.user.id, setNotifications);
    const unsubChat = subscribeChatMessages((msgs) => {
      if (activeTab === 'chat') {
        setUnreadChatCount(0);
        void AsyncStorage.setItem(LAST_CHAT_SEEN_KEY, new Date().toISOString()).catch(() => {});
        return;
      }
      void AsyncStorage.getItem(LAST_CHAT_SEEN_KEY)
        .then((lastSeen) => {
          const count = msgs.filter(
            (m) =>
              m.senderUserId !== session.user.id &&
              (!lastSeen || m.createdAt > lastSeen)
          ).length;
          setUnreadChatCount(count);
        })
        .catch(() => {});
    });
    return () => {
      unsubNotif();
      unsubChat();
    };
  }, [session, activeTab]);

  const markChatSeen = () => {
    setUnreadChatCount(0);
    void AsyncStorage.setItem(LAST_CHAT_SEEN_KEY, new Date().toISOString()).catch(() => {});
  };

  const showUpdateModal = Boolean(
    needsAppUpdate &&
      updateRelease &&
      dismissedReleaseId !== updateRelease.releaseId
  );
  const canDismissUpdate =
    !updateRelease?.forceUpdate || session?.user.role === 'manager';

  const globalUpdateModal = (
    <AppUpdatePromptModal
      visible={showUpdateModal}
      release={updateRelease}
      canDismiss={canDismissUpdate}
      onDismiss={() => setDismissedReleaseId(updateRelease?.releaseId ?? null)}
    />
  );

  const floatingBanner = activeBanner ? (
    <TouchableOpacity
      activeOpacity={0.9}
      style={styles.floatingBanner}
      onPress={() => setActiveBanner(null)}
    >
      <View style={styles.floatingBannerIcon}>
        <Ionicons name="notifications" size={18} color="#FFFFFF" />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.floatingBannerTitle} numberOfLines={1}>
          {activeBanner.title}
        </Text>
        <Text style={styles.floatingBannerBody} numberOfLines={2}>
          {activeBanner.body}
        </Text>
      </View>
      <Ionicons name="close" size={18} color="#94A3B8" />
    </TouchableOpacity>
  ) : null;

  if (loading) {
    return (
      <View style={styles.loadingRoot}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.loadingText}>Đang khởi động StaffFlow...</Text>
      </View>
    );
  }

  if (!session) {
    return (
      <View style={{ flex: 1 }}>
        <LoginScreen />
        {floatingBanner}
        {globalUpdateModal}
      </View>
    );
  }

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const showSeasonalTab =
    session.user.role === 'manager' || Boolean(session.employee.isSeasonal);

  const tabs: {
    key: TabKey;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
  }[] = [
    { key: 'attendance', label: 'Chấm công', icon: 'finger-print-outline', activeIcon: 'finger-print' },
    { key: 'schedule', label: 'Lịch làm', icon: 'calendar-outline', activeIcon: 'calendar' },
    ...(showSeasonalTab
      ? [
          {
            key: 'seasonal' as TabKey,
            label: 'Thời vụ',
            icon: 'time-outline' as keyof typeof Ionicons.glyphMap,
            activeIcon: 'time' as keyof typeof Ionicons.glyphMap,
          },
        ]
      : []),
    { key: 'chat', label: 'Trò chuyện', icon: 'chatbubbles-outline', activeIcon: 'chatbubbles' },
    { key: 'reports', label: 'Báo cáo', icon: 'bar-chart-outline', activeIcon: 'bar-chart' },
    { key: 'notifications', label: 'Thông báo', icon: 'notifications-outline', activeIcon: 'notifications' },
    { key: 'account', label: 'Tài khoản', icon: 'person-outline', activeIcon: 'person' },
  ];

  return (
    <SafeAreaView style={styles.shell} edges={['top', 'bottom']}>
      {floatingBanner}
      {globalUpdateModal}
      {/* Top App Bar — SyncStatusPill isolated so network events NEVER re-render tabs */}
      <View style={styles.topBar}>
        <View style={styles.topLeft}>
          <View style={styles.topLogo}>
            <Ionicons name="calendar" size={18} color="#FFFFFF" />
          </View>
          <Text style={styles.topBrand}>StaffFlow</Text>
        </View>

        <View style={styles.topRight}>
          <SyncStatusPill />
          <Text style={styles.topUser} numberOfLines={1}>
            {session.employee.employeeCode}
          </Text>
        </View>
      </View>

      {/* Mount ONLY active tab to prevent Android memory/OOM & concurrent Firestore listener overload */}
      <View style={styles.body}>
        {activeTab === 'attendance' ? (
          <AttendanceScreen
            selectedDate={selectedDate}
            onChangeDate={setSelectedDate}
          />
        ) : null}
        {activeTab === 'schedule' ? (
          <ScheduleScreen
            selectedDate={selectedDate}
            onChangeDate={setSelectedDate}
          />
        ) : null}
        {activeTab === 'seasonal' ? (
          <SeasonalScreen
            selectedDate={selectedDate}
            onChangeDate={setSelectedDate}
          />
        ) : null}
        {activeTab === 'chat' ? <ChatScreen onMarkSeen={markChatSeen} /> : null}
        {activeTab === 'reports' ? <ReportsScreen /> : null}
        {activeTab === 'notifications' ? (
          <NotificationsScreen
            notifications={notifications}
            onNavigateToDate={(date) => {
              setSelectedDate(date);
              setActiveTab('attendance');
            }}
          />
        ) : null}
        {activeTab === 'account' ? <AccountScreen /> : null}
      </View>

      {/* Mobile Bottom Tab Bar */}
      <View style={styles.tabBar}>
        {tabs.map((t) => {
          const active = activeTab === t.key;
          const badgeVal =
            t.key === 'notifications'
              ? unreadCount
              : t.key === 'chat'
                ? unreadChatCount
                : 0;
          return (
            <TouchableOpacity
              key={t.key}
              style={styles.tabItem}
              onPress={() => {
                setActiveTab(t.key);
                if (t.key === 'chat') markChatSeen();
              }}
            >
              <View style={styles.iconBox}>
                <Ionicons
                  name={active ? t.activeIcon : t.icon}
                  size={21}
                  color={active ? COLORS.primary : COLORS.textMuted}
                />
                {badgeVal > 0 ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>
                      {badgeVal > 9 ? '9+' : badgeVal}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                style={[styles.tabLabel, active && styles.tabLabelActive]}
                numberOfLines={1}
              >
                {t.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <AppErrorBoundary>
        <AuthProvider>
          <MainShell />
        </AuthProvider>
      </AppErrorBoundary>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  errorBoundary: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 10,
  },
  errTitle: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  errDesc: { fontSize: 13, color: COLORS.textSecondary, textAlign: 'center' },
  errBtn: {
    marginTop: 10,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  errBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  loadingRoot: {
    flex: 1,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  shell: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  topBar: {
    height: 54,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  topLogo: {
    width: 30,
    height: 30,
    borderRadius: 9,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBrand: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.text,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  syncDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  syncText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  topUser: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  body: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  iconBox: {
    position: 'relative',
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -10,
    minWidth: 17,
    height: 17,
    borderRadius: 9,
    backgroundColor: COLORS.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginTop: 2,
  },
  tabLabelActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  floatingBanner: {
    position: 'absolute',
    top: 14,
    left: 14,
    right: 14,
    zIndex: 9999,
    maxWidth: 480,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0F172A',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: '#334155',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 16,
    elevation: 10,
  },
  floatingBannerIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  floatingBannerTitle: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
  floatingBannerBody: {
    color: '#CBD5E1',
    fontSize: 12,
    marginTop: 2,
  },
});
