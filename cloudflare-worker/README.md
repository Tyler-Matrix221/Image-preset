# Cloudflare Worker Proxy cho Studio Màu

Proxy siêu nhẹ (miễn phí 100.000 request/ngày trên Cloudflare Workers) giúp:
1. Giấu `GEMINI_API_KEY` demo an toàn trên server Cloudflare (không lộ ra trình duyệt/GitHub).
2. Giới hạn số lượt AI miễn phí mỗi ngày (mặc định `5 lượt/ngày/IP`, reset lúc 00:00 giờ VN).
3. Khi hết lượt miễn phí, trả về `429 DAILY_LIMIT_REACHED` để Frontend tự động mở hộp thoại cho người dùng nhập API Key cá nhân.

## Cài đặt & Deploy (chỉ làm 1 lần duy nhất)

```bash
cd cloudflare-worker
npm install

# 1. Đăng nhập Cloudflare (mở trình duyệt xác nhận 1 lần)
npx wrangler login

# 2. Tạo KV namespace để đếm lượt theo ngày (copy id dán vào wrangler.toml)
npx wrangler kv namespace create RATE_LIMIT_KV

# 3. Lưu API Key demo bí mật lên Cloudflare (không lưu vào code)
npx wrangler secret put GEMINI_API_KEY

# 4. Deploy Worker
npx wrangler deploy
```

Sau khi deploy xong, copy URL dạng `https://studio-mau-gemini-proxy.<subdomain>.workers.dev` gắn vào GitHub Repository Variable `VITE_DEMO_PROXY_URL` (Settings → Secrets and variables → Actions → Variables). Từ đó về sau, mỗi lần push code lên `main`, GitHub Pages tự động build & dùng proxy này mà không cần cấu hình lại.

## OpenAI dự phòng khi Gemini quá tải

Các yêu cầu phân tích góc chụp và màu ảnh ưu tiên Gemini. Khi Gemini gặp lỗi tạm thời, hết hạn mức hoặc phản hồi quá chậm, Worker có thể xử lý bằng `OPENAI_API_KEY`. Với key Gemini cá nhân, trình duyệt gọi Gemini trực tiếp rồi gửi ảnh thu nhỏ và câu lệnh tới route `/vision-fallback` khi cần. Giới hạn lượt của Worker áp dụng cho cả hai luồng.

## Xóa vật thể bằng OpenAI

Route `POST /object-removal` dùng `OPENAI_API_KEY` phía Worker và token đăng nhập Google của ứng dụng để gửi ảnh và mặt nạ tới OpenAI Images Edits. Nếu Worker đã có secret này cho Vision fallback thì có thể dùng lại. Nếu chưa có, chạy `npx wrangler secret put OPENAI_API_KEY` từ thư mục `cloudflare-worker`.

Route `POST /face-retouch` dùng cùng key và cơ chế xác thực. Route `POST /subject-restore-gemini` dùng `GEMINI_API_KEY` để gọi Gemini 3.1 Flash Image. Dự án của key cần bật thanh toán và có hạn mức cho model chỉnh ảnh này. Ứng dụng dùng mặt nạ để ghép vùng chủ thể từ kết quả Gemini vào ảnh gốc. Trường `reference` là tùy chọn, chứa ảnh PNG vùng mặt tham chiếu, vuông từ 36 đến 1024 px.

Các công cụ dùng chung hạn mức chỉnh ảnh theo `AUTH_DAILY_LIMIT` cho mỗi tài khoản. Hạn mức đặt lại lúc 0 giờ Việt Nam. Lượt được ghi nhận trước khi gọi OpenAI, kể cả khi người dùng hủy hoặc API trả lỗi.

Chạy `npm run deploy` trong thư mục này để đưa route và Durable Object đếm lượt lên Worker.
