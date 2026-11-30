---
title: "Kayıtlı projeyi bağlantılı ses olarak yeniden kullanın"
description: "Kayıtlı bir projeyi başka bir düzene ekleyin ve sonraki düzenlemelerini izleyin."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"tr"} -->

Kayıtlı bir projeyi başka bir düzene ekleyin ve sonraki düzenlemelerini izleyin.

## Başlamadan önce

Bilgisayarda, çocuğu bir `.sscape` dosyası olarak kaydedin. Tarayıcıda, aynı yerel proje kitaplığına kaydedin. Karışımını tamamlayın. Arka plan alt proje oluşturucuyu kullanmadan önce aktif yerel eklenti işlemini sese yönlendirin.

## Adımlar

1. Üst projeyi açın. Bilgisayarda, **Dosya > Insert subproject**'yi seçin ve çocuk proje dosyasını seçin. Tarayıcıda, **Dosya > Subprojects**'i seçin, **Project to insert or relink** altında çocuğu seçin, ardından **Insert subproject**'yi seçin.
2. Yayınlanmış karışım yeni bir parçada görünür. Bağlantıyı yönetmek için **Dosya > Subprojects**'i açın.
3. **Linked subprojects** altındaki bağlantıyı seçip alt projeyi düzenlemek için **Open subproject** seçin. Kaydedin ve güncellenen sesi dinlemek için üst projeye dönün.
4. Bu sürümü korumak için **Pin current audio**, alt projeyi izlemeyi bırakmak için **Make independent audio** seçin.

## Sonucu kontrol edin

Alt proje güncellendiğinde üst projedeki konum sabit kalır. Yenilemeden sonra oynatıp başlangıç ve bitişi kontrol edin. Daha kısa alt miksin ilk yayımlanan aralığı sessizlikle doldurulur.

## Sınırlar ve kurtarma

Yayınlanmış süre ve kanal düzeni sabit kalır; farklı bir aralık için başka bir yerleşim ekleyin. Taşınabilir bir üst proje dosyası, yüklenen sesi içerir, ancak düzenlenebilir çocuk projeyi içermez. Çocuğu ayrı olarak aktarın. Bilgisayarda **Relink to project file**'yı veya tarayıcıda **Relink to selected project**'yı seçin. Döngüsel bağlantılar reddedilir.
