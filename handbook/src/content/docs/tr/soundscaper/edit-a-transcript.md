---
title: "Konuşma sesini döküm üzerinden kesin"
description: "Zamanlanmış dökümde sözcükleri seçerek ilgili sese gidin ve düzenleyin."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"tr"} -->

Zamanlanmış dökümde sözcükleri seçerek ilgili sese gidin ve düzenleyin.

## Başlamadan önce

Konuşma içeren bir proje açın. Yeni döküm oluşturmak için masaüstü uygulaması, uyumlu ve kurulu bir yerel model ve açık izniniz gerekir. Var olan zamanlanmış dökümü yeniden oluşturmadan kullanabilirsiniz.

## Adımlar

1. **Düzenle > Transcript-based editing** bölümünü açın.
2. Varsa **Generate transcript** seçeneğini seçip model ve izin istemlerini izleyin. Ses parçalarının işlenmesi bitene kadar bekleyin.
3. Sözcüğe tıklayarak sesine gidin. Sözcüğe çift tıklayarak seçin ve zaman çizelgesinde vurgulanan aralığı kontrol edin.
4. Odak dökümdeyken seçilen sözcükleri ve ilişkili seslerini silmek için **Backspace** veya **Sil** tuşuna basın. Birleşim noktasını dinleyip gerekirse **Geri al** kullanın.

## Sonucu kontrol edin

Döküm ve ses birlikte düzenlenir; yakınlaştırma değişmeden seçilen bölüm görünür. Saklanan dökümle çalışmaya devam etmek için kaydedin, paneli kapatıp yeniden açın.

## Kaydı konuşmacılara göre bölme

1. Masaüstü uygulamasında yazıya dökülmüş kaydı seçin. **Analiz > Konuşma > Konuşmacıları Tanımlayın** menüsünü açın, kaydı analiz edin ve sonuçları incelerken **Konuşmacısı belirtilmiş döküm** seçeneğini uygulayın.
2. Ses klibini veya kanalını seçip **Düzenle > Split by Speaker** komutunu kullanın. Algılanan her konuşmacı için düzenlenebilir bir kanal oluşturulur ve klipler zaman çizelgesindeki özgün konumlarında kalır.
3. Dinlemek istediğiniz konuşmacıların kanallarını açın. Yalnızca bölme sonucunu dinlemek için özgün kanalı susturun. Yeni kanalların tümünü birden kaldırmak için **Geri al** komutunu kullanın.

Web düzenleyicisi, konuşmacıları belirtilmiş bir dökümü zaten bulunan kaydı bölebilir. Her klip ilgili bölümde duyulan kaydı, üst üste gelen sesler dâhil, olduğu gibi içerir.

## Sesi dökümüyle birlikte işleme {#render-audio-with-its-transcript}

Kanalları mevcut dökümleriyle işlemek için **İzler > Karıştır ve İşle** komutunu seçin. İşlenen klipler, karışımda üst üste gelen konuşmalar da dâhil olmak üzere, zamanlamalı metni **Düzenle > Transcript-based editing** içinde gösterir. Proje kaydedilip yeniden açıldığında dökümler işlenmiş kliplerle birlikte kalır.

## Sınırlar ve kurtarma

Konuşma tanıma ve sözcük zamanlaması yanlış olabilir; silmeden önce dinleyin. Web düzenleyici, döküm üretiminin masaüstüne özel olduğunu, model indirip çalıştırmadığını açıklar. Döküm bir düzenleme yardımcısıdır, kesin ve sözcüğü sözcüğüne bir kayıt garantisi değildir. Büyük diyalog kesmeleri öncesinde [anlık görüntü](/soundscaper/save-session-snapshots/) saklayın.
