---
title: "Phát MIDI qua nhạc cụ"
description: "Chọn bộ tổng hợp âm thanh cho nốt MIDI và giữ phần trình diễn có thể chỉnh sửa."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"vi"} -->

Chọn bộ tổng hợp âm thanh cho nốt MIDI và giữ phần trình diễn có thể chỉnh sửa.

## Trước khi bắt đầu

Mở hoặc nhập MIDI, hoặc tạo rãnh mới trong Soundscaper. Các lựa chọn phát tích hợp khác với nhạc cụ gốc tùy chọn. Nhạc cụ plug-in gốc cần ứng dụng máy tính và plug-in tương ứng đã bật.

## Các bước

1. Chọn **Track > Thêm track mới > MIDI track (beta)** nếu cần rãnh.
2. Mở **Cửa sổ > Piano roll (beta)**. Nhấp vào một vị trí trống trên lưới để thêm một nốt. Nhấp chuột phải vào một nốt để xóa nó, hoặc chọn nó và nhấn **Delete**. Kéo một thanh trong lane về vận tốc để thay đổi độ mạnh của một nốt được chơi.
3. Chọn **Instrument** bên dưới **Hiệu ứng** trong tiêu đề track MIDI. Đối với nhạc cụ gốc, mở **Instrument settings** để điều chỉnh âm thanh của nó và lưu một preset.
4. Bắt đầu phát, kiểm tra nốt và độ ngân, rồi lưu và mở lại dự án.

## Kiểm tra kết quả

Bạn sẽ nghe nhạc cụ đã chọn trong khi các nốt vẫn chỉnh sửa được trên piano roll. Cài đặt nhạc cụ và preset sẽ trở lại khi mở lại nếu plug-in cần thiết đã được cài.

## Xuất với các kênh MIDI khác nhau

Chọn **Tệp > Xuất khác > Export MIDI with channel mapping** để gán kênh đầu ra cho mỗi track trong tệp MIDI. Phát lại trong dự án giữ nguyên các phép gán kênh hiện có.

## Giới hạn và khôi phục

Nhạc cụ gốc được cung cấp trên rãnh MIDI chứ không phải rãnh âm thanh thông thường. Preset đã lưu không đóng gói tệp nhị phân plug-in hoặc thư viện bên ngoài. Nhạc cụ đi kèm được bật mặc định trong các gói máy tính được hỗ trợ; nhạc cụ khác có thể cần [Plugin Manager](/soundscaper/use-desktop-plugins/). Hãy kiểm tra phát và xuất trên máy đích trước khi dựa vào cùng âm sắc.
