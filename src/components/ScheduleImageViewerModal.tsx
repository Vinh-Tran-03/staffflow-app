import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  Image,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { COLORS } from '../theme/colors';
import { formatDisplayDate } from '../utils/time';

interface Props {
  visible: boolean;
  imageUri: string | null;
  date: string;
  version?: number;
  source?: 'system' | 'external' | null;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;

export function ScheduleImageViewerModal({
  visible,
  imageUri,
  date,
  version,
  source,
  onClose,
}: Props) {
  const { width, height } = useWindowDimensions();
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    if (visible) setZoom(1);
  }, [visible, imageUri]);

  if (!imageUri) return null;

  const baseW = Math.max(300, width - 24);
  const baseH = Math.max(360, height - 180);
  const imgW = Math.round(baseW * zoom);
  const imgH = Math.round(baseH * zoom);

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        {/* Top Bar */}
        <View style={styles.topBar}>
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={1}>
              Ảnh lịch công bố • {formatDisplayDate(date)}
              {version ? ` (v${version})` : ''}
            </Text>
            <Text style={styles.sub}>
              {source === 'system'
                ? 'Ảnh xuất từ hệ thống StaffFlow'
                : 'Ảnh quản lý tải lên'}{' '}
              • Kéo để di chuyển khi phóng to
            </Text>
          </View>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
            <Text style={styles.closeText}>Đóng</Text>
          </TouchableOpacity>
        </View>

        {/* Scrollable & Zoomable Image Canvas */}
        <ScrollView
          style={styles.canvas}
          contentContainerStyle={styles.canvasInner}
          maximumZoomScale={3}
          minimumZoomScale={1}
          showsVerticalScrollIndicator
        >
          <ScrollView
            horizontal
            contentContainerStyle={styles.canvasInner}
            showsHorizontalScrollIndicator
          >
            <Image
              source={{ uri: imageUri }}
              style={{
                width: imgW,
                height: imgH,
                backgroundColor: '#FFFFFF',
                borderRadius: 10,
              }}
              resizeMode="contain"
            />
          </ScrollView>
        </ScrollView>

        {/* Bottom Zoom Controls */}
        <View style={styles.zoomBar}>
          <TouchableOpacity
            style={[styles.zoomBtn, zoom <= MIN_ZOOM && { opacity: 0.45 }]}
            onPress={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - 0.5) * 10) / 10))}
            disabled={zoom <= MIN_ZOOM}
          >
            <Ionicons name="remove-outline" size={20} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity style={styles.zoomResetBtn} onPress={() => setZoom(1)}>
            <Text style={styles.zoomResetText}>{Math.round(zoom * 100)}%</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.zoomBtn, zoom >= MAX_ZOOM && { opacity: 0.45 }]}
            onPress={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + 0.5) * 10) / 10))}
            disabled={zoom >= MAX_ZOOM}
          >
            <Ionicons name="add-outline" size={20} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0B1120',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 12,
    backgroundColor: '#0F172A',
    borderBottomWidth: 1,
    borderBottomColor: '#1E293B',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
  },
  sub: {
    color: '#94A3B8',
    fontSize: 11.5,
    marginTop: 2,
  },
  closeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  closeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  canvas: {
    flex: 1,
  },
  canvasInner: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 12,
  },
  zoomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    backgroundColor: '#0F172A',
    borderTopWidth: 1,
    borderTopColor: '#1E293B',
  },
  zoomBtn: {
    width: 42,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomResetBtn: {
    paddingHorizontal: 16,
    height: 38,
    borderRadius: 10,
    backgroundColor: '#1E293B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  zoomResetText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
});
