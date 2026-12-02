---
title: "Dùng lại dự án đã lưu dưới dạng âm thanh liên kết"
description: "Chèn dự án đã lưu vào bố cục khác và nhận các chỉnh sửa về sau của dự án đó."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"vi"} -->

Chèn dự án đã lưu vào bố cục khác và nhận các chỉnh sửa về sau của dự án đó.

## Trước khi bắt đầu

Trên máy tính để bàn, hãy lưu trữ phần tử con dưới dạng tệp `.sscape`. Trong trình duyệt, hãy lưu trữ nó trong cùng một thư viện dự án cục bộ. Hoàn thành việc trộn lẫn trước. Kết xuất và cam kết xử lý plugin gốc đang hoạt động thành âm thanh trước khi sử dụng trình kết xuất dự án con nền.

## Các bước

1. Mở dự án cha. Trên máy tính để bàn, chọn **Tệp > Insert subproject** và chọn tệp dự án con. Trong trình duyệt, chọn **Tệp > Subprojects**, chọn phần tử con trong **Project to insert or relink**, sau đó chọn **Insert subproject**.
2. Bản trộn đã xuất hiện trên một track mới. Mở **Tệp > Subprojects** để quản lý liên kết.
3. Chọn liên kết trong **Linked subprojects**, rồi chọn **Open subproject** để chỉnh sửa dự án con. Lưu lại, sau đó trở về dự án cha để nghe âm thanh đã cập nhật.
4. Chọn **Pin current audio** để giữ nguyên phiên bản này, hoặc **Make independent audio** để ngừng theo dõi dự án con.

## Kiểm tra kết quả

Vị trí trong dự án cha vẫn giữ nguyên khi dự án con được cập nhật. Phát lại sau khi làm mới và kiểm tra phần đầu lẫn phần cuối. Bản phối con ngắn hơn được đệm bằng khoảng lặng trong phạm vi đã xuất bản ban đầu.

## Giới hạn và khôi phục

Thời lượng đã xuất bản và bố cục kênh vẫn cố định; chèn một vị trí khác cho một phạm vi khác. Một tệp dự án cha có thể di chuyển bao gồm âm thanh đã được cài đặt, nhưng không bao gồm dự án con có thể chỉnh sửa. Chuyển phần tử con riêng biệt. Chọn **Relink to project file** trên máy tính để bàn hoặc **Relink to selected project** trong trình duyệt. Các liên kết tuần hoàn bị từ chối.
