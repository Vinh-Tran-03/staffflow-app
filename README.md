# StaffFlow – Ứng dụng Quản lý Lịch làm việc & Chấm công (Android & iOS)

Ứng dụng đa nền tảng chạy trên **Android**, **iOS** (React Native + Expo) và **Web**, đồng bộ dữ liệu thời gian thực qua **Firebase Firestore** (`dtdmb1`).

## Tài khoản quản lý mặc định

- **Tên đăng nhập (TK):** `Admin`
- **Mật khẩu (MK):** `admin123`

*(Tài khoản `Admin` tự động được khởi tạo an toàn bằng mật khẩu băm SHA-256 trong collection `users` và `employees` của Firestore ngay khi mở ứng dụng lần đầu.)*

## Tính năng đã triển khai

1. **Đăng nhập & Phân quyền (`Quản lý` / `Nhân viên`):**
   - Đăng nhập bằng tài khoản/mật khẩu (băm SHA-256) hoặc **QR đăng nhập nhanh** (token ngẫu nhiên có thời hạn, có thể thu hồi, không chứa mật khẩu).
   - Quét QR bằng Camera trên Android/iOS hoặc dán mã token.
2. **Trang Cập nhật lịch hằng ngày & OCR (Quản lý):**
   - Chọn ngày áp dụng, tải ảnh từ thư viện hoặc chụp trực tiếp bằng Camera, xem trước ảnh.
   - Phân tích nội dung OCR (có sẵn nút **Tải mẫu OCR** để kiểm thử nhanh).
   - Hỗ trợ nhiều ca trong ngày (`06:00 - 11:00, 17:00 - 21:00`), ca qua đêm (`22:00 - 06:00`), và ngày nghỉ (`OFF`).
   - Đối chiếu nhân viên theo mã NV/họ tên (cảnh báo trùng tên, thiếu tài khoản, lệch tổng giờ OCR).
   - Lưu nháp (`Chờ duyệt`), công bố lịch (`Đã công bố`), thay ảnh, xóa lịch và xem lịch sử thay đổi (`audit_logs`).
3. **Trang Chấm công Realtime:**
   - Tự động sinh ca chấm công sau khi công bố lịch; không ghi đè lượt đã chấm công.
   - Nhân viên chấm công vào/ra ca, xem lịch theo ngày/tuần/tháng, gửi yêu cầu điều chỉnh công.
   - Quản lý theo dõi toàn bộ nhân viên theo thời gian thực (`onSnapshot`), lọc theo trạng thái, điều chỉnh công có lý do lưu vết, duyệt/từ chối yêu cầu điều chỉnh.
4. **Trang Báo cáo & Xuất tệp:**
   - Tổng hợp theo tháng: ngày làm, ngày OFF, tổng ca, giờ dự kiến vs giờ thực tế, đi trễ, về sớm, thiếu chấm công.
   - Nhân viên chỉ xem & xuất dữ liệu cá nhân; Quản lý xem & xuất toàn bộ hoặc từng nhân viên.
   - Xuất **Excel (`.xlsx`)** và **PDF (`.pdf`)** kèm thông tin kỳ báo cáo, người xuất, thời gian xuất.
5. **Hệ thống Thông báo Realtime:**
   - Thông báo tức thời khi công bố/cập nhật/hủy lịch, chấm công vào/ra, đi trễ, yêu cầu điều chỉnh công, cập nhật tài khoản.
   - Đánh dấu đã đọc / đọc tất cả và bấm vào thông báo để chuyển thẳng đến ngày liên quan.
6. **Quản lý Tài khoản & Nhật ký:**
   - Quản lý tạo, sửa, khóa/mở tài khoản, đặt lại mật khẩu, cấp/thu hồi QR đăng nhập và xem nhật ký hệ thống (`audit_logs`).

## Hướng dẫn chạy trên Android & iOS

### 1. Cài đặt dependencies
```bash
cd staffflow-app
npm install
```

### 2. Chạy thử ngay trên điện thoại Android & iOS (Expo Go)
```bash
npx expo start
```
- Mở ứng dụng **Expo Go** trên điện thoại Android hoặc iOS và quét mã QR hiển thị trong terminal.
- Hoặc chạy trực tiếp trên trình giả lập:
  - Android: `npm run android`
  - iOS (macOS): `npm run ios`
  - Web: `npm run web`

### 3. Build file cài đặt Android (`.apk`/`.aab`) và iOS (`.ipa`) với EAS Build
```bash
npm install -g eas-cli
eas login
eas build -p android --profile preview
eas build -p ios --profile preview
```

## Cấu trúc Firestore Collections (`dtdmb1`)

- `users`, `employees`
- `schedules`, `schedule_rows`, `shifts`
- `attendance_records`, `attendance_adjustments`
- `notifications`, `qr_credentials`, `audit_logs`, `report_exports`
