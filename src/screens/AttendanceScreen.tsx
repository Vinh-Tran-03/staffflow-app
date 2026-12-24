import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Modal,
  TextInput,
  Alert,
  Platform,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, COLLECTIONS } from '../config/firebase';
import {
  AttendanceAdjustment,
  AttendanceRecord,
  AttendanceStatus,
  BiometricProfile,
  DailySchedule,
  EmployeeProfile,
} from '../types/models';
import {
  checkInShift,
  checkOutShift,
  managerAdjustAttendance,
  requestAttendanceAdjustment,
  reviewAttendanceAdjustment,
  subscribeAdjustments,
  subscribeAttendanceByDate,
  subscribeAttendanceByMonth,
} from '../services/attendanceService';
import {
  enrollEmployeeFace,
  enrollEmployeeFingerprint,
  subscribeBiometricProfile,
  verifyEmployeeFace,
  verifyEmployeeFingerprint,
} from '../services/biometricService';
import { subscribeEmployees } from '../services/authService';
import { resolveScheduleDisplayImage } from '../services/scheduleService';
import { COLORS, SHADOWS } from '../theme/colors';
import { AttendanceStatusBadge } from '../components/StatusBadge';
import { FaceIdScannerModal } from '../components/FaceIdScannerModal';
import { ScheduleImageViewerModal } from '../components/ScheduleImageViewerModal';
import {
  formatDisplayDate,
  formatMinutesToHours,
  formatVnDate,
  formatVnTime,
  getWeekDates,
  shiftDateByDays,
} from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

interface Props {
  selectedDate: string;
  onChangeDate: (date: string) => void;
}

export function AttendanceScreen({ selectedDate, onChangeDate }: Props) {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';

  const [viewMode, setViewMode] = useState<'day' | 'week' | 'month'>('day');
  const [dayRecords, setDayRecords] = useState<AttendanceRecord[]>([]);
  const [monthRecords, setMonthRecords] = useState<AttendanceRecord[]>([]);
  const [adjustments, setAdjustments] = useState<AttendanceAdjustment[]>([]);
  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);

  // Manager filters
  const [statusFilter, setStatusFilter] = useState<'all' | AttendanceStatus>('all');
  const [searchText, setSearchText] = useState('');

  // Modal state for adjustment (Employee request OR Manager direct adjust)
  const [adjustModalRec, setAdjustModalRec] = useState<AttendanceRecord | null>(null);
  const [adjCheckIn, setAdjCheckIn] = useState('');
  const [adjCheckOut, setAdjCheckOut] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Biometric (FaceNet512 + Fingerprint) state
  const [biometricProfile, setBiometricProfile] = useState<BiometricProfile | null>(null);
  const [bioBusy, setBioBusy] = useState(false);
  const [punchModal, setPunchModal] = useState<{
    rec: AttendanceRecord;
    action: 'in' | 'out';
  } | null>(null);
  const [faceScanMode, setFaceScanMode] = useState<
    | null
    | { kind: 'enroll' }
    | { kind: 'punch'; rec: AttendanceRecord; action: 'in' | 'out' }
  >(null);
  const [publishedSchedule, setPublishedSchedule] = useState<DailySchedule | null>(null);
  const [scheduleImgViewerOpen, setScheduleImgViewerOpen] = useState(false);

  const selectedMonth = selectedDate.slice(0, 7);

  useEffect(() => {
    if (!session) return;
    const empFilter = isManager ? null : session.employee.id;
    const unsubDay = subscribeAttendanceByDate(selectedDate, empFilter, setDayRecords);
    const unsubMonth =
      viewMode !== 'day'
        ? subscribeAttendanceByMonth(selectedMonth, empFilter, setMonthRecords)
        : () => {};
    const unsubAdj = subscribeAdjustments(empFilter, setAdjustments);
    const unsubEmp = isManager ? subscribeEmployees(setEmployees) : () => {};
    const unsubBio = subscribeBiometricProfile(session.employee.id, setBiometricProfile);
    const unsubSched = onSnapshot(
      doc(db, COLLECTIONS.SCHEDULES, selectedDate),
      (snap) => {
        setPublishedSchedule(snap.exists() ? (snap.data() as DailySchedule) : null);
      },
      () => setPublishedSchedule(null)
    );
    return () => {
      unsubDay();
      unsubMonth();
      unsubAdj();
      unsubEmp();
      unsubBio();
      unsubSched();
    };
  }, [session, isManager, selectedDate, selectedMonth, viewMode]);

  const activeRecords = useMemo(() => {
    if (viewMode === 'day') return dayRecords;
    if (viewMode === 'week') {
      const weekSet = new Set(getWeekDates(selectedDate));
      return monthRecords.filter((r) => weekSet.has(r.date));
    }
    return monthRecords;
  }, [viewMode, dayRecords, monthRecords, selectedDate]);

  const filteredRecords = useMemo(() => {
    return activeRecords.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        const match =
          r.employeeName.toLowerCase().includes(q) ||
          r.employeeCode.toLowerCase().includes(q) ||
          r.position.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [activeRecords, statusFilter, searchText]);

  const stats = useMemo(() => {
    const nonOff = dayRecords.filter((r) => !r.isOff);
    return {
      total: nonOff.length,
      checkedIn: nonOff.filter((r) => r.checkInAt && !r.checkOutAt).length,
      checkedOut: nonOff.filter((r) => r.checkInAt && r.checkOutAt).length,
      notStarted: nonOff.filter((r) => !r.checkInAt && r.status === 'not_started').length,
      alerts: nonOff.filter(
        (r) => r.status === 'late' || r.status === 'missing_punch' || r.status === 'early_leave'
      ).length,
    };
  }, [dayRecords]);

  const pendingAdjustments = useMemo(
    () => adjustments.filter((a) => a.status === 'pending'),
    [adjustments]
  );

  const applyOptimisticRecord = (updated: AttendanceRecord) => {
    setDayRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    setMonthRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const handleEnrollFace = () => {
    setFaceScanMode({ kind: 'enroll' });
  };

  const handleEnrollFingerprint = async () => {
    if (!session) return;
    setBioBusy(true);
    try {
      await enrollEmployeeFingerprint(session);
      showAlert(
        'Đăng ký vân tay thành công',
        'Đã liên kết dữ liệu vân tay của bạn với hệ thống chấm công.'
      );
    } catch (err: unknown) {
      showAlert('Lỗi đăng ký vân tay', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setBioBusy(false);
    }
  };

  const executeVerifiedPunch = async (
    method: 'facenet512' | 'fingerprint'
  ) => {
    if (!session || !punchModal) return;
    const { rec, action } = punchModal;

    if (method === 'facenet512') {
      setPunchModal(null);
      setFaceScanMode({ kind: 'punch', rec, action });
      return;
    }

    setBioBusy(true);
    setBusyId(rec.id);
    try {
      const verifyRes = await verifyEmployeeFingerprint(session.employee.id);
      if (!verifyRes.matched) {
        showAlert('Xác thực vân tay thất bại', verifyRes.message);
        return;
      }

      const updated =
        action === 'in'
          ? await checkInShift(rec, session, { method: 'fingerprint', score: null })
          : await checkOutShift(rec, session, { method: 'fingerprint', score: null });
      applyOptimisticRecord(updated);
      setPunchModal(null);
      showAlert(
        action === 'in' ? 'Chấm công vào ca thành công' : 'Chấm công ra ca thành công',
        'Đã xác thực vân tay trùng khớp hệ thống.'
      );
    } catch (err: unknown) {
      showAlert(
        action === 'in' ? 'Không thể vào ca' : 'Không thể ra ca',
        err instanceof Error ? err.message : 'Lỗi chấm công'
      );
    } finally {
      setBioBusy(false);
      setBusyId(null);
    }
  };

  const handleCheckIn = (rec: AttendanceRecord) => {
    setPunchModal({ rec, action: 'in' });
  };

  const handleCheckOut = (rec: AttendanceRecord) => {
    setPunchModal({ rec, action: 'out' });
  };

  const openAdjustModal = (rec: AttendanceRecord) => {
    setAdjustModalRec(rec);
    setAdjCheckIn(rec.checkInAt ? formatVnTime(rec.checkInAt) : rec.scheduledStart);
    setAdjCheckOut(rec.checkOutAt ? formatVnTime(rec.checkOutAt) : rec.scheduledEnd);
    setAdjReason('');
  };

  const submitAdjustment = async () => {
    if (!session || !adjustModalRec) return;
    try {
      if (isManager) {
        await managerAdjustAttendance({
          actor: session,
          record: adjustModalRec,
          checkInHHmm: adjCheckIn.trim() || null,
          checkOutHHmm: adjCheckOut.trim() || null,
          reason: adjReason,
        });
        showAlert('Thành công', 'Đã điều chỉnh công và lưu nhật ký.');
      } else {
        await requestAttendanceAdjustment({
          actor: session,
          record: adjustModalRec,
          requestedCheckIn: adjCheckIn.trim() || null,
          requestedCheckOut: adjCheckOut.trim() || null,
          reason: adjReason,
        });
        showAlert('Đã gửi yêu cầu', 'Yêu cầu điều chỉnh công đã được gửi đến quản lý.');
      }
      setAdjustModalRec(null);
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể thực hiện');
    }
  };

  const handleReviewAdjustment = async (adj: AttendanceAdjustment, approve: boolean) => {
    if (!session) return;
    const emp = employees.find((e) => e.id === adj.employeeId);
    try {
      await reviewAttendanceAdjustment({
        actor: session,
        adjustment: adj,
        approve,
        reviewNote: approve ? 'Đã xác nhận điều chỉnh' : 'Từ chối yêu cầu',
        employeeUserId: emp?.userId,
      });
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể xử lý yêu cầu');
    }
  };

  if (!session) return null;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {/* Header Greeting */}
      <View style={styles.headerCard}>
        <View style={styles.headerTop}>
          <View>
            <Text style={styles.greeting}>Xin chào, {session.employee.fullName}</Text>
            <Text style={styles.subGreeting}>
              {session.employee.employeeCode} • {session.employee.position} •{' '}
              {isManager ? 'Quản lý toàn hệ thống' : 'Tài khoản cá nhân'}
            </Text>
          </View>
          <View style={styles.livePill}>
            <View style={styles.liveDot} />
            <Text style={styles.liveText}>Realtime</Text>
          </View>
        </View>

        {/* Date Selector */}
        <View style={styles.dateBar}>
          <TouchableOpacity
            style={styles.dateNavBtn}
            onPress={() => onChangeDate(shiftDateByDays(selectedDate, -1))}
          >
            <Ionicons name="chevron-back" size={20} color={COLORS.text} />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.dateCenter}
            onPress={() => onChangeDate(formatVnDate())}
          >
            <Ionicons name="calendar-outline" size={16} color={COLORS.primary} />
            <Text style={styles.dateText}>{formatDisplayDate(selectedDate)}</Text>
            {selectedDate !== formatVnDate() ? (
              <Text style={styles.todayChip}>Hôm nay</Text>
            ) : null}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.dateNavBtn}
            onPress={() => onChangeDate(shiftDateByDays(selectedDate, 1))}
          >
            <Ionicons name="chevron-forward" size={20} color={COLORS.text} />
          </TouchableOpacity>
        </View>

        {/* View Mode Switch */}
        <View style={styles.segmentRow}>
          {(['day', 'week', 'month'] as const).map((m) => (
            <TouchableOpacity
              key={m}
              style={[styles.segmentBtn, viewMode === m && styles.segmentBtnActive]}
              onPress={() => setViewMode(m)}
            >
              <Text
                style={[styles.segmentText, viewMode === m && styles.segmentTextActive]}
              >
                {m === 'day' ? 'Theo ngày' : m === 'week' ? 'Theo tuần' : 'Theo tháng'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {/* Quick Tap Button to View Published Schedule Image */}
      {(() => {
        const pubImg =
          publishedSchedule?.status === 'published'
            ? resolveScheduleDisplayImage(publishedSchedule)
            : { uri: null, source: null };
        if (!pubImg.uri) return null;
        return (
          <>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => setScheduleImgViewerOpen(true)}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: COLORS.primaryLight,
                borderWidth: 1,
                borderColor: COLORS.primaryBorder,
                borderRadius: 14,
                paddingHorizontal: 14,
                paddingVertical: 12,
                marginBottom: 12,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                <Ionicons name="image-outline" size={20} color={COLORS.primary} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '800', color: COLORS.primaryDark }}>
                    Xem ảnh lịch đã công bố ({formatDisplayDate(selectedDate)})
                  </Text>
                  <Text style={{ fontSize: 11.5, color: COLORS.textSecondary, marginTop: 1 }}>
                    Nhấn để mở toàn màn hình & phóng to lịch trực toàn đội
                  </Text>
                </View>
              </View>
              <Ionicons name="expand-outline" size={18} color={COLORS.primary} />
            </TouchableOpacity>

            <ScheduleImageViewerModal
              visible={scheduleImgViewerOpen}
              imageUri={pubImg.uri}
              date={selectedDate}
              version={publishedSchedule?.version}
              source={pubImg.source}
              onClose={() => setScheduleImgViewerOpen(false)}
            />
          </>
        );
      })()}

      {/* Biometric Registration Bar (FaceNet512 + Fingerprint) */}
      <View style={styles.bioCard}>
        <View style={styles.bioHeader}>
          <Ionicons name="shield-checkmark-outline" size={18} color={COLORS.primary} />
          <Text style={styles.bioTitle}>Sinh trắc học chấm công (FaceNet512 & Vân tay)</Text>
        </View>
        <Text style={styles.bioSub}>
          Đăng ký khuôn mặt (FaceNet512) hoặc vân tay vào hệ thống để đối chiếu mỗi lần chấm công vào/ra ca.
        </Text>
        <View style={styles.bioBtnRow}>
          <TouchableOpacity
            style={[
              styles.bioBtn,
              biometricProfile?.faceEmbedding ? styles.bioBtnDone : null,
            ]}
            onPress={handleEnrollFace}
            disabled={bioBusy}
          >
            <Ionicons
              name={biometricProfile?.faceEmbedding ? 'checkmark-circle' : 'happy-outline'}
              size={16}
              color={biometricProfile?.faceEmbedding ? COLORS.success : COLORS.primary}
            />
            <Text
              style={[
                styles.bioBtnText,
                biometricProfile?.faceEmbedding && { color: COLORS.successText },
              ]}
            >
              {biometricProfile?.faceEmbedding ? 'Cập nhật Khuôn mặt' : 'Đăng ký Khuôn mặt'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.bioBtn,
              biometricProfile?.fingerprintHash ? styles.bioBtnDone : null,
            ]}
            onPress={handleEnrollFingerprint}
            disabled={bioBusy}
          >
            <Ionicons
              name={biometricProfile?.fingerprintHash ? 'checkmark-circle' : 'finger-print-outline'}
              size={16}
              color={biometricProfile?.fingerprintHash ? COLORS.success : COLORS.primary}
            />
            <Text
              style={[
                styles.bioBtnText,
                biometricProfile?.fingerprintHash && { color: COLORS.successText },
              ]}
            >
              {biometricProfile?.fingerprintHash ? 'Cập nhật Vân tay' : 'Đăng ký Vân tay'}
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Manager KPI Summary */}
      {isManager ? (
        <View style={styles.kpiRow}>
          <View style={[styles.kpiCard, { borderLeftColor: COLORS.primary }]}>
            <Text style={styles.kpiVal}>{stats.total}</Text>
            <Text style={styles.kpiLabel}>Tổng ca ngày</Text>
          </View>
          <View style={[styles.kpiCard, { borderLeftColor: COLORS.info }]}>
            <Text style={styles.kpiVal}>{stats.checkedIn}</Text>
            <Text style={styles.kpiLabel}>Đang làm</Text>
          </View>
          <View style={[styles.kpiCard, { borderLeftColor: COLORS.success }]}>
            <Text style={styles.kpiVal}>{stats.checkedOut}</Text>
            <Text style={styles.kpiLabel}>Đã ra ca</Text>
          </View>
          <View style={[styles.kpiCard, { borderLeftColor: COLORS.danger }]}>
            <Text style={[styles.kpiVal, stats.alerts > 0 && { color: COLORS.danger }]}>
              {stats.alerts}
            </Text>
            <Text style={styles.kpiLabel}>Cảnh báo</Text>
          </View>
        </View>
      ) : null}

      {/* Manager Pending Adjustment Requests */}
      {isManager && pendingAdjustments.length > 0 ? (
        <View style={styles.sectionCard}>
          <Text style={styles.sectionTitle}>
            Yêu cầu điều chỉnh công chờ duyệt ({pendingAdjustments.length})
          </Text>
          {pendingAdjustments.map((adj) => (
            <View key={adj.id} style={styles.adjItem}>
              <View style={{ flex: 1 }}>
                <Text style={styles.adjName}>
                  {adj.employeeCode} • {adj.employeeName} ({formatDisplayDate(adj.date)})
                </Text>
                <Text style={styles.adjMeta}>
                  Đề xuất: Vào {adj.requestedCheckIn ?? '--:--'} • Ra{' '}
                  {adj.requestedCheckOut ?? '--:--'}
                </Text>
                <Text style={styles.adjReason}>Lý do: {adj.reason}</Text>
              </View>
              <View style={styles.adjActions}>
                <TouchableOpacity
                  style={[styles.smallBtn, { backgroundColor: COLORS.success }]}
                  onPress={() => handleReviewAdjustment(adj, true)}
                >
                  <Text style={styles.smallBtnText}>Duyệt</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallBtn, { backgroundColor: COLORS.danger }]}
                  onPress={() => handleReviewAdjustment(adj, false)}
                >
                  <Text style={styles.smallBtnText}>Từ chối</Text>
                </TouchableOpacity>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* Manager Search & Status Filters */}
      {isManager ? (
        <View style={styles.filterBlock}>
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={COLORS.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={searchText}
              onChangeText={setSearchText}
              placeholder="Tìm nhân viên, mã NV, vị trí..."
              placeholderTextColor={COLORS.textMuted}
            />
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
            {(
              [
                ['all', 'Tất cả'],
                ['not_started', 'Chưa vào ca'],
                ['checked_in', 'Đang làm'],
                ['checked_out', 'Đã ra ca'],
                ['late', 'Đi trễ'],
                ['missing_punch', 'Thiếu công'],
                ['off', 'OFF'],
              ] as const
            ).map(([key, label]) => (
              <TouchableOpacity
                key={key}
                style={[styles.chip, statusFilter === key && styles.chipActive]}
                onPress={() => setStatusFilter(key)}
              >
                <Text
                  style={[styles.chipText, statusFilter === key && styles.chipTextActive]}
                >
                  {label}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* Shift List */}
      <Text style={styles.listHeading}>
        {isManager ? 'Tiến độ chấm công nhân viên' : 'Ca làm việc của bạn'} (
        {filteredRecords.length})
      </Text>

      {filteredRecords.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="calendar-clear-outline" size={38} color={COLORS.textMuted} />
          <Text style={styles.emptyTitle}>Chưa có lịch chấm công</Text>
          <Text style={styles.emptySub}>
            {isManager
              ? 'Vào tab "Lịch làm" để tải ảnh lịch, kiểm tra OCR và công bố lịch cho ngày này.'
              : 'Khi quản lý công bố lịch làm việc, các ca của bạn sẽ hiển thị tự động tại đây.'}
          </Text>
        </View>
      ) : (
        filteredRecords.map((rec) => {
          const canSelfPunch = !rec.isOff && rec.employeeId === session.employee.id;
          return (
            <View key={rec.id} style={styles.shiftCard}>
              <View style={styles.shiftHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.shiftEmp}>
                    {rec.employeeCode} • {rec.employeeName}
                  </Text>
                  <Text style={styles.shiftPos}>
                    {rec.position} • {formatDisplayDate(rec.date)}
                    {!rec.isOff ? ` • Ca ${rec.shiftIndex}` : ''}
                  </Text>
                </View>
                <AttendanceStatusBadge status={rec.status} />
              </View>

              {!rec.isOff ? (
                <View style={styles.timeGrid}>
                  <View style={styles.timeBox}>
                    <Text style={styles.timeLabel}>Lịch dự kiến</Text>
                    <Text style={styles.timeVal}>
                      {rec.scheduledStart} – {rec.scheduledEnd}
                      {rec.isOvernight ? ' (+1d)' : ''}
                    </Text>
                    <Text style={styles.timeSub}>
                      {formatMinutesToHours(rec.scheduledMinutes)}
                    </Text>
                  </View>
                  <View style={styles.timeBox}>
                    <Text style={styles.timeLabel}>Thực tế vào / ra</Text>
                    <Text style={styles.timeVal}>
                      {formatVnTime(rec.checkInAt)} – {formatVnTime(rec.checkOutAt)}
                    </Text>
                    <Text style={styles.timeSub}>
                      Thực làm: {formatMinutesToHours(rec.actualMinutes)}
                      {rec.lateMinutes > 0 ? ` • Trễ ${rec.lateMinutes}p` : ''}
                      {rec.earlyLeaveMinutes > 0 ? ` • Sớm ${rec.earlyLeaveMinutes}p` : ''}
                    </Text>
                  </View>
                </View>
              ) : (
                <Text style={styles.offNote}>Ngày nghỉ theo lịch đã công bố (OFF)</Text>
              )}

              {rec.adjustReason ? (
                <View style={styles.adjustNoteBox}>
                  <Ionicons name="create-outline" size={14} color={COLORS.warningText} />
                  <Text style={styles.adjustNoteText}>
                    Điều chỉnh bởi {rec.adjustedByName}: {rec.adjustReason}
                  </Text>
                </View>
              ) : null}

              {!rec.isOff ? (
                <View style={styles.actionRow}>
                  {canSelfPunch && !rec.checkInAt ? (
                    <TouchableOpacity
                      style={[styles.punchBtn, { backgroundColor: COLORS.primary }]}
                      onPress={() => handleCheckIn(rec)}
                      disabled={busyId === rec.id}
                    >
                      <Ionicons name="log-in-outline" size={16} color="#FFFFFF" />
                      <Text style={styles.punchBtnText}>Chấm công vào ca</Text>
                    </TouchableOpacity>
                  ) : null}

                  {canSelfPunch && rec.checkInAt && !rec.checkOutAt ? (
                    <TouchableOpacity
                      style={[styles.punchBtn, { backgroundColor: COLORS.success }]}
                      onPress={() => handleCheckOut(rec)}
                      disabled={busyId === rec.id}
                    >
                      <Ionicons name="log-out-outline" size={16} color="#FFFFFF" />
                      <Text style={styles.punchBtnText}>Chấm công ra ca</Text>
                    </TouchableOpacity>
                  ) : null}

                  <TouchableOpacity
                    style={styles.secondaryBtn}
                    onPress={() => openAdjustModal(rec)}
                  >
                    <Ionicons name="create-outline" size={15} color={COLORS.primary} />
                    <Text style={styles.secondaryBtnText}>
                      {isManager ? 'Điều chỉnh công' : 'Yêu cầu sửa công'}
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null}
            </View>
          );
        })
      )}

      {/* Adjustment Modal */}
      <Modal
        visible={Boolean(adjustModalRec)}
        transparent
        animationType="fade"
        onRequestClose={() => setAdjustModalRec(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {isManager ? 'Điều chỉnh chấm công (lưu vết)' : 'Yêu cầu điều chỉnh công'}
            </Text>
            {adjustModalRec ? (
              <Text style={styles.modalSub}>
                {adjustModalRec.employeeName} • {formatDisplayDate(adjustModalRec.date)} (
                {adjustModalRec.scheduledStart} - {adjustModalRec.scheduledEnd})
              </Text>
            ) : null}

            <Text style={styles.modalLabel}>Giờ vào thực tế (HH:mm)</Text>
            <TextInput
              style={styles.modalInput}
              value={adjCheckIn}
              onChangeText={setAdjCheckIn}
              placeholder="08:00"
            />

            <Text style={styles.modalLabel}>Giờ ra thực tế (HH:mm)</Text>
            <TextInput
              style={styles.modalInput}
              value={adjCheckOut}
              onChangeText={setAdjCheckOut}
              placeholder="17:00"
            />

            <Text style={styles.modalLabel}>Lý do điều chỉnh (bắt buộc)</Text>
            <TextInput
              style={[styles.modalInput, { height: 76, textAlignVertical: 'top' }]}
              value={adjReason}
              onChangeText={setAdjReason}
              placeholder="VD: Quên bấm chấm công vào ca..."
              multiline
            />

            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setAdjustModalRec(null)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalConfirm} onPress={submitAdjustment}>
                <Text style={styles.modalConfirmText}>
                  {isManager ? 'Lưu điều chỉnh' : 'Gửi yêu cầu'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Biometric Punch Verification Modal (FaceNet512 & Fingerprint) */}
      <Modal
        visible={Boolean(punchModal)}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!bioBusy) setPunchModal(null);
        }}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>
              {punchModal?.action === 'in'
                ? 'Xác thực chấm công VÀO CA'
                : 'Xác thực chấm công RA CA'}
            </Text>
            {punchModal ? (
              <Text style={styles.modalSub}>
                Ca {punchModal.rec.scheduledStart} – {punchModal.rec.scheduledEnd} (
                {punchModal.rec.position})
              </Text>
            ) : null}
            <Text style={{ fontSize: 12.5, color: COLORS.textSecondary, marginTop: 8 }}>
              Hệ thống sẽ đối chiếu dữ liệu khuôn mặt (FaceNet512) hoặc vân tay đã lưu trong cơ sở dữ liệu trước khi ghi nhận chấm công.
            </Text>

            <View style={{ marginTop: 14, gap: 10 }}>
              <TouchableOpacity
                style={[styles.bioActionBtn, { backgroundColor: COLORS.primary }, bioBusy && { opacity: 0.65 }]}
                onPress={() => executeVerifiedPunch('facenet512')}
                disabled={bioBusy}
              >
                <Ionicons name="happy-outline" size={20} color="#FFFFFF" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.bioActionTitle}>
                    {bioBusy ? 'Đang đối chiếu...' : 'Chấm công bằng Khuôn mặt (FaceNet512)'}
                  </Text>
                  <Text style={styles.bioActionSub}>
                    {biometricProfile?.faceEmbedding
                      ? 'Đã có dữ liệu FaceNet512 trong hệ thống'
                      : 'Chưa đăng ký khuôn mặt — vui lòng đăng ký trước'}
                  </Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.bioActionBtn, { backgroundColor: '#0F766E' }, bioBusy && { opacity: 0.65 }]}
                onPress={() => executeVerifiedPunch('fingerprint')}
                disabled={bioBusy}
              >
                <Ionicons name="finger-print-outline" size={20} color="#FFFFFF" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.bioActionTitle}>
                    {bioBusy ? 'Đang xác thực...' : 'Chấm công bằng Vân tay'}
                  </Text>
                  <Text style={styles.bioActionSub}>
                    {biometricProfile?.fingerprintHash
                      ? 'Đã liên kết vân tay trong hệ thống'
                      : 'Chưa đăng ký vân tay — vui lòng đăng ký trước'}
                  </Text>
                </View>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={[styles.modalCancel, { marginTop: 14, alignItems: 'center' }]}
              onPress={() => setPunchModal(null)}
              disabled={bioBusy}
            >
              <Text style={styles.modalCancelText}>Đóng</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <FaceIdScannerModal
        visible={Boolean(faceScanMode)}
        title={
          faceScanMode?.kind === 'enroll'
            ? 'Đăng ký khuôn mặt Face ID'
            : faceScanMode?.action === 'in'
            ? 'Face ID • Chấm công VÀO CA'
            : 'Face ID • Chấm công RA CA'
        }
        subtitle={
          faceScanMode?.kind === 'enroll'
            ? 'Đưa khuôn mặt vào vòng tròn TrueDepth để lưu vector FaceNet512'
            : 'Nhìn thẳng vào camera để đối chiếu dữ liệu FaceNet512'
        }
        actionLabel={
          faceScanMode?.kind === 'enroll' ? 'Quét & Lưu khuôn mặt' : 'Quét khuôn mặt chấm công'
        }
        onCapture={async (uri) => {
          if (!faceScanMode) return { ok: false, message: 'Chưa chọn thao tác.' };
          if (faceScanMode.kind === 'enroll') {
            await enrollEmployeeFace(session, uri);
            return {
              ok: true,
              message: 'Đã lưu vector khuôn mặt 512 chiều (FaceNet512) vào hệ thống!',
            };
          }
          const verifyRes = await verifyEmployeeFace(session.employee.id, uri);
          if (!verifyRes.matched) {
            return { ok: false, message: verifyRes.message };
          }
          const updated =
            faceScanMode.action === 'in'
              ? await checkInShift(faceScanMode.rec, session, {
                  method: 'facenet512',
                  score: verifyRes.similarity,
                })
              : await checkOutShift(faceScanMode.rec, session, {
                  method: 'facenet512',
                  score: verifyRes.similarity,
                });
          applyOptimisticRecord(updated);
          return { ok: true, message: verifyRes.message };
        }}
        onClose={() => setFaceScanMode(null)}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, maxWidth: 860, width: '100%', alignSelf: 'center' },
  headerCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' },
  greeting: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  subGreeting: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 3 },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: COLORS.successBg,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: COLORS.success },
  liveText: { fontSize: 11, fontWeight: '700', color: COLORS.successText },
  dateBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    padding: 6,
  },
  dateNavBtn: { padding: 8, borderRadius: 8 },
  dateCenter: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dateText: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  todayChip: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.primary,
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  segmentRow: { flexDirection: 'row', gap: 6, marginTop: 10 },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    alignItems: 'center',
    backgroundColor: COLORS.surfaceMuted,
  },
  segmentBtnActive: { backgroundColor: COLORS.primary },
  segmentText: { fontSize: 13, fontWeight: '600', color: COLORS.textSecondary },
  segmentTextActive: { color: '#FFFFFF' },
  kpiRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 },
  kpiCard: {
    flex: 1,
    minWidth: '45%',
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderLeftWidth: 4,
  },
  kpiVal: { fontSize: 22, fontWeight: '800', color: COLORS.text },
  kpiLabel: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  sectionCard: {
    backgroundColor: COLORS.warningBg,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  sectionTitle: { fontSize: 14, fontWeight: '700', color: COLORS.warningText, marginBottom: 10 },
  adjItem: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    gap: 8,
  },
  adjName: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  adjMeta: { fontSize: 12.5, color: COLORS.primary, marginTop: 2 },
  adjReason: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 2 },
  adjActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  smallBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8 },
  smallBtnText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  filterBlock: { marginBottom: 12, gap: 8 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
    gap: 8,
  },
  searchInput: { flex: 1, fontSize: 14, color: COLORS.text },
  chipRow: { flexDirection: 'row' },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginRight: 8,
  },
  chipActive: { backgroundColor: COLORS.primary, borderColor: COLORS.primary },
  chipText: { fontSize: 12.5, fontWeight: '600', color: COLORS.textSecondary },
  chipTextActive: { color: '#FFFFFF' },
  listHeading: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginBottom: 10 },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginTop: 10 },
  emptySub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 19,
  },
  shiftCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 12,
    ...SHADOWS.card,
  },
  shiftHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
  shiftEmp: { fontSize: 15, fontWeight: '700', color: COLORS.text },
  shiftPos: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 2 },
  timeGrid: { flexDirection: 'row', gap: 10, marginTop: 12 },
  timeBox: {
    flex: 1,
    backgroundColor: COLORS.bg,
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  timeLabel: { fontSize: 11, color: COLORS.textMuted, fontWeight: '600' },
  timeVal: { fontSize: 14, fontWeight: '700', color: COLORS.text, marginTop: 3 },
  timeSub: { fontSize: 11.5, color: COLORS.textSecondary, marginTop: 2 },
  offNote: { fontSize: 13, color: COLORS.textSecondary, marginTop: 10, fontStyle: 'italic' },
  adjustNoteBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.warningBg,
    borderRadius: 8,
    padding: 8,
    marginTop: 10,
  },
  adjustNoteText: { flex: 1, fontSize: 12, color: COLORS.warningText },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  punchBtn: {
    flex: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
  },
  punchBtnText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '700' },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primaryLight,
  },
  secondaryBtnText: { color: COLORS.primary, fontSize: 13, fontWeight: '600' },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 20,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalTitle: { fontSize: 17, fontWeight: '800', color: COLORS.text },
  modalSub: { fontSize: 13, color: COLORS.textSecondary, marginTop: 4, marginBottom: 12 },
  modalLabel: { fontSize: 12.5, fontWeight: '600', color: COLORS.text, marginTop: 10, marginBottom: 4 },
  modalInput: {
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.bg,
  },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  modalCancel: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.surfaceMuted },
  modalCancelText: { color: COLORS.textSecondary, fontWeight: '700' },
  modalConfirm: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.primary },
  modalConfirmText: { color: '#FFFFFF', fontWeight: '700' },
  bioCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  bioHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bioTitle: { fontSize: 14, fontWeight: '800', color: COLORS.text },
  bioSub: { fontSize: 12, color: COLORS.textSecondary, marginTop: 3, lineHeight: 17 },
  bioBtnRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  bioBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
    backgroundColor: COLORS.primaryLight,
  },
  bioBtnDone: {
    backgroundColor: COLORS.successBg,
    borderColor: '#86EFAC',
  },
  bioBtnText: { fontSize: 12, fontWeight: '700', color: COLORS.primary },
  bioActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 13,
    borderRadius: 12,
  },
  bioActionTitle: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800' },
  bioActionSub: { color: 'rgba(255,255,255,0.85)', fontSize: 11.5, marginTop: 2 },
});
