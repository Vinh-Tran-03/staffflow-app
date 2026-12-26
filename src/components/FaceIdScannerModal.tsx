import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  StyleSheet,
  Animated,
  Easing,
  Platform,
  ActivityIndicator,
  useWindowDimensions,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';

interface Props {
  visible: boolean;
  title: string;
  subtitle?: string;
  actionLabel?: string;
  onCapture: (imageUri: string) => Promise<{ ok: boolean; message: string }>;
  onClose: () => void;
}

const TICK_COUNT = 36;
const CIRCLE_SIZE = 246;
const RING_RADIUS = 136;

export function FaceIdScannerModal({
  visible,
  title,
  subtitle = 'Giữ thẳng khuôn mặt trong vòng tròn quét FaceNet512',
  actionLabel = 'Quét khuôn mặt ngay',
  onCapture,
  onClose,
}: Props) {
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const circleDim = isLandscape
    ? Math.max(150, Math.min(200, Math.floor(height * 0.44)))
    : CIRCLE_SIZE;
  const ringRad = Math.round(circleDim / 2 + 13);

  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);
  const webVideoRef = useRef<HTMLVideoElement | null>(null);
  const webStreamRef = useRef<MediaStream | null>(null);
  const webFileInputRef = useRef<HTMLInputElement | null>(null);

  const [phase, setPhase] = useState<'ready' | 'scanning' | 'success' | 'error'>('ready');
  const [statusMsg, setStatusMsg] = useState(subtitle);
  const [activeTicks, setActiveTicks] = useState(0);
  const [webCamReady, setWebCamReady] = useState(false);

  const scanAnim = useRef(new Animated.Value(0)).current;
  const pulseAnim = useRef(new Animated.Value(1)).current;

  // Continuous smooth TrueDepth laser sweep animation
  useEffect(() => {
    if (!visible) return;
    setPhase('ready');
    setStatusMsg(subtitle);
    setActiveTicks(0);

    const sweep = Animated.loop(
      Animated.sequence([
        Animated.timing(scanAnim, {
          toValue: 1,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(scanAnim, {
          toValue: 0,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.06,
          duration: 900,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          useNativeDriver: true,
        }),
      ])
    );
    sweep.start();
    pulse.start();

    return () => {
      sweep.stop();
      pulse.stop();
    };
  }, [visible, subtitle, scanAnim, pulseAnim]);

  // Request camera permission on Native or open getUserMedia on Web
  useEffect(() => {
    if (!visible) {
      if (webStreamRef.current) {
        webStreamRef.current.getTracks().forEach((t) => t.stop());
        webStreamRef.current = null;
      }
      setWebCamReady(false);
      return;
    }

    if (Platform.OS !== 'web') {
      if (!permission?.granted) {
        void requestPermission();
      }
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 } },
            audio: false,
          });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          webStreamRef.current = stream;
          setWebCamReady(true);
          setTimeout(() => {
            if (webVideoRef.current) {
              webVideoRef.current.srcObject = stream;
              void webVideoRef.current.play().catch(() => {});
            }
          }, 80);
        }
      } catch {
        setWebCamReady(false);
      }
    })();

    return () => {
      cancelled = true;
      if (webStreamRef.current) {
        webStreamRef.current.getTracks().forEach((t) => t.stop());
        webStreamRef.current = null;
      }
    };
  }, [visible, permission?.granted, requestPermission]);

  // Animate radial Face ID ticks filling smoothly during scanning
  useEffect(() => {
    if (phase !== 'scanning') return;
    setActiveTicks(4);
    const interval = setInterval(() => {
      setActiveTicks((prev) => (prev >= TICK_COUNT - 2 ? TICK_COUNT - 2 : prev + 3));
    }, 85);
    return () => clearInterval(interval);
  }, [phase]);

  const runVerificationWithUri = async (uri: string) => {
    setPhase('scanning');
    setStatusMsg('Đang trích xuất & đối chiếu vector FaceNet512...');
    try {
      const result = await onCapture(uri);
      if (result.ok) {
        setActiveTicks(TICK_COUNT);
        setPhase('success');
        setStatusMsg(result.message);
        setTimeout(() => {
          onClose();
        }, 780);
      } else {
        setActiveTicks(TICK_COUNT);
        setPhase('error');
        setStatusMsg(result.message);
      }
    } catch (err: unknown) {
      setActiveTicks(TICK_COUNT);
      setPhase('error');
      setStatusMsg(err instanceof Error ? err.message : 'Xác thực khuôn mặt thất bại.');
    }
  };

  const handleTriggerScan = async () => {
    if (phase === 'scanning' || phase === 'success') return;

    if (Platform.OS === 'web') {
      if (webVideoRef.current && webCamReady && webVideoRef.current.videoWidth > 0) {
        const video = webVideoRef.current;
        const canvas = document.createElement('canvas');
        const size = Math.min(video.videoWidth, video.videoHeight, 360);
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const sx = (video.videoWidth - size) / 2;
          const sy = (video.videoHeight - size) / 2;
          ctx.drawImage(video, sx, sy, size, size, 0, 0, size, size);
          const dataUri = canvas.toDataURL('image/jpeg', 0.82);
          await runVerificationWithUri(dataUri);
          return;
        }
      }
      // Fallback file/camera picker on browsers that restrict live webcam
      webFileInputRef.current?.click();
      return;
    }

    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setPhase('error');
        setStatusMsg('Vui lòng cấp quyền Camera để sử dụng Face ID.');
        return;
      }
    }

    setPhase('scanning');
    setStatusMsg('Đang quét khuôn mặt TrueDepth...');
    try {
      const photo = await cameraRef.current?.takePictureAsync({
        quality: 0.75,
        skipProcessing: false,
      });
      if (!photo?.uri) {
        throw new Error('Không chụp được ảnh từ camera trước.');
      }
      await runVerificationWithUri(photo.uri);
    } catch (err: unknown) {
      setPhase('error');
      setStatusMsg(err instanceof Error ? err.message : 'Không thể chụp ảnh khuôn mặt.');
    }
  };

  const sweepTranslateY = scanAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [-circleDim / 2 + 12, circleDim / 2 - 12],
  });

  const islandColor =
    phase === 'success'
      ? '#30D158'
      : phase === 'error'
      ? '#FF453A'
      : phase === 'scanning'
      ? '#38BDF8'
      : '#60A5FA';

  const islandLabel =
    phase === 'success'
      ? 'Face ID • Đã xác thực'
      : phase === 'error'
      ? 'Face ID • Không khớp'
      : phase === 'scanning'
      ? 'Face ID • Đang nhận diện'
      : 'Face ID • FaceNet512';

  return (
    <Modal visible={visible} animationType="fade" transparent={false} onRequestClose={onClose}>
      <View style={styles.root}>
        {/* Top Dynamic Island (iPhone 17 Pro Max style) */}
        <View style={styles.topRow}>
          <View style={styles.dynamicIsland}>
            <Animated.View
              style={[
                styles.islandDot,
                { backgroundColor: islandColor, transform: [{ scale: pulseAnim }] },
              ]}
            />
            <Text style={styles.islandText}>{islandLabel}</Text>
            {phase === 'scanning' ? (
              <ActivityIndicator size="small" color="#38BDF8" style={{ marginLeft: 4 }} />
            ) : phase === 'success' ? (
              <Ionicons name="checkmark-circle" size={16} color="#30D158" />
            ) : phase === 'error' ? (
              <Ionicons name="close-circle" size={16} color="#FF453A" />
            ) : (
              <Ionicons name="scan-outline" size={15} color="#94A3B8" />
            )}
          </View>

          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Ionicons name="close" size={22} color="#E2E8F0" />
          </TouchableOpacity>
        </View>

        <View style={styles.titleBlock}>
          <Text style={styles.title}>{title}</Text>
          <Text
            style={[
              styles.subtitle,
              phase === 'success' && { color: '#4ADE80' },
              phase === 'error' && { color: '#F87171' },
            ]}
          >
            {statusMsg}
          </Text>
        </View>

        {/* Center TrueDepth Circular Face ID Scanner with 36 Radial Ticks */}
        <View style={styles.scannerStage}>
          <View
            style={[
              styles.ringContainer,
              { width: ringRad * 2, height: ringRad * 2 },
            ]}
          >
            {Array.from({ length: TICK_COUNT }).map((_, idx) => {
              const angleDeg = (idx * 360) / TICK_COUNT - 90;
              const rad = (angleDeg * Math.PI) / 180;
              const cx = ringRad + Math.cos(rad) * ringRad;
              const cy = ringRad + Math.sin(rad) * ringRad;
              const lit =
                phase === 'success' ||
                phase === 'error' ||
                (phase === 'scanning' && idx < activeTicks);
              const tickColor =
                phase === 'success'
                  ? '#30D158'
                  : phase === 'error'
                  ? '#FF453A'
                  : lit
                  ? '#38BDF8'
                  : 'rgba(148, 163, 184, 0.28)';

              return (
                <View
                  key={idx}
                  style={[
                    styles.radialTick,
                    {
                      left: cx - 2,
                      top: cy - 8,
                      backgroundColor: tickColor,
                      height: lit ? 17 : 12,
                      transform: [{ rotate: `${angleDeg + 90}deg` }],
                    },
                  ]}
                />
              );
            })}

            {/* Circular Camera Viewport */}
            <View
              style={[
                styles.circleViewport,
                {
                  width: circleDim,
                  height: circleDim,
                  borderRadius: circleDim / 2,
                },
                phase === 'success' && { borderColor: '#30D158' },
                phase === 'error' && { borderColor: '#FF453A' },
              ]}
            >
              {Platform.OS === 'web' ? (
                webCamReady ? (
                  React.createElement('video', {
                    ref: webVideoRef,
                    autoPlay: true,
                    playsInline: true,
                    muted: true,
                    style: {
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      transform: 'scaleX(-1)',
                    },
                  })
                ) : (
                  <View style={styles.camFallback}>
                    <Ionicons name="person-circle-outline" size={84} color="#38BDF8" />
                    <Text style={styles.camFallbackText}>Bấm nút bên dưới để chụp khuôn mặt</Text>
                  </View>
                )
              ) : permission?.granted ? (
                <CameraView
                  ref={cameraRef}
                  style={StyleSheet.absoluteFill}
                  facing="front"
                />
              ) : (
                <View style={styles.camFallback}>
                  <Ionicons name="camera-outline" size={56} color="#64748B" />
                  <Text style={styles.camFallbackText}>Đang chờ cấp quyền Camera...</Text>
                </View>
              )}

              {/* Subtle Face Alignment Reticle Corners */}
              <View style={styles.reticleOverlay} pointerEvents="none">
                <View style={[styles.corner, styles.cornerTL]} />
                <View style={[styles.corner, styles.cornerTR]} />
                <View style={[styles.corner, styles.cornerBL]} />
                <View style={[styles.corner, styles.cornerBR]} />

                {/* TrueDepth Laser Scan Line */}
                {(phase === 'ready' || phase === 'scanning') ? (
                  <Animated.View
                    style={[
                      styles.laserLine,
                      { transform: [{ translateY: sweepTranslateY }] },
                    ]}
                  />
                ) : null}

                {/* Success / Error Icon Overlay */}
                {phase === 'success' ? (
                  <View style={styles.resultBadgeOk}>
                    <Ionicons name="checkmark" size={56} color="#FFFFFF" />
                  </View>
                ) : phase === 'error' ? (
                  <View style={styles.resultBadgeErr}>
                    <Ionicons name="close" size={52} color="#FFFFFF" />
                  </View>
                ) : null}
              </View>
            </View>
          </View>
        </View>

        {/* Hidden Web File/Camera Input Fallback */}
        {Platform.OS === 'web'
          ? React.createElement('input', {
              ref: webFileInputRef,
              type: 'file',
              accept: 'image/*',
              capture: 'user',
              style: { display: 'none' },
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  if (typeof reader.result === 'string') {
                    void runVerificationWithUri(reader.result);
                  }
                };
                reader.readAsDataURL(file);
                e.target.value = '';
              },
            })
          : null}

        {/* Bottom Glass Action Bar */}
        <View style={styles.bottomArea}>
          <TouchableOpacity
            style={[
              styles.scanActionBtn,
              phase === 'success' && { backgroundColor: '#30D158' },
              phase === 'error' && { backgroundColor: '#2563EB' },
              phase === 'scanning' && { opacity: 0.7 },
            ]}
            onPress={handleTriggerScan}
            disabled={phase === 'scanning' || phase === 'success'}
          >
            {phase === 'scanning' ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Ionicons
                name={phase === 'error' ? 'refresh-outline' : 'scan-outline'}
                size={20}
                color="#FFFFFF"
              />
            )}
            <Text style={styles.scanActionText}>
              {phase === 'scanning'
                ? 'Đang quét FaceNet512...'
                : phase === 'success'
                ? 'Xác thực thành công!'
                : phase === 'error'
                ? 'Thử quét khuôn mặt lại'
                : actionLabel}
            </Text>
          </TouchableOpacity>

          <Text style={styles.footerHint}>
            Công nghệ đối chiếu vector 512 chiều FaceNet512 • Bảo mật trực tiếp trên Firebase
          </Text>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#050814',
    paddingTop: Platform.OS === 'ios' ? 52 : 28,
    paddingBottom: 32,
    paddingHorizontal: 20,
    justifyContent: 'space-between',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  dynamicIsland: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#000000',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: '#27272A',
    shadowColor: '#38BDF8',
    shadowOpacity: 0.25,
    shadowRadius: 14,
    elevation: 8,
  },
  islandDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  islandText: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
  closeBtn: {
    position: 'absolute',
    right: 0,
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    alignItems: 'center',
    marginTop: 18,
    paddingHorizontal: 12,
  },
  title: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  subtitle: {
    color: '#94A3B8',
    fontSize: 13.5,
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 19,
  },
  scannerStage: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
  },
  ringContainer: {
    width: RING_RADIUS * 2,
    height: RING_RADIUS * 2,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  radialTick: {
    position: 'absolute',
    width: 4,
    borderRadius: 2,
  },
  circleViewport: {
    width: CIRCLE_SIZE,
    height: CIRCLE_SIZE,
    borderRadius: CIRCLE_SIZE / 2,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
    borderWidth: 2.5,
    borderColor: 'rgba(56, 189, 248, 0.45)',
    position: 'relative',
  },
  camFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    gap: 8,
  },
  camFallbackText: {
    color: '#94A3B8',
    fontSize: 12.5,
    textAlign: 'center',
  },
  reticleOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  corner: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderColor: 'rgba(255,255,255,0.6)',
  },
  cornerTL: { top: 38, left: 38, borderTopWidth: 2.5, borderLeftWidth: 2.5, borderTopLeftRadius: 8 },
  cornerTR: { top: 38, right: 38, borderTopWidth: 2.5, borderRightWidth: 2.5, borderTopRightRadius: 8 },
  cornerBL: { bottom: 38, left: 38, borderBottomWidth: 2.5, borderLeftWidth: 2.5, borderBottomLeftRadius: 8 },
  cornerBR: { bottom: 38, right: 38, borderBottomWidth: 2.5, borderRightWidth: 2.5, borderBottomRightRadius: 8 },
  laserLine: {
    width: '86%',
    height: 2.5,
    backgroundColor: '#38BDF8',
    shadowColor: '#38BDF8',
    shadowOpacity: 0.95,
    shadowRadius: 10,
    elevation: 6,
  },
  resultBadgeOk: {
    width: 92,
    height: 92,
    borderRadius: 46,
    backgroundColor: 'rgba(48, 209, 88, 0.88)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultBadgeErr: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: 'rgba(255, 69, 58, 0.88)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomArea: {
    gap: 12,
    alignItems: 'center',
  },
  scanActionBtn: {
    width: '100%',
    maxWidth: 340,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#1D4ED8',
    paddingVertical: 15,
    borderRadius: 16,
  },
  scanActionText: {
    color: '#FFFFFF',
    fontSize: 15.5,
    fontWeight: '800',
  },
  footerHint: {
    color: '#64748B',
    fontSize: 11.5,
    textAlign: 'center',
  },
});
