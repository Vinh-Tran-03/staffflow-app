============================================================
STAFFFLOW v0.0.9 – HƯỚNG DẪN CÀI ĐẶT TỰ ĐỘNG CHO iOS
============================================================

Lưu ý kỹ thuật từ Apple:
- File cài đặt iOS (.ipa) có chữ ký bắt buộc phải được biên dịch trên
  máy macOS (Xcode) và ký bằng tài khoản Apple Developer (không thể
  tạo file .ipa đã ký trực tiếp trên máy chủ Linux).

Gói này đã cấu hình sẵn toàn bộ mã nguồn iOS (ios/), app.json và eas.json
để bạn tạo link cài đặt tự động (OTA QR Code) cho iPhone/iPad chỉ với 1 lệnh:

------------------------------------------------------------
CÁCH 1 (KHUYÊN DÙNG – KHÔNG CẦN MÁY MAC, TỰ CÀI QUA MÃ QR):
------------------------------------------------------------
1. Cài Node.js (nếu chưa có), giải nén thư mục dự án và mở Terminal tại đó.
2. Đăng nhập Expo (miễn phí):
   npx eas-cli login
3. Chạy lệnh tạo bản tự động cài đặt iOS (Cloud Mac tự biên dịch):
   npx eas-cli build -p ios --profile preview
4. Đăng nhập tài khoản Apple Developer khi được hỏi -> chọn các thiết bị
   iPhone/iPad cần cài -> EAS sẽ trả về 1 MÃ QR / LINK CÀI TRỰC TIẾP.
5. Dùng camera iPhone quét mã QR -> bấm "Cài đặt" là ứng dụng StaffFlow
   tự động cài lên màn hình chính iOS.

------------------------------------------------------------
CÁCH 2 (CÓ MÁY MAC + XCODE):
------------------------------------------------------------
1. Mở Terminal trong thư mục dự án:
   npm install
   cd ios && pod install && cd ..
2. Mở file ios/StaffFlow.xcworkspace bằng Xcode.
3. Chọn Team (Signing & Capabilities), cắm iPhone hoặc chọn Archive
   để xuất file .ipa Ad-Hoc / TestFlight.
============================================================
