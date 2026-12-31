import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  Alert,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { AttendanceRecord } from '../types/models';
import {
  subscribeAttendanceByDate,
  subscribeAttendanceByMonth,
} from '../services/attendanceService';
import {
  buildMonthlySummaries,
  exportDetailedMonthlyExcel,
  exportDetailedMonthlyPdf,
  exportMonthlyExcel,
  exportMonthlyPdf,
} from '../services/reportService';
import { COLORS, SHADOWS } from '../theme/colors';
import {
  formatDisplayDate,
  formatVnDate,
  formatVnMonth,
  shiftDateByDays,
} from '../utils/time';

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n${message}`);
  } else {
    Alert.alert(title, message);
  }
}

function shiftMonth(yyyyMm: string, delta: number): string {
  const [y, m] = yyyyMm.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function ReportsScreen() {
  const { session } = useAuth();
  const isManager = session?.user.role === 'manager';

  const [periodMode, setPeriodMode] = useState<'day' | 'month'>('month');
  const [selectedDate, setSelectedDate] = useState(formatVnDate());
  const [month, setMonth] = useState(formatVnMonth());
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [selectedEmpId, setSelectedEmpId] = useState<string>('all');
  const [searchName, setSearchName] = useState('');
  const [expandedEmpId, setExpandedEmpId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!session) return;
    const empFilter = isManager ? null : session.employee.id;
    if (periodMode === 'day') {
      return subscribeAttendanceByDate(selectedDate, empFilter, setRecords);
    }
    return subscribeAttendanceByMonth(month, empFilter, setRecords);
  }, [session, isManager, periodMode, selectedDate, month]);

  const allSummaries = useMemo(() => buildMonthlySummaries(records), [records]);

  const visibleSummaries = useMemo(() => {
    let list = allSummaries;
    if (isManager && selectedEmpId !== 'all') {
      list = list.filter((s) => s.employeeId === selectedEmpId);
    }
    if (isManager && searchName.trim()) {
      const q = searchName.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.employeeName.toLowerCase().includes(q) ||
          s.employeeCode.toLowerCase().includes(q) ||
          s.position.toLowerCase().includes(q)
      );
    }
    return list;
  }, [allSummaries, isManager, selectedEmpId, searchName]);

  const recordsByEmp = useMemo(() => {
    const map = new Map<string, AttendanceRecord[]>();
    records.forEach((r) => {
      const arr = map.get(r.employeeId) ?? [];
      arr.push(r);
      map.set(r.employeeId, arr);
    });
    map.forEach((arr) =>
      arr.sort((a, b) =>
        a.date === b.date ? a.shiftIndex - b.shiftIndex : a.date.localeCompare(b.date)
      )
    );
    return map;
  }, [records]);

  const totals = useMemo(() => {
    return visibleSummaries.reduce(
      (acc, s) => ({
        employees: acc.employees + 1,
        workingDays: acc.workingDays + s.workingDays,
        offDays: acc.offDays + s.offDays,
        shifts: acc.shifts + s.totalShifts,
        schedHours: Math.round((acc.schedHours + s.scheduledHours) * 100) / 100,
        actualHours: Math.round((acc.actualHours + s.actualHours) * 100) / 100,
        late: acc.late + s.lateCount,
        early: acc.early + s.earlyLeaveCount,
        missing: acc.missing + s.missingPunchCount,
      }),
      {
        employees: 0,
        workingDays: 0,
        offDays: 0,
        shifts: 0,
        schedHours: 0,
        actualHours: 0,
        late: 0,
        early: 0,
        missing: 0,
      }
    );
  }, [visibleSummaries]);

  const activePeriod = periodMode === 'day' ? selectedDate : month;

  const scopeLabel = useMemo(() => {
    if (!isManager) return `Cá nhân (${session?.employee.employeeCode})`;
    if (searchName.trim()) return `Tìm kiếm "${searchName.trim()}"`;
    if (selectedEmpId === 'all') return 'Toàn bộ nhân viên';
    const found = allSummaries.find((s) => s.employeeId === selectedEmpId);
    return found ? `${found.employeeCode} - ${found.employeeName}` : 'Nhân viên';
  }, [isManager, selectedEmpId, searchName, allSummaries, session]);

  const handleExportExcel = async () => {
    if (!session) return;
    setExporting(true);
    try {
      const fileName = await exportMonthlyExcel({
        actor: session,
        period: activePeriod,
        periodMode,
        scopeLabel,
        summaries: visibleSummaries,
      });
      showAlert('Xuất Excel thành công', `Đã tạo tệp ${fileName}`);
    } catch (err: unknown) {
      showAlert('Lỗi xuất Excel', err instanceof Error ? err.message : 'Không thể xuất file');
    } finally {
      setExporting(false);
    }
  };

  const handleExportPdf = async () => {
    if (!session) return;
    setExporting(true);
    try {
      await exportMonthlyPdf({
        actor: session,
        period: activePeriod,
        periodMode,
        scopeLabel,
        summaries: visibleSummaries,
      });
    } catch (err: unknown) {
      showAlert('Lỗi xuất PDF', err instanceof Error ? err.message : 'Không thể xuất PDF');
    } finally {
      setExporting(false);
    }
  };

  const handleExportDetailedExcel = async () => {
    if (!session) return;
    setExporting(true);
    try {
      const fileName = await exportDetailedMonthlyExcel({
        actor: session,
        month,
        scopeLabel,
        summaries: visibleSummaries,
        records,
      });
      showAlert(
        'Xuất báo cáo chi tiết thành công',
        `Đã tạo tệp ${fileName} (gồm 3 sheet: Tổng hợp tháng, Chi tiết từng ngày làm & Bảng ma trận ngày 01–31).`
      );
    } catch (err: unknown) {
      showAlert('Lỗi xuất Excel chi tiết', err instanceof Error ? err.message : 'Không thể xuất file');
    } finally {
      setExporting(false);
    }
  };

  const handleExportDetailedPdf = async () => {
    if (!session) return;
    setExporting(true);
    try {
      await exportDetailedMonthlyPdf({
        actor: session,
        month,
        scopeLabel,
        summaries: visibleSummaries,
        records,
      });
    } catch (err: unknown) {
      showAlert('Lỗi xuất PDF chi tiết', err instanceof Error ? err.message : 'Không thể xuất PDF');
    } finally {
      setExporting(false);
    }
  };

  if (!session) return null;

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.content}>
      {/* Period & Search & Export Controls */}
      <View style={styles.card}>
        <Text style={styles.title}>
          {isManager ? 'Báo cáo chấm công toàn hệ thống' : 'Báo cáo chấm công cá nhân'}
        </Text>
        <Text style={styles.subtitle}>Phạm vi: {scopeLabel}</Text>

        {/* Day / Month switcher */}
        <View style={styles.modeSwitch}>
          <TouchableOpacity
            style={[styles.modeBtn, periodMode === 'day' && styles.modeBtnActive]}
            onPress={() => setPeriodMode('day')}
          >
            <Text style={[styles.modeText, periodMode === 'day' && styles.modeTextActive]}>
              Báo cáo theo ngày
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeBtn, periodMode === 'month' && styles.modeBtnActive]}
            onPress={() => setPeriodMode('month')}
          >
            <Text style={[styles.modeText, periodMode === 'month' && styles.modeTextActive]}>
              Báo cáo theo tháng
            </Text>
          </TouchableOpacity>
        </View>

        {/* Date or Month Picker */}
        <View style={styles.monthBar}>
          <TouchableOpacity
            style={styles.monthNav}
            onPress={() =>
              periodMode === 'day'
                ? setSelectedDate((d) => shiftDateByDays(d, -1))
                : setMonth((m) => shiftMonth(m, -1))
            }
          >
            <Ionicons name="chevron-back" size={20} color={COLORS.text} />
          </TouchableOpacity>
          <Text style={styles.monthText}>
            {periodMode === 'day'
              ? `Ngày ${formatDisplayDate(selectedDate)}`
              : `Tháng ${month.split('-').reverse().join('/')}`}
          </Text>
          <TouchableOpacity
            style={styles.monthNav}
            onPress={() =>
              periodMode === 'day'
                ? setSelectedDate((d) => shiftDateByDays(d, 1))
                : setMonth((m) => shiftMonth(m, 1))
            }
          >
            <Ionicons name="chevron-forward" size={20} color={COLORS.text} />
          </TouchableOpacity>
        </View>

        {/* Manager Quick Name Search */}
        {isManager ? (
          <View style={styles.searchBox}>
            <Ionicons name="search-outline" size={18} color={COLORS.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={searchName}
              onChangeText={setSearchName}
              placeholder="Tìm nhanh theo tên nhân viên, mã NV, vị trí..."
              placeholderTextColor={COLORS.textMuted}
            />
            {searchName ? (
              <TouchableOpacity onPress={() => setSearchName('')}>
                <Ionicons name="close-circle" size={18} color={COLORS.textMuted} />
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {isManager && allSummaries.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10 }}>
            <TouchableOpacity
              style={[styles.chip, selectedEmpId === 'all' && styles.chipActive]}
              onPress={() => setSelectedEmpId('all')}
            >
              <Text style={[styles.chipText, selectedEmpId === 'all' && styles.chipTextActive]}>
                Tất cả ({allSummaries.length})
              </Text>
            </TouchableOpacity>
            {allSummaries.map((s) => (
              <TouchableOpacity
                key={s.employeeId}
                style={[styles.chip, selectedEmpId === s.employeeId && styles.chipActive]}
                onPress={() => setSelectedEmpId(s.employeeId)}
              >
                <Text
                  style={[
                    styles.chipText,
                    selectedEmpId === s.employeeId && styles.chipTextActive,
                  ]}
                >
                  {s.employeeCode} • {s.employeeName}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        ) : null}

        <View style={styles.exportRow}>
          <TouchableOpacity
            style={[styles.exportBtn, { backgroundColor: '#15803D' }]}
            onPress={handleExportExcel}
            disabled={exporting}
          >
            <Ionicons name="grid-outline" size={18} color="#FFFFFF" />
            <Text style={styles.exportText}>Xuất Excel (.xlsx)</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.exportBtn, { backgroundColor: '#B91C1C' }]}
            onPress={handleExportPdf}
            disabled={exporting}
          >
            <Ionicons name="document-text-outline" size={18} color="#FFFFFF" />
            <Text style={styles.exportText}>Xuất PDF (.pdf)</Text>
          </TouchableOpacity>
        </View>

        {periodMode === 'month' ? (
          <View style={[styles.exportRow, { marginTop: 8 }]}>
            <TouchableOpacity
              style={[styles.exportBtn, { backgroundColor: '#1D4ED8' }]}
              onPress={handleExportDetailedExcel}
              disabled={exporting}
            >
              <Ionicons name="calendar-outline" size={17} color="#FFFFFF" />
              <Text style={styles.exportText}>Chi tiết ngày (Excel)</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.exportBtn, { backgroundColor: '#6D28D9' }]}
              onPress={handleExportDetailedPdf}
              disabled={exporting}
            >
              <Ionicons name="list-outline" size={17} color="#FFFFFF" />
              <Text style={styles.exportText}>Chi tiết ngày (PDF)</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      {/* KPI Grid */}
      <View style={styles.kpiGrid}>
        <View style={styles.kpiBox}>
          <Text style={styles.kpiVal}>{totals.shifts}</Text>
          <Text style={styles.kpiLabel}>Tổng số ca</Text>
        </View>
        <View style={styles.kpiBox}>
          <Text style={[styles.kpiVal, { color: COLORS.primary }]}>{totals.schedHours}h</Text>
          <Text style={styles.kpiLabel}>Giờ dự kiến</Text>
        </View>
        <View style={styles.kpiBox}>
          <Text style={[styles.kpiVal, { color: COLORS.success }]}>{totals.actualHours}h</Text>
          <Text style={styles.kpiLabel}>Giờ thực tế</Text>
        </View>
        <View style={styles.kpiBox}>
          <Text style={styles.kpiVal}>
            {totals.workingDays} / {totals.offDays}
          </Text>
          <Text style={styles.kpiLabel}>Ngày làm / OFF</Text>
        </View>
        <View style={styles.kpiBox}>
          <Text style={[styles.kpiVal, { color: COLORS.warning }]}>
            {totals.late} / {totals.early}
          </Text>
          <Text style={styles.kpiLabel}>Đi trễ / Về sớm</Text>
        </View>
        <View style={styles.kpiBox}>
          <Text style={[styles.kpiVal, { color: COLORS.danger }]}>{totals.missing}</Text>
          <Text style={styles.kpiLabel}>Thiếu chấm công</Text>
        </View>
      </View>

      {/* Detailed Employee Breakdown */}
      <Text style={styles.listHeading}>Chi tiết theo nhân viên ({visibleSummaries.length})</Text>
      {visibleSummaries.length === 0 ? (
        <View style={styles.emptyCard}>
          <Ionicons name="bar-chart-outline" size={38} color={COLORS.textMuted} />
          <Text style={styles.emptyTitle}>
            Chưa có dữ liệu báo cáo {periodMode === 'day' ? 'trong ngày này' : 'trong tháng này'}
          </Text>
        </View>
      ) : (
        visibleSummaries.map((s) => {
          const empRecs = recordsByEmp.get(s.employeeId) ?? [];
          const isOpen = expandedEmpId === s.employeeId;
          return (
            <View key={s.employeeId} style={styles.empCard}>
              <View style={styles.empHeader}>
                <View>
                  <Text style={styles.empName}>
                    {s.employeeCode} • {s.employeeName}
                  </Text>
                  <Text style={styles.empPos}>{s.position}</Text>
                </View>
                <View style={styles.hoursPill}>
                  <Text style={styles.hoursPillText}>
                    {s.actualHours}h / {s.scheduledHours}h
                  </Text>
                </View>
              </View>
              <View style={styles.metricsRow}>
                <Text style={styles.metricItem}>Ngày làm: {s.workingDays}</Text>
                <Text style={styles.metricItem}>OFF: {s.offDays}</Text>
                <Text style={styles.metricItem}>Số ca: {s.totalShifts}</Text>
                <Text style={styles.metricItem}>Trễ: {s.lateCount}</Text>
                <Text style={styles.metricItem}>Sớm: {s.earlyLeaveCount}</Text>
                <Text style={[styles.metricItem, s.missingPunchCount > 0 && { color: COLORS.danger }]}>
                  Thiếu: {s.missingPunchCount}
                </Text>
              </View>

              {periodMode === 'month' && empRecs.length > 0 ? (
                <View style={{ marginTop: 10 }}>
                  <TouchableOpacity
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      paddingVertical: 7,
                      paddingHorizontal: 10,
                      borderRadius: 9,
                      backgroundColor: COLORS.bg,
                      borderWidth: 1,
                      borderColor: COLORS.border,
                    }}
                    onPress={() => setExpandedEmpId(isOpen ? null : s.employeeId)}
                  >
                    <Text style={{ fontSize: 12, fontWeight: '700', color: COLORS.primary }}>
                      {isOpen
                        ? 'Ẩn chi tiết từng ngày làm'
                        : `Xem chi tiết từng ngày làm (${empRecs.length} ca)`}
                    </Text>
                    <Ionicons
                      name={isOpen ? 'chevron-up' : 'chevron-down'}
                      size={16}
                      color={COLORS.primary}
                    />
                  </TouchableOpacity>

                  {isOpen ? (
                    <View style={{ marginTop: 8, gap: 5 }}>
                      {empRecs.map((r) => {
                        const schedH = r.isOff
                          ? 0
                          : Math.round((r.scheduledMinutes / 60) * 100) / 100;
                        const actualH = r.isOff
                          ? 0
                          : Math.round((r.actualMinutes / 60) * 100) / 100;
                        return (
                          <View
                            key={r.id}
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              paddingVertical: 6,
                              paddingHorizontal: 8,
                              borderRadius: 8,
                              backgroundColor: r.isOff ? COLORS.surfaceMuted : COLORS.bg,
                              borderWidth: 1,
                              borderColor: COLORS.border,
                            }}
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 12, fontWeight: '700', color: COLORS.text }}>
                                {formatDisplayDate(r.date)}
                              </Text>
                              <Text style={{ fontSize: 11.5, color: COLORS.textSecondary }}>
                                {r.isOff
                                  ? 'Nghỉ (OFF)'
                                  : `Ca: ${r.scheduledStart} - ${r.scheduledEnd}`}
                              </Text>
                            </View>
                            <Text
                              style={{
                                fontSize: 12,
                                fontWeight: '800',
                                color: r.isOff ? COLORS.textMuted : COLORS.primary,
                              }}
                            >
                              {r.isOff ? '0h' : `${actualH}h / ${schedH}h`}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: COLORS.bg },
  content: { padding: 16, paddingBottom: 32, maxWidth: 860, width: '100%', alignSelf: 'center' },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 14,
    ...SHADOWS.card,
  },
  title: { fontSize: 17, fontWeight: '800', color: COLORS.text },
  subtitle: { fontSize: 12.5, color: COLORS.textSecondary, marginTop: 2 },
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
  monthBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    backgroundColor: COLORS.surfaceMuted,
    borderRadius: 12,
    padding: 6,
  },
  monthNav: { padding: 8 },
  monthText: { fontSize: 15, fontWeight: '800', color: COLORS.text },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    backgroundColor: COLORS.bg,
    borderWidth: 1,
    borderColor: COLORS.borderStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 44,
  },
  searchInput: { flex: 1, fontSize: 14, color: COLORS.text },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: COLORS.surfaceMuted,
    marginRight: 8,
  },
  chipActive: { backgroundColor: COLORS.primary },
  chipText: { fontSize: 12.5, fontWeight: '600', color: COLORS.textSecondary },
  chipTextActive: { color: '#FFFFFF' },
  exportRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  exportBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 12,
  },
  exportText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '700' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 },
  kpiBox: {
    width: '31%',
    minWidth: 105,
    flexGrow: 1,
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  kpiVal: { fontSize: 18, fontWeight: '800', color: COLORS.text },
  kpiLabel: { fontSize: 11.5, color: COLORS.textSecondary, marginTop: 3 },
  listHeading: { fontSize: 15, fontWeight: '700', color: COLORS.text, marginBottom: 10 },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    padding: 28,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyTitle: { fontSize: 14.5, fontWeight: '700', color: COLORS.textSecondary, marginTop: 10 },
  empCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginBottom: 10,
    ...SHADOWS.card,
  },
  empHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  empName: { fontSize: 14.5, fontWeight: '800', color: COLORS.text },
  empPos: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  hoursPill: {
    backgroundColor: COLORS.primaryLight,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  hoursPillText: { fontSize: 12.5, fontWeight: '700', color: COLORS.primary },
  metricsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 },
  metricItem: { fontSize: 12.5, color: COLORS.textSecondary, fontWeight: '600' },
});
