---
title: "MIDI'yi bir enstrümanla çalın"
description: "MIDI notaları için bir sentezleyici seçin ve düzenlenebilir performansı koruyun."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"tr"} -->

MIDI notaları için bir sentezleyici seçin ve düzenlenebilir performansı koruyun.

## Başlamadan önce

MIDI'yi açın veya içe aktarın ya da Soundscaper'da yeni parça oluşturun. Yerleşik çalma seçenekleri isteğe bağlı yerel enstrümanlardan farklıdır. Yerel eklenti enstrümanları masaüstü uygulaması ve etkinleştirilmiş uyumlu eklenti gerektirir.

## Adımlar

1. Parçaya ihtiyacınız varsa **İzler > Yeni iz ekle > MIDI track (beta)** seçin.
2. **Pencere > Piano roll (beta)**'yu açın. Not eklemek için ızgaradaki boş bir yere tıklayın. Bir notu kaldırmak için sağ tıklayın veya seçin ve **Delete** tuşuna basın. Bir notun ne kadar sert çalınacağını değiştirmek için hızlanma şeridinde bir çubuğu sürükleyin.
3. MIDI parça başlığındaki **Etkiler** altında **Instrument**'ı seçin. Yerel bir enstrüman için sesini ayarlamak ve bir ön ayarı kaydetmek için **Instrument settings**'nı açın.
4. Çalmayı başlatın, notaları ve sustain'i kontrol edin, ardından projeyi kaydedip yeniden açın.

## Sonucu kontrol edin

Piyano rulosundaki notalar düzenlenebilir kalırken seçilen enstrümanı duymanız gerekir. Gerekli eklenti kuruluysa yeniden açıldığında enstrüman ayarları ve ön ayarlar geri gelmelidir.

## Farklı MIDI Kanallarıyla Dışa Aktar

Her parça için çıkış kanalını atamak için **Dosya > Diğer dışa aktarımlar > Export MIDI with channel mapping**'ı seçin. Projedeki çalma, mevcut kanal atamalarını korur.

## Sınırlar ve kurtarma

Yerel enstrümanlar sıradan ses parçalarında değil MIDI parçalarında sunulur. Kaydedilmiş ön ayar, eklenti ikilisini veya harici kitaplıklarını içermez. Desteklenen masaüstü paketlerinde birlikte gelen enstrümanlar varsayılan olarak etkindir; diğer enstrümanlar için [Plugin Manager](/soundscaper/use-desktop-plugins/) gerekebilir. Aynı tınıya güvenmeden önce hedef makinede çalma ve dışa aktarmayı kontrol edin.
