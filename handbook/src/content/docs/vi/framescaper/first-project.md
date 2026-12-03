---
title: "Dự án Framescaper đầu tiên của bạn"
description: "Nhập video, thực hiện chỉnh sửa thời gian, và chuẩn bị chuỗi cho việc xuất."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"vi"} -->

## 1. Nhập một video

Chọn **Tệp → Nhập** và chọn một video được hỗ trợ. Video được nhập và âm thanh trích xuất của nó sẽ được thêm vào Project Bin dưới dạng một mục truyền thông và thường được đặt trên các đường liên kết kề nhau.

Video gốc được lưu trữ dưới dạng phương tiện của dự án. Các áp phích và hình thu nhỏ phim chiếu nhanh là các bản xem trước có thể sử dụng một lần và có thể được tạo lại.

Trên máy tính, chọn **Tệp > Nhập CineForm dưới dạng MP4** để chỉnh sửa MOV CineForm. Cần cài đặt FFmpeg bên ngoài tương thích và cấu hình trong **Chỉnh sửa > Tùy chọn > Chung**. Dự án lưu bản sao SDR H.264 với AAC từ rãnh âm thanh đầu tiên nếu có. Tệp MOV đã chọn vẫn nằm trên đĩa.

## 2. Xem lại nguồn và trình tự

Sử dụng Source Monitor để kiểm tra vật liệu trước khi đặt hoặc điều chỉnh nó. Sử dụng Video Preview để kiểm tra trình tự được cấu tạo.

Các chỉnh sửa hình ảnh và âm thanh liên kết sẽ di chuyển, chia, cắt và kéo dài cùng nhau trừ khi bạn tách chúng ra. Chơi qua mỗi chỉnh sửa để xác minh cả hình ảnh và âm thanh.

## 3. Sắp xếp và hoàn thiện

Sử dụng các lệnh chỉnh sửa đường thời gian cho các cắt và di chuyển thông thường. Framescaper cũng hiển thị các hiệu ứng video, hình học, ghép ảnh, trình tự lồng nhau và các lệnh đa máy quay khi lựa chọn hiện tại hỗ trợ chúng.

Lưu dự án cục bộ, sau đó tiếp tục đến [xuất video](/framescaper/video-export/).
