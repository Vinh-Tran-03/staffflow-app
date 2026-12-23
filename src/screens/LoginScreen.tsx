import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useAuth } from '../context/AuthContext';
import { FaceIdScannerModal } from '../components/FaceIdScannerModal';
import { COLORS, SHADOWS } from '../theme/colors';
import { getActiveProjectId } from '../config/firebase';

export function LoginScreen() {
  const { signIn, signInWithQr, signInWithFace, signInWithFingerprint, firebaseError } = useAuth();
  const [mode, setMode] = useState<'password' | 'qr'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [qrToken, setQrToken] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [faceModalOpen, setFaceModalOpen] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePasswordLogin = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await signIn(username, password);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Đăng nhập thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleQrLogin = async (tokenOverride?: string) => {
    const token = tokenOverride ?? qrToken;
    setError(null);
    setSubmitting(true);
    try {
      await signInWithQr(token);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Mã QR không hợp lệ.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFingerprintLogin = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await signInWithFingerprint();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Đăng nhập bằng vân tay thất bại.');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleCameraScanner = async () => {
    if (scannerOpen) {
      setScannerOpen(false);
      return;
    }
    if (Platform.OS === 'web') {
      setError('Trình duyệt web không hỗ trợ quét trực tiếp, vui lòng dán mã token QR bên dưới.');
      return;
    }
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        setError('Cần cấp quyền Camera để quét mã QR đăng nhập.');
        return;
      }
    }
    setError(null);
    setScannerOpen(true);
  };

  const rawErr = error || firebaseError;
  const isPerm = rawErr ? /permission|insufficient/i.test(rawErr) : false;
  const displayMsg = isPerm
    ? `Firestore (${getActiveProjectId()}) đang chặn quyền đọc/ghi. Vui lòng kiểm tra Firestore Rules trong Firebase Console.`
    : rawErr;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.brandBlock}>
          <View style={styles.logoCircle}>
            <Ionicons name="calendar-outline" size={34} color="#FFFFFF" />
          </View>
          <Text style={styles.brandTitle}>StaffFlow</Text>
          <Text style={styles.brandSub}>
            Quản lý lịch làm việc, chấm công & báo cáo nhân viên
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.modeTabs}>
            <TouchableOpacity
              style={[styles.modeTab, mode === 'password' && styles.modeTabActive]}
              onPress={() => {
                setMode('password');
                setScannerOpen(false);
                setError(null);
              }}
            >
              <Ionicons
                name="key-outline"
                size={16}
                color={mode === 'password' ? COLORS.primary : COLORS.textSecondary}
              />
              <Text
                style={[
                  styles.modeTabText,
                  mode === 'password' && styles.modeTabTextActive,
                ]}
              >
                Tài khoản
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeTab, mode === 'qr' && styles.modeTabActive]}
              onPress={() => {
                setMode('qr');
                setError(null);
              }}
            >
              <Ionicons
                name="qr-code-outline"
                size={16}
                color={mode === 'qr' ? COLORS.primary : COLORS.textSecondary}
              />
              <Text
                style={[
                  styles.modeTabText,
                  mode === 'qr' && styles.modeTabTextActive,
                ]}
              >
                QR đăng nhập
              </Text>
            </TouchableOpacity>
          </View>

          {displayMsg ? (
            <View style={styles.errorBox}>
              <Ionicons
                name={isPerm ? 'cloud-offline-outline' : 'alert-circle-outline'}
                size={18}
                color={COLORS.danger}
              />
              <Text style={styles.errorText}>{displayMsg}</Text>
            </View>
          ) : null}

          {mode === 'password' ? (
            <View>
              <Text style={styles.label}>Tên đăng nhập</Text>
              <View style={styles.inputRow}>
                <Ionicons name="person-outline" size={18} color={COLORS.textMuted} />
                <TextInput
                  style={styles.input}
                  value={username}
                  onChangeText={setUsername}
                  placeholder="Nhập tên đăng nhập"
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
              </View>

              <Text style={styles.label}>Mật khẩu</Text>
              <View style={styles.inputRow}>
                <Ionicons name="lock-closed-outline" size={18} color={COLORS.textMuted} />
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Nhập mật khẩu"
                  placeholderTextColor={COLORS.textMuted}
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  onSubmitEditing={handlePasswordLogin}
                />
                <TouchableOpacity onPress={() => setShowPassword((v) => !v)}>
                  <Ionicons
                    name={showPassword ? 'eye-off-outline' : 'eye-outline'}
                    size={20}
                    color={COLORS.textSecondary}
                  />
                </TouchableOpacity>
              </View>

              <TouchableOpacity
                style={[styles.primaryBtn, submitting && styles.btnDisabled]}
                onPress={handlePasswordLogin}
                disabled={submitting}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryBtnText}>Đăng nhập</Text>
                )}
              </TouchableOpacity>
            </View>
          ) : (
            <View>
              <Text style={styles.qrGuide}>
                Quét mã QR đăng nhập do quản lý cấp (token bảo mật có thể thu hồi).
              </Text>

              {Platform.OS !== 'web' ? (
                <TouchableOpacity style={styles.scanBtn} onPress={toggleCameraScanner}>
                  <Ionicons
                    name={scannerOpen ? 'close-circle-outline' : 'camera-outline'}
                    size={20}
                    color={scannerOpen ? COLORS.danger : COLORS.primary}
                  />
                  <Text
                    style={[
                      styles.scanBtnText,
                      scannerOpen && { color: COLORS.danger },
                    ]}
                  >
                    {scannerOpen ? 'Đóng khung quét Camera' : 'Mở Camera quét mã QR'}
                  </Text>
                </TouchableOpacity>
              ) : null}

              {/* Partial-screen inline Camera Scanner (occupies only a compact portion of screen) */}
              {scannerOpen ? (
                <View style={styles.inlineScannerBox}>
                  <CameraView
                    style={StyleSheet.absoluteFill}
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={({ data }) => {
                      setScannerOpen(false);
                      setQrToken(data);
                      void handleQrLogin(data);
                    }}
                  />
                  <View style={styles.inlineScannerOverlay}>
                    <View style={styles.inlineScannerFrame} />
                    <Text style={styles.inlineScannerHint}>
                      Đưa mã QR vào khung quét
                    </Text>
                  </View>
                </View>
              ) : null}

              <Text style={styles.label}>Hoặc nhập / dán mã token QR</Text>
              <View style={styles.inputRow}>
                <Ionicons name="qr-code-outline" size={18} color={COLORS.textMuted} />
                <TextInput
                  style={styles.input}
                  value={qrToken}
                  onChangeText={setQrToken}
                  placeholder="SFQR_..."
                  placeholderTextColor={COLORS.textMuted}
                  autoCapitalize="none"
                />
              </View>

              <TouchableOpacity
                style={[styles.primaryBtn, submitting && styles.btnDisabled]}
                onPress={() => handleQrLogin()}
                disabled={submitting}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.primaryBtnText}>Xác thực QR & Đăng nhập</Text>
                )}
              </TouchableOpacity>
            </View>
          )}

          {/* Quick Biometric Login (Face ID FaceNet512 & Fingerprint) */}
          <View style={styles.bioDividerRow}>
            <View style={styles.bioDividerLine} />
            <Text style={styles.bioDividerText}>Hoặc đăng nhập sinh trắc học</Text>
            <View style={styles.bioDividerLine} />
          </View>

          <View style={styles.bioLoginRow}>
            <TouchableOpacity
              style={styles.bioLoginBtn}
              onPress={() => {
                setError(null);
                setFaceModalOpen(true);
              }}
              disabled={submitting}
            >
              <Ionicons name="scan-outline" size={20} color={COLORS.primary} />
              <Text style={styles.bioLoginText}>Face ID (Khuôn mặt)</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.bioLoginBtn, { borderColor: '#99F6E4', backgroundColor: '#F0FDFA' }]}
              onPress={handleFingerprintLogin}
              disabled={submitting}
            >
              <Ionicons name="finger-print-outline" size={20} color="#0F766E" />
              <Text style={[styles.bioLoginText, { color: '#0F766E' }]}>Vân tay</Text>
            </TouchableOpacity>
          </View>
        </View>

        <Text style={styles.footerText}>
          StaffFlow • Đồng bộ thời gian thực qua Firebase Firestore ({getActiveProjectId()})
        </Text>
      </ScrollView>

      <FaceIdScannerModal
        visible={faceModalOpen}
        title="Đăng nhập bằng Face ID"
        subtitle="Nhìn thẳng vào vòng tròn quét TrueDepth (FaceNet512)"
        actionLabel="Quét khuôn mặt để đăng nhập"
        onCapture={async (uri) => {
          try {
            const res = await signInWithFace(uri, username);
            return {
              ok: true,
              message: `Đăng nhập thành công (${Math.round(res.similarity * 100)}%)`,
            };
          } catch (err: unknown) {
            return {
              ok: false,
              message: err instanceof Error ? err.message : 'Khuôn mặt không khớp.',
            };
          }
        }}
        onClose={() => setFaceModalOpen(false)}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 20,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  brandBlock: {
    alignItems: 'center',
    marginBottom: 24,
  },
  logoCircle: {
    width: 68,
    height: 68,
    borderRadius: 20,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
    ...SHADOWS.floating,
  },
  brandTitle: {
    fontSize: 28,
    fontWeight: '800',
    color: COLORS.text,
    letterSpacing: -0.5,
  },
  brandSub: {
    fontSize: 14,
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginTop: 4,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    ...SHADOWS.card,
  },
  modeTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    padding: 4,
    marginBottom: 18,
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 9,
    gap: 6,
  },
  modeTabActive: {
    backgroundColor: COLORS.surface,
    ...SHADOWS.card,
  },
  modeTabText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  modeTabTextActive: {
    color: COLORS.primary,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.text,
    marginBottom: 6,
    marginTop: 10,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 48,
    gap: 8,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: COLORS.text,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    height: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 20,
  },
  btnDisabled: {
    opacity: 0.65,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: COLORS.dangerBg,
    padding: 12,
    borderRadius: 10,
    marginBottom: 10,
  },
  errorText: {
    flex: 1,
    color: COLORS.dangerText,
    fontSize: 13,
    fontWeight: '500',
  },
  qrGuide: {
    fontSize: 13,
    color: COLORS.textSecondary,
    lineHeight: 19,
    marginBottom: 12,
  },
  scanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.primaryLight,
    borderRadius: 12,
    paddingVertical: 11,
    marginBottom: 10,
  },
  scanBtnText: {
    color: COLORS.primary,
    fontSize: 14.5,
    fontWeight: '700',
  },
  inlineScannerBox: {
    height: 230,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#0F172A',
    marginBottom: 10,
    borderWidth: 2,
    borderColor: COLORS.primary,
  },
  inlineScannerOverlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  inlineScannerFrame: {
    width: 150,
    height: 150,
    borderWidth: 2.5,
    borderColor: '#38BDF8',
    borderRadius: 14,
    backgroundColor: 'rgba(56, 189, 248, 0.06)',
  },
  inlineScannerHint: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    backgroundColor: 'rgba(15, 23, 42, 0.68)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  footerText: {
    textAlign: 'center',
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 20,
  },
  bioDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 18,
    marginBottom: 12,
  },
  bioDividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: COLORS.border,
  },
  bioDividerText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  bioLoginRow: {
    flexDirection: 'row',
    gap: 10,
  },
  bioLoginBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primaryLight,
  },
  bioLoginText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: COLORS.primary,
  },
});
