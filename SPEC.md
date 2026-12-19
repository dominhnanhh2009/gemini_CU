# Computer Use — Project Specification

## 1. Mục tiêu

Xây dựng computer-use agent tổng quát dựa trên screenshot và Gemini API. Thử nghiệm giả thuyết: phủ một mesh tọa độ lên screenshot giúp model định vị mục tiêu GUI chính xác hơn so với screenshot nguyên bản.

Ưu tiên đơn giản, tốc độ phát triển và chi phí API thấp. Không yêu cầu điều khiển thời gian thực hay độ chính xác từng pixel.

## 2. Technology stack

Node.js 22+ và TypeScript, chạy bằng `tsx`.

| Package | Vai trò |
|---|---|
| `@google/genai` | Gemini API chính thức |
| `sharp` | Xử lý ảnh, composite SVG mesh |
| `zod` | Validate response và cấu hình |
| `screenshot-desktop` | Chụp màn hình desktop |
| `@nut-tree-fork/nut-js` | Chuột và bàn phím; kiểm tra tương thích native trên Windows |
| `typescript`, `tsx`, `@types/node`, `vitest` | Development và testing |

> Ghi chú tương thích (Windows x64, Node.js v26.13.1): `@nut-tree-fork/nut-js@^4.2.6` (`@nut-tree-fork/libnut-win32@2.7.5`) bị lỗi khi nạp `build/Release/libnut.node` với mã thoát `-1066598273` (`0xC06D007F` / `ERROR_PROC_NOT_FOUND`, lỗi delay-load symbol không khớp `node.exe` bản Node 26). Lỗi này không ảnh hưởng Phase 1; khi sang Phase 2 trên Windows, cân nhắc thay bằng `koffi` gọi trực tiếp Win32 `user32.dll` (`SendInput`, `SetCursorPos`), helper PowerShell/.NET gọi `user32.dll`, hoặc kiểm chứng Node 22 LTS / rebuild `libnut-win32` qua `cmake-js`.

Dùng Node.js built-in cho filesystem, CLI, biến môi trường và đo thời gian. Không dùng Playwright. Không thêm dependency nếu chưa cần.

## 3. Kiến trúc

```text
src/
  vision/
    gemini.ts
    mesh.ts
  benchmark/
    dataset.ts
    evaluator.ts
    sweeper.ts
    report.ts
  desktop/          # dành cho phase sau
  cli.ts
samples/
  images/
  targets.json
results/
tests/
.env.example
```

Luồng Phase 1: screenshot sample → mesh tùy chọn → Gemini → tọa độ → evaluator → report.

Luồng tương lai: screenshot desktop → mesh → Gemini → validate action → mouse/keyboard → screenshot mới.

## 4. Mesh và tọa độ

- Một lớp mesh duy nhất trên ảnh; không crop, không đệ quy, không OCR, không local vision model, không UI tree.
- Tham số: kích thước ô (px), độ dày nét, opacity, màu, đường chính mỗi N ô, nhãn tọa độ và nét liền/đứt.
- Dùng SVG composite qua Sharp; giữ nguyên kích thước screenshot, không thay đổi gốc tọa độ.
- Mesh mode: model trả JSON `{ "col": 0, "row": 0 }` (zero-based). Runtime chuyển sang tâm ô, kể cả ô cuối bị cắt ở biên ảnh.
- Baseline mode: model trả JSON `{ "x": 0, "y": 0 }`, tọa độ chuẩn hóa 0–1000, chuyển về pixel hợp lệ.
- Không tự sửa tọa độ ngoài phạm vi thành kết quả hợp lệ. Validate và ghi nhận lỗi.
- Model ID cấu hình được; không hardcode model chưa xác minh khả dụng. API key lấy từ biến môi trường, không commit.

## 5. Benchmark

Dataset gồm screenshot thực tế hoặc GUI mẫu, với instruction và vùng click hợp lệ (bbox pixel `[left, top, right, bottom]`, biên phải/dưới exclusive). Ground truth không được gửi cho model.

So sánh baseline không mesh và các cấu hình mesh trên cùng mục tiêu, cùng model và thiết lập inference. Mỗi request định vị một mục tiêu. Không thực hiện click thật trong Phase 1.

Metric chính: hit rate (điểm nằm trong bbox). Metric phụ: sai số tới tâm, latency, token usage, invalid response rate và API error rate. Báo cáo lỗi API riêng; công bố mẫu số và tỷ lệ thành công end-to-end.

Sweeper chạy tuần tự hoặc giới hạn tốc độ, có request budget, lưu JSONL, resume và xuất CSV cùng ảnh debug. Không brute-force toàn bộ tổ hợp. Chọn cấu hình dựa trên hit rate, độ ổn định, latency và mức che giao diện.

## 6. Phạm vi

Phase 1 chỉ kiểm chứng khả năng định vị và hiệu quả mesh. Chưa xây agent loop, planner, memory, browser integration hay điều khiển máy thật. Không mặc định mesh tốt hơn baseline; giữ cả hai nếu cần đối chứng.
