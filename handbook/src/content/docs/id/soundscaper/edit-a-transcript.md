---
title: "Potong audio ucapan melalui transkripnya"
description: "Pilih kata dalam transkrip bertiming untuk menavigasi dan mengedit audionya."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"id"} -->

Pilih kata dalam transkrip bertiming untuk menavigasi dan mengedit audionya.

## Sebelum memulai

Buka proyek yang berisi ucapan. Pembuatan transkrip baru memerlukan aplikasi desktop, model lokal terpasang yang kompatibel, dan persetujuan eksplisit Anda. Transkrip bertiming yang sudah ada dapat digunakan tanpa membuatnya lagi.

## Langkah-langkah

1. Buka **Sunting > Transcript-based editing**.
2. Jika tersedia, pilih **Generate transcript** dan ikuti permintaan model dan izin. Tunggu sampai trek audio selesai diproses.
3. Klik kata untuk menuju ke audionya. Klik dua kali kata untuk memilihnya, lalu periksa rentang garis waktu yang disorot.
4. Saat fokus berada pada transkrip, tekan **Backspace** atau **Hapus** untuk menghapus kata terpilih beserta audio terkait. Dengarkan sambungannya dan gunakan **Urungkan** bila perlu.

## Periksa hasilnya

Transkrip dan audio diedit bersama, dan bagian terpilih terlihat tanpa mengubah pembesaran. Simpan, tutup, lalu buka kembali panel untuk melanjutkan pekerjaan pada transkrip yang tersimpan.

## Pisahkan rekaman berdasarkan pembicara

1. Pilih rekaman yang sudah ditranskripsikan di aplikasi desktop. Buka **Analisis > Pidato > Identifikasi Pembicara**, analisis rekaman, lalu terapkan **Transkrip beratribusi** dari tinjauan hasil.
2. Pilih klip audio atau treknya, lalu pilih **Sunting > Split by Speaker**. Setiap pembicara yang terdeteksi mendapat trek yang dapat disunting, dengan klip di posisi semula pada linimasa.
3. Bunyikan trek pembicara yang ingin Anda dengar. Bisukan trek asli untuk mendengarkan hasil pemisahan saja. Gunakan **Urungkan** untuk menghapus semua trek baru sekaligus.

Editor web dapat memisahkan rekaman yang sudah memiliki transkrip dengan atribusi pembicara. Setiap klip menyimpan suara yang terdengar dalam segmen tersebut, termasuk suara yang tumpang tindih.

## Render audio beserta transkripnya {#render-audio-with-its-transcript}

Pilih **Trek > Campur & Render** untuk merender trek beserta transkrip yang sudah ada. Klip hasil render menampilkan teks bertanda waktu di **Sunting > Transcript-based editing**, termasuk ucapan yang tumpang tindih dalam hasil campuran. Transkrip tetap terhubung ke klip hasil render saat proyek disimpan dan dibuka kembali.

## Batasan dan pemulihan

Transkripsi dan penentuan waktu kata bisa salah: dengarkan sebelum menghapus. Editor web menjelaskan bahwa pembuatan transkrip hanya tersedia di desktop, bukan mengunduh atau menjalankan model. Transkrip adalah alat bantu penyuntingan, bukan catatan verbatim yang terjamin. Simpan [snapshot](/soundscaper/save-session-snapshots/) sebelum memotong dialog secara besar-besaran.
