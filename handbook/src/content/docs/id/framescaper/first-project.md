---
title: "Proyek Framescaper pertama Anda"
description: "Impor video, lakukan penyuntingan garis waktu, dan persiapkan urutan untuk diekspor."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"id"} -->

## 1. Impor video

Pilih **Berkas → Impor** dan pilih video yang didukung. Video yang diimpor dan audio yang diekstrak masuk ke Project Bin sebagai satu item media dan biasanya ditempatkan di jalur yang terhubung berdampingan.

Video asli disimpan sebagai media proyek. Poster dan thumbnail filmstrip adalah pratinjau yang dapat dibuang dan dapat dibuat ulang.

Di desktop, pilih **File > Impor CineForm sebagai MP4** untuk menyunting MOV CineForm. Ini memerlukan instalasi FFmpeg eksternal yang kompatibel, dikonfigurasi di **Edit > Preferensi > Umum**. Proyek menyimpan salinan SDR H.264 dengan audio AAC dari trek audio pertama, jika tersedia. MOV yang dipilih tetap tersimpan di disk.

## 2. Tinjau sumber dan urutan

Gunakan Source Monitor untuk memeriksa materi sebelum menempatkannya atau menyesuaikannya. Gunakan Video Preview untuk memeriksa urutan yang disusun.

Edit gambar dan audio yang terhubung bergerak, dibagi, dipotong, dan meregang bersama kecuali Anda secara eksplisit memutusnya. Mainkan di seluruh setiap edit untuk memverifikasi gambar dan suara.

## 3. Atur dan selesaikan

Gunakan perintah edit garis waktu untuk pemotongan dan perpindahan biasa. Framescaper juga menampilkan efek video, geometri, penggabungan, urutan bersarang, dan perintah multicamera ketika pilihan saat ini mendukungnya.

Simpan proyek lokal, lalu lanjutkan ke [ekspor video](/framescaper/video-export/).