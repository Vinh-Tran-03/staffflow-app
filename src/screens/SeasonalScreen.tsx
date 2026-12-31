import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Switch,
  Modal,
  Alert,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import {
  EmployeeProfile,
  SeasonalEditRequest,
  SeasonalRegistration,
  SeasonalVisibilityConfig,
} from '../types/models';
import { subscribeEmployees } from '../services/authService';
import {
  findUnregisteredSeasonalEmployees,
  getSeasonalReminderTargetWeek,
  getSelfEditStatus,
  requestSeasonalEdit,
  reviewSeasonalEditRequest,
  runAutoSeasonalReminderIfDue,
  saveSeasonalRegistration,
  saveWeeklySeasonalRegistrations,
  sendSeasonalRegistrationReminders,
  setSeasonalViewAllPermission,
  subscribeSeasonalEditRequests,
  subscribeSeasonalRegistrations,
  subscribeSeasonalVisibilityConfig,
} from '../services/seasonalService';
import { COLORS, SHADOWS } from '../theme/colors';
import { compareByExcelOrder } from '../utils/employeeOrder';
import {
  formatDisplayDate,
  formatVnDate,
  formatVnDateTime,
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

const WEEKDAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

interface Props {
  selectedDate: string;
  onChangeDate: (date: string) => void;
}

export function SeasonalScreen({ selectedDate, onChangeDate }: Props) {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';

  const [mode, setMode] = useState<'day' | 'week'>('day');
  const [managerTab, setManagerTab] = useState<'manage' | 'register'>('manage');
  const [empViewTab, setEmpViewTab] = useState<'mine' | 'team'>('mine');
  const [visibilityCfg, setVisibilityCfg] = useState<SeasonalVisibilityConfig>({
    allowSeasonalViewAll: false,
    updatedBy: '',
    updatedAt: '',
  });
  const [togglingViewAll, setTogglingViewAll] = useState(false);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [autoRemindedNotice, setAutoRemindedNotice] = useState<string | null>(null);
  const [registrations, setRegistrations] = useState<SeasonalRegistration[]>([]);
  const [editRequests, setEditRequests] = useState<SeasonalEditRequest[]>([]);
  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);

  // Employee single-day form
  const [dayTimeText, setDayTimeText] = useState('06:00 - 14:00');
  const [dayIsOff, setDayIsOff] = useState(false);
  const [dayNote, setDayNote] = useState('');

  // Employee weekly draft map: date -> { timeText, isOff }
  const [weekDrafts, setWeekDrafts] = useState<
    Record<string, { timeText: string; isOff: boolean }>
  >({});

  // Request edit modal (after 1-hour lock window)
  const [reqModalReg, setReqModalReg] = useState<SeasonalRegistration | null>(null);
  const [reqTimeText, setReqTimeText] = useState('');
  const [reqIsOff, setReqIsOff] = useState(false);
  const [reqReason, setReqReason] = useState('');
  const [saving, setSaving] = useState(false);

  const weekDates = useMemo(() => getWeekDates(selectedDate), [selectedDate]);
  const reminderInfo = useMemo(() => getSeasonalReminderTargetWeek(), []);
  const unregisteredSeasonal = useMemo(
    () =>
      findUnregisteredSeasonalEmployees(
        employees,
        registrations,
        reminderInfo.targetWeekDates
      ),
    [employees, registrations, reminderInfo]
  );

  useEffect(() => {
    return subscribeSeasonalVisibilityConfig((cfg) => {
      setVisibilityCfg(cfg);
      if (!cfg.allowSeasonalViewAll) {
        setEmpViewTab('mine');
      }
    });
  }, []);

  const canViewAllTeam = isManager || visibilityCfg.allowSeasonalViewAll;

  useEffect(() => {
    if (!session) return;
    const regFilter = canViewAllTeam ? null : session.employee.id;
    const reqFilter = isManager ? null : session.employee.id;
    const unsubReg = subscribeSeasonalRegistrations(regFilter, setRegistrations);
    const unsubReq = subscribeSeasonalEditRequests(reqFilter, setEditRequests);
    const unsubEmp = canViewAllTeam ? subscribeEmployees(setEmployees) : () => {};
    return () => {
      unsubReg();
      unsubReq();
      unsubEmp();
    };
  }, [session, isManager, canViewAllTeam]);

  // Auto-remind unregistered seasonal employees on Thursday (T5) & Friday (T6) for upcoming week
  useEffect(() => {
    if (!session || !isManager || employees.length === 0) return;
    void runAutoSeasonalReminderIfDue({
      actor: session,
      employees,
      registrations,
    })
      .then((res) => {
        if (res.sentCount > 0) {
          setAutoRemindedNotice(
            `Hệ thống đã tự động nhắc ${res.sentCount} NV thời vụ chưa đăng ký lịch tuần ${res.weekLabel}.`
          );
        }
      })
      .catch(() => {});
  }, [session, isManager, employees, registrations]);

  const myRegByDate = useMemo(() => {
    const map = new Map<string, SeasonalRegistration>();
    registrations.forEach((r) => {
      if (r.employeeId === session?.employee.id) {
        map.set(r.date, r);
      }
    });
    return map;
  }, [registrations, session]);

  // Sync single-day form when selectedDate or registrations change
  useEffect(() => {
    const existing = myRegByDate.get(selectedDate);
    if (existing) {
      setDayTimeText(existing.isOff ? '' : existing.timeText);
      setDayIsOff(existing.isOff);
      setDayNote(existing.note || '');
    } else {
      setDayTimeText('06:00 - 14:00');
      setDayIsOff(false);
      setDayNote('');
    }
  }, [selectedDate, myRegByDate]);

  // Sync weekly draft inputs
  useEffect(() => {
    const next: Record<string, { timeText: string; isOff: boolean }> = {};
    weekDates.forEach((d) => {
      const existing = myRegByDate.get(d);
      next[d] = existing
        ? { timeText: existing.isOff ? '' : existing.timeText, isOff: existing.isOff }
        : { timeText: '06:00 - 14:00', isOff: false };
    });
    setWeekDrafts(next);
  }, [weekDates, myRegByDate]);

  if (!session) return null;

  const existingDayReg = myRegByDate.get(selectedDate);
  const dayEditStatus = getSelfEditStatus(existingDayReg);

  const handleSaveDay = async () => {
    setSaving(true);
    try {
      await saveSeasonalRegistration({
        actor: session,
        date: selectedDate,
        timeText: dayTimeText,
        isOff: dayIsOff,
        note: dayNote,
      });
      showAlert(
        'Đăng ký thành công',
        `Đã lưu lịch đăng ký ngày ${formatDisplayDate(selectedDate)}. Bạn có thể tự chỉnh sửa trong vòng 1 giờ kể từ lúc đăng ký.`
      );
    } catch (err: unknown) {
      showAlert('Không thể lưu', err instanceof Error ? err.message : 'Lỗi đăng ký');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveWeek = async () => {
    setSaving(true);
    try {
      const entries = weekDates.map((d) => ({
        date: d,
        timeText: weekDrafts[d]?.timeText || '',
        isOff: Boolean(weekDrafts[d]?.isOff),
      }));
      const res = await saveWeeklySeasonalRegistrations({
        actor: session,
        entries,
        existingMap: myRegByDate,
      });
      showAlert(
        'Đã lưu đăng ký tuần',
        `Đã lưu ${res.saved} ngày.${
          res.lockedSkipped > 0
            ? ` Bỏ qua ${res.lockedSkipped} ngày đã quá hạn 1 giờ (vui lòng gửi yêu cầu sửa).`
            : ''
        }`
      );
    } catch (err: unknown) {
      showAlert('Lỗi đăng ký tuần', err instanceof Error ? err.message : 'Thất bại');
    } finally {
      setSaving(false);
    }
  };

  const openEditRequestModal = (reg: SeasonalRegistration) => {
    setReqModalReg(reg);
    setReqTimeText(reg.isOff ? '06:00 - 14:00' : reg.timeText);
    setReqIsOff(reg.isOff);
    setReqReason('');
  };

  const handleSubmitEditRequest = async () => {
    if (!reqModalReg) return;
    setSaving(true);
    try {
      await requestSeasonalEdit({
        actor: session,
        registration: reqModalReg,
        requestedTimeText: reqTimeText,
        requestedIsOff: reqIsOff,
        reason: reqReason,
      });
      setReqModalReg(null);
      showAlert('Đã gửi yêu cầu', 'Yêu cầu sửa lịch đăng ký đã gửi đến quản lý.');
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể gửi yêu cầu');
    } finally {
      setSaving(false);
    }
  };

  const handleReviewRequest = async (req: SeasonalEditRequest, approve: boolean) => {
    const emp = employees.find((e) => e.id === req.employeeId);
    try {
      await reviewSeasonalEditRequest({
        actor: session,
        request: req,
        approve,
        employeeUserId: emp?.userId,
      });
      showAlert(approve ? 'Đã duyệt' : 'Đã từ chối', `Yêu cầu sửa lịch ngày ${formatDisplayDate(req.date)}.`);
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Thất bại');
    }
  };

  const handleToggleViewAll = async (nextVal: boolean) => {
    setTogglingViewAll(true);
    try {
      await setSeasonalViewAllPermission({
        actor: session,
        allowSeasonalViewAll: nextVal,
      });
    } catch (err: unknown) {
      showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể thay đổi cài đặt');
    } finally {
      setTogglingViewAll(false);
    }
  };

  // ==================== MANAGER VIEW ====================
  const canManagerSelfRegister = isManager && Boolean(session.employee.isSeasonal);

  if (isManager && (!canManagerSelfRegister || managerTab === 'manage')) {
    const seasonalStaff = employees.filter((e) => e.isSeasonal);
    const weekSet = new Set(weekDates);
    const visibleRegs =
      mode === 'day'
        ? registrations.filter((r) => r.date === selectedDate)
        : registrations.filter((r) => weekSet.has(r.date));
    const pendingReqs = editRequests.filter((r) => r.status === 'pending');

    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        {canManagerSelfRegister ? (
          <View style={[styles.modeSwitch, { marginTop: 0, marginBottom: 12 }]}>
            <TouchableOpacity
              style={[styles.modeBtn, managerTab === 'manage' && styles.modeBtnActive]}
              onPress={() => setManagerTab('manage')}
            >
              <Text style={[styles.modeText, managerTab === 'manage' && styles.modeTextActive]}>
                Quản lý NV thời vụ
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeBtn, managerTab === 'register' && styles.modeBtnActive]}
              onPress={() => setManagerTab('register')}
            >
              <Text style={[styles.modeText, managerTab === 'register' && styles.modeTextActive]}>
                Đăng ký lịch của tôi
              </Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.title}>Quản lý Nhân viên thời vụ ({seasonalStaff.length})</Text>
          <Text style={styles.subtitle}>
            Theo dõi thời gian các bạn thời vụ đã đăng ký và duyệt yêu cầu chỉnh sửa sau 1 giờ
          </Text>

          {/* Manager toggle: Allow seasonal staff to view all seasonal registrations (read-only) */}
          <View
            style={{
              marginTop: 12,
              padding: 12,
              borderRadius: 12,
              backgroundColor: visibilityCfg.allowSeasonalViewAll
                ? COLORS.primaryLight
                : COLORS.surfaceMuted,
              borderWidth: 1,
              borderColor: visibilityCfg.allowSeasonalViewAll
                ? COLORS.primaryBorder
                : COLORS.border,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: COLORS.text }}>
                Cho NV thời vụ xem lịch của tất cả NV thời vụ
              </Text>
              <Text style={{ fontSize: 11.5, color: COLORS.textSecondary, marginTop: 2 }}>
                {visibilityCfg.allowSeasonalViewAll
                  ? 'Đang BẬT • NV thời vụ xem được bảng lịch cả đội (Chỉ xem, không được sửa)'
                  : 'Đang TẮT • NV thời vụ chỉ xem được lịch đăng ký của riêng mình'}
              </Text>
            </View>
            <Switch
              value={visibilityCfg.allowSeasonalViewAll}
              onValueChange={handleToggleViewAll}
              disabled={togglingViewAll}
              trackColor={{ true: COLORS.primary }}
            />
          </View>

          <View style={styles.modeSwitch}>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'day' && styles.modeBtnActive]}
              onPress={() => setMode('day')}
            >
              <Text style={[styles.modeText, mode === 'day' && styles.modeTextActive]}>
                Xem theo ngày
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'week' && styles.modeBtnActive]}
              onPress={() => setMode('week')}
            >
              <Text style={[styles.modeText, mode === 'week' && styles.modeTextActive]}>
                Xem theo tuần
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.dateBar}>
            <TouchableOpacity
              style={styles.dateNav}
              onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? -7 : -1))}
            >
              <Ionicons name="chevron-back" size={20} color={COLORS.text} />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => onChangeDate(formatVnDate())}>
              <Text style={styles.dateText}>
                {mode === 'day'
                  ? `Ngày ${formatDisplayDate(selectedDate)}`
                  : `${formatDisplayDate(weekDates[0])} – ${formatDisplayDate(weekDates[6])}`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.dateNav}
              onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? 7 : 1))}
            >
              <Ionicons name="chevron-forward" size={20} color={COLORS.text} />
            </TouchableOpacity>
          </View>
        </View>

        {/* Auto & Manual Weekly Seasonal Registration Reminder (Thu/Fri T5-T6) */}
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionTitle}>
                Nhắc đăng ký lịch tuần {reminderInfo.weekLabel}
              </Text>
              <Text style={styles.subtitle}>
                Tự động nhắc NV thời vụ chưa đăng ký vào Thứ 5 & Thứ 6 hàng tuần
              </Text>
            </View>
            <View
              style={[
                styles.timePill,
                {
                  backgroundColor:
                    unregisteredSeasonal.length > 0 ? COLORS.warningBg : COLORS.successBg,
                },
              ]}
            >
              <Text
                style={[
                  styles.timePillText,
                  {
                    color:
                      unregisteredSeasonal.length > 0
                        ? COLORS.warningText
                        : COLORS.successText,
                  },
                ]}
              >
                {unregisteredSeasonal.length > 0
                  ? `${unregisteredSeasonal.length} chưa ĐK`
                  : 'Đã ĐK đủ'}
              </Text>
            </View>
          </View>

          {autoRemindedNotice ? (
            <Text style={{ fontSize: 12, color: COLORS.successText, fontWeight: '700', marginTop: 6 }}>
              ✓ {autoRemindedNotice}
            </Text>
          ) : null}

          {unregisteredSeasonal.length > 0 ? (
            <View style={{ marginTop: 10, gap: 8 }}>
              <Text style={{ fontSize: 12.5, color: COLORS.textSecondary, lineHeight: 18 }}>
                Chưa đăng ký tuần {reminderInfo.weekLabel}:{' '}
                <Text style={{ fontWeight: '800', color: COLORS.text }}>
                  {unregisteredSeasonal.map((e) => e.fullName).join(', ')}
                </Text>
              </Text>
              <TouchableOpacity
                style={[
                  styles.smallBtn,
                  {
                    backgroundColor: COLORS.primary,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    paddingVertical: 10,
                  },
                  sendingReminder && { opacity: 0.6 },
                ]}
                disabled={sendingReminder}
                onPress={async () => {
                  setSendingReminder(true);
                  try {
                    const cnt = await sendSeasonalRegistrationReminders({
                      actor: session,
                      unregistered: unregisteredSeasonal,
                      weekLabel: reminderInfo.weekLabel,
                      targetStartDate: reminderInfo.targetWeekDates[0],
                      isAuto: false,
                    });
                    showAlert(
                      'Đã gửi nhắc nhở',
                      `Đã gửi thông báo nhắc đăng ký lịch tuần ${reminderInfo.weekLabel} đến ${cnt} nhân viên thời vụ.`
                    );
                  } catch (err: unknown) {
                    showAlert('Lỗi', err instanceof Error ? err.message : 'Không thể gửi nhắc nhở');
                  } finally {
                    setSendingReminder(false);
                  }
                }}
              >
                <Ionicons name="notifications-outline" size={16} color="#FFFFFF" />
                <Text style={styles.smallBtnText}>
                  {sendingReminder
                    ? 'Đang gửi nhắc nhở...'
                    : `Gửi thông báo nhắc ngay (${unregisteredSeasonal.length} NV)`}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <Text style={{ fontSize: 12.5, color: COLORS.successText, fontWeight: '700', marginTop: 8 }}>
              ✅ Tất cả nhân viên thời vụ đều đã đăng ký lịch tuần {reminderInfo.weekLabel}.
            </Text>
          )}
        </View>

        {/* Pending Edit Requests from Seasonal Staff */}
        {pendingReqs.length > 0 ? (
          <View style={styles.warnCard}>
            <Text style={styles.warnTitle}>
              Yêu cầu sửa lịch thời vụ chờ duyệt ({pendingReqs.length})
            </Text>
            {pendingReqs.map((req) => (
              <View key={req.id} style={styles.reqItem}>
                <Text style={styles.reqName}>
                  {req.employeeName} • {formatDisplayDate(req.date)}
                </Text>
                <Text style={styles.reqTime}>
                  Đề xuất mới: {req.requestedIsOff ? 'OFF' : req.requestedTimeText}
                </Text>
                <Text style={styles.reqReason}>Lý do: {req.reason}</Text>
                <View style={styles.reqBtns}>
                  <TouchableOpacity
                    style={[styles.smallBtn, { backgroundColor: COLORS.success }]}
                    onPress={() => handleReviewRequest(req, true)}
                  >
                    <Text style={styles.smallBtnText}>Duyệt</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.smallBtn, { backgroundColor: COLORS.danger }]}
                    onPress={() => handleReviewRequest(req, false)}
                  >
                    <Text style={styles.smallBtnText}>Từ chối</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {/* Registered Availability: Day List vs Visual Weekly Matrix Grid */}
        <View style={styles.rowBetween}>
          <Text style={styles.sectionHeading}>
            {mode === 'day'
              ? `Lịch thời vụ ngày ${formatDisplayDate(selectedDate)} (${visibleRegs.length})`
              : `Bảng lịch đăng ký tuần (${visibleRegs.length} lượt)`}
          </Text>
        </View>

        {mode === 'week' ? (
          (() => {
            // Collect all seasonal staff + any employee who registered this week, sorted in Excel order
            const staffMap = new Map<string, { id: string; fullName: string; employeeCode: string; position: string }>();
            seasonalStaff.forEach((e) =>
              staffMap.set(e.id, {
                id: e.id,
                fullName: e.fullName,
                employeeCode: e.employeeCode,
                position: e.position,
              })
            );
            visibleRegs.forEach((r) => {
              if (!staffMap.has(r.employeeId)) {
                staffMap.set(r.employeeId, {
                  id: r.employeeId,
                  fullName: r.employeeName,
                  employeeCode: r.employeeCode,
                  position: r.position,
                });
              }
            });
            const matrixStaff = Array.from(staffMap.values()).sort(compareByExcelOrder);
            const cellMap = new Map<string, SeasonalRegistration>();
            visibleRegs.forEach((r) => cellMap.set(`${r.employeeId}__${r.date}`, r));

            if (matrixStaff.length === 0) {
              return (
                <View style={styles.emptyCard}>
                  <Ionicons name="calendar-outline" size={36} color={COLORS.textMuted} />
                  <Text style={styles.emptyTitle}>Chưa có nhân viên thời vụ nào</Text>
                  <Text style={styles.emptySub}>
                    Bật công tắc "Thời vụ" trong trang Tài khoản để nhân viên đăng ký lịch tuần.
                  </Text>
                </View>
              );
            }

            return (
              <View style={styles.matrixCard}>
                {/* Color Legend */}
                <View style={styles.legendRow}>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#2563EB' }]} />
                    <Text style={styles.legendText}>Có ca làm</Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#94A3B8' }]} />
                    <Text style={styles.legendText}>Đăng ký OFF</Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: '#E2E8F0' }]} />
                    <Text style={styles.legendText}>Chưa đăng ký</Text>
                  </View>
                </View>

                <ScrollView horizontal showsHorizontalScrollIndicator>
                  <View style={styles.matrixTable}>
                    {/* Header Row: Nhân viên + T2..CN */}
                    <View style={styles.matrixHeaderRow}>
                      <View style={[styles.matrixNameCell, styles.matrixHeaderCell]}>
                        <Text style={styles.matrixHeaderTitle}>Nhân viên</Text>
                        <Text style={styles.matrixHeaderSub}>{matrixStaff.length} người</Text>
                      </View>
                      {weekDates.map((d, idx) => {
                        const dayWorkingCount = visibleRegs.filter(
                          (r) => r.date === d && !r.isOff
                        ).length;
                        const isToday = d === formatVnDate();
                        const [, mm, dd] = d.split('-');
                        return (
                          <View
                            key={d}
                            style={[
                              styles.matrixDayCell,
                              styles.matrixHeaderCell,
                              isToday && styles.matrixTodayHeader,
                            ]}
                          >
                            <Text
                              style={[
                                styles.matrixDayLabel,
                                isToday && { color: COLORS.primary },
                              ]}
                            >
                              {WEEKDAY_LABELS[idx]}
                            </Text>
                            <Text style={styles.matrixDateSub}>
                              {dd}/{mm}
                            </Text>
                            <View style={styles.matrixCountBadge}>
                              <Text style={styles.matrixCountText}>{dayWorkingCount} ca</Text>
                            </View>
                          </View>
                        );
                      })}
                    </View>

                    {/* Staff Rows */}
                    {matrixStaff.map((emp, rowIdx) => {
                      const empWeekShifts = weekDates.filter((d) => {
                        const reg = cellMap.get(`${emp.id}__${d}`);
                        return reg && !reg.isOff;
                      }).length;
                      return (
                        <View
                          key={emp.id}
                          style={[
                            styles.matrixRow,
                            rowIdx % 2 === 1 && { backgroundColor: '#F8FAFC' },
                          ]}
                        >
                          <View style={styles.matrixNameCell}>
                            <Text style={styles.matrixEmpName} numberOfLines={1}>
                              {emp.fullName}
                            </Text>
                            <Text style={styles.matrixEmpMeta} numberOfLines={1}>
                              {emp.position || 'Thời vụ'} • {empWeekShifts}/7 ngày
                            </Text>
                          </View>

                          {weekDates.map((d) => {
                            const reg = cellMap.get(`${emp.id}__${d}`);
                            return (
                              <View key={d} style={styles.matrixDayCell}>
                                {!reg ? (
                                  <View style={styles.matrixEmptyPill}>
                                    <Text style={styles.matrixEmptyText}>—</Text>
                                  </View>
                                ) : reg.isOff ? (
                                  <View style={styles.matrixOffPill}>
                                    <Text style={styles.matrixOffText}>OFF</Text>
                                  </View>
                                ) : (
                                  <View style={styles.matrixWorkPill}>
                                    <Text style={styles.matrixWorkText} numberOfLines={2}>
                                      {reg.timeText.replace(/\s*-\s*/g, '\n')}
                                    </Text>
                                  </View>
                                )}
                              </View>
                            );
                          })}
                        </View>
                      );
                    })}
                  </View>
                </ScrollView>
              </View>
            );
          })()
        ) : visibleRegs.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="calendar-outline" size={36} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>Chưa có nhân viên thời vụ đăng ký trong ngày này</Text>
            <Text style={styles.emptySub}>
              Bật công tắc "Thời vụ" trong trang Tài khoản để cấp quyền đăng ký lịch cho nhân viên.
            </Text>
          </View>
        ) : (
          visibleRegs.map((reg) => (
            <View key={reg.id} style={styles.regCard}>
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.regEmp}>{reg.employeeName}</Text>
                  <Text style={styles.regMeta}>
                    {formatDisplayDate(reg.date)} • Vị trí: {reg.position}
                  </Text>
                </View>
                <View
                  style={[
                    styles.timePill,
                    reg.isOff && { backgroundColor: COLORS.surfaceMuted },
                  ]}
                >
                  <Text
                    style={[
                      styles.timePillText,
                      reg.isOff && { color: COLORS.textSecondary },
                    ]}
                  >
                    {reg.isOff ? 'OFF' : reg.timeText}
                  </Text>
                </View>
              </View>
              {reg.note ? <Text style={styles.regNote}>Ghi chú: {reg.note}</Text> : null}
              <Text style={styles.regStamp}>
                Đăng ký lúc: {formatVnDateTime(reg.createdAt)}
              </Text>
            </View>
          ))
        )}
      </ScrollView>
    );
  }

  // ==================== SEASONAL EMPLOYEE VIEW ====================
  if (!isManager && visibilityCfg.allowSeasonalViewAll && empViewTab === 'team') {
    const seasonalStaff = employees.filter((e) => e.isSeasonal);
    const weekSet = new Set(weekDates);
    const visibleRegs =
      mode === 'day'
        ? registrations.filter((r) => r.date === selectedDate)
        : registrations.filter((r) => weekSet.has(r.date));

    const staffMap = new Map<string, { id: string; fullName: string; employeeCode: string; position: string }>();
    seasonalStaff.forEach((e) =>
      staffMap.set(e.id, {
        id: e.id,
        fullName: e.fullName,
        employeeCode: e.employeeCode,
        position: e.position,
      })
    );
    visibleRegs.forEach((r) => {
      if (!staffMap.has(r.employeeId)) {
        staffMap.set(r.employeeId, {
          id: r.employeeId,
          fullName: r.employeeName,
          employeeCode: r.employeeCode,
          position: r.position,
        });
      }
    });
    const matrixStaff = Array.from(staffMap.values()).sort(compareByExcelOrder);
    const cellMap = new Map<string, SeasonalRegistration>();
    visibleRegs.forEach((r) => cellMap.set(`${r.employeeId}__${r.date}`, r));

    return (
      <ScrollView style={styles.root} contentContainerStyle={styles.content}>
        <View style={[styles.modeSwitch, { marginTop: 0, marginBottom: 12 }]}>
          <TouchableOpacity
            style={styles.modeBtn}
            onPress={() => setEmpViewTab('mine')}
          >
            <Text style={styles.modeText}>Đăng ký của tôi</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, styles.modeBtnActive]}
            onPress={() => setEmpViewTab('team')}
          >
            <Text style={[styles.modeText, styles.modeTextActive]}>
              Lịch cả đội (Chỉ xem)
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.title}>Lịch đăng ký toàn đội thời vụ</Text>
            <View style={[styles.lockBadge, { backgroundColor: COLORS.infoBg }]}>
              <Text style={[styles.lockBadgeText, { color: COLORS.infoText }]}>Chỉ xem</Text>
            </View>
          </View>
          <Text style={styles.subtitle}>
            Quản lý đang mở quyền xem lịch đăng ký của tất cả nhân viên thời vụ. Bạn chỉ có thể xem và không thể chỉnh sửa lịch của người khác.
          </Text>

          <View style={styles.modeSwitch}>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'day' && styles.modeBtnActive]}
              onPress={() => setMode('day')}
            >
              <Text style={[styles.modeText, mode === 'day' && styles.modeTextActive]}>
                Xem theo ngày
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeBtn, mode === 'week' && styles.modeBtnActive]}
              onPress={() => setMode('week')}
            >
              <Text style={[styles.modeText, mode === 'week' && styles.modeTextActive]}>
                Xem theo tuần
              </Text>
            </TouchableOpacity>
          </View>

          <View style={styles.dateBar}>
            <TouchableOpacity
              style={styles.dateNav}
              onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? -7 : -1))}
            >
              <Ionicons name="chevron-back" size={20} color={COLORS.text} />
            </TouchableOpacity>
            <TouchableOpacity onPress={() => onChangeDate(formatVnDate())}>
              <Text style={styles.dateText}>
                {mode === 'day'
                  ? `Ngày ${formatDisplayDate(selectedDate)}`
                  : `${formatDisplayDate(weekDates[0])} – ${formatDisplayDate(weekDates[6])}`}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.dateNav}
              onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? 7 : 1))}
            >
              <Ionicons name="chevron-forward" size={20} color={COLORS.text} />
            </TouchableOpacity>
          </View>
        </View>

        {mode === 'week' ? (
          matrixStaff.length === 0 ? (
            <View style={styles.emptyCard}>
              <Ionicons name="calendar-outline" size={36} color={COLORS.textMuted} />
              <Text style={styles.emptyTitle}>Chưa có dữ liệu đăng ký tuần này</Text>
            </View>
          ) : (
            <View style={styles.matrixCard}>
              <View style={styles.legendRow}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#2563EB' }]} />
                  <Text style={styles.legendText}>Có ca làm</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#94A3B8' }]} />
                  <Text style={styles.legendText}>Đăng ký OFF</Text>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: '#E2E8F0' }]} />
                  <Text style={styles.legendText}>Chưa đăng ký</Text>
                </View>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View style={styles.matrixTable}>
                  <View style={styles.matrixHeaderRow}>
                    <View style={[styles.matrixNameCell, styles.matrixHeaderCell]}>
                      <Text style={styles.matrixHeaderTitle}>Nhân viên</Text>
                      <Text style={styles.matrixHeaderSub}>{matrixStaff.length} người</Text>
                    </View>
                    {weekDates.map((d, idx) => {
                      const dayWorkingCount = visibleRegs.filter((r) => r.date === d && !r.isOff).length;
                      const isToday = d === formatVnDate();
                      const [, mm, dd] = d.split('-');
                      return (
                        <View
                          key={d}
                          style={[
                            styles.matrixDayCell,
                            styles.matrixHeaderCell,
                            isToday && styles.matrixTodayHeader,
                          ]}
                        >
                          <Text style={[styles.matrixDayLabel, isToday && { color: COLORS.primary }]}>
                            {WEEKDAY_LABELS[idx]}
                          </Text>
                          <Text style={styles.matrixDateSub}>{dd}/{mm}</Text>
                          <View style={styles.matrixCountBadge}>
                            <Text style={styles.matrixCountText}>{dayWorkingCount} ca</Text>
                          </View>
                        </View>
                      );
                    })}
                  </View>

                  {matrixStaff.map((emp, rowIdx) => {
                    const isMe = emp.id === session.employee.id;
                    const empWeekShifts = weekDates.filter((d) => {
                      const reg = cellMap.get(`${emp.id}__${d}`);
                      return reg && !reg.isOff;
                    }).length;
                    return (
                      <View
                        key={emp.id}
                        style={[
                          styles.matrixRow,
                          rowIdx % 2 === 1 && { backgroundColor: '#F8FAFC' },
                          isMe && { backgroundColor: '#EFF6FF' },
                        ]}
                      >
                        <View style={styles.matrixNameCell}>
                          <Text style={styles.matrixEmpName} numberOfLines={1}>
                            {emp.fullName}{isMe ? ' (Bạn)' : ''}
                          </Text>
                          <Text style={styles.matrixEmpMeta} numberOfLines={1}>
                            {emp.position || 'Thời vụ'} • {empWeekShifts}/7 ngày
                          </Text>
                        </View>
                        {weekDates.map((d) => {
                          const reg = cellMap.get(`${emp.id}__${d}`);
                          return (
                            <View key={d} style={styles.matrixDayCell}>
                              {!reg ? (
                                <View style={styles.matrixEmptyPill}>
                                  <Text style={styles.matrixEmptyText}>—</Text>
                                </View>
                              ) : reg.isOff ? (
                                <View style={styles.matrixOffPill}>
                                  <Text style={styles.matrixOffText}>OFF</Text>
                                </View>
                              ) : (
                                <View style={styles.matrixWorkPill}>
                                  <Text style={styles.matrixWorkText} numberOfLines={2}>
                                    {reg.timeText.replace(/\s*-\s*/g, '\n')}
                                  </Text>
                                </View>
                              )}
                            </View>
                          );
                        })}
                      </View>
                    );
                  })}
                </View>
              </ScrollView>
            </View>
          )
        ) : visibleRegs.length === 0 ? (
          <View style={styles.emptyCard}>
            <Ionicons name="calendar-outline" size={36} color={COLORS.textMuted} />
            <Text style={styles.emptyTitle}>Chưa có nhân viên thời vụ đăng ký trong ngày này</Text>
          </View>
        ) : (
          visibleRegs.map((reg) => (
            <View
              key={reg.id}
              style={[
                styles.regCard,
                reg.employeeId === session.employee.id && { borderColor: COLORS.primaryBorder },
              ]}
            >
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.regEmp}>
                    {reg.employeeName}{reg.employeeId === session.employee.id ? ' (Bạn)' : ''}
                  </Text>
                  <Text style={styles.regMeta}>
                    {formatDisplayDate(reg.date)} • Vị trí: {reg.position}
                  </Text>
                </View>
                <View
                  style={[
                    styles.timePill,
                    reg.isOff && { backgroundColor: COLORS.surfaceMuted },
                  ]}
                >
                  <Text
                    style={[
                      styles.timePillText,
                      reg.isOff && { color: COLORS.textSecondary },
                    ]}
                  >
                    {reg.isOff ? 'OFF' : reg.timeText}
                  </Text>
                </View>
              </View>
              {reg.note ? <Text style={styles.regNote}>Ghi chú: {reg.note}</Text> : null}
            </View>
          ))
        )}
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {!isManager && visibilityCfg.allowSeasonalViewAll ? (
        <View style={[styles.modeSwitch, { marginTop: 0, marginBottom: 12 }]}>
          <TouchableOpacity
            style={[styles.modeBtn, styles.modeBtnActive]}
            onPress={() => setEmpViewTab('mine')}
          >
            <Text style={[styles.modeText, styles.modeTextActive]}>
              Đăng ký của tôi
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.modeBtn}
            onPress={() => setEmpViewTab('team')}
          >
            <Text style={styles.modeText}>Lịch cả đội (Chỉ xem)</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {canManagerSelfRegister ? (
        <View style={[styles.modeSwitch, { marginTop: 0, marginBottom: 12 }]}>
          <TouchableOpacity
            style={[styles.modeBtn, managerTab === 'manage' && styles.modeBtnActive]}
            onPress={() => setManagerTab('manage')}
          >
            <Text style={[styles.modeText, managerTab === 'manage' && styles.modeTextActive]}>
              Quản lý NV thời vụ
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, managerTab === 'register' && styles.modeBtnActive]}
            onPress={() => setManagerTab('register')}
          >
            <Text style={[styles.modeText, managerTab === 'register' && styles.modeTextActive]}>
              Đăng ký lịch của tôi
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.title}>Đăng ký lịch làm việc (Thời vụ)</Text>
        <Text style={styles.subtitle}>
          Đăng ký theo ngày hoặc cả tuần. Sau khi đăng ký chỉ được tự sửa trong 1 giờ; quá 1 giờ cần gửi yêu cầu cho quản lý.
        </Text>

        <View style={styles.modeSwitch}>
          <TouchableOpacity
            style={[styles.modeBtn, mode === 'day' && styles.modeBtnActive]}
            onPress={() => setMode('day')}
          >
            <Text style={[styles.modeText, mode === 'day' && styles.modeTextActive]}>
              Đăng ký theo ngày
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, mode === 'week' && styles.modeBtnActive]}
            onPress={() => setMode('week')}
          >
            <Text style={[styles.modeText, mode === 'week' && styles.modeTextActive]}>
              Đăng ký theo tuần
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.dateBar}>
          <TouchableOpacity
            style={styles.dateNav}
            onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? -7 : -1))}
          >
            <Ionicons name="chevron-back" size={20} color={COLORS.text} />
          </TouchableOpacity>
          <TouchableOpacity onPress={() => onChangeDate(formatVnDate())}>
            <Text style={styles.dateText}>
              {mode === 'day'
                ? `Ngày ${formatDisplayDate(selectedDate)}`
                : `${formatDisplayDate(weekDates[0])} – ${formatDisplayDate(weekDates[6])}`}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.dateNav}
            onPress={() => onChangeDate(shiftDateByDays(selectedDate, mode === 'week' ? 7 : 1))}
          >
            <Ionicons name="chevron-forward" size={20} color={COLORS.text} />
          </TouchableOpacity>
        </View>
      </View>

      {mode === 'day' ? (
        <View style={styles.card}>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionTitle}>Ngày {formatDisplayDate(selectedDate)}</Text>
            {existingDayReg ? (
              <View
                style={[
                  styles.lockBadge,
                  {
                    backgroundColor: dayEditStatus.canDirectEdit
                      ? COLORS.infoBg
                      : COLORS.warningBg,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.lockBadgeText,
                    {
                      color: dayEditStatus.canDirectEdit
                        ? COLORS.infoText
                        : COLORS.warningText,
                    },
                  ]}
                >
                  {dayEditStatus.canDirectEdit
                    ? `Còn ${dayEditStatus.remainingMinutes}p tự sửa`
                    : 'Đã khóa (quá 1 giờ)'}
                </Text>
              </View>
            ) : null}
          </View>

          <View style={[styles.rowBetween, { marginTop: 12 }]}>
            <Text style={styles.label}>Đăng ký nghỉ (OFF)</Text>
            <Switch
              value={dayIsOff}
              onValueChange={setDayIsOff}
              disabled={Boolean(existingDayReg && !dayEditStatus.canDirectEdit)}
            />
          </View>

          {!dayIsOff ? (
            <>
              <Text style={styles.label}>Khung giờ có thể làm (VD: 06:00 - 14:00)</Text>
              <TextInput
                style={[
                  styles.input,
                  existingDayReg && !dayEditStatus.canDirectEdit && styles.inputDisabled,
                ]}
                value={dayTimeText}
                onChangeText={setDayTimeText}
                editable={!existingDayReg || dayEditStatus.canDirectEdit}
                placeholder="06:00 - 14:00"
              />
            </>
          ) : null}

          <Text style={styles.label}>Ghi chú thêm (tùy chọn)</Text>
          <TextInput
            style={[
              styles.input,
              existingDayReg && !dayEditStatus.canDirectEdit && styles.inputDisabled,
            ]}
            value={dayNote}
            onChangeText={setDayNote}
            editable={!existingDayReg || dayEditStatus.canDirectEdit}
            placeholder="VD: Có thể làm tăng ca nếu cần"
          />

          {!existingDayReg || dayEditStatus.canDirectEdit ? (
            <TouchableOpacity
              style={[styles.primaryBtn, saving && { opacity: 0.6 }]}
              onPress={handleSaveDay}
              disabled={saving}
            >
              <Text style={styles.primaryBtnText}>
                {existingDayReg ? 'Cập nhật đăng ký' : 'Xác nhận đăng ký lịch'}
              </Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: COLORS.warning }]}
              onPress={() => openEditRequestModal(existingDayReg)}
            >
              <Ionicons name="send-outline" size={16} color="#FFFFFF" />
              <Text style={styles.primaryBtnText}>Gửi yêu cầu sửa lịch cho Quản lý</Text>
            </TouchableOpacity>
          )}
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>Đăng ký nhanh cả tuần</Text>
          {weekDates.map((d, idx) => {
            const existing = myRegByDate.get(d);
            const editSt = getSelfEditStatus(existing);
            const locked = Boolean(existing && !editSt.canDirectEdit);
            const draft = weekDrafts[d] || { timeText: '06:00 - 14:00', isOff: false };

            return (
              <View key={d} style={styles.weekRow}>
                <View style={styles.rowBetween}>
                  <Text style={styles.weekDayTitle}>
                    {WEEKDAY_LABELS[idx]} • {formatDisplayDate(d)}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 12, color: COLORS.textSecondary }}>OFF</Text>
                    <Switch
                      value={draft.isOff}
                      disabled={locked}
                      onValueChange={(v) =>
                        setWeekDrafts((prev) => ({
                          ...prev,
                          [d]: { ...draft, isOff: v },
                        }))
                      }
                    />
                  </View>
                </View>

                {!draft.isOff ? (
                  <TextInput
                    style={[styles.input, { marginTop: 6 }, locked && styles.inputDisabled]}
                    value={draft.timeText}
                    editable={!locked}
                    onChangeText={(v) =>
                      setWeekDrafts((prev) => ({
                        ...prev,
                        [d]: { ...draft, timeText: v },
                      }))
                    }
                    placeholder="06:00 - 14:00"
                  />
                ) : null}

                {locked && existing ? (
                  <TouchableOpacity
                    style={styles.weekReqBtn}
                    onPress={() => openEditRequestModal(existing)}
                  >
                    <Text style={styles.weekReqText}>
                      Đã quá 1 giờ • Bấm để gửi yêu cầu sửa
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            );
          })}

          <TouchableOpacity
            style={[styles.primaryBtn, saving && { opacity: 0.6 }]}
            onPress={handleSaveWeek}
            disabled={saving}
          >
            <Text style={styles.primaryBtnText}>Lưu đăng ký cả tuần</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Request Edit Modal after 1-hour window */}
      <Modal
        visible={Boolean(reqModalReg)}
        transparent
        animationType="fade"
        onRequestClose={() => setReqModalReg(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Gửi yêu cầu sửa lịch đăng ký</Text>
            {reqModalReg ? (
              <Text style={styles.subtitle}>
                Ngày {formatDisplayDate(reqModalReg.date)} • Đã đăng ký:{' '}
                {reqModalReg.isOff ? 'OFF' : reqModalReg.timeText}
              </Text>
            ) : null}

            <View style={[styles.rowBetween, { marginTop: 12 }]}>
              <Text style={styles.label}>Đổi sang OFF</Text>
              <Switch value={reqIsOff} onValueChange={setReqIsOff} />
            </View>

            {!reqIsOff ? (
              <>
                <Text style={styles.label}>Khung giờ mới đề xuất</Text>
                <TextInput
                  style={styles.input}
                  value={reqTimeText}
                  onChangeText={setReqTimeText}
                  placeholder="14:00 - 22:00"
                />
              </>
            ) : null}

            <Text style={styles.label}>Lý do xin thay đổi (bắt buộc)</Text>
            <TextInput
              style={[styles.input, { height: 74, textAlignVertical: 'top' }]}
              value={reqReason}
              onChangeText={setReqReason}
              multiline
              placeholder="VD: Có lịch học đột xuất buổi sáng..."
            />

            <View style={styles.modalBtns}>
              <TouchableOpacity
                style={styles.modalCancel}
                onPress={() => setReqModalReg(null)}
              >
                <Text style={styles.modalCancelText}>Hủy</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalConfirm}
                onPress={handleSubmitEditRequest}
                disabled={saving}
              >
                <Text style={styles.modalConfirmText}>Gửi yêu cầu</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 36, maxWidth: 860, width: '100%', alignSelf: 'center' },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 17, fontWeight: '800', color: COLORS.text },
  subtitle: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 3, lineHeight: 18 },
  modeSwitch: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 12,
    backgroundColor: COLORS.surfaceMuted,
    padding: 4,
    borderRadius: 12,
  },
  modeBtn: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
  modeBtnActive: { backgroundColor: COLORS.primary },
  modeText: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  modeTextActive: { color: '#FFFFFF' },
  dateBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    padding: 6,
  },
  dateNav: { padding: 8 },
  dateText: { fontSize: 14.5, fontWeight: '800', color: COLORS.text },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: COLORS.text },
  sectionHeading: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginBottom: 10 },
  label: { fontSize: 12.5, fontWeight: '600', color: COLORS.text, marginTop: 10, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.bg,
  },
  inputDisabled: { backgroundColor: COLORS.surfaceMuted, color: COLORS.textMuted },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: COLORS.primary,
    borderRadius: 12,
    paddingVertical: 12,
    marginTop: 14,
  },
  primaryBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '700' },
  lockBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  lockBadgeText: { fontSize: 11.5, fontWeight: '700' },
  weekRow: {
    backgroundColor: COLORS.bg,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: 10,
  },
  weekDayTitle: { fontSize: 13.5, fontWeight: '800', color: COLORS.text },
  weekReqBtn: {
    marginTop: 8,
    backgroundColor: COLORS.warningBg,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  weekReqText: { fontSize: 12, fontWeight: '700', color: COLORS.warningText },
  warnCard: {
    backgroundColor: COLORS.warningBg,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  warnTitle: { fontSize: 14, fontWeight: '800', color: COLORS.warningText, marginBottom: 10 },
  reqItem: {
    backgroundColor: COLORS.surface,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
    gap: 4,
  },
  reqName: { fontSize: 14, fontWeight: '700', color: COLORS.text },
  reqTime: { fontSize: 12.5, fontWeight: '700', color: COLORS.primary },
  reqReason: { fontSize: 12.5, color: COLORS.textSecondary },
  reqBtns: { flexDirection: 'row', gap: 8, marginTop: 6 },
  smallBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8 },
  smallBtnText: { color: '#FFFFFF', fontSize: 12.5, fontWeight: '700' },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: { fontSize: 14.5, fontWeight: '700', color: COLORS.text, marginTop: 10 },
  emptySub: { fontSize: 12.5, color: COLORS.textSecondary, textAlign: 'center', marginTop: 4 },
  regCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 10,
    ...SHADOWS.card,
  },
  regEmp: { fontSize: 14.5, fontWeight: '800', color: COLORS.text },
  regMeta: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  timePill: {
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  timePillText: { fontSize: 12.5, fontWeight: '800', color: COLORS.primary },
  regNote: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 6 },
  regStamp: { fontSize: 11, color: COLORS.textMuted, marginTop: 4 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 18,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: COLORS.text },
  modalBtns: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  modalCancel: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.surfaceMuted },
  modalCancelText: { fontWeight: '700', color: COLORS.textSecondary },
  modalConfirm: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: COLORS.primary },
  modalConfirmText: { fontWeight: '700', color: '#FFFFFF' },
  matrixCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    marginBottom: 10,
    paddingHorizontal: 4,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { fontSize: 11.5, fontWeight: '600', color: COLORS.textSecondary },
  matrixTable: {
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 12,
    overflow: 'hidden',
  },
  matrixHeaderRow: {
    flexDirection: 'row',
    backgroundColor: '#EFF6FF',
    borderBottomWidth: 1.5,
    borderBottomColor: COLORS.primaryBorder,
  },
  matrixHeaderCell: {
    paddingVertical: 8,
    justifyContent: 'center',
  },
  matrixTodayHeader: {
    backgroundColor: '#DBEAFE',
  },
  matrixHeaderTitle: { fontSize: 12.5, fontWeight: '800', color: COLORS.primaryDark },
  matrixHeaderSub: { fontSize: 10.5, color: COLORS.textSecondary, marginTop: 1 },
  matrixDayLabel: { fontSize: 12, fontWeight: '800', color: COLORS.text, textAlign: 'center' },
  matrixDateSub: { fontSize: 10.5, color: COLORS.textSecondary, textAlign: 'center', marginTop: 1 },
  matrixCountBadge: {
    marginTop: 3,
    backgroundColor: '#FFFFFF',
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 1,
    alignSelf: 'center',
    borderWidth: 1,
    borderColor: COLORS.primaryBorder,
  },
  matrixCountText: { fontSize: 10, fontWeight: '800', color: COLORS.primary },
  matrixRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  matrixNameCell: {
    width: 148,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    justifyContent: 'center',
  },
  matrixEmpName: { fontSize: 12.5, fontWeight: '800', color: COLORS.text },
  matrixEmpMeta: { fontSize: 10.5, color: COLORS.textSecondary, marginTop: 2 },
  matrixDayCell: {
    width: 82,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  matrixWorkPill: {
    backgroundColor: '#DBEAFE',
    borderWidth: 1,
    borderColor: '#93C5FD',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
    width: '100%',
    alignItems: 'center',
  },
  matrixWorkText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#1E40AF',
    textAlign: 'center',
    lineHeight: 13,
  },
  matrixOffPill: {
    backgroundColor: '#F1F5F9',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  matrixOffText: { fontSize: 10.5, fontWeight: '700', color: '#64748B' },
  matrixEmptyPill: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: '#CBD5E1',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  matrixEmptyText: { fontSize: 11, color: '#94A3B8', fontWeight: '600' },
});
