import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  Alert,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { CallMode, DirectMessage, EmployeeProfile } from '../types/models';
import { subscribeEmployees } from '../services/authService';
import {
  buildConversationId,
  markConversationRead,
  sendDirectMessage,
} from '../services/directChatService';
import { startRealtimeCall } from '../services/callService';
import { useSmartKeyboardOffset } from '../hooks/useKeyboardHeight';
import { COLORS, SHADOWS } from '../theme/colors';
import { formatVnDateTime } from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

function getInitials(name: string): string {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

interface Props {
  messages: DirectMessage[];
}

export function DirectChatPanel({ messages }: Props) {
  const { session } = useAuth();
  const { width, height } = useWindowDimensions();
  // Use side-by-side split pane only when wide enough for both sidebar and thread;
  // on narrower landscape phones use full-screen single-pane with Back button so nothing gets cramped.
  const isSplitPane = width > height && width >= 720;
  const splitSidebarWidth = Math.max(210, Math.min(270, Math.round(width * 0.32)));
  const { extraBottomPadding } = useSmartKeyboardOffset();

  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);
  const [searchText, setSearchText] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [calling, setCalling] = useState(false);

  const threadScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  useEffect(() => {
    const unsub = subscribeEmployees((list) => {
      setEmployees(list);
    });
    return unsub;
  }, []);

  // Auto-scroll to latest message whenever soft keyboard opens so input & latest bubble stay visible
  useEffect(() => {
    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEv, () => {
      setTimeout(() => {
        threadScrollRef.current?.scrollToEnd({ animated: true });
      }, 90);
    });
    return () => sub.remove();
  }, []);

  const myUserId = session?.user.id ?? '';

  // Map conversationId -> messages
  const convMap = useMemo(() => {
    const map = new Map<string, DirectMessage[]>();
    messages.forEach((m) => {
      const list = map.get(m.conversationId) ?? [];
      list.push(m);
      map.set(m.conversationId, list);
    });
    return map;
  }, [messages]);

  // Build sorted contact list excluding current user
  const contacts = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = employees.filter((emp) => {
      if (!emp.userId || emp.userId === myUserId || emp.status === 'locked') {
        return false;
      }
      if (!q) return true;
      return (
        emp.fullName.toLowerCase().includes(q) ||
        emp.employeeCode.toLowerCase().includes(q) ||
        emp.position.toLowerCase().includes(q)
      );
    });

    return list.sort((a, b) => {
      const convA = convMap.get(buildConversationId(myUserId, a.userId)) ?? [];
      const convB = convMap.get(buildConversationId(myUserId, b.userId)) ?? [];
      const unreadA = convA.filter((m) => m.recipientUserId === myUserId && !m.isRead).length;
      const unreadB = convB.filter((m) => m.recipientUserId === myUserId && !m.isRead).length;
      if (unreadA !== unreadB) return unreadB - unreadA;
      const lastA = convA.length > 0 ? convA[convA.length - 1].createdAt : '';
      const lastB = convB.length > 0 ? convB[convB.length - 1].createdAt : '';
      if (lastA !== lastB) return lastB.localeCompare(lastA);
      if (a.role !== b.role) return a.role === 'manager' ? -1 : 1;
      return a.fullName.localeCompare(b.fullName, 'vi');
    });
  }, [employees, myUserId, searchText, convMap]);

  const activeContact = useMemo(
    () => employees.find((e) => e.userId === selectedUserId) ?? null,
    [employees, selectedUserId]
  );

  const activeThread = useMemo(() => {
    if (!activeContact || !myUserId) return [];
    const convId = buildConversationId(myUserId, activeContact.userId);
    return convMap.get(convId) ?? [];
  }, [activeContact, myUserId, convMap]);

  // Mark incoming messages as read when thread is open
  useEffect(() => {
    if (!myUserId || activeThread.length === 0) return;
    const hasUnread = activeThread.some(
      (m) => m.recipientUserId === myUserId && !m.isRead
    );
    if (hasUnread) {
      void markConversationRead(myUserId, activeThread).catch(() => {});
    }
  }, [myUserId, activeThread]);

  // Scroll to newest message when active thread updates
  useEffect(() => {
    if (activeThread.length > 0) {
      setTimeout(() => {
        threadScrollRef.current?.scrollToEnd({ animated: true });
      }, 100);
    }
  }, [activeThread.length, selectedUserId]);

  if (!session) return null;

  const handleStartCall = async (mode: CallMode) => {
    if (!activeContact || calling) return;
    setCalling(true);
    try {
      await startRealtimeCall({
        actor: session,
        mode,
        scope: 'direct',
        callee: activeContact,
      });
    } catch (err: unknown) {
      showAlert('Không thể gọi điện', err instanceof Error ? err.message : 'Lỗi kết nối');
    } finally {
      setCalling(false);
    }
  };

  const handleSend = async () => {
    if (!activeContact || !inputText.trim() || sending) return;
    setSending(true);
    try {
      const text = inputText;
      setInputText('');
      await sendDirectMessage({
        actor: session,
        recipient: activeContact,
        text,
      });
    } catch (err: unknown) {
      showAlert('Không thể gửi tin nhắn', err instanceof Error ? err.message : 'Lỗi kết nối');
    } finally {
      setSending(false);
    }
  };

  const renderContactList = () => (
    <View
      style={
        isSplitPane
          ? [styles.listPaneSplit, { width: splitSidebarWidth }]
          : styles.listPaneSingle
      }
    >
      <View style={styles.searchBox}>
        <Ionicons name="search-outline" size={16} color={COLORS.textMuted} />
        <TextInput
          style={styles.searchInput}
          value={searchText}
          onChangeText={setSearchText}
          placeholder="Tìm đồng nghiệp theo tên, mã NV..."
          placeholderTextColor={COLORS.textMuted}
        />
        {searchText.length > 0 ? (
          <TouchableOpacity onPress={() => setSearchText('')}>
            <Ionicons name="close-circle" size={16} color={COLORS.textMuted} />
          </TouchableOpacity>
        ) : null}
      </View>

      <ScrollView
        style={styles.contactScroll}
        contentContainerStyle={styles.contactScrollContent}
        showsVerticalScrollIndicator
        persistentScrollbar
      >
        {contacts.length === 0 ? (
          <View style={styles.emptyBox}>
            <Ionicons name="people-outline" size={34} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>Không có nhân sự phù hợp</Text>
            <Text style={styles.emptySub}>
              Danh sách đồng nghiệp sẽ xuất hiện tại đây để bạn nhắn tin riêng 1-1.
            </Text>
          </View>
        ) : (
          contacts.map((emp) => {
            const conv = convMap.get(buildConversationId(myUserId, emp.userId)) ?? [];
            const lastMsg = conv.length > 0 ? conv[conv.length - 1] : null;
            const unread = conv.filter(
              (m) => m.recipientUserId === myUserId && !m.isRead
            ).length;
            const isSelected = selectedUserId === emp.userId;

            return (
              <TouchableOpacity
                key={emp.userId}
                style={[styles.contactRow, isSelected && styles.contactRowActive]}
                onPress={() => setSelectedUserId(emp.userId)}
                activeOpacity={0.75}
              >
                <View
                  style={[
                    styles.avatar,
                    emp.role === 'manager' && styles.avatarManager,
                  ]}
                >
                  <Text
                    style={[
                      styles.avatarText,
                      emp.role === 'manager' && styles.avatarTextManager,
                    ]}
                  >
                    {getInitials(emp.fullName)}
                  </Text>
                </View>

                <View style={{ flex: 1 }}>
                  <View style={styles.contactTopRow}>
                    <Text style={styles.contactName} numberOfLines={1}>
                      {emp.fullName}
                    </Text>
                    {lastMsg ? (
                      <Text style={styles.contactTime}>
                        {formatVnDateTime(lastMsg.createdAt).slice(0, 5)}
                      </Text>
                    ) : null}
                  </View>

                  <View style={styles.contactSubRow}>
                    <Text
                      style={[
                        styles.contactPreview,
                        unread > 0 && styles.contactPreviewUnread,
                      ]}
                      numberOfLines={1}
                    >
                      {lastMsg
                        ? `${lastMsg.senderUserId === myUserId ? 'Bạn: ' : ''}${lastMsg.text}`
                        : `${emp.employeeCode} • ${emp.position || (emp.role === 'manager' ? 'Quản lý' : 'Nhân viên')}`}
                    </Text>
                    {unread > 0 ? (
                      <View style={styles.unreadBadge}>
                        <Text style={styles.unreadBadgeText}>
                          {unread > 9 ? '9+' : unread}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </TouchableOpacity>
            );
          })
        )}
      </ScrollView>
    </View>
  );

  const renderConversation = () => {
    if (!activeContact) {
      return (
        <View style={styles.placeholderPane}>
          <Ionicons name="chatbubble-ellipses-outline" size={44} color={COLORS.textMuted} />
          <Text style={styles.emptyTitle}>Chọn đồng nghiệp để nhắn tin riêng</Text>
          <Text style={styles.emptySub}>
            Tin nhắn riêng 1-1 được đồng bộ tức thì và chỉ hiển thị giữa hai người.
          </Text>
        </View>
      );
    }

    return (
      <KeyboardAvoidingView
        style={[
          styles.threadPane,
          extraBottomPadding > 0 ? { paddingBottom: extraBottomPadding } : null,
        ]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 100 : 0}
      >
        {/* Conversation Header */}
        <View style={styles.threadHeader}>
          <TouchableOpacity
            style={styles.backBtn}
            onPress={() => setSelectedUserId(null)}
          >
            <Ionicons name="arrow-back" size={20} color={COLORS.text} />
          </TouchableOpacity>
          <View
            style={[
              styles.avatarSmall,
              activeContact.role === 'manager' && styles.avatarManager,
            ]}
          >
            <Text
              style={[
                styles.avatarTextSmall,
                activeContact.role === 'manager' && styles.avatarTextManager,
              ]}
            >
              {getInitials(activeContact.fullName)}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.threadName} numberOfLines={1}>
              {activeContact.fullName}
            </Text>
            <Text style={styles.threadMeta} numberOfLines={1}>
              {activeContact.employeeCode} •{' '}
              {activeContact.role === 'manager'
                ? 'Quản lý'
                : activeContact.isSeasonal
                  ? 'Nhân viên thời vụ'
                  : activeContact.position || 'Nhân viên'}
            </Text>
          </View>
          <TouchableOpacity
            style={styles.callIconBtn}
            onPress={() => handleStartCall('audio')}
            disabled={calling}
          >
            <Ionicons name="call" size={17} color="#FFFFFF" />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.callIconBtn, styles.videoCallIconBtn]}
            onPress={() => handleStartCall('video')}
            disabled={calling}
          >
            <Ionicons name="videocam" size={17} color="#FFFFFF" />
          </TouchableOpacity>
        </View>

        {/* Messages */}
        <ScrollView
          ref={threadScrollRef}
          style={styles.threadScroll}
          contentContainerStyle={styles.threadScrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
          persistentScrollbar
        >
          {activeThread.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons name="lock-closed-outline" size={30} color={COLORS.textMuted} />
              <Text style={styles.emptyTitle}>
                Bắt đầu trò chuyện riêng với {activeContact.fullName}
              </Text>
              <Text style={styles.emptySub}>
                Chỉ bạn và {activeContact.fullName} nhìn thấy nội dung cuộc trò chuyện này.
              </Text>
            </View>
          ) : (
            activeThread.map((msg) => {
              const isMine = msg.senderUserId === myUserId;
              return (
                <View
                  key={msg.id}
                  style={[styles.bubbleRow, isMine && styles.bubbleRowMine]}
                >
                  <View
                    style={[
                      styles.bubble,
                      isMine ? styles.bubbleMine : styles.bubbleOther,
                    ]}
                  >
                    <Text
                      style={[
                        styles.bubbleText,
                        isMine && styles.bubbleTextMine,
                      ]}
                    >
                      {msg.text}
                    </Text>
                    <View style={styles.bubbleFooter}>
                      <Text
                        style={[
                          styles.bubbleTime,
                          isMine && styles.bubbleTimeMine,
                        ]}
                      >
                        {formatVnDateTime(msg.createdAt)}
                      </Text>
                      {isMine ? (
                        <Text style={styles.readStatus}>
                          {msg.isRead ? '✓✓ Đã xem' : '✓ Đã gửi'}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </View>
              );
            })
          )}
        </ScrollView>

        {/* Composer */}
        <View style={styles.composer}>
          <TextInput
            style={styles.composerInput}
            value={inputText}
            onChangeText={setInputText}
            placeholder={`Nhắn tin riêng cho ${activeContact.fullName}...`}
            placeholderTextColor={COLORS.textMuted}
            multiline
            maxLength={1000}
            onSubmitEditing={() => {
              if (Platform.OS === 'web') void handleSend();
            }}
          />
          <TouchableOpacity
            style={[
              styles.sendBtn,
              (!inputText.trim() || sending) && styles.sendBtnDisabled,
            ]}
            disabled={!inputText.trim() || sending}
            onPress={handleSend}
          >
            {sending ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="send" size={17} color="#FFFFFF" />
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    );
  };

  if (isSplitPane) {
    return (
      <View style={styles.splitRoot}>
        {renderContactList()}
        {renderConversation()}
      </View>
    );
  }

  return (
    <View style={styles.singleRoot}>
      {activeContact ? renderConversation() : renderContactList()}
    </View>
  );
}

const styles = StyleSheet.create({
  singleRoot: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  splitRoot: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: COLORS.bg,
  },
  listPaneSingle: {
    flex: 1,
    backgroundColor: COLORS.surface,
  },
  listPaneSplit: {
    flexGrow: 0,
    flexShrink: 0,
    backgroundColor: COLORS.surface,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    margin: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  searchInput: {
    flex: 1,
    fontSize: 13,
    color: COLORS.text,
    paddingVertical: 0,
  },
  contactScroll: {
    flex: 1,
  },
  contactScrollContent: {
    paddingHorizontal: 10,
    paddingBottom: 16,
    gap: 6,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  contactRowActive: {
    backgroundColor: COLORS.primaryLight,
    borderColor: COLORS.primary,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarSmall: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#E2E8F0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarManager: {
    backgroundColor: COLORS.primaryLight,
  },
  avatarText: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.text,
  },
  avatarTextSmall: {
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.text,
  },
  avatarTextManager: {
    color: COLORS.primary,
  },
  contactTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  contactName: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '700',
    color: COLORS.text,
  },
  contactTime: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  contactSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginTop: 2,
  },
  contactPreview: {
    flex: 1,
    fontSize: 12,
    color: COLORS.textSecondary,
  },
  contactPreviewUnread: {
    color: COLORS.text,
    fontWeight: '700',
  },
  unreadBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: COLORS.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  unreadBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  placeholderPane: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 8,
  },
  emptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 34,
    paddingHorizontal: 18,
    gap: 6,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.text,
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 18,
  },
  threadPane: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  threadHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  backBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: COLORS.bg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  threadName: {
    fontSize: 14.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  threadMeta: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
  },
  callIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#16A34A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCallIconBtn: {
    backgroundColor: COLORS.primary,
  },
  threadScroll: {
    flex: 1,
  },
  threadScrollContent: {
    padding: 12,
    gap: 8,
  },
  bubbleRow: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
  },
  bubbleRowMine: {
    justifyContent: 'flex-end',
  },
  bubble: {
    maxWidth: '82%',
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    ...SHADOWS.card,
  },
  bubbleOther: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  bubbleMine: {
    backgroundColor: COLORS.primary,
    borderTopRightRadius: 4,
  },
  bubbleText: {
    fontSize: 14,
    color: COLORS.text,
    lineHeight: 20,
  },
  bubbleTextMine: {
    color: '#FFFFFF',
  },
  bubbleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    marginTop: 4,
  },
  bubbleTime: {
    fontSize: 10.5,
    color: COLORS.textMuted,
  },
  bubbleTimeMine: {
    color: 'rgba(255,255,255,0.78)',
  },
  readStatus: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#BFDBFE',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  composerInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: 100,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    fontSize: 14,
    color: COLORS.text,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
});
