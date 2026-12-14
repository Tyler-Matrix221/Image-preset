# Hướng dẫn Muse AI tổng hợp bộ góc chụp & bố cục (Schema cho Studio Màu)

## Mục tiêu
Quét qua các bài đăng / hình ảnh hướng dẫn chụp ảnh ("ĐỪNG CHỤP THẾ NÀY ❌" vs "HÃY CHỤP THẾ NÀY ✅" của Sam Nguyễn) và tổng hợp thành **1 mảng JSON hợp lệ** để tích hợp trực tiếp vào ứng dụng **Studio Màu**.

---

## Quy tắc trích xuất
1. Mỗi cặp ảnh (hoặc mỗi mẹo góc chụp) tạo thành **1 phần tử JSON** trong mảng `[...]`.
2. **Ngôn ngữ:** Viết hoàn toàn bằng **tiếng Việt** ngắn gọn, thực tế, dễ hiểu cho người mới cầm máy.
3. **Giữ nguyên thông số gốc** mà tác giả nhắc trong ảnh/caption: mức zoom điện thoại (`0.5x`, `1x`, `2x`, `3x`, `5x`), tên bố cục (`1/3`, `đường dẫn`, `đối xứng`, `khung trong khung`, `góc thấp`, `tiền cảnh`...).
4. Mô tả rõ **vị trí mẫu** và **tư thế** (`tay trái/tay phải`, `hướng đầu/ánh mắt`, `đứng hay ngồi`) để AI vẽ khớp lên ảnh nền.
5. **Chỉ trả về JSON hợp lệ** (UTF-8, không kèm văn bản thừa ngoài khối JSON).

---

## Cấu trúc Schema chuẩn

Mỗi phần tử trong mảng JSON có định dạng như sau:

- `id` *(string)*: Mã định danh không dấu, viết thường, nối bằng gạch ngang (vd: `"garden-leading-lines-5x"`).
- `title` *(string)*: Tên ngắn gọn của mẹo chụp (4–8 từ).
- `sceneTags` *(string[])*: 3–6 từ khóa bối cảnh tiếng Việt (vd: `["vườn hoa", "lối đi", "ngoài trời"]`).
- `compositionRule` *(string)*: Quy tắc bố cục chính (vd: `"Bố cục 1/3 + Đường dẫn"`).
- `gridOverlay` *(string)*: Chọn 1 trong các giá trị:
  - `"rule-of-thirds"` (Lưới 1/3)
  - `"leading-line"` (Đường dẫn)
  - `"symmetry"` (Đối xứng / Chính giữa)
  - `"diagonal"` (Đường chéo)
  - `"frame-in-frame"` (Khung trong khung)
- `cameraSpec` *(object)*:
  - `zoomOrFocal` *(string)*: Mức zoom / tiêu cự khuyên dùng (vd: `"5x (hoặc 3x)"`, `"1x"`, `"0.5x góc rộng"`).
  - `cameraAngle` *(string)*: Góc đặt máy & độ cao máy (vd: `"Hạ máy ngang eo, hơi hất nhẹ lên"`, `"Ngang vai, chếch sang bên"`).
  - `subjectPlacement` *(string)*: Vị trí đặt chủ thể trong khung hình (vd: `"Giao điểm 1/3 dưới-phải"`).
- `dontDo` *(string)*: 1 câu mô tả lỗi sai ở ảnh ❌ (*Đừng chụp thế này*).
- `doInstead` *(string)*: 1–2 câu hướng dẫn cách chụp đúng ở ảnh ✅ (*Hãy chụp thế này*).
- `pose` *(object)*:
  - `poseTitle` *(string)*: Tên tư thế ngắn gọn 2–5 từ.
  - `tip` *(string)*: 1 câu chỉ dẫn tạo dáng rõ vị trí so với vật thể, tay trái/tay phải và hướng ánh mắt.
  - `modelGender` *(string)*: `"female"` | `"male"` | `"couple"`.
  - `xPercent` *(number, 18..82)*: Vị trí ngang (%) của người mẫu trên khung ảnh (`0` = mép trái, `100` = mép phải).
  - `yPercent` *(number, 42..75)*: Vị trí dọc (%) của tâm người mẫu (`0` = mép trên, `100` = mép dưới).
  - `flipHorizontal` *(boolean)*: `true` nếu mẫu hướng sang trái, `false` nếu mẫu hướng sang phải hoặc nhìn thẳng.

---

## Ví dụ mẫu (Output mong muốn)

```json
[
  {
    "id": "garden-leading-lines-5x",
    "title": "Đường dẫn vườn hoa — Zoom 5x & Bố cục 1/3",
    "sceneTags": ["vườn hoa", "lối đi", "hàng cây", "công viên", "ngoài trời"],
    "compositionRule": "Bố cục 1/3 + Đường dẫn",
    "gridOverlay": "rule-of-thirds",
    "cameraSpec": {
      "zoomOrFocal": "5x (hoặc 3x)",
      "cameraAngle": "Ngang vai, hơi chếch sang bên để giấu lối đi trống",
      "subjectPlacement": "Giao điểm 1/3 dưới-phải"
    },
    "dontDo": "Chụp góc rộng 1x đặt mẫu đứng chính giữa lối đi, lộ nền đất bùn và bầu trời xám trống phía trên.",
    "doInstead": "Chuyển sang tiêu cự 3x–5x để nén hậu cảnh hoa dày và xóa phông, đặt mẫu ở điểm 1/3 dưới-phải để luống hoa tạo đường dẫn tự nhiên.",
    "pose": {
      "poseTitle": "Nghiêng vai ngước nhẹ đón nắng",
      "tip": "Đứng sát mép luống hoa bên phải, xoay người nghiêng góc 45°, ngước nhẹ cằm hướng sang trái đón ánh nắng ấm.",
      "modelGender": "female",
      "xPercent": 72,
      "yPercent": 66,
      "flipHorizontal": true
    }
  }
]
```
