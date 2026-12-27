import React, { useEffect, useRef, useState } from 'react';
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
  Modal,
  Switch,
  Alert,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import {
  APP_VERSION,
  DEFAULT_ANDROID_UPDATE_URL,
  DEFAULT_IOS_UPDATE_URL,
  DEFAULT_WEB_UPDATE_URL,
  isNewerVersion,
} from '../config/appVersion';
import { ChatMessage, DirectMessage } from '../types/models';
import {
  deleteChatMessage,
  sendManagerUpdateRequestInChat,
  sendTextChatMessage,
  subscribeChatMessages,
} from '../services/chatService';
import { startRealtimeCall } from '../services/callService';
import { performAutoUpdate } from '../services/appUpdateService';
import { DirectChatPanel } from '../components/DirectChatPanel';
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

function suggestNextVersion(current: string): string {
  const parts = current.split('.').map((n) => parseInt(n, 10) || 0);
  if (parts.length === 3) {
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
  }
  return '0.0.15';
}

interface Props {
  onMarkSeen?: () => void;
  directMessages?: DirectMessage[];
}

export function ChatScreen({ onMarkSeen, directMessages = [] }: Props) {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';
  const { extraBottomPadding } = useSmartKeyboardOffset();

  const [chatMode, setChatMode] = useState<'team' | 'direct'>('team');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [callingTeam, setCallingTeam] = useState(false);

  // Manager update broadcast modal state
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [targetVersion, setTargetVersion] = useState(suggestNextVersion(APP_VERSION));
  const [changelog, setChangelog] = useState(
    'Cập nhật tính năng mới, cải thiện tốc độ đồng bộ và sửa lỗi hệ thống.'
  );
  const [downloadUrl, setDownloadUrl] = useState(DEFAULT_ANDROID_UPDATE_URL);
  const [iosUrl, setIosUrl] = useState(DEFAULT_IOS_UPDATE_URL);
  const [webUrl, setWebUrl] = useState(DEFAULT_WEB_UPDATE_URL);
  const [forceUpdate, setForceUpdate] = useState(true);
  const [publishingUpdate, setPublishingUpdate] = useState(false);

  // Per-card auto-update progress state
  const [updatingMsgId, setUpdatingMsgId] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState<{ pct: number; stage: string }>({
    pct: 0,
    stage: '',
  });

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  useEffect(() => {
    const unsub = subscribeChatMessages((items) => {
      setMessages(items);
      onMarkSeen?.();
    });
    return unsub;
  }, [onMarkSeen]);

  useEffect(() => {
    if (messages.length > 0) {
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 120);
    }
  }, [messages.length]);

  // Auto-scroll to bottom when keyboard opens so typed message & latest chat stay clearly visible
  useEffect(() => {
    const showEv = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEv, () => {
      setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: true });
      }, 90);
    });
    return () => sub.remove();
  }, []);

  if (!session) return null;

  const handleStartTeamCall = async () => {
    if (callingTeam) return;
    setCallingTeam(true);
    try {
      await startRealtimeCall({
        actor: session,
        mode: 'audio',
        scope: 'team',
      });
    } catch (err: unknown) {
      showAlert('Không thể gọi nhóm', err instanceof Error ? err.message : 'Lỗi kết nối');
    } finally {
      setCallingTeam(false);
    }
  };

  const handleSendText = async () => {
    if (!inputText.trim() || sending) return;
    setSending(true);
    try {
      const textToSend = inputText;
      setInputText('');
      await sendTextChatMessage({ actor: session, text: textToSend });
    } catch (err: unknown) {
      showAlert('Không thể gửi tin nhắn', err instanceof Error ? err.message : 'Lỗi kết nối');
    } finally {
      setSending(false);
    }
  };

  const handleSendUpdateRequest = async () => {
    setPublishingUpdate(true);
    try {
      await sendManagerUpdateRequestInChat({
        actor: session,
        targetVersion,
        downloadUrl,
        iosUrl,
        webUrl,
        changelog,
        forceUpdate,
      });
      setUpdateModalOpen(false);
      showAlert(
        'Đã gửi yêu cầu cập nhật',
        `Đã phát yêu cầu cập nhật v${targetVersion} đến toàn bộ tài khoản. Các máy có phiên bản thấp hơn sẽ tự động nhận thông báo cập nhật toàn bộ.`
      );
    } catch (err: unknown) {
      showAlert('Lỗi gửi cập nhật', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setPublishingUpdate(false);
    }
  };

  const handleTapAutoUpdate = async (msg: ChatMessage) => {
    const ver = msg.targetVersion || APP_VERSION;
    setUpdatingMsgId(msg.id);
    setUpdateProgress({ pct: 5, stage: 'Đang khởi chạy cập nhật tự động...' });
    try {
      const res = await performAutoUpdate({
        targetVersion: ver,
        downloadUrl: msg.downloadUrl,
        iosUrl: msg.iosUrl,
        webUrl: msg.webUrl,
        onProgress: (pct, stage) => setUpdateProgress({ pct, stage }),
      });
      if (Platform.OS !== 'web') {
        showAlert('Cập nhật hệ thống', res.message);
      }
    } catch (err: unknown) {
      showAlert(
        'Lỗi cập nhật',
        err instanceof Error ? err.message : 'Không thể tự động cập nhật.'
      );
    } finally {
      setUpdatingMsgId(null);
    }
  };

  const handleDelete = (msg: ChatMessage) => {
    const doDelete = () => {
      void deleteChatMessage({ actor: session, message: msg }).catch((err: unknown) => {
        showAlert('Lỗi xóa', err instanceof Error ? err.message : 'Thất bại');
      });
    };
    if (Platform.OS === 'web') {
      if (window.confirm('Xóa tin nhắn này khỏi nhóm trò chuyện?')) doDelete();
    } else {
      Alert.alert('Xóa tin nhắn', 'Bạn có chắc muốn xóa tin nhắn này?', [
        { text: 'Hủy', style: 'cancel' },
        { text: 'Xóa', style: 'destructive', onPress: doDelete },
      ]);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[
        styles.root,
        chatMode === 'team' && extraBottomPadding > 0
          ? { paddingBottom: extraBottomPadding }
          : null,
      ]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 92 : 0}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <View style={styles.headerTitleRow}>
            <Text style={styles.headerTitle}>Trò chuyện toàn đội</Text>
            <View style={styles.verBadge}>
              <Text style={styles.verBadgeText}>v{APP_VERSION}</Text>
            </View>
          </View>
          <Text style={styles.headerSub}>
            Trao đổi công việc, gọi điện trực tiếp & nhận cập nhật ứng dụng
          </Text>
        </View>

        <TouchableOpacity
          style={styles.teamCallBtn}
          onPress={handleStartTeamCall}
          disabled={callingTeam}
        >
          <Ionicons name="call" size={16} color="#FFFFFF" />
        </TouchableOpacity>

        {isManager ? (
          <TouchableOpacity
            style={styles.updateBroadcastBtn}
            onPress={() => setUpdateModalOpen(true)}
          >
            <Ionicons name="cloud-upload-outline" size={16} color="#FFFFFF" />
            <Text style={styles.updateBroadcastText}>Gửi cập nhật</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Mode Switcher: Team Chat vs 1-on-1 Direct Messaging */}
      <View style={styles.modeBar}>
        <TouchableOpacity
          style={[styles.modeBtn, chatMode === 'team' && styles.modeBtnActive]}
          onPress={() => setChatMode('team')}
        >
          <Ionicons
            name={chatMode === 'team' ? 'people' : 'people-outline'}
            size={15}
            color={chatMode === 'team' ? '#FFFFFF' : COLORS.textSecondary}
          />
          <Text
            style={[
              styles.modeBtnText,
              chatMode === 'team' && styles.modeBtnTextActive,
            ]}
          >
            Trò chuyện chung
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.modeBtn, chatMode === 'direct' && styles.modeBtnActive]}
          onPress={() => setChatMode('direct')}
        >
          <Ionicons
            name={chatMode === 'direct' ? 'chatbubble-ellipses' : 'chatbubble-ellipses-outline'}
            size={15}
            color={chatMode === 'direct' ? '#FFFFFF' : COLORS.textSecondary}
          />
          <Text
            style={[
              styles.modeBtnText,
              chatMode === 'direct' && styles.modeBtnTextActive,
            ]}
          >
            Nhắn tin riêng (1-1)
          </Text>
          {directMessages.filter(
            (m) => m.recipientUserId === session.user.id && !m.isRead
          ).length > 0 ? (
            <View style={styles.modeBadge}>
              <Text style={styles.modeBadgeText}>
                {directMessages.filter(
                  (m) => m.recipientUserId === session.user.id && !m.isRead
                ).length > 9
                  ? '9+'
                  : directMessages.filter(
                      (m) => m.recipientUserId === session.user.id && !m.isRead
                    ).length}
              </Text>
            </View>
          ) : null}
        </TouchableOpacity>
      </View>

      {chatMode === 'direct' ? (
        <DirectChatPanel messages={directMessages} />
      ) : (
        <>
          {/* Message Feed */}
          <ScrollView
            ref={scrollRef}
            style={styles.feed}
            contentContainerStyle={styles.feedContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
            persistentScrollbar
          >
        {messages.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="chatbubbles-outline" size={42} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>Chưa có tin nhắn nào</Text>
            <Text style={styles.emptySub}>
              Bắt đầu trò chuyện với đội ngũ hoặc gửi yêu cầu cập nhật phiên bản mới cho toàn bộ nhân viên.
            </Text>
          </View>
        ) : (
          messages.map((msg) => {
            const isMine = msg.senderUserId === session.user.id;
            const canDelete = isManager || isMine;

            if (msg.type === 'app_update') {
              const targetVer = msg.targetVersion || APP_VERSION;
              const needsUpdate = isNewerVersion(targetVer, APP_VERSION);
              const isUpdatingThis = updatingMsgId === msg.id;

              return (
                <View key={msg.id} style={styles.updateCard}>
                  <View style={styles.updateCardTop}>
                    <View style={styles.updateCardIcon}>
                      <Ionicons name="rocket-outline" size={18} color="#FFFFFF" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.updateCardTag}>
                        YÊU CẦU CẬP NHẬT HỆ THỐNG • QUẢN LÝ
                      </Text>
                      <Text style={styles.updateCardTitle}>
                        Phiên bản mới v{targetVer}
                      </Text>
                    </View>
                    {canDelete ? (
                      <TouchableOpacity onPress={() => handleDelete(msg)}>
                        <Ionicons name="trash-outline" size={16} color={COLORS.textMuted} />
                      </TouchableOpacity>
                    ) : null}
                  </View>

                  <View style={styles.versionPillRow}>
                    <View style={styles.versionChip}>
                      <Text style={styles.versionChipText}>Máy bạn: v{APP_VERSION}</Text>
                    </View>
                    <View
                      style={[
                        styles.versionChip,
                        needsUpdate
                          ? { backgroundColor: COLORS.dangerBg }
                          : { backgroundColor: COLORS.successBg },
                      ]}
                    >
                      <Text
                        style={[
                          styles.versionChipText,
                          needsUpdate
                            ? { color: COLORS.dangerText }
                            : { color: COLORS.successText },
                        ]}
                      >
                        {needsUpdate ? 'Cần cập nhật ngay' : 'Đã ở bản mới nhất ✓'}
                      </Text>
                    </View>
                  </View>

                  {msg.changelog ? (
                    <Text style={styles.updateChangelog}>{msg.changelog}</Text>
                  ) : null}

                  {isUpdatingThis ? (
                    <View style={styles.progressBox}>
                      <View style={styles.progressTrack}>
                        <View
                          style={[
                            styles.progressFill,
                            { width: `${updateProgress.pct}%` },
                          ]}
                        />
                      </View>
                      <View style={styles.progressLabelRow}>
                        <ActivityIndicator size="small" color={COLORS.primary} />
                        <Text style={styles.progressStage}>{updateProgress.stage}</Text>
                      </View>
                    </View>
                  ) : null}

                  <TouchableOpacity
                    style={[
                      styles.autoUpdateBtn,
                      !needsUpdate && { backgroundColor: COLORS.success },
                      isUpdatingThis && { opacity: 0.7 },
                    ]}
                    onPress={() => handleTapAutoUpdate(msg)}
                    disabled={Boolean(updatingMsgId)}
                  >
                    <Ionicons
                      name={needsUpdate ? 'cloud-download-outline' : 'refresh-outline'}
                      size={17}
                      color="#FFFFFF"
                    />
                    <Text style={styles.autoUpdateBtnText}>
                      {isUpdatingThis
                        ? 'Đang tự động cập nhật...'
                        : needsUpdate
                          ? `Nhấn để tự động cập nhật v${targetVer}`
                          : `Tải lại / Cài đặt lại v${targetVer}`}
                    </Text>
                  </TouchableOpacity>

                  <Text style={styles.updateCardMeta}>
                    {msg.senderName} • {formatVnDateTime(msg.createdAt)}
                  </Text>
                </View>
              );
            }

            return (
              <View
                key={msg.id}
                style={[styles.msgRow, isMine ? styles.msgRowMine : styles.msgRowOther]}
              >
                <View
                  style={[
                    styles.bubble,
                    isMine ? styles.bubbleMine : styles.bubbleOther,
                  ]}
                >
                  <View style={styles.bubbleHeader}>
                    <Text
                      style={[
                        styles.senderName,
                        isMine && { color: '#DBEAFE' },
                      ]}
                    >
                      {msg.senderName} ({msg.senderCode})
                    </Text>
                    {msg.senderRole === 'manager' ? (
                      <View
                        style={[
                          styles.roleTag,
                          isMine && { backgroundColor: 'rgba(255,255,255,0.22)' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.roleTagText,
                            isMine && { color: '#FFFFFF' },
                          ]}
                        >
                          Quản lý
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  <Text style={[styles.msgText, isMine && { color: '#FFFFFF' }]}>
                    {msg.text}
                  </Text>

                  <View style={styles.bubbleFooter}>
                    <Text
                      style={[
                        styles.msgTime,
                        isMine && { color: '#BFDBFE' },
                      ]}
                    >
                      {formatVnDateTime(msg.createdAt)}
                    </Text>
                    {canDelete ? (
                      <TouchableOpacity onPress={() => handleDelete(msg)}>
                        <Ionicons
                          name="trash-outline"
                          size={13}
                          color={isMine ? '#BFDBFE' : COLORS.textMuted}
                        />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      {/* Bottom Composer */}
      <View style={styles.composer}>
        <TextInput
          style={styles.composerInput}
          value={inputText}
          onChangeText={setInputText}
          placeholder="Nhập tin nhắn trao đổi với nhóm..."
          placeholderTextColor={COLORS.textMuted}
          multiline
          maxLength={1000}
        />
        <TouchableOpacity
          style={[
            styles.sendBtn,
            (!inputText.trim() || sending) && { opacity: 0.5 },
          ]}
          onPress={handleSendText}
          disabled={!inputText.trim() || sending}
        >
          <Ionicons name="send" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
        </>
      )}

      {/* Manager Send Update Request Modal */}
      <Modal
        visible={updateModalOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setUpdateModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Gửi yêu cầu cập nhật toàn hệ thống</Text>
              <TouchableOpacity onPress={() => setUpdateModalOpen(false)}>
                <Ionicons name="close" size={22} color={COLORS.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={{ maxHeight: 440 }} showsVerticalScrollIndicator>
              <Text style={styles.modalDesc}>
                Hệ thống sẽ tự động kiểm tra phiên bản trên từng thiết bị. Máy nào có phiên bản thấp hơn sẽ hiện thông báo yêu cầu cập nhật toàn bộ và tự động cập nhật khi nhân viên nhấn vào.
              </Text>

              <Text style={styles.inputLabel}>
                Số phiên bản mới (Máy hiện tại: v{APP_VERSION})
              </Text>
              <TextInput
                style={styles.modalInput}
                value={targetVersion}
                onChangeText={setTargetVersion}
                placeholder="VD: 0.0.12"
              />

              <Text style={styles.inputLabel}>Nội dung cập nhật / Ghi chú</Text>
              <TextInput
                style={[styles.modalInput, { height: 74, textAlignVertical: 'top' }]}
                value={changelog}
                onChangeText={setChangelog}
                multiline
                placeholder="Mô tả tính năng mới hoặc bản vá lỗi..."
              />

              <Text style={styles.inputLabel}>Liên kết tải APK Android / Bản phát hành</Text>
              <TextInput
                style={styles.modalInput}
                value={downloadUrl}
                onChangeText={setDownloadUrl}
                autoCapitalize="none"
                placeholder="https://..."
              />

              <Text style={styles.inputLabel}>Liên kết cập nhật iOS / Web PWA</Text>
              <TextInput
                style={styles.modalInput}
                value={iosUrl}
                onChangeText={(v) => {
                  setIosUrl(v);
                  setWebUrl(v);
                }}
                autoCapitalize="none"
                placeholder="https://..."
              />

              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.switchTitle}>Yêu cầu cập nhật toàn bộ (Bắt buộc)</Text>
                  <Text style={styles.switchSub}>
                    Hiện bảng yêu cầu cập nhật ngay lập tức trên mọi máy phiên bản cũ
                  </Text>
                </View>
                <Switch
                  value={forceUpdate}
                  onValueChange={setForceUpdate}
                  trackColor={{ true: COLORS.primary }}
                />
              </View>
            </ScrollView>

            <View style={styles.modalBtnRow}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setUpdateModalOpen(false)}
                disabled={publishingUpdate}
              >
                <Text style={styles.cancelBtnText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmBtn, publishingUpdate && { opacity: 0.6 }]}
                onPress={handleSendUpdateRequest}
                disabled={publishingUpdate}
              >
                <Ionicons name="megaphone-outline" size={16} color="#FFFFFF" />
                <Text style={styles.confirmBtnText}>
                  {publishingUpdate ? 'Đang gửi...' : 'Phát yêu cầu cập nhật'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingHorizontal: 14,
    paddingVertical: 11,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 16.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  verBadge: {
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  verBadgeText: {
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.primary,
  },
  headerSub: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  teamCallBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#16A34A',
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateBroadcastBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.primary,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 11,
  },
  updateBroadcastText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '700',
  },
  modeBar: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  modeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  modeBtnActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  modeBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  modeBtnTextActive: {
    color: '#FFFFFF',
  },
  modeBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: COLORS.danger,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  modeBadgeText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  feed: {
    flex: 1,
  },
  feedContent: {
    padding: 14,
    paddingBottom: 24,
    gap: 10,
  },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    gap: 8,
    marginTop: 24,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    color: COLORS.text,
  },
  emptySub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 19,
  },
  msgRow: {
    flexDirection: 'row',
    width: '100%',
  },
  msgRowMine: {
    justifyContent: 'flex-end',
  },
  msgRowOther: {
    justifyContent: 'flex-start',
  },
  bubble: {
    maxWidth: '84%',
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  bubbleMine: {
    backgroundColor: COLORS.primary,
    borderBottomRightRadius: 4,
  },
  bubbleOther: {
    backgroundColor: COLORS.surface,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  bubbleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
    flexWrap: 'wrap',
  },
  senderName: {
    fontSize: 11.5,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  roleTag: {
    backgroundColor: COLORS.warningBg,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 6,
  },
  roleTagText: {
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.warningText,
  },
  msgText: {
    fontSize: 14,
    color: COLORS.text,
    lineHeight: 20,
  },
  bubbleFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 5,
  },
  msgTime: {
    fontSize: 10.5,
    color: COLORS.textMuted,
  },
  updateCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 15,
    borderWidth: 1.5,
    borderColor: COLORS.primaryBorder,
    ...SHADOWS.card,
  },
  updateCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  updateCardIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updateCardTag: {
    fontSize: 10.5,
    fontWeight: '800',
    color: COLORS.primary,
    letterSpacing: 0.4,
  },
  updateCardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.text,
    marginTop: 1,
  },
  versionPillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    flexWrap: 'wrap',
  },
  versionChip: {
    backgroundColor: COLORS.surfaceMuted,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  versionChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  updateChangelog: {
    fontSize: 13,
    color: COLORS.text,
    lineHeight: 19,
    marginTop: 10,
    backgroundColor: '#F8FAFC',
    padding: 10,
    borderRadius: 10,
  },
  progressBox: {
    marginTop: 10,
  },
  progressTrack: {
    height: 7,
    backgroundColor: COLORS.border,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 999,
  },
  progressLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  progressStage: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.primary,
  },
  autoUpdateBtn: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    paddingVertical: 12,
    borderRadius: 12,
  },
  autoUpdateBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
  updateCardMeta: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 8,
    textAlign: 'right',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 110,
    backgroundColor: COLORS.bg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.text,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    justifyContent: 'center',
    padding: 16,
  },
  modalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 18,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  modalTitle: {
    fontSize: 16.5,
    fontWeight: '800',
    color: COLORS.text,
  },
  modalDesc: {
    fontSize: 12.5,
    color: COLORS.textSecondary,
    lineHeight: 18,
    marginBottom: 10,
  },
  inputLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: COLORS.text,
    marginTop: 10,
    marginBottom: 5,
  },
  modalInput: {
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
    color: COLORS.text,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  switchTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.text,
  },
  switchSub: {
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  modalBtnRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 16,
  },
  cancelBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceMuted,
  },
  cancelBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  confirmBtn: {
    flex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
  },
  confirmBtnText: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});
