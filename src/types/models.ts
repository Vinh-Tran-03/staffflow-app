export type UserRole = 'manager' | 'employee';
export type AccountStatus = 'active' | 'locked';

export interface UserAccount {
  id: string;
  username: string;
  passwordHash: string;
  role: UserRole;
  status: AccountStatus;
  employeeId: string;
  sessionVersion: number;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeProfile {
  id: string;
  employeeCode: string;
  fullName: string;
  position: string;
  phone: string;
  email: string;
  userId: string;
  role: UserRole;
  status: AccountStatus;
  isSeasonal?: boolean;
  sortOrder?: number;
  createdAt: string;
  updatedAt: string;
}

export interface SeasonalRegistration {
  id: string; // `${date}_${employeeId}`
  date: string; // YYYY-MM-DD
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  timeText: string; // e.g. "06:00 - 14:00" or "OFF"
  isOff: boolean;
  note: string;
  createdAt: string; // Used for 1-hour self-edit window
  updatedAt: string;
}

export interface SeasonalEditRequest {
  id: string;
  registrationId: string;
  date: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  requestedTimeText: string;
  requestedIsOff: boolean;
  reason: string;
  status: AdjustmentStatus;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

export interface AuthSession {
  user: UserAccount;
  employee: EmployeeProfile;
  loginMethod: 'password' | 'qr' | 'face' | 'fingerprint';
  loggedInAt: string;
}

export type ScheduleStatus = 'pending' | 'draft' | 'published' | 'error';

export interface ParsedShiftRange {
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
  isOvernight: boolean;
  minutes: number;
}

export interface ScheduleRow {
  id: string;
  scheduleId: string;
  date: string; // YYYY-MM-DD
  stt: number;
  rawName: string;
  employeeId: string | null;
  employeeCode: string;
  employeeName: string;
  position: string;
  rawTimeText: string;
  parsedShifts: ParsedShiftRange[];
  ocrTotalHours: number | null;
  calculatedTotalHours: number;
  isOff: boolean;
  warnings: string[];
  matchedConfidence: 'exact' | 'ambiguous' | 'unmatched';
}

export interface DailySchedule {
  id: string; // YYYY-MM-DD
  date: string; // YYYY-MM-DD
  imageUri: string | null;
  externalImageUri?: string | null;
  systemGeneratedImageUri?: string | null;
  rawOcrText: string;
  status: ScheduleStatus;
  version: number;
  createdBy: string;
  createdByName: string;
  publishedBy: string | null;
  publishedByName: string | null;
  publishedAt: string | null;
  updatedAt: string;
  rowCount: number;
  warningCount: number;
}

export interface BiometricProfile {
  employeeId: string;
  userId: string;
  employeeCode: string;
  employeeName: string;
  faceModel: 'Facenet512';
  faceEmbedding: number[] | null;
  faceEnrolledAt: string | null;
  fingerprintHash: string | null;
  fingerprintDeviceId: string | null;
  fingerprintEnrolledAt: string | null;
  updatedAt: string;
}

export interface ShiftItem {
  id: string;
  scheduleId: string;
  scheduleRowId: string;
  date: string; // YYYY-MM-DD
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  shiftIndex: number;
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
  isOvernight: boolean;
  scheduledMinutes: number;
  isOff: boolean;
  createdAt: string;
}

export type AttendanceStatus =
  | 'not_started'
  | 'checked_in'
  | 'checked_out'
  | 'late'
  | 'early_leave'
  | 'missing_punch'
  | 'off';

export interface AttendanceRecord {
  id: string;
  shiftId: string;
  scheduleId: string;
  date: string; // YYYY-MM-DD
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  shiftIndex: number;
  scheduledStart: string; // HH:mm
  scheduledEnd: string;   // HH:mm
  isOvernight: boolean;
  scheduledMinutes: number;
  isOff: boolean;
  checkInAt: string | null;  // ISO string
  checkOutAt: string | null; // ISO string
  actualMinutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  status: AttendanceStatus;
  verificationMethod?: 'manual' | 'facenet512' | 'fingerprint';
  verificationScore?: number | null;
  adjustedBy: string | null;
  adjustedByName: string | null;
  adjustedAt: string | null;
  adjustReason: string | null;
  updatedAt: string;
}

export type AdjustmentStatus = 'pending' | 'approved' | 'rejected';

export interface AttendanceAdjustment {
  id: string;
  attendanceId: string;
  shiftId: string;
  date: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  requestedCheckIn: string | null;  // HH:mm
  requestedCheckOut: string | null; // HH:mm
  reason: string;
  status: AdjustmentStatus;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
}

export type NotificationType =
  | 'schedule_published'
  | 'schedule_updated'
  | 'schedule_deleted'
  | 'attendance_checkin'
  | 'attendance_checkout'
  | 'attendance_alert'
  | 'adjustment_requested'
  | 'adjustment_reviewed'
  | 'account_updated'
  | 'app_update'
  | 'chat_message'
  | 'direct_message'
  | 'incoming_call'
  | 'uninstall_request';

export interface AppNotification {
  id: string;
  recipientUserId: string;
  type: NotificationType;
  title: string;
  message: string;
  relatedDate: string | null;
  relatedShiftId: string | null;
  isRead: boolean;
  createdAt: string;
}

export type ChatMessageType = 'text' | 'app_update';

export interface ChatMessage {
  id: string;
  senderUserId: string;
  senderEmployeeId: string;
  senderName: string;
  senderCode: string;
  senderRole: UserRole;
  type: ChatMessageType;
  text: string;
  targetVersion?: string;
  downloadUrl?: string;
  iosUrl?: string;
  webUrl?: string;
  changelog?: string;
  forceUpdate?: boolean;
  createdAt: string;
}

export interface DirectMessage {
  id: string;
  conversationId: string;
  senderUserId: string;
  senderEmployeeId: string;
  senderName: string;
  recipientUserId: string;
  recipientEmployeeId: string;
  recipientName: string;
  text: string;
  isRead: boolean;
  createdAt: string;
}

export type CallMode = 'audio' | 'video';
export type CallStatus = 'ringing' | 'connected' | 'rejected' | 'ended' | 'missed';

export interface CallSession {
  id: string;
  scope: 'direct' | 'team';
  mode: CallMode;
  callerUserId: string;
  callerName: string;
  callerCode: string;
  calleeUserId: string; // '__team__' for team call
  calleeName: string;
  status: CallStatus;
  offerSdp?: string | null;
  answerSdp?: string | null;
  callerCandidates?: string[];
  calleeCandidates?: string[];
  createdAt: string;
  answeredAt?: string | null;
  endedAt?: string | null;
}

export interface UninstallRequest {
  id: string;
  userId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  devicePlatform: string;
  reason: string;
  status: AdjustmentStatus;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AppUpdateRelease {
  releaseId: string;
  latestVersion: string;
  changelog: string;
  downloadUrl: string;
  iosUrl?: string;
  webUrl?: string;
  forceUpdate: boolean;
  publishedBy: string;
  publishedAt: string;
}

export interface SeasonalVisibilityConfig {
  allowSeasonalViewAll: boolean;
  updatedBy: string;
  updatedAt: string;
}

export interface AttendanceAnomalySummary {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  month: string; // YYYY-MM
  lateCount: number;
  totalLateMinutes: number;
  earlyLeaveCount: number;
  totalEarlyMinutes: number;
  missingPunchCount: number;
  totalViolations: number;
  severity: 'warning' | 'high';
  latestViolationDate: string;
}

export type QrPurpose = 'login' | 'attendance_location';

export interface QrCredential {
  id: string;
  userId: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  token: string;
  purpose: QrPurpose;
  expiresAt: string | null;
  revoked: boolean;
  revokedAt: string | null;
  createdAt: string;
  createdBy: string;
}

export interface AuditLog {
  id: string;
  actorUserId: string;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  beforeSummary: string;
  afterSummary: string;
  note: string;
  createdAt: string;
}

export interface ReportExportLog {
  id: string;
  exportedBy: string;
  exportedByName: string;
  role: UserRole;
  scope: string;
  period: string;
  format: 'xlsx' | 'pdf';
  createdAt: string;
}

export interface EmployeeMonthlySummary {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  position: string;
  workingDays: number;
  offDays: number;
  totalShifts: number;
  scheduledHours: number;
  actualHours: number;
  lateCount: number;
  earlyLeaveCount: number;
  missingPunchCount: number;
}
