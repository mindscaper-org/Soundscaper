---
title: "İlk Framescaper projeniz"
description: "Video içeri aktarın, zaman çizelgesi düzenlemesi yapın ve diziyi dışa aktarma için hazırlayın."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"tr"} -->

## 1. Bir videoyu içe aktarın

**Dosya → İçeraktır**'ı seçin ve desteklenen bir video seçin. İçeraktarılan video ve çıkarılan sesi, tek bir medya öğesi olarak Proje Kutusu'na girer ve genellikle yan yana bağlı şeritlere yerleştirilir.

Orijinal video, proje medyası olarak saklanır. Posterler ve film şeridi önizlemeleri atılabilir önizlemelerdir ve yeniden oluşturulabilir.

Masaüstünde, bir CineForm MOV dosyasını düzenlemek için **Dosya > CineForm’u MP4 olarak içe aktar** seçeneğini kullanın. **Düzenle > Tercihler > Genel** bölümünde yapılandırılmış uyumlu bir harici FFmpeg kurulumu gerekir. Proje, varsa ilk ses izindeki AAC ile SDR H.264 kopyası kaydeder. Seçilen MOV diskte kalır.

## 2. Kaynağı ve diziyi gözden geçirin

Malzemeyi yerleştirmeden veya ayarlamadan önce Kaynak İzleyicisi'ni kullanın. Oluşturulmuş diziyi incelemek için Video Önizlemesi'ni kullanın.

Bağlı resim ve ses düzenlemeleri, birlikte hareket eder, böler, kırpar ve uzatır, onları açıkça ayırmazsanız. Her düzenlemede oynatarak hem görüntü hem de sesi doğrulayın.

## 3. Düzenleyin ve bitirin

Sıradan kırpmalar ve hareketler için zaman çizelgesi düzenleme komutlarını kullanın. Framescaper, mevcut seçim onların desteklediği zaman video efektleri, geometri, birleştirme, iç içe geçmiş diziler ve çoklu kamera komutlarına da sahiptir.

Yerel projeyi kaydedin ve ardından [video dışa aktarma](/framescaper/video-export/)'ya devam edin.
