# Dự án 3 · Dự báo chất lượng không khí realtime

Dự báo PM2.5 trước 1 giờ cho 12 trạm. Hệ thống học từ dữ liệu Beijing Multi-Site của UCI và nhận dòng quan trắc mô phỏng từ Dự án 3-0. Giờ quan trắc trên giao diện là giờ Bắc Kinh (UTC+8) trong bộ dữ liệu lịch sử đang được phát lại.

## Chạy và demo

Từ thư mục dự án, dùng Python 3.14.7. PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8100
```

Mở [dashboard](http://127.0.0.1:8100/) và [Swagger](http://127.0.0.1:8100/docs). Mặc định dùng SQLite cục bộ. Để dùng PostgreSQL, gán `DATABASE_URL` trong `.env`. Dịch vụ tự tạo bảng khi khởi động. Sử dụng một tiến trình Uvicorn để duy trì một consumer cho nguồn quan trắc. Có thể đặt `MODEL_NAME` thành `random_forest`, `voting` hoặc `stacking` để thử riêng một mô hình.

1. Mở dashboard và chờ trạng thái **Đang nhận trực tiếp**. Lần khởi động đầu có thể chờ nguồn thức dậy hoặc chờ đủ cửa sổ dữ liệu. Mỗi trạm cần ít nhất 25 quan trắc theo giờ để tính lag 24.
2. Chọn một trạm, ví dụ Dongsi. Ghi lại PM2.5 hiện tại, giá trị dự báo và giờ đích. Giao diện tự cập nhật mỗi 5 giây.
3. Khi nguồn đã đến giờ đích, trỏ vào giờ đó trên biểu đồ để so sánh hai giá trị. Ô sai số luôn hiển thị cặp gần nhất đã khớp, kèm giờ đối chiếu.
4. Xem danh sách 12 trạm trong **Tổng quan** và bảng đánh giá trong tab **Mô hình**. Mở Swagger để kiểm tra `/health`, `/api/v1/forecasts/latest` và `/api/v1/history/Dongsi`.

## Kiến trúc

```mermaid
flowchart LR
    upstream[Dự án 3-0] -->|HTTP backfill và WebSocket| consumer[Consumer]
    consumer --> store[(SQL quan trắc và dự báo)]
    store --> inference[Mô đun dự báo]
    inference --> store
    store --> api[Forecast API]
    api --> dashboard[Dashboard]
    dataset[UCI Beijing Multi-Site] --> training[Huấn luyện]
    training --> inference
```

| Thư mục | Trách nhiệm |
|---|---|
| `training/` | Đọc ZIP UCI, kiểm tra dữ liệu, huấn luyện và đánh giá |
| `backend/` | Tiêu thụ luồng, tạo đặc trưng, dự báo và phục vụ FastAPI |
| `database/` | Schema và truy vấn dùng chung cho SQLite và PostgreSQL |
| `frontend/` | HTML, CSS và JavaScript gọi Forecast API cùng origin |
| `artifacts/` | Tệp Joblib riêng cho ba mô hình và metadata đánh giá |

Consumer đọc trạng thái ở `GET /api/v1/live`, đồng bộ lịch sử qua `GET /api/v1/live/events`, sau đó nhận sự kiện qua `/ws/v1/live`. Cơ sở dữ liệu dùng khóa phiên, sequence và trạm để xử lý sự kiện gửi lại. Phiên mới có checkpoint riêng. Bộ đặc trưng chỉ lấy số đo trong cùng phiên và vòng phát lại. Nếu API trả HTTP 410 vì checkpoint đã quá cũ, consumer bắt đầu lại trong khoảng lịch sử nguồn còn giữ. Khoảng đã hết thời hạn lưu sẽ tạo một đoạn thiếu trong dữ liệu thu thập.

Mỗi sự kiện, các quan trắc của sự kiện và các dự báo tương ứng được ghi trong cùng giao dịch. Dự báo ghép với quan trắc thực theo phiên, vòng phát lại, trạm và giờ đích. Ô PM2.5 trả về `null` giữ nguyên trạng thái thiếu khi hiển thị và khi đối chiếu.

### Đối chiếu với đề Dự án 3

| Trang trong đề | Mã nguồn tương ứng |
|---|---|
| 4–10, 23 | `training/prepare.py` đọc dữ liệu UCI. `backend/features.py` dùng chung giữa huấn luyện và dự báo, với lag đến 24 giờ, rolling từ các giờ trước và nhãn PM2.5 ở giờ kế tiếp. |
| 12–20 | `training/train.py` và `backend/models.py` triển khai Random Forest, Voting, Stacking và baseline lag 1. Các mô hình được đánh giá theo thời gian bằng MAE, RMSE và R², chung và theo trạm. Tệp mô hình và kết quả nằm trong `artifacts/`. |
| 21–28, 36–43 | `backend/consumer.py` lấy lịch sử và kết nối WebSocket với Dự án 3-0. `database/store.py` lưu quan trắc, checkpoint và dự báo theo phiên. `backend/service.py` nạp mô hình và `backend/main.py` cung cấp Forecast API cùng trạng thái khởi động. |
| 29–31, 44–46 | FastAPI phục vụ HTML tĩnh, JavaScript, Chart.js và Forecast API cùng origin theo `render.yaml`. Dashboard gọi API mỗi 5 giây để cập nhật quan trắc, dự báo và sai số. |

Các điều chỉnh so với đoạn mẫu gồm tách cấu trúc thành `backend/`, `frontend/` và `database/`; dùng SQL cho cửa sổ quan trắc và lịch sử; giới hạn điền giá trị từ quá khứ ở 2 giờ; và dùng dự báo ngoài mẫu theo cửa sổ tăng dần để huấn luyện tầng Ridge. Các siêu tham số được lưu trong mã huấn luyện và metadata. Giao diện HTML tĩnh đáp ứng bố cục cùng Web Service. Phần bản đồ 2D/3D, phát lại, phân tích đỉnh và Identity Center mở rộng các mô đun sẵn có.

## Dữ liệu và mô hình

Nguồn lịch sử gồm 420.768 dòng theo giờ từ 01/03/2013 đến 28/02/2017. Mã chuẩn hóa tên biến theo schema API. Thời gian sai, trạm sai và các bản ghi trùng giờ của cùng trạm bị loại. Giá trị thiếu, vô hạn và âm trong các trường chỉ nhận giá trị không âm được đánh dấu thiếu. Đặc trưng có thể sử dụng giá trị trước đó của cùng trạm trong tối đa 2 giờ. Nhãn yêu cầu PM2.5 thực tại đúng giờ đích. Dòng vẫn thiếu đặc trưng hoặc nhãn bị loại khỏi tập huấn luyện. Số lượng và lý do theo trạm nằm trong `artifacts/metrics.json`.

| Tập | Khoảng thời gian Bắc Kinh |
|---|---|
| Train | 01/03/2013–31/12/2015 |
| Validation | 01/01/2016–31/08/2016 |
| Test | 01/09/2016–28/02/2017 |

Hai mốc phát và đích của từng mẫu phải cùng nằm trong kỳ chia. Feature tại giờ phát gồm số đo hiện tại, thời gian tuần hoàn, mã trạm one-hot, lag PM2.5 tại 1/2/3/6/12/24 giờ, trung bình và độ lệch chuẩn của các cửa sổ trước giờ phát. Baseline dùng lag 1 theo đề. Voting kết hợp Random Forest, Extra Trees và HistGradientBoosting với trọng số 0,40 / 0,35 / 0,25. Stacking dùng Ridge trên dự báo ngoài mẫu của ba cửa sổ thời gian mở rộng.

Chọn mô hình theo RMSE trên validation. Huấn luyện lại các mô hình trên train + validation rồi tính MAE, RMSE và R² trên test, toàn bộ và từng trạm. Dashboard phục vụ mô hình đã chọn. Nhật ký kết quả và phiên bản phần mềm đi cùng các mô hình trong `artifacts/`. Backend chỉ nạp tệp Joblib do nhóm huấn luyện.

Trong lần huấn luyện bàn giao, 382.294 mẫu đủ dữ liệu trước khi áp ranh giới chia tập. Có 34.562 mẫu thiếu đặc trưng bắt buộc và 3.912 mẫu đủ đặc trưng nhưng thiếu nhãn PM2.5 tại giờ đích. Stacking có RMSE validation thấp nhất (17,05 µg/m³). Trên 48.902 mẫu test, kết quả như sau.

| Mô hình | MAE (µg/m³) | RMSE (µg/m³) | R² |
|---|---:|---:|---:|
| Baseline lag 1 | 19,09 | 36,47 | 0,865 |
| Random Forest | 10,73 | 21,01 | 0,955 |
| Voting | 10,68 | 20,97 | 0,955 |
| Stacking | 10,68 | 20,97 | 0,955 |

```powershell
# Lệnh prepare tải ZIP UCI nếu thư mục dự án chưa có tệp.
python -m training.prepare --archive beijing-uci.zip
python -m training.train --archive beijing-uci.zip
python -m pip install pytest
python -m pytest -q
python -m tests.smoke_live
```

Kiểm thử realtime dùng SQLite tạm theo mặc định. Đặt `DA3_SMOKE_DATABASE_URL` trỏ tới một cơ sở dữ liệu PostgreSQL dùng riêng cho kiểm thử để chạy cùng kịch bản trên PostgreSQL.

## Forecast API

| GET | Nội dung |
|---|---|
| `/health`, `/api/v1/status` | Trạng thái nguồn, phiên, sequence, trạm đủ dữ liệu và mô hình |
| `/api/v1/observations/latest` | Lô quan trắc mới nhất |
| `/api/v1/forecasts/latest` | Dự báo +1 giờ ở mốc quan trắc mới nhất |
| `/api/v1/forecasts/{station}` | Dự báo hiện tại của một trạm |
| `/api/v1/history/{station}?limit=48` | Quan trắc, giờ đích, dự báo, quan trắc tại giờ đích và sai số |
| `/api/v1/model` | Mô hình phục vụ, phiên bản, danh sách feature và kết quả đánh giá |

## Nghiên cứu dự báo

Mở tab **Phát lại** hoặc **Mô hình** để vào `/nghien-cuu`. Phần này dùng tập test UCI đóng băng, từ 01/09/2016 đến 28/02/2017, với 48.902 mẫu hợp lệ. Giờ phát lại dùng giờ Bắc Kinh và độc lập với phiên quan trắc đang phát.

- **Phát lại theo giờ** hiển thị những số đo đã đến tại giờ đang xem và dự báo Stacking trước một giờ. Tua đến giờ đích để đối chiếu. Mở phần dữ liệu đầu vào để xem PM2.5, lag, trung bình trượt và khí tượng mà mô hình dùng. Chọn **Tải CSV của trạm** để xuất các cặp đối chiếu trong tập test.
- **Phát hiện đỉnh** đếm phát hiện đúng, bỏ sót và báo nhầm theo ngưỡng người xem chọn. Sự kiện được tính theo từng cặp trạm–giờ đích có nhãn hợp lệ. Chọn một giờ bỏ sót để chuyển về đúng giờ phát dự báo.
- **So sánh mô hình** bổ sung baseline *persistence*, dùng PM2.5 đầu vào ở giờ phát làm dự báo cho giờ kế tiếp. Nếu số đo ở giờ phát thiếu, đầu vào dùng cùng quy tắc điền dữ liệu từ quá khứ với mô hình. Baseline lag 1 theo đề cũng được giữ trong bảng.

| Thử nghiệm trên cùng 48.902 mẫu | RMSE (µg/m³) |
|---|---:|
| Baseline lag 1 | 36,47 |
| Baseline giữ nguyên PM2.5 hiện tại | 23,02 |
| Random Forest đủ đặc trưng | 21,01 |
| Random Forest bỏ khí tượng | 21,59 |
| Voting | 20,97 |
| Stacking | 20,97 |

Khi bỏ nhiệt độ, áp suất, điểm sương, lượng mưa và tốc độ gió, RMSE Random Forest tăng 0,59 µg/m³ so với mô hình dùng đầy đủ đặc trưng. Hai phiên bản dùng cùng giai đoạn train + validation, cấu hình rừng và tập đánh giá. Kết quả định lượng đóng góp của nhóm đặc trưng trong lần thử nghiệm này. Bảng trên web có thể lọc theo trạm.

Trong phần giải thích dự báo, giao diện hiển thị dự báo của Random Forest, Extra Trees và HistGradientBoosting tại mỗi giờ đủ dữ liệu, trọng số Voting, hệ số Ridge của Stacking và dự báo cuối. Tái tạo báo cáo và dữ liệu phát lại bằng `python -m training.analyze` sau khi đã có ZIP UCI và ba tệp mô hình. Lệnh xuất `artifacts/research.json` và `artifacts/research.sqlite`. Bản Render mở database nghiên cứu ở chế độ chỉ đọc. Dữ liệu realtime tiếp tục dùng PostgreSQL.

### Bản đồ PM2.5

Trang **Tổng quan** dùng ranh giới thành phố từ [geoBoundaries CHN ADM1](https://www.geoboundaries.org/api/current/gbOpen/CHN/ADM1/) (public domain) và ranh giới 16 quận từ [geoBoundaries CHN ADM3, CHN-ADM3-62558664](https://www.geoboundaries.org/api/current/gbOpen/CHN/ADM3/) (© OpenStreetMap contributors, [ODbL 1.0](https://www.openstreetmap.org/copyright)). Vị trí 12 trạm lấy từ [Foreback và cộng sự, Bảng S1](https://doi.org/10.5194/acp-22-11089-2022-supplement) (CC BY 4.0). Tệp `frontend/assets/data/beijing.json` chứa bản trích hai lớp ranh giới, tọa độ và tên quận tra theo vị trí từng trạm.

Lớp màu nội suy PM2.5 từ các trạm có dữ liệu bằng trọng số theo khoảng cách và giảm độ đậm ở vùng xa trạm. Chuyển giữa quan trắc và dự báo trước một giờ để xem hai lớp dữ liệu từ Forecast API. Tất cả mốc giờ trên dashboard dùng giờ Bắc Kinh (UTC+8).

Góc nhìn 3D thể hiện độ cao cột tuyến tính theo PM2.5, với thang chiều cao tự cập nhật theo lô dữ liệu đang xem. Các dải màu phân biệt nồng độ và dấu xám biểu thị thiếu số đo. Lăn chuột để phóng vào khu vực đang trỏ hoặc trở lại toàn cảnh. Chọn trạm trên bản đồ hoặc trong danh sách rồi mở **Chi tiết** để xem số đo và sai số theo giờ. Độ cao cột biểu diễn PM2.5.

## Triển khai Render

Đưa mã nguồn và các tệp trong `artifacts/` lên repository của dự án. Tạo một PostgreSQL độc lập rồi kết nối Render Web Service với repository qua `render.yaml`. Điền `DATABASE_URL` trong Render bằng connection string của PostgreSQL. Khai báo đường dẫn kiểm tra `/health`. Build cài dependencies. Startup nạp mô hình đã train và mở kết nối tới nguồn giả lập. Sau khi Render cấp URL, kiểm tra trang chủ, Swagger và sự thay đổi của `last_sequence`.

## Đăng nhập dùng chung Identity Center

Identity Center xác thực email và mật khẩu qua máy chủ tài khoản BreastCare. DA3 dùng cùng tài khoản qua một luồng mã dùng một lần, với quyền cấp riêng theo ứng dụng. Mỗi lần mở lại liên kết dự án, DA3 hủy phiên trước và dẫn tới biểu mẫu đăng nhập chung. Sau khi xác thực, phiên mới dùng để di chuyển giữa các tab trong DA3. DA3 nhận mã, mã định danh tài khoản và tên hiển thị. Cookie DA3 dùng HttpOnly, tồn tại trong phiên trình duyệt và vẫn có thời hạn ở máy chủ. Đăng xuất ở DA3 xóa phiên của DA3.

- Local demo chạy với `DA3_AUTH_REQUIRED=false`. Bản Render bật xác thực và giữ `/health` truy cập được để Render kiểm tra dịch vụ. Dashboard, Swagger và các API dưới `/api/` yêu cầu phiên DA3.
- Cập nhật cả ba nguồn trước khi xác thực từ xa. Thư mục `integration/` chứa bridge và lệnh áp dụng cho snapshot gốc của Identity Center và BreastCare. Hai thư mục bên cạnh trên máy đã được cập nhật. Nếu cần áp dụng lên hai checkout mới, chạy:

```powershell
python -m integration.install --portal '<đường dẫn Identity Center>' --authority '<đường dẫn BreastCare>' --da3-origin 'https://da3-beijing-forecast.onrender.com' --apply
```

- Áp dụng `backend/supabase_da3_identity.sql` vào cơ sở dữ liệu tài khoản hiện tại của BreastCare sau các migration tài khoản đã chạy. Triển khai lại máy chủ BreastCare và Identity Center. Không dùng các tập tin reset người dùng cho bước này.
- Đặt cùng một `DA3_IDENTITY_SECRET` ngẫu nhiên cho backend BreastCare và DA3. Tạo giá trị trong môi trường quản trị rồi lưu trong phần biến môi trường của hai dịch vụ. Đặt `DA3_PUBLIC_ORIGIN` bằng origin HTTPS thực của dashboard và cập nhật cùng giá trị `DA3_WEB` của Identity Center nếu Render cấp một tên khác.
- Mở URL DA3 trong cửa sổ riêng tư, chọn **Tiếp tục với Identity Center**, dùng tài khoản hiện có, chọn **Cho phép** và kiểm tra DA3 mở dashboard. Sau khi đăng xuất ở DA3, kiểm tra `/api/v1/dashboard` trả HTTP 401.

- [Beijing Multi-Site Air Quality, UCI](https://archive.ics.uci.edu/dataset/501/beijing+multi+site+air+quality+data)
- [OpenAPI của dịch vụ quan trắc](https://beijing-observation-simulator.onrender.com/docs)
- [Demo tham khảo do đề cung cấp](https://air-quality-forecast-platform.onrender.com/)
