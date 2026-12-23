import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { COLORS } from '../theme/colors';
import { AttendanceStatus, ScheduleStatus } from '../types/models';
import { getAttendanceStatusLabel } from '../utils/time';

export function AttendanceStatusBadge({ status }: { status: AttendanceStatus }) {
  const palette = {
    not_started: { bg: COLORS.surfaceMuted, fg: COLORS.textSecondary },
    checked_in: { bg: COLORS.infoBg, fg: COLORS.infoText },
    checked_out: { bg: COLORS.successBg, fg: COLORS.successText },
    late: { bg: COLORS.warningBg, fg: COLORS.warningText },
    early_leave: { bg: COLORS.purpleBg, fg: COLORS.purpleText },
    missing_punch: { bg: COLORS.dangerBg, fg: COLORS.dangerText },
    off: { bg: '#E2E8F0', fg: '#475569' },
  }[status];

  return (
    <View style={[styles.badge, { backgroundColor: palette.bg }]}>
      <Text style={[styles.text, { color: palette.fg }]}>
        {getAttendanceStatusLabel(status)}
      </Text>
    </View>
  );
}

export function ScheduleStatusBadge({ status }: { status: ScheduleStatus }) {
  const map: Record<ScheduleStatus, { label: string; bg: string; fg: string }> = {
    pending: { label: 'Chờ xử lý', bg: COLORS.surfaceMuted, fg: COLORS.textSecondary },
    draft: { label: 'Chờ duyệt', bg: COLORS.warningBg, fg: COLORS.warningText },
    published: { label: 'Đã công bố', bg: COLORS.successBg, fg: COLORS.successText },
    error: { label: 'Có lỗi', bg: COLORS.dangerBg, fg: COLORS.dangerText },
  };
  const item = map[status];
  return (
    <View style={[styles.badge, { backgroundColor: item.bg }]}>
      <Text style={[styles.text, { color: item.fg }]}>{item.label}</Text>
    </View>
  );
}

export function RoleBadge({ role }: { role: 'manager' | 'employee' }) {
  const isMgr = role === 'manager';
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: isMgr ? COLORS.primaryLight : COLORS.surfaceMuted },
      ]}
    >
      <Text
        style={[
          styles.text,
          { color: isMgr ? COLORS.primary : COLORS.textSecondary },
        ]}
      >
        {isMgr ? 'Quản lý' : 'Nhân viên'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignSelf: 'flex-start',
  },
  text: {
    fontSize: 12,
    fontWeight: '600',
  },
});
