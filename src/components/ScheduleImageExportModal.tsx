import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Platform,
  ActivityIndicator,
} from 'react-native';
import ViewShot from 'react-native-view-shot';
import * as Sharing from 'expo-sharing';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';
import { ScheduleRow } from '../types/models';
import { formatVietnameseFullDateHeader } from '../services/autoScheduleService';
import { compareByExcelOrder } from '../utils/employeeOrder';
import { COLORS } from '../theme/colors';

interface Props {
  visible: boolean;
  date: string;
  rows: ScheduleRow[];
  title?: string;
  leaderName?: string;
  uncoveredNotes?: string[];
  onSystemImageReady?: (dataUri: string) => void;
  onClose: () => void;
}

export function ScheduleImageExportModal({
  visible,
  date,
  rows,
  title = 'LỊCH TRỰC NHÂN VIÊN " MM " LONG XUYÊN',
  leaderName,
  uncoveredNotes = [],
  onSystemImageReady,
  onClose,
}: Props) {
  const shotRef = useRef<React.ComponentRef<typeof ViewShot> | null>(null);
  const [capturing, setCapturing] = useState(false);

  const ordered = [...rows].sort((a, b) =>
    compareByExcelOrder(
      { employeeCode: a.employeeCode, employeeName: a.employeeName || a.rawName },
      { employeeCode: b.employeeCode, employeeName: b.employeeName || b.rawName }
    )
  );
  const totalHours =
    Math.round(
      ordered.reduce((sum, r) => sum + (r.isOff ? 0 : r.calculatedTotalHours), 0) * 100
    ) / 100;

  const fullDateHeader = formatVietnameseFullDateHeader(date);
  const resolvedLeader = leaderName || ordered[0]?.employeeName || '';

  const captureAndAttachSystemImage = async (openShareSheet: boolean) => {
    if (Platform.OS === 'web') {
      window.print();
      return;
    }
    setCapturing(true);
    try {
      const uri = await shotRef.current?.capture?.();
      if (!uri) throw new Error('Không thể chụp hình ảnh bảng lịch.');

      // Generate compact JPEG base64 copy (fits safely in Firestore < 200KB) so ALL accounts see this image on publish
      try {
        const compact = await ImageManipulator.manipulateAsync(
          uri,
          [{ resize: { width: 960 } }],
          { compress: 0.72, format: ImageManipulator.SaveFormat.JPEG, base64: true }
        );
        if (compact.base64) {
          onSystemImageReady?.(`data:image/jpeg;base64,${compact.base64}`);
        }
      } catch {
        // Non-blocking fallback
      }

      const baseDir =
        LegacyFileSystem.cacheDirectory || LegacyFileSystem.documentDirectory || '';
      const targetUri = `${baseDir}Lich_Truc_${date}.png`;
      await LegacyFileSystem.copyAsync({ from: uri, to: targetUri });

      if (openShareSheet) {
        if (await Sharing.isAvailableAsync()) {
          await Sharing.shareAsync(targetUri, {
            mimeType: 'image/png',
            UTI: 'public.png',
            dialogTitle: `Lưu / Chia sẻ hình ảnh lịch ${date}`,
          });
        } else {
          Alert.alert('Đã lưu hình ảnh', `Tệp ảnh lịch: ${targetUri}`);
        }
      } else {
        Alert.alert(
          'Đã gắn ảnh lịch hệ thống',
          'Ảnh lịch này sẽ được ưu tiên hiển thị cho toàn bộ nhân viên khi bạn nhấn "Công bố lịch".'
        );
        onClose();
      }
    } catch (err: unknown) {
      Alert.alert(
        'Lỗi xuất hình ảnh',
        err instanceof Error ? err.message : 'Không thể tạo hình ảnh lịch'
      );
    } finally {
      setCapturing(false);
    }
  };

  const handleExportImage = () => captureAndAttachSystemImage(true);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        <View style={styles.topBar}>
          <Text style={styles.topTitle}>Xem trước & Xuất ảnh lịch trực</Text>
          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Ionicons name="close" size={22} color={COLORS.text} />
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={styles.scrollBody}>
          <ScrollView horizontal showsHorizontalScrollIndicator>
            <ViewShot
              ref={shotRef}
              options={{ format: 'png', quality: 1.0, result: 'tmpfile' }}
              style={styles.sheetCanvas}
            >
              {/* Title & Date Header matching Khung_Lịch_demo.2026.xlsx */}
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>{title}</Text>
                <Text style={styles.sheetDate}>{fullDateHeader}</Text>
              </View>

              {/* Table Header */}
              <View style={styles.tblHeaderRow}>
                <Text style={[styles.cell, styles.thText, { width: 42, textAlign: 'center' }]}>
                  STT
                </Text>
                <Text style={[styles.cell, styles.thText, { width: 170, textAlign: 'center' }]}>
                  HỌ & TÊN
                </Text>
                <Text style={[styles.cell, styles.thText, { width: 145, textAlign: 'center' }]}>
                  VỊ TRÍ
                </Text>
                <Text style={[styles.cell, styles.thText, { width: 195, textAlign: 'center' }]}>
                  THỜI GIAN
                </Text>
                <Text
                  style={[
                    styles.cell,
                    styles.thText,
                    { width: 78, textAlign: 'center', borderRightWidth: 0 },
                  ]}
                >
                  TỔNG GIỜ
                </Text>
              </View>

              {/* Table Rows */}
              {ordered.map((r, idx) => {
                const isOff = r.isOff;
                return (
                  <View
                    key={r.id}
                    style={[styles.tblRow, isOff && { backgroundColor: '#F8FAFC' }]}
                  >
                    <Text style={[styles.cell, styles.tdText, { width: 42, textAlign: 'center' }]}>
                      {idx + 1}
                    </Text>
                    <Text
                      style={[
                        styles.cell,
                        styles.tdText,
                        { width: 170, fontWeight: '600', textAlign: 'left', paddingHorizontal: 8 },
                      ]}
                    >
                      {r.employeeName || r.rawName}
                    </Text>
                    <Text
                      style={[
                        styles.cell,
                        styles.tdText,
                        {
                          width: 145,
                          textAlign: 'center',
                          fontWeight: '700',
                          color: isOff ? '#94A3B8' : '#0F172A',
                        },
                      ]}
                    >
                      {isOff ? 'OFF' : (r.position || '').toUpperCase()}
                    </Text>
                    <Text
                      style={[
                        styles.cell,
                        styles.tdText,
                        {
                          width: 195,
                          textAlign: 'center',
                          color: isOff ? '#94A3B8' : '#0F172A',
                        },
                      ]}
                    >
                      {isOff ? 'OFF' : r.rawTimeText}
                    </Text>
                    <Text
                      style={[
                        styles.cell,
                        styles.tdText,
                        {
                          width: 78,
                          textAlign: 'center',
                          fontWeight: '700',
                          borderRightWidth: 0,
                          color: isOff ? '#94A3B8' : '#1D4ED8',
                        },
                      ]}
                    >
                      {isOff ? 0 : r.calculatedTotalHours}
                    </Text>
                  </View>
                );
              })}

              {/* TOTAL Row */}
              <View style={styles.totalRow}>
                <Text
                  style={[
                    styles.cell,
                    styles.thText,
                    { width: 552, textAlign: 'center', fontSize: 13 },
                  ]}
                >
                  TOTAL
                </Text>
                <Text
                  style={[
                    styles.cell,
                    styles.thText,
                    { width: 78, textAlign: 'center', borderRightWidth: 0, color: '#DC2626', fontSize: 13 },
                  ]}
                >
                  {totalHours}
                </Text>
              </View>

              {/* Signature Footer matching Khung_Lịch_demo.2026.xlsx */}
              <View style={styles.footerRow}>
                <View style={styles.signCol}>
                  <Text style={styles.signTitle}>LEADER</Text>
                  <Text style={styles.signSub}>(Chữ ký đội trưởng)</Text>
                  <View style={{ height: 42 }} />
                  <Text style={styles.signName}>{resolvedLeader}</Text>
                </View>

                <View style={styles.noteCol}>
                  {uncoveredNotes.length > 0 ? (
                    <Text style={styles.uncoveredText}>
                      {uncoveredNotes.join('\n')}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.signCol}>
                  <Text style={styles.signTitle}>AN NINH XÁC NHẬN</Text>
                  <Text style={styles.signSub}>(Chữ ký An ninh)</Text>
                  <View style={{ height: 42 }} />
                  <Text style={styles.signName}> </Text>
                </View>
              </View>
            </ViewShot>
          </ScrollView>
        </ScrollView>

        <View style={styles.bottomBar}>
          <TouchableOpacity
            style={[styles.cancelBtn, { backgroundColor: '#0F766E' }, capturing && { opacity: 0.7 }]}
            onPress={() => captureAndAttachSystemImage(false)}
            disabled={capturing}
          >
            <Text style={[styles.cancelBtnText, { color: '#FFFFFF' }]}>Gắn ảnh công bố</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.exportBtn, capturing && { opacity: 0.7 }]}
            onPress={handleExportImage}
            disabled={capturing}
          >
            {capturing ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Ionicons name="image-outline" size={18} color="#FFFFFF" />
            )}
            <Text style={styles.exportBtnText}>
              {capturing ? 'Đang tạo ảnh...' : 'Lưu / Chia sẻ (.png)'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  topBar: {
    height: 56,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  topTitle: { fontSize: 16, fontWeight: '800', color: COLORS.text },
  closeBtn: { padding: 6 },
  scrollBody: { padding: 14 },
  sheetCanvas: {
    backgroundColor: '#FFFFFF',
    width: 634,
    borderWidth: 1.5,
    borderColor: '#0F172A',
    paddingBottom: 14,
  },
  sheetHeader: {
    backgroundColor: '#EFF6FF',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: 1.5,
    borderColor: '#0F172A',
    alignItems: 'center',
  },
  sheetTitle: { fontSize: 16, fontWeight: '900', color: '#1E3A8A', textAlign: 'center' },
  sheetDate: { fontSize: 12.5, fontWeight: '700', color: '#0F172A', marginTop: 4, textAlign: 'center' },
  tblHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#DBEAFE',
    borderBottomWidth: 1.5,
    borderColor: '#0F172A',
  },
  tblRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderColor: '#94A3B8',
    backgroundColor: '#FFFFFF',
  },
  totalRow: {
    flexDirection: 'row',
    backgroundColor: '#FEF3C7',
    borderBottomWidth: 1.5,
    borderColor: '#0F172A',
  },
  cell: {
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRightWidth: 1,
    borderColor: '#94A3B8',
  },
  thText: { fontSize: 11.5, fontWeight: '900', color: '#0F172A' },
  tdText: { fontSize: 11.5, color: '#0F172A' },
  footerRow: {
    flexDirection: 'row',
    paddingTop: 12,
    paddingHorizontal: 12,
    justifyContent: 'space-between',
  },
  signCol: { width: 190, alignItems: 'center' },
  noteCol: { flex: 1, paddingHorizontal: 8, justifyContent: 'center' },
  signTitle: { fontSize: 12, fontWeight: '800', color: '#0F172A' },
  signSub: { fontSize: 10.5, fontStyle: 'italic', color: '#475569', marginTop: 2 },
  signName: { fontSize: 12, fontWeight: '800', color: '#0F172A' },
  uncoveredText: { fontSize: 10.5, fontWeight: '700', color: '#DC2626', textAlign: 'center' },
  bottomBar: {
    flexDirection: 'row',
    gap: 10,
    padding: 14,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  cancelBtn: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: COLORS.surfaceMuted,
  },
  cancelBtnText: { fontWeight: '700', color: COLORS.textSecondary },
  exportBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
  },
  exportBtnText: { color: '#FFFFFF', fontWeight: '800', fontSize: 14 },
});
