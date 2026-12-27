import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  Keyboard,
  AppState,
  Platform,
  useWindowDimensions,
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
import { CallModal } from './src/components/CallModal';
import {
  AppNotification,
  AppUpdateRelease,
  CallSession,
  DirectMessage,
  UninstallRequest,
} from './src/types/models';
import { subscribeUserNotifications } from './src/services/auditService';
import { subscribeAppUpdateRelease } from './src/services/appUpdateService';
import { subscribeChatMessages } from './src/services/chatService';
import { subscribeUserDirectMessages } from './src/services/directChatService';
import { subscribeActiveCallsForUser } from './src/services/callService';
import {
  activateUninstallProtection,
  checkUninstallProtectionActive,
  isAndroidGuardSupported,
  subscribeMyUninstallRequests,
} from './src/services/uninstallGuardService';
import {
  InAppBannerEvent,
  fireChatMessageNotification,
  initDeviceNotificationSystem,
  rememberDeviceUser,
  subscribeGlobalBroadcastNotifications,
  subscribeGlobalChatPingNotifications,
  subscribeInAppBanner,
  subscribeManagerActivityNotifications,
} from './src/services/broadcastNotificationService';
import { initWebAudioUnlock } from './src/utils/ringtone';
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

function isAppInBackground(): boolean {
  if (Platform.OS === 'web') {
    return typeof document !== 'undefined' && Boolean(document.hidden);
  }
  return AppState.currentState !== 'active';
}

function MainShell() {
  const { session, loading } = useAuth();
  const { width, height } = useWindowDimensions();
  // Require width >= 560 so opening a portrait mobile Web keyboard (which shrinks height) NEVER flips isLandscape!
  const isLandscape = width > height && width >= 560;

  const [activeTab, setActiveTab] = useState<TabKey>('attendance');
  const [selectedDate, setSelectedDate] = useState(formatVnDate());
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [directMessages, setDirectMessages] = useState<DirectMessage[]>([]);
  const [activeCalls, setActiveCalls] = useState<CallSession[]>([]);
  const [myUninstallReqs, setMyUninstallReqs] = useState<UninstallRequest[]>([]);
  const [dismissedCallId, setDismissedCallId] = useState<string | null>(null);
  const [activeBanner, setActiveBanner] = useState<InAppBannerEvent | null>(null);
  const [updateRelease, setUpdateRelease] = useState<AppUpdateRelease | null>(null);
  const [needsAppUpdate, setNeedsAppUpdate] = useState(false);
  const [dismissedReleaseId, setDismissedReleaseId] = useState<string | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [guardChecked, setGuardChecked] = useState(!isAndroidGuardSupported());
  const [guardActive, setGuardActive] = useState(!isAndroidGuardSupported());

  const activeTabRef = useRef<TabKey>(activeTab);
  activeTabRef.current = activeTab;
  const knownTeamIdsRef = useRef<Set<string> | null>(null);
  const knownDirectIdsRef = useRef<Set<string> | null>(null);
  const knownCallIdsRef = useRef<Set<string>>(new Set());
  const autoPromptedGuardRef = useRef(false);

  // Unlock Web Audio on first touch/click so incoming call ringtones & chimes always play
  useEffect(() => {
    return initWebAudioUnlock();
  }, []);

  // Track keyboard visibility on native so bottom tab bar hides while typing in chat
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardVisible(true)
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardVisible(false)
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Check Android anti-uninstall protection status on launch & every resume
  useEffect(() => {
    if (!isAndroidGuardSupported()) return;
    const refresh = () => {
      void checkUninstallProtectionActive().then((active) => {
        setGuardActive(active);
        setGuardChecked(true);
      });
    };
    refresh();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, []);

  // Automatically trigger Android Device Admin activation right after install (default protection!)
  const hasApprovedUninstall = myUninstallReqs.some((r) => r.status === 'approved');
  const mustActivateGuard =
    isAndroidGuardSupported() &&
    guardChecked &&
    !guardActive &&
    !hasApprovedUninstall &&
    session?.user.role !== 'manager';

  useEffect(() => {
    if (mustActivateGuard && !autoPromptedGuardRef.current) {
      autoPromptedGuardRef.current = true;
      const t = setTimeout(() => {
        void activateUninstallProtection().catch(() => {});
      }, 650);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [mustActivateGuard]);

  // Always active even when logged out or on LoginScreen!
  useEffect(() => {
    void initDeviceNotificationSystem();
    const unsubBroadcast = subscribeGlobalBroadcastNotifications();
    const unsubManagerAct = subscribeManagerActivityNotifications();
    const unsubChatPing = subscribeGlobalChatPingNotifications();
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
      unsubChatPing();
      unsubAppUpdate();
      unsubBanner();
      if (hideTimer) clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    if (!session) {
      setNotifications([]);
      setDirectMessages([]);
      setActiveCalls([]);
      setMyUninstallReqs([]);
      setUnreadChatCount(0);
      knownTeamIdsRef.current = null;
      knownDirectIdsRef.current = null;
      knownCallIdsRef.current.clear();
      return;
    }
    void rememberDeviceUser(session.user.id, session.user.role);
    const unsubNotif = subscribeUserNotifications(session.user.id, setNotifications);
    const unsubUninst = subscribeMyUninstallRequests(session.user.id, setMyUninstallReqs);
    const unsubCalls = subscribeActiveCallsForUser(session.user.id, (calls) => {
      setActiveCalls(calls);
      calls.forEach((c) => {
        if (
          c.status === 'ringing' &&
          c.callerUserId !== session.user.id &&
          !knownCallIdsRef.current.has(c.id)
        ) {
          knownCallIdsRef.current.add(c.id);
          const modeLabel = c.mode === 'video' ? 'Cuộc gọi Video đến' : 'Cuộc gọi thoại đến';
          void fireChatMessageNotification({
            title: `${modeLabel} • ${c.callerName}`,
            body: `${c.callerName} đang gọi cho bạn trong StaffFlow. Nhấn để nghe máy!`,
            isCall: true,
            showInAppBanner: true,
          });
        }
      });
    });

    const unsubDirect = subscribeUserDirectMessages(session.user.id, (msgs) => {
      setDirectMessages(msgs);
      if (knownDirectIdsRef.current === null) {
        knownDirectIdsRef.current = new Set(msgs.map((m) => m.id));
        return;
      }
      const newlyArrived = msgs.filter(
        (m) =>
          !knownDirectIdsRef.current!.has(m.id) &&
          m.senderUserId !== session.user.id
      );
      msgs.forEach((m) => knownDirectIdsRef.current!.add(m.id));
      if (newlyArrived.length > 0) {
        const latest = newlyArrived[newlyArrived.length - 1];
        const inBg = isAppInBackground();
        if (activeTabRef.current !== 'chat' || inBg) {
          void fireChatMessageNotification({
            title: `Tin nhắn riêng • ${latest.senderName}`,
            body: latest.text,
            showInAppBanner: activeTabRef.current !== 'chat',
          });
        }
      }
    });

    const unsubChat = subscribeChatMessages((msgs) => {
      if (knownTeamIdsRef.current === null) {
        knownTeamIdsRef.current = new Set(msgs.map((m) => m.id));
      } else {
        const newlyArrived = msgs.filter(
          (m) =>
            !knownTeamIdsRef.current!.has(m.id) &&
            m.senderUserId !== session.user.id
        );
        msgs.forEach((m) => knownTeamIdsRef.current!.add(m.id));
        if (newlyArrived.length > 0) {
          const latest = newlyArrived[newlyArrived.length - 1];
          const inBg = isAppInBackground();
          if (activeTabRef.current !== 'chat' || inBg) {
            void fireChatMessageNotification({
              title: `Tin nhắn nhóm • ${latest.senderName}`,
              body: latest.text,
              showInAppBanner: activeTabRef.current !== 'chat',
            });
          }
        }
      }

      if (activeTabRef.current === 'chat') {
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
      unsubUninst();
      unsubCalls();
      unsubDirect();
      unsubChat();
    };
  }, [session]);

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

  const currentCall =
    activeCalls.find((c) => c.id !== dismissedCallId) ?? null;

  const floatingBanner = activeBanner ? (
    <TouchableOpacity
      activeOpacity={0.9}
      style={styles.floatingBanner}
      onPress={() => {
        if (activeBanner.targetTab) {
          setActiveTab(activeBanner.targetTab);
          if (activeBanner.targetTab === 'chat') markChatSeen();
        }
        setActiveBanner(null);
      }}
    >
      <View style={styles.floatingBannerIcon}>
        <Ionicons
          name={activeBanner.targetTab === 'chat' ? 'chatbubbles' : 'notifications'}
          size={18}
          color="#FFFFFF"
        />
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

  // Mandatory default Android Anti-Uninstall Protection Gate on first launch after install
  if (mustActivateGuard) {
    return (
      <SafeAreaView style={styles.guardGateRoot} edges={['top', 'bottom']}>
        <View style={styles.guardGateCard}>
          <View style={styles.guardGateIcon}>
            <Ionicons name="shield-checkmark" size={44} color="#FFFFFF" />
          </View>
          <Text style={styles.guardGateTitle}>
            Kích hoạt khóa chống gỡ ứng dụng (Mặc định)
          </Text>
          <Text style={styles.guardGateDesc}>
            Theo quy định quản lý nhân sự, ứng dụng StaffFlow được bảo vệ chống gỡ cài đặt ngay sau khi cài đặt. Muốn xóa ứng dụng, nhân viên phải gửi yêu cầu và được Quản lý phê duyệt.
          </Text>
          <TouchableOpacity
            style={styles.guardGateBtn}
            onPress={() => {
              void activateUninstallProtection().catch(() => {});
            }}
          >
            <Ionicons name="lock-closed" size={18} color="#FFFFFF" />
            <Text style={styles.guardGateBtnText}>Kích hoạt bảo vệ & Tiếp tục</Text>
          </TouchableOpacity>
          <Text style={styles.guardGateHint}>
            Nhấn "Kích hoạt / Activate" trên hộp thoại hệ thống Android để hoàn tất.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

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
  const unreadDirectCount = directMessages.filter(
    (m) => m.recipientUserId === session.user.id && !m.isRead
  ).length;
  const totalUnreadChat = unreadChatCount + unreadDirectCount;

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

  const renderTabButton = (t: (typeof tabs)[number], railMode: boolean) => {
    const active = activeTab === t.key;
    const badgeVal =
      t.key === 'notifications'
        ? unreadCount
        : t.key === 'chat'
          ? totalUnreadChat
          : 0;
    return (
      <TouchableOpacity
        key={t.key}
        style={[
          railMode ? styles.railItem : styles.tabItem,
          railMode && active && styles.railItemActive,
        ]}
        onPress={() => {
          setActiveTab(t.key);
          if (t.key === 'chat') markChatSeen();
        }}
      >
        <View style={styles.iconBox}>
          <Ionicons
            name={active ? t.activeIcon : t.icon}
            size={railMode ? 20 : 21}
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
          style={[
            styles.tabLabel,
            active && styles.tabLabelActive,
            railMode && styles.railLabel,
          ]}
          numberOfLines={1}
        >
          {t.label}
        </Text>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView
      style={styles.shell}
      edges={isLandscape ? ['top', 'bottom', 'left', 'right'] : ['top', 'bottom']}
    >
      {floatingBanner}
      {globalUpdateModal}
      <CallModal
        call={currentCall}
        myUserId={session.user.id}
        onDismissLocal={() => {
          if (currentCall) setDismissedCallId(currentCall.id);
        }}
      />

      {/* Top App Bar — SyncStatusPill isolated so network events NEVER re-render tabs */}
      <View style={[styles.topBar, isLandscape && styles.topBarCompact]}>
        <View style={styles.topLeft}>
          <View style={[styles.topLogo, isLandscape && styles.topLogoCompact]}>
            <Ionicons name="calendar" size={isLandscape ? 15 : 18} color="#FFFFFF" />
          </View>
          <Text style={[styles.topBrand, isLandscape && styles.topBrandCompact]}>
            StaffFlow
          </Text>
        </View>

        <View style={styles.topRight}>
          <SyncStatusPill />
          <Text style={styles.topUser} numberOfLines={1}>
            {session.employee.employeeCode}
          </Text>
        </View>
      </View>

      {/* Single stable container so switching portrait <-> landscape NEVER unmounts TextInput or closes Web keyboard! */}
      <View style={[styles.mainContainer, isLandscape && styles.mainContainerLandscape]}>
        {isLandscape ? (
          <ScrollView
            style={styles.sideRail}
            contentContainerStyle={styles.sideRailContent}
            showsVerticalScrollIndicator={false}
          >
            {tabs.map((t) => renderTabButton(t, true))}
          </ScrollView>
        ) : null}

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
          {activeTab === 'chat' ? (
            <ChatScreen
              onMarkSeen={markChatSeen}
              directMessages={directMessages}
            />
          ) : null}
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

        {!isLandscape && (!keyboardVisible || Platform.OS === 'web') ? (
          <View style={styles.tabBar}>
            {tabs.map((t) => renderTabButton(t, false))}
          </View>
        ) : null}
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
  topBarCompact: {
    height: 44,
    paddingHorizontal: 12,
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
  topLogoCompact: {
    width: 24,
    height: 24,
    borderRadius: 7,
  },
  topBrand: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.text,
  },
  topBrandCompact: {
    fontSize: 15.5,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  mainContainer: {
    flex: 1,
    flexDirection: 'column',
  },
  mainContainerLandscape: {
    flexDirection: 'row',
  },
  guardGateRoot: {
    flex: 1,
    backgroundColor: '#0F172A',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  guardGateCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 22,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  guardGateIcon: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  guardGateTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.text,
    textAlign: 'center',
  },
  guardGateDesc: {
    fontSize: 13.5,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
  },
  guardGateBtn: {
    marginTop: 6,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    paddingVertical: 14,
    borderRadius: 14,
  },
  guardGateBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
  guardGateHint: {
    fontSize: 12,
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  sideRail: {
    width: 82,
    flexGrow: 0,
    backgroundColor: COLORS.surface,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
  },
  sideRailContent: {
    paddingVertical: 8,
    paddingHorizontal: 6,
    gap: 4,
  },
  railItem: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 10,
  },
  railItemActive: {
    backgroundColor: COLORS.primaryLight,
  },
  railLabel: {
    fontSize: 9.5,
    textAlign: 'center',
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
