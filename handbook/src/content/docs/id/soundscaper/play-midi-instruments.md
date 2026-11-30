---
title: "Putar MIDI melalui instrumen"
description: "Pilih synthesizer untuk not MIDI dan pertahankan penampilan yang dapat diedit."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"id"} -->

Pilih synthesizer untuk not MIDI dan pertahankan penampilan yang dapat diedit.

## Sebelum memulai

Buka atau impor MIDI, atau buat trek baru di Soundscaper. Pilihan pemutaran bawaan berbeda dari instrumen native opsional. Instrumen plug-in native memerlukan aplikasi desktop serta plug-in yang sesuai dan diaktifkan.

## Langkah-langkah

1. Pilih **Trek > Tambahkan trek baru > MIDI track (beta)** jika membutuhkan trek.
2. Buka **Jendela > Piano roll (beta)**. Klik tempat kosong di grid untuk menambahkan nada. Klik kanan nada untuk menghapusnya, atau pilih dan tekan **Delete**. Seret bilah di jalur kecepatan untuk mengubah seberapa keras nada dimainkan.
3. Pilih **Instrument** di bawah **Efek** di header trek MIDI. Untuk instrumen asli, buka **Instrument settings** untuk menyesuaikan suaranya dan menyimpan preset.
4. Mulai pemutaran, periksa not dan sustain, lalu simpan dan buka kembali proyek.

## Periksa hasilnya

Instrumen terpilih seharusnya terdengar sementara not tetap dapat diedit di piano roll. Pengaturan instrumen dan preset semestinya tersedia kembali setelah proyek dibuka, selama plug-in yang diperlukan telah terpasang.

## Ekspor dengan saluran MIDI yang berbeda

Pilih **Berkas > Ekspor lainnya > Export MIDI with channel mapping** untuk menetapkan saluran keluaran untuk setiap trek dalam file MIDI. Pemutaran dalam proyek mempertahankan penugasan saluran yang ada.

## Batasan dan pemulihan

Instrumen native ditawarkan pada trek MIDI, bukan trek audio biasa. Preset tersimpan tidak menyertakan biner plug-in atau pustaka eksternalnya. Instrumen bundel aktif secara bawaan pada paket desktop yang didukung; instrumen lain mungkin memerlukan [Plugin Manager](/soundscaper/use-desktop-plugins/). Periksa pemutaran dan ekspor di komputer tujuan sebelum mengandalkan timbre yang sama.
