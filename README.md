# 🎨 Studio Màu — Chỉnh màu ảnh ngay trên trình duyệt

Ứng dụng web chỉnh sửa màu ảnh chạy hoàn toàn trên trình duyệt (React + Vite + TypeScript + WebGL + Tailwind CSS), giao diện sáng tối giản, tối ưu cho điện thoại. Ảnh gốc được xử lý ngay trên thiết bị bằng WebGL.

🌐 **Trải nghiệm online:** https://tyler-matrix221.github.io/Image-preset/

---

## ✨ Tính năng chính

- **Preset & Nhập file chuyên nghiệp:** 4 preset mặc định (*Gốc*, *Tông lạnh*, *Tông ấm*, *Film nhạt*), hỗ trợ nhập file `.xmp` (Lightroom/ACR) và 3D LUT `.cube`, tự động lưu preset cá nhân vào `localStorage` và hỗ trợ xuất ra file `.xmp`.
- **Trợ lý AI (Gemini Flash):**
  - Gợi ý màu theo **Hot Trend TikTok** (tự cập nhật theo tuần) hoặc prompt tùy chỉnh.
  - **Chỉnh ảnh theo mẫu bằng AI:** AI phân tích hai ảnh, đề xuất ánh sáng/màu sắc và xác định vùng da cùng vùng cần bảo vệ (móng, trang sức, mắt, tóc…). App làm mịn nhẹ có giữ biên trực tiếp trên ảnh gốc, không tạo lại khuôn mặt hay bàn tay. Xem Trước / Sau và vùng làm mịn trước khi bấm Áp dụng; hỗ trợ Hoàn tác/Làm lại. Không thay nền. Nhận diện vùng có thể chưa chính xác, cần kiểm tra bản xem trước.
  - Hỗ trợ **5 lượt AI miễn phí/ngày** qua Cloudflare Worker Proxy (`cloudflare-worker/`), hoặc nhập API Key cá nhân trong Cài đặt.
- **Tinh chỉnh thủ công & Lịch sử:** 10 thanh ánh sáng/màu sắc + HSL 8 dải màu + nút Hoàn tác / Làm lại (Undo / Redo).
- **Xóa vật thể:** Tô vùng cần xóa, xem thử kết quả điền nền, rồi áp dụng vào ảnh đang chỉnh. Hỗ trợ hoàn tác và xuất ở kích thước gốc.
- **Làm nét ảnh:** Bấm một lần để Gemini hỗ trợ làm nét người mẫu. Kết quả xuất hiện ngay trong ảnh đang chỉnh và có thể hoàn tác.
- **Chỉnh gương mặt:** Một nút để tự nhận diện gương mặt, chỉnh nhẹ vùng mắt và da, rồi áp dụng kết quả. MediaPipe nhận diện trên thiết bị và OpenAI xử lý vùng ảnh quanh mặt. Hỗ trợ ảnh có một người và dùng chung lượt chỉnh ảnh với Xóa vật thể.
- **So sánh & Xuất ảnh đa nền tảng:** Thanh kéo chia đôi **Trước / Sau**, nút **Giữ để xem gốc**, thanh **Cường độ (0–100%)**, và xuất ảnh theo kích thước **Ảnh gốc**, **TikTok/Reels (9:16)**, **Facebook/IG (4:5, 1:1, 16:9)** định dạng JPEG/PNG.

---

## 🚀 Chạy local

```bash
npm install
npm run dev
```

Mở trình duyệt tại `http://localhost:5173`.

### Thiết lập Xóa vật thể

Đăng nhập Google để dùng **Xóa vật thể**. Ứng dụng dùng Worker tại `VITE_DEMO_PROXY_URL` và đọc `OPENAI_API_KEY` từ secret của Worker.

Khi bấm **Xem thử**, ứng dụng gửi vùng ảnh lân cận và mặt nạ tới OpenAI qua Worker. Mỗi yêu cầu chuyển đến OpenAI dùng một lượt Xóa vật thể trong ngày. Chi phí API được tính cho dự án OpenAI của Worker. [Cấu hình Worker](cloudflare-worker/README.md#xóa-vật-thể-bằng-openai)

---

## 🏗️ Kiến trúc chính

- `src/lib/imageEngine.ts` — Engine WebGL (shader màu, 3D LUT trilinear, xuất ảnh đa tỷ lệ)
- `src/lib/geminiApi.ts` — Kết nối Gemini Flash & Cloudflare Worker Proxy
- `src/rules/` — Schema thông số (`params.ts`), Preset mặc định, `.xmp` import/export, `.cube` LUT parser, `customPresets.ts`, `tiktokTrends.ts`
- `src/components/` — `CanvasStage`, `PresetStrip`, `AiSuggestionPanel`, `AdjustPanel`, `ControlsPanel`, `ExportModal`, `ReferencePhotoEditModal`, `SettingsModal`
- `cloudflare-worker/` — Proxy serverless giới hạn lượt AI miễn phí theo ngày qua Cloudflare KV
