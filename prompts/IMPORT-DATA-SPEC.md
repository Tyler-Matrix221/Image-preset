# Đặc tả JSON để AI trích xuất & bổ sung dữ liệu cho Studio Màu

> Tài liệu này dùng để gửi cho AI (Muse AI, Gemini, ChatGPT, Claude...) đọc và xuất ra **file `.json` hợp lệ**, giúp developer import trực tiếp vào mã nguồn của project **Studio Màu** (không phải tính năng UI cho người dùng cuối).

---

## Quy tắc chung khi AI xuất kết quả
1. Luôn trả về **1 mảng JSON hợp lệ (`[...]`)**, mã hóa UTF-8, **không kèm giải thích thừa** ngoài khối JSON.
2. Mọi nội dung văn bản hiển thị viết bằng **tiếng Việt** ngắn gọn, tự nhiên, thực tế.
3. Chỉ trích xuất các chi tiết thực sự nhìn thấy trong ảnh nguồn, không bịa đặt đồ vật hoặc thông số không có thật.

---

## PHẦN 1: Dữ liệu `Canh chụp & Tạo dáng`
Dùng để bổ sung vào kho góc chụp & bố cục của project (`public/sam-angles.json`, đọc bởi `src/rules/samAngles.ts`).

### Schema mỗi phần tử trong mảng `[...]`
- `id` *(string, bắt buộc)*: Mã định danh không dấu, chữ thường, nối bằng gạch ngang (vd: `"cafe-window-portrait"`).
- `title` *(string, bắt buộc)*: Tên ngắn gọn của mẹo chụp (4–8 từ).
- `sceneTags` *(string[], bắt buộc)*: 3–6 từ khóa bối cảnh tiếng Việt (vd: `["quán cafe", "cửa sổ", "trong nhà"]`).
- `compositionRule` *(string, bắt buộc)*: Quy tắc bố cục chính (vd: `"Bố cục 1/3 + Ánh sáng tạt"`).
- `gridOverlay` *(string, bắt buộc)*: **Chỉ chọn 1 trong 5 giá trị sau**:
  - `"rule-of-thirds"` (Lưới 1/3)
  - `"leading-line"` (Đường dẫn)
  - `"symmetry"` (Đối xứng / Chính giữa)
  - `"diagonal"` (Đường chéo)
  - `"frame-in-frame"` (Khung trong khung)
- `cameraSpec` *(object, bắt buộc)*:
  - `zoomOrFocal` *(string)*: Mức zoom hoặc tiêu cự khuyên dùng (vd: `"3x"`, `"5x"`, `"1x"`, `"0.5x"`, `"85mm"`).
  - `cameraAngle` *(string)*: Độ cao và góc đặt máy (vd: `"Ngang vai, hơi chếch 30°"`, `"Hạ máy thấp ngang eo"`).
  - `subjectPlacement` *(string)*: Vị trí đặt chủ thể trong khung (vd: `"Giao điểm 1/3 phải"`).
- `dontDo` *(string, bắt buộc)*: 1 câu mô tả lỗi sai cần tránh (❌).
- `doInstead` *(string, bắt buộc)*: 1–2 câu hướng dẫn cách chụp đúng (✅).
- `pose` *(object, bắt buộc)*:
  - `poseTitle` *(string)*: Tên tư thế ngắn gọn 2–5 từ.
  - `tip` *(string)*: 1 câu chỉ dẫn rõ **vị trí trước/sau/trái/phải**, **tay trái/tay phải làm gì**, và **hướng ánh mắt**.
  - `modelGender` *(string)*: **Chỉ chọn 1 trong 5 giá trị**: `"female"` | `"male"` | `"couple"` | `"child"` | `"elderly"`.
  - `xPercent` *(number, `10..90`)*: Tọa độ ngang (%) vị trí mẫu trên khung ảnh (`0` = mép trái, `100` = mép phải).
  - `yPercent` *(number, `25..82`)*: Tọa độ dọc (%) tâm người mẫu (`0` = mép trên, `100` = mép dưới).
  - `flipHorizontal` *(boolean)*: `true` nếu mẫu hướng sang trái, `false` nếu hướng sang phải hoặc nhìn thẳng.

### Ví dụ Output chuẩn (Phần 1)
```json
[
  {
    "id": "cafe-window-portrait",
    "title": "Quán cafe cạnh cửa sổ — Zoom 3x",
    "sceneTags": ["quán cafe", "cửa sổ", "trong nhà", "ánh sáng tự nhiên"],
    "compositionRule": "Bố cục 1/3 + Ánh sáng tạt",
    "gridOverlay": "rule-of-thirds",
    "cameraSpec": {
      "zoomOrFocal": "3x",
      "cameraAngle": "Ngang tầm mắt, hơi chếch 30° về phía cửa sổ",
      "subjectPlacement": "Giao điểm 1/3 phải"
    },
    "dontDo": "Chụp góc rộng 1x lấy cả bàn ghế lộn xộn và người ngồi xung quanh.",
    "doInstead": "Chuyển sang zoom 3x để nén hậu cảnh, đặt mẫu ở điểm 1/3 phải đón ánh sáng tạt từ cửa sổ.",
    "pose": {
      "poseTitle": "Chống cằm nhìn ra cửa",
      "tip": "Ngồi trên ghế sát cửa sổ, tay phải chống nhẹ cằm, tay trái đặt thả lỏng lên mặt bàn, mắt nhìn ra ngoài cửa.",
      "modelGender": "female",
      "xPercent": 66,
      "yPercent": 58,
      "flipHorizontal": true
    }
  }
]
```

---

## PHẦN 2: Dữ liệu `Chỉnh màu` (Preset màu)
Dùng để bổ sung preset vào `src/rules/presets.ts` (khớp schema `Preset` & `EditParams` trong `src/rules/params.ts`).

### Schema mỗi phần tử trong mảng `[...]`
- `id` *(string, bắt buộc)*: Mã không dấu, viết thường, nối bằng gạch ngang (vd: `"film-nang-chieu"`).
- `name` *(string, bắt buộc)*: Tên hiển thị ngắn gọn tiếng Việt (2–4 từ, tối đa 30 ký tự).
- `params` *(object, bắt buộc)*:
  - **Nhóm Ánh sáng:**
    - `exposure` *(number, `-2.0 .. 2.0`, bước `0.05`)* — Phơi sáng
    - `contrast` *(number, `-100 .. 100`)* — Tương phản
    - `highlights` *(number, `-100 .. 100`)* — Vùng sáng
    - `shadows` *(number, `-100 .. 100`)* — Vùng tối
    - `whites` *(number, `-100 .. 100`)* — Điểm trắng
    - `blacks` *(number, `-100 .. 100`)* — Điểm đen
  - **Nhóm Màu sắc:**
    - `temperature` *(number, `-1000 .. 1000`)* — Độ K lệch (`< 0` ngả lạnh/xanh, `> 0` ngả ấm/vàng)
    - `tint` *(number, `-100 .. 100`)* — Sắc độ (`< 0` ngả xanh lá, `> 0` ngả hồng tím)
    - `saturation` *(number, `-100 .. 100`)* — Độ bão hòa tổng
    - `vibrance` *(number, `-100 .. 100`)* — Độ rực màu thông minh
  - **Nhóm `hsl` (đủ cả 8 kênh, mỗi kênh gồm `hue`, `saturation`, `luminance` từ `-100 .. 100`):**
    - `red`, `orange`, `yellow`, `green`, `aqua`, `blue`, `purple`, `magenta`
    - *Lưu ý bảo vệ màu da chân dung:* Kênh `orange` đại diện chính cho da người; nếu làm tông lạnh, giữ `hsl.orange.saturation <= 0`.
- `splitTone` *(object, tùy chọn)*:
  - `shadow`: `{ "hue": number (0..360), "saturation": number (0..100) }`
  - `balance` *(number, `-100 .. 100`, tùy chọn)*

### Ví dụ Output chuẩn (Phần 2)
```json
[
  {
    "id": "film-nang-chieu",
    "name": "Nắng chiều Film",
    "params": {
      "exposure": 0.15,
      "contrast": 12,
      "highlights": -25,
      "shadows": 20,
      "whites": 10,
      "blacks": -10,
      "temperature": 180,
      "tint": 4,
      "saturation": -5,
      "vibrance": 15,
      "hsl": {
        "red": { "hue": 0, "saturation": 8, "luminance": 4 },
        "orange": { "hue": -4, "saturation": -6, "luminance": 6 },
        "yellow": { "hue": -8, "saturation": -15, "luminance": 5 },
        "green": { "hue": -12, "saturation": -25, "luminance": -4 },
        "aqua": { "hue": 0, "saturation": -10, "luminance": 0 },
        "blue": { "hue": -6, "saturation": -12, "luminance": -5 },
        "purple": { "hue": 0, "saturation": 0, "luminance": 0 },
        "magenta": { "hue": 0, "saturation": 0, "luminance": 0 }
      }
    },
    "splitTone": {
      "shadow": { "hue": 210, "saturation": 12 },
      "balance": 0
    }
  }
]
```
