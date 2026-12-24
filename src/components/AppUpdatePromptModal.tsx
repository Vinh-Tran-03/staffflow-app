import React, { useState } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { APP_VERSION } from '../config/appVersion';
import { AppUpdateRelease } from '../types/models';
import { performAutoUpdate } from '../services/appUpdateService';
import { COLORS, SHADOWS } from '../theme/colors';
import { formatVnDateTime } from '../utils/time';

interface Props {
  visible: boolean;
  release: AppUpdateRelease | null;
  canDismiss: boolean;
  onDismiss: () => void;
}

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

export function AppUpdatePromptModal({
  visible,
  release,
  canDismiss,
  onDismiss,
}: Props) {
  const [updating, setUpdating] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [stageText, setStageText] = useState('');

  if (!release) return null;

  const handleStartUpdate = async () => {
    setUpdating(true);
    setProgressPct(5);
    setStageText('Đang chuẩn bị cập nhật...');
    try {
      const res = await performAutoUpdate({
        targetVersion: release.latestVersion,
        downloadUrl: release.downloadUrl,
        iosUrl: release.iosUrl,
        webUrl: release.webUrl,
        onProgress: (pct, stage) => {
          setProgressPct(pct);
          setStageText(stage);
        },
      });
      if (Platform.OS !== 'web') {
        showAlert('Tiến trình cập nhật', res.message);
      }
    } catch (err: unknown) {
      showAlert(
        'Không thể tự động cập nhật',
        err instanceof Error ? err.message : 'Vui lòng thử lại hoặc kiểm tra kết nối mạng.'
      );
    } finally {
      setUpdating(false);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (canDismiss && !updating) onDismiss();
      }}
    >
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <Ionicons name="cloud-download" size={32} color="#FFFFFF" />
          </View>

          <View style={styles.badge}>
            <Text style={styles.badgeText}>
              {release.forceUpdate
                ? 'YÊU CẦU CẬP NHẬT TOÀN BỘ'
                : 'PHIÊN BẢN MỚI SẴN SÀNG'}
            </Text>
          </View>

          <Text style={styles.title}>
            StaffFlow v{release.latestVersion} đã phát hành
          </Text>

          <View style={styles.versionCompare}>
            <View style={styles.verBox}>
              <Text style={styles.verLabel}>Trên máy hiện tại</Text>
              <Text style={[styles.verValue, { color: COLORS.danger }]}>
                v{APP_VERSION}
              </Text>
            </View>
            <Ionicons name="arrow-forward" size={20} color={COLORS.primary} />
            <View style={styles.verBox}>
              <Text style={styles.verLabel}>Phiên bản mới</Text>
              <Text style={[styles.verValue, { color: COLORS.success }]}>
                v{release.latestVersion}
              </Text>
            </View>
          </View>

          <View style={styles.notesBox}>
            <Text style={styles.notesLabel}>Nội dung cập nhật:</Text>
            <Text style={styles.notesText}>{release.changelog}</Text>
            <Text style={styles.metaText}>
              Gửi bởi {release.publishedBy} • {formatVnDateTime(release.publishedAt)}
            </Text>
          </View>

          {updating ? (
            <View style={styles.progressWrap}>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
              </View>
              <View style={styles.progressRow}>
                <ActivityIndicator size="small" color={COLORS.primary} />
                <Text style={styles.progressText}>{stageText}</Text>
              </View>
            </View>
          ) : null}

          <TouchableOpacity
            style={[styles.updateBtn, updating && { opacity: 0.7 }]}
            onPress={handleStartUpdate}
            disabled={updating}
          >
            <Ionicons name="download-outline" size={19} color="#FFFFFF" />
            <Text style={styles.updateBtnText}>
              {updating ? 'Đang tự động cập nhật...' : `Cập nhật ngay lên v${release.latestVersion}`}
            </Text>
          </TouchableOpacity>

          {canDismiss ? (
            <TouchableOpacity
              style={styles.laterBtn}
              onPress={onDismiss}
              disabled={updating}
            >
              <Text style={styles.laterBtnText}>Để sau</Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.forceNote}>
              Quản lý yêu cầu toàn bộ thiết bị nâng cấp lên phiên bản mới để đồng bộ dữ liệu ổn định.
            </Text>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: COLORS.surface,
    borderRadius: 22,
    padding: 22,
    alignItems: 'center',
    ...SHADOWS.card,
  },
  iconWrap: {
    width: 62,
    height: 62,
    borderRadius: 18,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  badge: {
    backgroundColor: COLORS.dangerBg,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
    marginBottom: 8,
  },
  badgeText: {
    color: COLORS.dangerText,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: COLORS.text,
    textAlign: 'center',
  },
  versionCompare: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 14,
    padding: 12,
    marginTop: 14,
    gap: 8,
  },
  verBox: {
    flex: 1,
    alignItems: 'center',
  },
  verLabel: {
    fontSize: 11,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  verValue: {
    fontSize: 17,
    fontWeight: '800',
    marginTop: 2,
  },
  notesBox: {
    width: '100%',
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 12,
    marginTop: 12,
  },
  notesLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.text,
    marginBottom: 4,
  },
  notesText: {
    fontSize: 13,
    color: COLORS.textSecondary,
    lineHeight: 19,
  },
  metaText: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 8,
  },
  progressWrap: {
    width: '100%',
    marginTop: 12,
  },
  progressTrack: {
    height: 8,
    backgroundColor: COLORS.border,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: COLORS.primary,
    borderRadius: 999,
  },
  progressRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 8,
  },
  progressText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: COLORS.primary,
  },
  updateBtn: {
    marginTop: 16,
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: COLORS.primary,
    paddingVertical: 14,
    borderRadius: 14,
  },
  updateBtnText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
  },
  laterBtn: {
    marginTop: 10,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  laterBtnText: {
    color: COLORS.textSecondary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  forceNote: {
    marginTop: 10,
    fontSize: 11.5,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 16,
  },
});
