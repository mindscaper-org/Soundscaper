---
title: "Gunakan kembali proyek tersimpan sebagai audio tertaut"
description: "Sisipkan proyek tersimpan ke susunan lain dan ikuti perubahan berikutnya."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"id"} -->

Sisipkan proyek tersimpan ke susunan lain dan ikuti perubahan berikutnya.

## Sebelum memulai

Di desktop, simpan anak sebagai file `.sscape`. Di browser, simpan di perpustakaan proyek lokal yang sama. Selesaikan campurannya terlebih dahulu. Render dan commit pemrosesan plug-in asli yang aktif ke audio sebelum menggunakan perender subproyek latar belakang.

## Langkah-langkah

1. Buka induk. Di desktop, pilih **Berkas > Insert subproject** dan pilih file proyek anak. Di browser, pilih **Berkas > Subprojects**, pilih anak di bawah **Project to insert or relink**, lalu pilih **Insert subproject**.
2. Campuran yang diterbitkan muncul di trek baru. Buka **Berkas > Subprojects** untuk mengelola tautan.
3. Pilih tautan di bawah **Linked subprojects**, lalu pilih **Open subproject** untuk mengedit proyek anak. Simpan, kemudian kembali ke induk untuk mendengarkan audio yang diperbarui.
4. Pilih **Pin current audio** untuk mempertahankan revisi ini, atau **Make independent audio** agar tidak lagi mengikuti proyek anak.

## Periksa hasilnya

Penempatan di proyek induk tetap pada posisinya ketika proyek anak diperbarui. Putar setelah pembaruan dan periksa bagian awal serta akhir. Miks anak yang lebih pendek akan diberi keheningan hingga rentang publikasi awal.

## Batasan dan pemulihan

Durasi dan tata letak saluran yang diterbitkan tetap tetap; masukkan penempatan lain untuk rentang yang berbeda. File induk yang dapat dipindahkan menyertakan audio yang terpasang, tetapi bukan proyek anak yang dapat diedit. Transfer anak secara terpisah. Pilih **Relink to project file** di desktop atau **Relink to selected project** di browser. Tautan siklik ditolak.
