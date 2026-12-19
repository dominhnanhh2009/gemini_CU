# Progress — Phase 1: Mesh Localization Benchmark

Đọc `SPEC.md` trước khi thực hiện. Nếu repo đã có code, kiểm kê và tái sử dụng phần phù hợp; không xóa code cũ tùy tiện. Cập nhật checklist này theo kết quả thực tế. Không đánh dấu hoàn thành nếu chưa kiểm thử.

## 1. Cài dependency

- [x] Kiểm tra Node.js 22+ và package manager hiện có. (`Node.js v26.13.1`, `npm 11.20.0`)
- [x] Cài toàn bộ dependency, kể cả thư viện desktop:

```bash
npm install @google/genai sharp zod screenshot-desktop @nut-tree-fork/nut-js
npm install -D typescript tsx @types/node vitest
```

- [x] Khởi tạo TypeScript config nếu chưa có (`tsconfig.json`); kiểm tra import và native binary trên Windows.
  - `@google/genai@^3.12.0`: OK
  - `zod@^4.6.7`: OK
  - `sharp@^0.35.6`: OK (đã test SVG composite + PNG buffer)
  - `screenshot-desktop@^1.15.8`: OK (import + `listDisplays()` trả về 1 màn hình)
  - `typescript@^7.1.2`, `tsx@^4.23.16`, `vitest@^5.1.2`: OK
- [x] Nếu thư viện desktop không tương thích, ghi rõ lỗi và đề xuất thay thế; không để lỗi desktop chặn benchmark ảnh. Chưa thao tác chuột/bàn phím thật.
  - Lỗi `@nut-tree-fork/nut-js@^4.2.6` (`@nut-tree-fork/libnut-win32@2.7.5`): khi load `build/Release/libnut.node` trên Windows x64 + Node.js `v26.13.1`, tiến trình thoát ngay với mã lỗi `-1066598273` (`0xC06D007F` / `ERROR_PROC_NOT_FOUND` delay-load symbol mismatch). Không chặn Phase 1.
  - Đề xuất thay thế cho Phase 2 trên Windows: (1) dùng `koffi` gọi trực tiếp Win32 `user32.dll` (`SendInput`, `SetCursorPos`) hoặc helper PowerShell/.NET gọi `user32.dll`, hoặc (2) kiểm chứng/chạy trên Node 22 LTS / rebuild `libnut-win32` bằng `cmake-js`.

## 2. Kết nối API và smoke test

- [x] Tạo `.env.example`, cấu hình `GEMINI_API_KEY` và model ID; bảo vệ `.env` (và `gem_api_key.txt`) bằng `.gitignore`.
- [x] Dùng SDK liệt kê model khả dụng, chọn một model Flash-Lite hoặc Flash có hỗ trợ ảnh và structured output, ưu tiên free tier. Xác nhận quota thực tế nếu có thể.
  - SDK `ai.models.list()` trả về 34 model, trong đó 23 model `gemini-*` hỗ trợ `generateContent` (gồm `gemini-2.5-flash-lite`, `gemini-2.5-flash`, `gemini-3.1-flash-lite`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`...).
  - Đã thử `gemini-2.5-flash-lite` trước: gặp lỗi thực tế `404 NOT_FOUND` ("no longer available to new users", thông báo gợi ý `models/gemini-3.5-flash-lite`).
  - Đã chọn và xác minh `gemini-3.1-flash-lite` (hỗ trợ ảnh + structured JSON output; `usageMetadata.serviceTier = "standard"`, chưa gặp giới hạn quota trong smoke test; lưu ý API không trả trực tiếp bảng RPM/RPD còn lại nên cần giữ rate limit thận trọng ở bước sweep).
- [x] Gọi API bằng prompt text đơn giản.
  - Model: `gemini-3.1-flash-lite`, latency `816 ms`, output `"PONG"`, tokens: prompt `9`, candidates `2`, total `11`.
- [x] Gửi một ảnh đơn giản, yêu cầu model nhận diện nội dung và định vị một mục tiêu bằng JSON.
  - Ảnh PNG 800x600 (mock Settings Window có nút xanh `"Submit"` tại bbox `[560, 420, 720, 480]`, tâm `(640, 450)`).
  - Model: `gemini-3.1-flash-lite`, latency `1758 ms`, JSON hợp lệ `{"description": "...", "x": 800, "y": 750}` → pixel `(640, 450)` (**HIT**, sai số tâm `0 px`).
  - Tokens: prompt `1137` (1064 image + 73 text), candidates `54`, total `1191`.
- [x] Ghi model ID, latency, token usage và lỗi thực tế. Nếu thiếu key/quota, báo blocker; không giả lập kết quả thành kết quả API thật.

## 3. Triển khai khung dự án

- [x] Tạo các module theo `SPEC.md`: `src/vision/mesh.ts`, `src/vision/gemini.ts`, `src/benchmark/dataset.ts`, `src/benchmark/evaluator.ts`, `src/benchmark/sweeper.ts`, `src/benchmark/report.ts`, `src/cli.ts`, `src/desktop/README.md` (dành cho Phase 2).
- [x] Implement Gemini locator, mesh generator, dataset loader, evaluator, sweeper và report.
- [x] Chuẩn bị 6 screenshot sample (`1280x720`, không chứa dữ liệu riêng tư), tổng 22 mục tiêu (14 `tuning` trên 4 ảnh + 8 `validation` giữ riêng trên 2 ảnh) phủ đủ 4 nhóm (`large_button`: 5, `small_icon`: 6, `checkbox`: 5, `adjacent_target`: 6); đã kiểm chứng bằng `npm run cli -- validate-dataset`.
- [x] Viết unit test cho chuyển đổi tọa độ, ô biên, hit/miss, validation và sweeper/resume (`tests/mesh.test.ts`, `tests/evaluator.test.ts`, `tests/sweeper.test.ts`): 14/14 tests pass (`vitest@3.2.4`, đổi từ `vitest@5.1.2` do `rolldown` trên bản Node MinGW/MSYS2 tìm binding `win32-x64-gnu`), `tsc --noEmit` 0 lỗi.
- [x] Tạo CLI (`npm run cli -- validate-dataset | baseline | mesh | sweep | report`) hỗ trợ chạy baseline, một cấu hình mesh hoặc sweep theo stage, có `--budget`, `--rpm`, lưu JSONL, resume và ảnh debug.

## 4. Chạy sweeper và báo cáo

- [x] Chạy baseline không mesh trên toàn bộ tập tuning (`14/14 = 100.0%` hit rate E2E, sai số tâm trung bình `1.72 px` / trung vị `1.41 px`, `0` invalid, `0` API error, latency trung bình `1489 ms`, `1224` token/req).
- [x] Sweep kích thước ô: 16, 24, 32, 48, 64 px (nét 1 px, opacity 100%, màu đỏ, đường chính mỗi 5 ô, nhãn đường chính, `70` request):
  - `mesh_c64`: `3/14 (21.4%)` E2E, sai số TB `79.9 px`, `0` invalid, `0` API error.
  - `mesh_c32`: `3/14 (21.4%)` E2E (`3/11 = 27.3%` valid), sai số TB `226.7 px`, `2` invalid, `1` API timeout.
  - `mesh_c24`: `2/14 (14.3%)` E2E (`2/11 = 18.2%` valid), sai số TB `58.8 px`, `3` invalid, `0` API error.
  - `mesh_c16`: `2/14 (14.3%)` E2E (`2/12 = 16.7%` valid), sai số TB `114.0 px`, `2` invalid, `0` API error.
  - `mesh_c48`: `1/14 (7.1%)` E2E (`1/13 = 7.7%` valid), sai số TB `59.6 px`, `0` invalid, `1` API timeout.
- [x] Chọn mật độ ổn định nhất (`mesh_c64`) và thử 2 biến thể có mục tiêu (`28` request, không Cartesian product):
  - `mesh_c64_labels_all` (`labels=all`): `3/14 (21.4%)` E2E (`3/12 = 25.0%` valid), giảm sai số TB xuống `49.9 px` nhưng không tăng hit rate (`1` invalid, `1` API timeout).
  - `mesh_c64_op50` (`opacity=0.5`): `3/14 (21.4%)` E2E (`3/13 = 23.1%` valid), sai số TB `104.5 px` (`0` invalid, `1` API timeout).
- [x] Kiểm tra cấu hình tốt nhất (`mesh_c64`) và `baseline` trên tập `validation` giữ riêng (2 ảnh, 8 mục tiêu × 2 lần lặp = `32` request):
  - `baseline`: `16/16 (100.0%)` E2E, sai số TB `1.54 px` / trung vị `1.41 px`, `0` invalid, `0` API error (ổn định 100% giữa 2 lần lặp).
  - `mesh_c64`: `2/16 (12.5%)` E2E, sai số TB `70.32 px` / trung vị `70.40 px`, `0` invalid, `0` API error (giảm `-87.5 pp` so với baseline).
- [x] Chạy tuần tự, giới hạn `6 req/phút`, tổng `144/150` request (trong budget, không tự bật billing, không gặp lỗi quota 429).
- [x] Xuất `results/` gồm `runs.jsonl`, `summary.csv`, `predictions.csv`, ảnh debug `results/debug/` (bbox xanh, điểm dự đoán đỏ) và `results/report.md`.

Báo cáo phải ghi model, cấu hình, số request, hit rate, sai số pixel, latency, token usage, lỗi và cấu hình đề xuất. So sánh trực tiếp với baseline; nếu mesh không cải thiện thì nói rõ. Phân biệt kết quả tuning với validation và nêu giới hạn của tập mẫu nhỏ.

## Điều kiện kết thúc

Dependency đã được kiểm tra, API smoke test có kết quả thật, khung benchmark hoạt động, sweeper đã chạy với baseline và có báo cáo. Nếu bị chặn bởi API key, quota hoặc dependency, ghi rõ phần chưa hoàn thành và cách tiếp tục.

Dừng sau khi báo cáo Phase 1. Không triển khai desktop controller hay agent loop.
