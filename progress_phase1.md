# Progress — Phase 1: Mesh Localization Benchmark

Đọc `SPEC.md` trước khi thực hiện. Nếu repo đã có code, kiểm kê và tái sử dụng phần phù hợp; không xóa code cũ tùy tiện. Cập nhật checklist này theo kết quả thực tế. Không đánh dấu hoàn thành nếu chưa kiểm thử.

## 1. Cài dependency

- [ ] Kiểm tra Node.js 22+ và package manager hiện có.
- [ ] Cài toàn bộ dependency, kể cả thư viện desktop:

```bash
npm install @google/genai sharp zod screenshot-desktop @nut-tree-fork/nut-js
npm install -D typescript tsx @types/node vitest
```

- [ ] Khởi tạo TypeScript config nếu chưa có; kiểm tra import và native binary trên Windows.
- [ ] Nếu thư viện desktop không tương thích, ghi rõ lỗi và đề xuất thay thế; không để lỗi desktop chặn benchmark ảnh. Chưa thao tác chuột/bàn phím thật.

## 2. Kết nối API và smoke test

- [ ] Tạo `.env.example`, cấu hình `GEMINI_API_KEY` và model ID; bảo vệ `.env` bằng `.gitignore`.
- [ ] Dùng SDK liệt kê model khả dụng, chọn một model Flash-Lite hoặc Flash có hỗ trợ ảnh và structured output, ưu tiên free tier. Xác nhận quota thực tế nếu có thể.
- [ ] Gọi API bằng prompt text đơn giản.
- [ ] Gửi một ảnh đơn giản, yêu cầu model nhận diện nội dung và định vị một mục tiêu bằng JSON.
- [ ] Ghi model ID, latency, token usage và lỗi thực tế. Nếu thiếu key/quota, báo blocker; không giả lập kết quả thành kết quả API thật.

## 3. Triển khai khung dự án

- [ ] Tạo các module theo `SPEC.md`.
- [ ] Implement Gemini locator, mesh generator, dataset loader, evaluator, sweeper và report.
- [ ] Chuẩn bị 4–6 screenshot sample, tổng khoảng 20 mục tiêu gồm nút lớn, icon nhỏ, checkbox và mục tiêu sát nhau; đánh dấu bbox thủ công. Dùng ảnh không chứa dữ liệu riêng tư.
- [ ] Viết unit test cho chuyển đổi tọa độ, ô biên, hit/miss và validation.
- [ ] Tạo CLI chạy baseline, một cấu hình mesh hoặc sweep. Có giới hạn request, rate limit cấu hình được, lưu kết quả và resume.

## 4. Chạy sweeper và báo cáo

- [ ] Chạy baseline không mesh trên toàn bộ tập tuning.
- [ ] Sweep kích thước ô: 16, 24, 32, 48, 64 px. Điểm xuất phát đề xuất: nét 1 px, opacity 100%, màu đỏ, đường chính mỗi 5 ô và nhãn đường chính. Đây chỉ là cấu hình thử, không phải kết luận tối ưu.
- [ ] Chọn 1–2 mật độ tốt nhất, thử từng nhóm nhỏ về opacity, độ dày, màu, nhãn hoặc nét đứt nếu quota cho phép. Không chạy Cartesian product toàn bộ.
- [ ] Kiểm tra cấu hình tốt nhất và baseline trên mục tiêu/screenshot giữ riêng chưa dùng để tuning; lặp lại nếu đủ quota.
- [ ] Mặc định chạy tuần tự, giới hạn tối đa 6 request/phút hoặc thấp hơn theo quota. Budget ban đầu 150 request, có thể cấu hình; dừng và báo cáo khi hết budget/quota. Không tự bật billing.
- [ ] Xuất `results/` gồm JSONL, CSV, ảnh debug (bbox xanh, điểm dự đoán đỏ) và `report.md`.

Báo cáo phải ghi model, cấu hình, số request, hit rate, sai số pixel, latency, token usage, lỗi và cấu hình đề xuất. So sánh trực tiếp với baseline; nếu mesh không cải thiện thì nói rõ. Phân biệt kết quả tuning với validation và nêu giới hạn của tập mẫu nhỏ.

## Điều kiện kết thúc

Dependency đã được kiểm tra, API smoke test có kết quả thật, khung benchmark hoạt động, sweeper đã chạy với baseline và có báo cáo. Nếu bị chặn bởi API key, quota hoặc dependency, ghi rõ phần chưa hoàn thành và cách tiếp tục.

Dừng sau khi báo cáo Phase 1. Không triển khai desktop controller hay agent loop.
