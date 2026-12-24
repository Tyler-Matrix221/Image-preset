# 🎨 Studio Màu — Hướng Dẫn & Tính Năng

**Studio Màu** là ứng dụng web chỉnh màu ảnh miễn phí, gọn nhẹ, hoạt động mượt mà trên trình duyệt điện thoại và máy tính tại:  
👉 **https://tyler-matrix221.github.io/Image-preset/**

Ảnh của bạn được xử lý trực tiếp trên thiết bị bằng WebGL (giữ nguyên bố cục và độ phân giải gốc).

---

## ✨ Các tính năng nổi bật

### 1. Preset màu, Nhập & Lưu công thức
- **Preset có sẵn:** *Gốc*, *Tông lạnh*, *Tông ấm*, *Film nhạt*.
- **Nhập file `.xmp` & `.cube`:** Nạp trực tiếp preset Lightroom (`.xmp`) và 3D LUT (`.cube`) từ máy.
- **Lưu & Xuất Preset:** Nút **Lưu** giúp giữ lại màu bạn đã chỉnh ngay trên máy (không bị mất khi tải lại trang) và xuất ra file `.xmp` để chia sẻ.

### 2. Trợ lý AI chỉnh màu (Gemini Flash)
- **Hot Trend TikTok theo tuần:** Chọn nhanh các phong cách màu đang thịnh hành hoặc tự gõ mô tả màu bạn thích.
- **Chỉnh ảnh theo mẫu bằng AI:** AI đánh giá ánh sáng/màu sắc, nhận diện vùng da và vùng cần giữ chi tiết trên ảnh gốc. App làm mịn nhẹ theo vùng bằng bộ lọc giữ biên, giữ nguyên hình học và nền. Có bản xem trước Trước/Sau và lớp hiển thị vùng da trước khi áp dụng; Hoàn tác/Làm lại bao gồm cả làm mịn. Cường độ chỉ điều khiển ánh sáng/màu; preset lưu ánh sáng/màu, không lưu vùng da dành riêng cho ảnh này. Xử lý da ở độ phân giải xem trước (tối đa 2048px cạnh dài); cần kiểm tra nhận diện và chất lượng trước khi áp dụng. Dùng Gemini/OpenAI phân tích, không cần key XAH chỉnh ảnh hay deploy route mới.
- **Dùng thử miễn phí:** Tặng sẵn **5 lượt AI miễn phí mỗi ngày**. Khi hết lượt, bạn có thể nhập **Google Gemini API Key cá nhân** (bấm ⚙️) để dùng không giới hạn hoặc quay lại vào ngày hôm sau.

### 3. Tinh chỉnh thủ công & Hoàn tác
- **Ánh sáng & Màu sắc (10 thông số):** Phơi sáng, Tương phản, Vùng sáng, Vùng tối, Điểm trắng, Điểm đen, Nhiệt độ màu, Sắc thái, Độ rực rỡ, Độ bão hòa.
- **HSL 8 dải màu:** Tinh chỉnh riêng Sắc độ, Độ bão hòa và Độ sáng cho từng màu.
- **Hoàn tác / Làm lại (Undo / Redo):** Quay lại bước chỉnh trước đó bất cứ lúc nào.

### 4. So sánh & Xuất ảnh chuẩn TikTok / Facebook
- **Kéo rèm so sánh Trước / Sau** ngay trên ảnh + nút **Giữ để xem gốc** + thanh trượt **Cường độ (0% – 100%)**.
- **Xuất ảnh theo nền tảng:** Chọn nhanh kích thước **Ảnh gốc**, **TikTok / Reels (9:16)**, **Facebook / IG Dọc (4:5)**, **Vuông (1:1)**, **Ngang (16:9)** với định dạng **JPEG** hoặc **PNG**.
