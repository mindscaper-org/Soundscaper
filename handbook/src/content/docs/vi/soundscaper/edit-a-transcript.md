---
title: "Cắt âm thanh lời nói qua bản chép lời"
description: "Chọn từ trong bản chép lời có căn thời gian để định vị và chỉnh sửa âm thanh."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"vi"} -->

Chọn từ trong bản chép lời có căn thời gian để định vị và chỉnh sửa âm thanh.

## Trước khi bắt đầu

Mở dự án có lời nói. Tạo bản chép lời mới cần ứng dụng máy tính, mô hình cục bộ tương thích đã cài đặt và sự đồng ý rõ ràng của bạn. Có thể dùng bản chép lời đã căn thời gian mà không cần tạo lại.

## Các bước

1. Mở **Chỉnh sửa > Transcript-based editing**.
2. Chọn **Generate transcript** nếu có và làm theo lời nhắc về mô hình và quyền. Chờ các rãnh âm thanh xử lý xong.
3. Nhấp vào một từ để đến phần âm thanh của nó. Nhấp đúp vào từ để chọn, rồi kiểm tra vùng dòng thời gian được tô sáng.
4. Khi tiêu điểm nằm trong bản chép lời, nhấn **Backspace** hoặc **Xóa** để xóa các từ đã chọn và âm thanh liên quan. Nghe điểm nối và dùng **Huỷ bỏ** nếu cần.

## Kiểm tra kết quả

Bản chép lời và âm thanh được chỉnh sửa cùng nhau; đoạn đã chọn sẽ hiện ra mà không đổi mức thu phóng. Lưu, đóng rồi mở lại bảng để tiếp tục làm việc với bản chép lời đã giữ lại.

## Tách bản ghi theo người nói

1. Chọn bản ghi đã được chép lời trong ứng dụng máy tính. Mở **Phân tích > Ngôn ngữ > Xác định người nói**, phân tích bản ghi rồi áp dụng **Bản chép lời có gán người nói** khi xem lại kết quả.
2. Chọn clip âm thanh hoặc rãnh chứa clip rồi chọn **Chỉnh sửa > Split by Speaker**. Mỗi người nói được phát hiện có một rãnh có thể chỉnh sửa, với các clip nằm ở vị trí ban đầu trên dòng thời gian.
3. Bật tiếng rãnh của những người bạn muốn nghe. Tắt tiếng rãnh gốc để chỉ nghe kết quả sau khi tách. Dùng **Huỷ bỏ** để xóa tất cả các rãnh mới cùng lúc.

Trình chỉnh sửa web có thể tách bản ghi nếu bản chép lời đã có thông tin về người nói. Mỗi clip chứa âm thanh đúng như đoạn ghi tương ứng, kể cả khi có nhiều giọng nói chồng lên nhau.

## Kết xuất âm thanh cùng bản chép lời {#render-audio-with-its-transcript}

Chọn **Track > Trộn & Render** để kết xuất các rãnh với bản chép lời hiện có. Các clip đã kết xuất hiển thị văn bản có mốc thời gian trong **Chỉnh sửa > Transcript-based editing**, kể cả lời nói chồng lên nhau trong bản trộn. Bản chép lời vẫn đi cùng các clip đã kết xuất khi bạn lưu và mở lại dự án.

## Giới hạn và khôi phục

Nhận dạng và định thời gian từ có thể sai: hãy nghe trước khi xóa. Trình chỉnh sửa web cho biết việc tạo bản chép lời chỉ có trên máy tính, chứ không tải xuống hay chạy mô hình. Bản chép lời là công cụ hỗ trợ chỉnh sửa, không phải bản ghi nguyên văn được đảm bảo. Lưu [ảnh chụp](/soundscaper/save-session-snapshots/) trước khi cắt nhiều lời thoại.
