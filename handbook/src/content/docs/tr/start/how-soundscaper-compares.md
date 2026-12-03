---
title: "Soundscaper karşılaştırması"
description: "Kayıt, düzenleme, miksaj, teslim ve alışveriş açısından Soundscaper Web ve Desktop'ı Audacity 4 ve Adobe Audition ile karşılaştırın."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"tr"} -->

Soundscaper, Audacity 4'ü web üzerinde yeniden uygular ve üzerine bir prodüksiyon katmanı ekler. Adobe Audition, ikisinin de genellikle karşılaştırıldığı ticari post prodüksiyon aracıdır. Bu sayfa Soundscaper Web, Soundscaper Desktop, Audacity 4 ve Audition'ı karşılaştırarak hangi sürümün işinizi karşıladığını anlamanıza yardımcı olur.

## Bu sayfanın nasıl okunacağı

Her hücre, renk kodlu bir simgeyle ve ardından bunu açıklayan ayrıntıyla başlar:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — destekleniyor veya geçerli
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — kapsamı sınırlı, platforma bağlı ya da geçici çözüm gerektiriyor
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — kullanılamıyor veya geçerli değil

Notları simgelerle birlikte okuyun. İsteğe bağlı eklenti, model veya kodek kurulumu tek başına desteklenen bir Desktop özelliğini kısıtlı hâle getirmez; notta ne kurmanız gerektiği belirtilir. Web ve Desktop ayrı sütunlarda gösterilir; böylece tarayıcı kısıtlaması Desktop değerlendirmesini düşürmez.

Satırlar menü komutları değil, yetenekleri açıklar. Kesin komut envanteri için bkz. [Komutlar ve kısayollar](/reference/generated/commands/), her bir ürünün neyi mümkün kıldığı için bkz.
[Ürün yetenekleri](/reference/generated/product-capabilities/).

### Bu iddiaların kaynağı

- **Soundscaper** satırları bu depodaki ürün özellik profillerine, çalışma zamanı eylem bildirimine, dışa aktarma biçimi kaydına ve tarayıcı ile masaüstü kodek destek denetimlerine dayanır.
  Masaüstüne özgü yerel hedef yükleri depo CI'sı veya hedef paketleme süreci tarafından oluşturulur. Bir paket, tam olarak eşleşen sonuç hazırlanıp doğrulandıktan sonra özelliği etkinleştirir; satırlarda yükün ne zaman hâlâ gerekli olduğu belirtilir.
- **Audacity 4** satırları bu depoda sabitlenmiş upstream envanterini temel alır: `4.0.0` sürümü `4c177d43` commit'ine sabitlenmiştir; ayrıca [`4.0.1` resmî sürümüne](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) kadar, `d82386ce` commit'i dâhil kullanıcıya görünen değişiklikler de kapsanır. Upstream'de kayıtlı olup devre dışı bırakılan veya menüden yorum satırıyla çıkarılan bir özellik bu şekilde belirtilir. Denetlenen envanterde ve sürüm notlarında bulunmayan özellik, kalıcı olarak mevcut değil şeklinde değil, bu kaynaklarda yer almıyor şeklinde bildirilir. Örnek çizimi, klip kazanç zarfları ve eski proje içe aktarma da resmî [4.0 değişiklik günlüğünde](https://www.audacityteam.org/changelog/) ve [klip kazancı kılavuzunda](https://www.audacityteam.org/manual/clips/clip-gain/) belgelenmiştir.
- **Audition** satırları, güncel sürüm için Adobe'ın yayımladığı belgelerden gelir. Çalışan bir derlemeyle doğrulanmamışlardır.

## Platform ve terimler

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Lisans | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, açık kaynak | / — mülkiyetçi ve kapalı |
| Maliyet | + — ücretsiz | + — ücretsiz | + — ücretsiz | / — Creative Cloud aboneliği |
| Tarayıcıda çalışır | + — Chromium, Firefox ve WebKit | / — paketlenmiş uygulama | / — yalnızca masaüstü | / — yalnızca masaüstü |
| Masaüstü derlemeleri | / — tarayıcı sürümünü kullanın | + — x64 ve ARM64'te Windows ve Linux, ARM64'te macOS | + — Windows (yükleyici veya taşınabilir sürüm), macOS, Linux | ~ — Windows ve macOS, Linux yok |
| Hesap olmadan çalışır | + — hesap mevcut değil | + — hesap mevcut değil | + — yalnızca audio.com için oturum açma | / — oturum açılmış abonelik gerekli |
| Bulut proje depolama | / — yerel öncelikli tasarım tarafından hariç tutulur | / — yerel öncelikli tasarım tarafından hariç tutulur | + — audio.com üzerinden kaydetme ve paylaşma | ~ — Creative Cloud dosyaları, oturumlar senkronize edilmez |
| Sistem gereksinimleri | + — güncel bir tarayıcının çalıştığı her yerde çalışır | + — desteklenen masaüstü mimarilerinde Windows, Linux veya macOS | ~ — Audacity 3'e göre önemli ölçüde artmıştır | ~ — profesyonel iş istasyonu sınıfı |

## Proje ve oturum modeli

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Yerel proje biçimi | + — `.sscape`, kayıpsız taşınabilir bir arşiv | + — `.sscape`, kayıpsız taşınabilir bir arşiv | + — `.aup4` | + — `.sesx` |
| Audacity projelerini açma | + — AUP, AUP3 ve AUP4 içe aktarma; AUP3 ve AUP4 dışa aktarma | + — AUP, AUP3 ve AUP4 içe aktarma; AUP3 ve AUP4 dışa aktarma | + — AUP, AUP3 ve AUP4 içe aktarma; AUP4 dışa aktarma, AUP3 dışa aktarma yok | / |
| Yıkıcı olmayan klip zaman çizelgesi | + | + | + | + — çok kanallı düzenleyici |
| Özel tek dosya düzenleyici | + — Klip özelliklerindeki kaynak dalga biçimi düzenleyicisi | + — Klip özelliklerindeki kaynak dalga biçimi düzenleyicisi | ~ — düzenlemeler zaman çizelgesinde yerinde uygulanır | + — dalga formu düzenleyici |
| Tek parçada mono ve stereo içerik | + — bir parça bunlardan birini tutar | + — bir parça bunlardan birini tutar | / — bir parça mono veya stereodur | / — kanal biçimi parça başına sabittir |
| İçe içe geçmiş parça klasörleri | + — herhangi bir derinlikte, geri alınabilir, yönlendirme ile | + — herhangi bir derinlikte, geri alınabilir, yönlendirme ile | / | ~ — yalnızca alt karışım hatları, klasör parçaları yok |
| Proje kutusu | + — dosyaları düzenler ve pano olarak da işlev görür | + — dosyaları düzenler ve pano olarak da işlev görür | / | ~ — Dosyalar paneli açık dosyaları listeler |
| Otomatik kaydetme ve çökme kurtarma | + — otomatik kaydetme, kilitler ve kurtarma zarfları | + — otomatik kaydetme, kilitler ve kurtarma zarfları | + | + |
| İşaretçiler ve adlandırılmış bölgeler | + — birinci sınıf, gezinme ve akışkan davranış ile | + — birinci sınıf, gezinme ve akışkan davranış ile | ~ — etiket parçaları | + — işaretçiler ve aralıklar |
| Tempo ve zaman imzası haritaları | + — örnek hassasiyetinde çözümlenen sıralı haritalar | + — örnek hassasiyetinde çözümlenen sıralı haritalar | ~ — tek proje temposu ve imzası | ~ — tek oturum temposu |

## Kayıt

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Çok kanallı kayıt | + — birden fazla kaynağı aynı anda | + — birden fazla kaynağı aynı anda | ~ — aynı anda bir giriş cihazı | + — çoklu giriş ve çok kanallı arayüzler |
| Mikrofon ve masaüstü sesini birlikte | ~ — tarayıcı ve işletim sistemi ekran sesini sunduğunda yerleşik olarak kullanılabilir | + — mikrofon ve Windows masaüstü döngü yakalaması; diğer sistemlerde döngü girişi kullanılır | / | ~ — işletim sistemi döngü geri besleme cihazı gerektirir |
| Zamanlanmış kayıt | + | + | + | / |
| Sesle tetiklenen kayıt | + — ayarlanabilir eşik ile | + — ayarlanabilir eşik ile | + — ayarlanabilir eşik ile | / |
| Alım öncesi geri sayım | + — tempo haritası farkında, bileşik ölçüyü işler | + — tempo haritası farkında, bileşik ölçüyü işler | ~ — giriş kaydı | ~ — vuruş ve yuvarlamanın bir parçası olarak ön kaydırma |
| Vuruş kaydı | + — tek işlem, varsayılan ve yönlendirilmiş yakalama | + — tek işlem, varsayılan ve yönlendirilmiş yakalama | / | + — vuruş ve yuvarlama |
| Alımlara döngü kaydı | + — geçiş başına bir şerit, aynı gruba eklenir | + — geçiş başına bir şerit, aynı gruba eklenir | / | ~ — bir klipteki alımlar, listeden seçilir |
| Alım birleştirme | + — deneme, yükseltme, birleştirme bölgelerini düzenleme, tek geri alınabilir düzenleme olarak düzleştirme | + — deneme, yükseltme, birleştirme bölgelerini düzenleme, tek geri alınabilir düzenleme olarak düzleştirme | / | / — birleştirme düzenleyicisi yok |
| Giriş izleme ve ölçüm | + | + | + | + |

## Zaman çizelgesi düzenleme

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ripple düzenleme varyantları | + — kesme ve silme işlemlerinde klip başına, iz başına ve tüm izler için | + — kesme ve silme işlemlerinde klip başına, iz başına ve tüm izler için | + — kesme ve silme işlemlerinde aynı üç varyant | ~ — bir seçim veya boşlukta ripple silme |
| Bölme, birleştirme ve sessizliklerde bölme | + | + | + | ~ — bölme ve kırpma, klip birleştirme yok |
| Klip grupları | + | + | + | + |
| Klip kazancı | + | + | + | + |
| Klip başına perde ve hız | + — ayarla, işle veya sıfırla | + — ayarla, işle veya sıfırla | + — ayarla, işle veya sıfırla | ~ — esnetme düzenlenebilir kalır, perde bir efekttir |
| Tempo değişikliklerini takip etme | + — harita hareket ettiğinde klipler esner | + — harita hareket ettiğinde klipler esner | + | / |
| Vuruş duyarlı kuantizasyon ve groove | + — ayarlanabilir groove gücüne sahip warp haritaları | + — ayarlanabilir groove gücüne sahip warp haritaları | / | / |
| Sıfır geçişlerine yapışma | + | + | + | + |
| Örnek düzeyinde çizim | + | + | + — tek tek örneklere yakınlaştırıldığında kullanılabilir | + — dalga formu düzenleyicide |
| Yalnızca klavye ile düzenleme | + — her düzenleme ilkesi için bir gezinme eylemi var | + — her düzenleme ilkesi için bir gezinme eylemi var | + — düzenleme eylemleri, zaman çizelgesi ve parça dikey cetvelleri klavyeyle kullanılabilir | ~ — kapsamlı kısayollar, bazı paneller fare gerektirir |

## Spektral iş ve onarım

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Spektrogram görünümü | + — iz başına ayarlarla | + — iz başına ayarlarla | + — iz başına ayarlarla | + — frekans ve perde görüntülemeleri |
| Frekans sınırlı seçim | + | + | + | + — çerçeve ve lasso |
| Spektral fırça | + | + | + | + — boyama fırçası ve nokta iyileştirme |
| Spektral bir bölgeyi silme veya güçlendirme | + — her ikisi de doğrudan eylem olarak | + — her ikisi de doğrudan eylem olarak | + — her ikisi de doğrudan eylem olarak | ~ — seçime bir etki uygulama |
| Kısa hasarları onarma | + — Onarım | + — Onarım | + — Onarım | + — Otomatik İyileştirme ve Nokta İyileştirme Fırçası |
| Geniş bantlı gürültü azaltma | + — yakalanmış bir profille | + — yakalanmış bir profille | + — yakalanmış bir profille | + — Gürültü Azaltma, Uyarlanabilir Gürültü Azaltma, DeNoise |
| Yankı giderme | / — yalnızca Desktop asistanı | + — isteğe bağlı model ve motor kurulduğunda Reduce Reverb | / | + — DeReverb |
| Tıklama, uğultu ve sibilans araçları | ~ — Click Removal ve De-esser; özel bir uğultu giderici yok | ~ — Click Removal ve De-esser; özel bir uğultu giderici yok | ~ — yalnızca Tıklama Kaldırma | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Teşhis paneli | ~ — analizör olarak Find Clipping | ~ — analizör olarak Find Clipping | ~ — analizör olarak Find Clipping | + — sorun başına onarım ile teşhisler |

## Efektler ve eklentiler

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Yerleşik efekt paketi | + — Audacity tabanlı efektler, birlikte gelen Nyquist eklentileri ve Bitcrusher ile De-esser gibi yerel efektler | + — Audacity tabanlı efektler, birlikte gelen Nyquist eklentileri ve Bitcrusher ile De-esser gibi yerel efektler | + — sabitlenmiş sürümde 30 yerleşik efekt | + — çok bantlı dinamikler dahil yaklaşık elli |
| İzlere özel gerçek zamanlı efekt rafı | + — üst akıştan daha geniş bir gerçek zamanlı set | + — üst akıştan daha geniş bir gerçek zamanlı set | + | + — klip, iz ve master başına on altı slot |
| Parametrik EQ | + — otomatikleştirilebilir bantlara sahip yeni bir parametrik EQ | + — otomatikleştirilebilir bantlara sahip yeni bir parametrik EQ | ~ — Filter Curve ve Graphic EQ | + — parametrik, grafik ve FFT filtreleri |
| Efekt ön ayarları | + — uygula, kaydet, içe aktar, dışa aktar | + — uygula, kaydet, içe aktar, dışa aktar | + — uygula, kaydet, içe aktar, dışa aktar | + |
| Makrolar ve toplu zincirler | + — şablonlarla birlikte kayıtlı makro kütüphanesi | + — şablonlarla birlikte kayıtlı makro kütüphanesi | / — sabitlenmiş derlemede Makrolar menüsü yorum satırı olarak devre dışı bırakılmış | + — Favoriler ve Batch Process |
| Üçüncü taraf eklenti biçimleri | / — yerel eklentiler Desktop gerektirir | + — VST3, CLAP, AU, LV2, Linux LADSPA ve Vamp; platforma özgüdür, izin ve yalıtım gerektirir | + — eklenti yöneticisiyle birlikte VST3, AU, LV2 ve Nyquist | ~ — VST3 ve macOS'te AU, CLAP veya LV2 yok |
| Nyquist betikleme | + — paketlenmiş eklentiler ve Nyquist istemi | + — paketlenmiş eklentiler ve Nyquist istemi | + — paketlenmiş eklentiler ve Nyquist istemi | / |
| Yalıtılmış efekt paketleri | ~ — incelenmiş WebAssembly paketleri, biri gönderiliyor ve dışarıdakiler çitle çevrili | ~ — incelenmiş WebAssembly paketleri, biri gönderiliyor ve dışarıdakiler çitle çevrili | / | / |
| Sanal enstrümanlar | / | / | / | / |

## Karıştırma, yönlendirme ve otomasyon

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Kanal şeritli mikser | + | + | ~ — iz kontrolleri ve bir master izi | + |
| Bus'lar ve alt karışımlar | + — iç içe, döngü doğrulamasıyla | + — iç içe, döngü doğrulamasıyla | / | + — bus izleri |
| Gönderimler (Sends) | + — fader öncesi ve sonrası, birden fazla atama | + — fader öncesi ve sonrası, birden fazla atama | / | + — fader öncesi ve sonrası |
| VCA grupları | + | + | / | / |
| Sidechain girişi | + | + | / | + — gönderimler aracılığıyla |
| Cue ve kontrol odası karışımları | + | + | / | / |
| Eklenti gecikme telafisi | + — oynatma, izleme, bus'lar, sidechain'ler, render ve dondurma | + — oynatma, izleme, bus'lar, sidechain'ler, render ve dondurma | ~ — sabitlenmiş kaynaklarda açıkça belirtilmemiş | + |
| Otomasyon yolları | + — kazanç, pan, susturma, gönderimler, bus'lar ve eklenti parametreleri | + — kazanç, pan, susturma, gönderimler, bus'lar ve eklenti parametreleri | ~ — klip kazanç zarfları; parça veya efekt otomasyon şeridi yok | + — ses, pan ve efekt parametreleri |
| Otomasyon modları | + — oku, kırp, dokun, kilitle ve yaz | + — oku, kırp, dokun, kilitle ve yaz | / | ~ — oku, yaz, kilitle ve dokun, kırpma yok |
| Eğri şekilleri | + — çizgi, tut ve eğri | + — çizgi, tut ve eğri | ~ — yalnızca klip kazanç zarfları | + — doğrusal ve spline |
| İz dondurma | + — durumu kaybetmeden dondur, çöz ve taahhüt et | + — durumu kaybetmeden dondur, çöz ve taahhüt et | / | ~ — yeni bir izde bounce yap |

## Ölçüm ve analiz

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Ses düzeyi ölçer | + — EBU R 128 tarzı, geçmiş ile birlikte | + — EBU R 128 tarzı, geçmiş ile birlikte | / — Ses Düzeyi Normalizasyonu efekti var ancak ölçer yok | + — ITU-R BS.1770'e uygun Ses Düzeyi Radarı |
| Faz ve korelasyon ölçer | + | + | / | + — faz ölçer ve analizi |
| Surround ölçümü | + | + | / | ~ — 5.1'e kadar |
| Spektrum grafiği | + — Spektrumu Çiz | + — Spektrumu Çiz | ~ — kayıtlı, ancak sabitlenmiş derlemede Analiz menüsünden yorum satırı olarak devre dışı bırakılmış | + — Frekans Analizi |
| Dalga formundaki kırpma ve RMS | + — proje genelinde ayarlanabilir, parça başına RMS geçersiz kılmalarıyla | + — proje genelinde ayarlanabilir, parça başına RMS geçersiz kılmalarıyla | + — her ikisi de, proje bazında açılıp kapatılabilir | ~ — kırpma göstergeleri, Genlik İstatistiklerinde RMS |
| Konuşma anlaşılabilirlik kontrastı | + — Kontrast analizörü | + — Kontrast analizörü | ~ — kayıtlı, ancak sabitlenmiş derlemede Analiz menüsünden yorum satırı olarak devre dışı bırakılmış | / |

Soundscaper'da **Half-wave** veya **Show RMS in waveform** seçeneklerini açıp kapatmak için parçanın **Track visualization** menüsünü açın. Varsayılan görünüm, 3 bantlı crossover frekansları ve spektrogram ayarları **Edit → Preferences → Track display** bölümündedir.

## Kanallar ve sürükleyici ses

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Dosya başına kanal | + — PCM formatları için 32'ye kadar | + — PCM formatları için 32'ye kadar | ~ — mono ve stereo parçalar | + — dalga formu düzenleyicide 32'ye kadar |
| Surround karışımı | + — 7.1.4'e kadar yataklar | + — 7.1.4'e kadar yataklar | / | ~ — 5.1'e kadar |
| Nesne tabanlı ses | + — yatakların yanında nesneler | + — yatakların yanında nesneler | / | / |
| ADM yazarlığı ve geçiş | + — uygunluk denetimleriyle BW64/ADM | + — uygunluk denetimleriyle BW64/ADM | / | / |
| Binaural render | + — adlandırılmış bir binaural model | + — adlandırılmış bir binaural model | / | ~ — ambisonics için binauraliser |
| Ambisonics | / | / | / | + — birinci sıra, VR panner ile birlikte |

## Dosya biçimi desteği {#file-format-support}

`+` içe ve dışa aktarma anlamına gelir. `~` yalnızca içe veya yalnızca dışa aktarma demektir. Yönü, codec sınırlarını ve gereken ek yazılımları görmek için üzerine gelin.
`/`, incelenen iş akışlarında kullanılamadığı anlamına gelir. `?`, kesin codec veya kapsayıcının henüz doğrulanmadığı anlamına gelir.

| Format | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — İçe aktar | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — İçe aktar | ~ — macOS’te içe aktar | + — :: Okuma ve yazma, platforma ve dosya meta verilerine bağlıdır. | / | ~ — macOS’te içe aktar | / | / | ~ — macOS’te içe aktar | / | ? — SD2 | / |
| BWF | + | + | ~ — İçe aktar :: BWF sesini okur. Genel WAV dışa aktarımı yayın metaverisini yazmaz. | + | + — :: Resmî ikili dosyalar BWF’yi okur ve WAV dışa aktarımlarına yayın metaverisi yazabilir. | + | + | + | + — :: WAV bounce dosyaları Broadcast Wave zaman referansı içerir. | / | + — :: Büyük ses dosyaları dahil Broadcast Wave içe ve dışa aktarılır. | / | + | + |
| RF64 | + | + | + — :: Other uncompressed files üzerinden kullanılabilir. | + | ~ — İçe aktar :: İncelenen ses dışa aktarma kaydı WAV ve W64 sunar. Ardour ayrıca RF64’e kayıt yapabilir. | + | / | + | + | / | + — :: RF64 dahil 4 GB üzerindeki ses dosyalarını içe ve dışa aktarır. | / | / — :: CAF / ADM alternatifleri. Normal PCM bounce genel RF64 çıkışını belgelemiyor. | + |
| BW64 | + | + | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | / | / | + | / | ~ — İçe aktar :: Genel BW64 girişi desteklenir. ADM BWF ayrı bir satırdadır. | ~ — İçe aktar :: Büyük dosya çıkışı RF64 kullanır. | / | / | / | / — :: ADM BWF ayrı olarak ele alınır. | / — :: ADM BWF ayrı olarak ele alınır. |
| ADM BWF | + | + | / | / | / | / — Harici eklentiler | / | + — :: Dolby Atmos ADM master içe ve dışa aktarımı. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — İçe aktar | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio, WavPack’i okur ve birlikte gelen Edison düzenleyicisinden dışa aktarır. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — İçe aktar :: İncelenen biçim listesi MP2 okumayı belgeliyor. | + | / | ~ — İçe aktar | / | / | / | / | ~ — İçe aktar |
| MP3 | + | + | + | + | + — :: Resmî ikili dosyalar kodlama desteği içerir; kaynak/dağıtım derlemeleri libsndfile veya FFmpeg yapılandırmalarına bağlıdır. | + | + | + | ~ — İçe aktar | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Ogg Opus dışa aktarımı resmî ikili dosyalarda etkindir; diğer derlemelerde uygun libsndfile sürümü gerekir. | + | + | / | ~ — İçe aktar | / | / | ~ — Dışa aktar :: Bitwig, Opus çıkışını belgeliyor. İçe aktarma listesinde Opus yok. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — İçe aktar | + | ~ — İçe aktar | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | ? — MPC :: Adobe, MPC’yi listeliyor. Eski biçim kılavuzu bu uzantıyı Akai MPC sampler seslerini okuyan libsndfile ile ilişkilendiriyor. | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: İsteğe bağlı FFmpeg kitaplığı gerekir. | ~ — İçe aktar :: Bağımsız dışa aktarma, Adobe Media Encoder’a ayrı aktarım gerektirir. | ~ — FFmpeg :: Yalnızca içe aktarma. | + — :: İşletim sistemi / FFmpeg kodlayıcısı. Kullanılabilir kodlayıcı ve kapsayıcılar platforma ve yapılandırılmış video/FFmpeg arka ucuna bağlıdır. | + | + — Mac :: M4A dışa aktarımı macOS’te belgelenmiştir; MOV dosyasındaki AAC ayrı bir video bounce seçeneğidir. | ~ — İçe aktar | + | ~ — macOS’te içe aktar :: Dışa aktarılan videodaki AAC sesi ayrı bir iş akışıdır. | ~ — İçe aktar | + | ~ — İçe aktar :: Cubase M4A’yı okur. Birlikte gelen SpectraLayers Go uzantısı AAC dışa aktarımı sunar. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — İçe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — İçe aktar | ? — ADTS | ~ — İçe aktar | ~ — İçe aktar | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — İçe aktar :: Tarayıcının AAC kod çözücüsüne bağlıdır. | + | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | ~ — İçe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. | ~ — FFmpeg :: Yalnızca içe aktarma. | ~ — Dışa aktar | ? — HE-AAC | ~ — İçe aktar · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — İçe aktar |
| AC-3 | + | + | + — FFmpeg | ~ — İçe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 / Matroska bulunur. | / | / | ~ — İçe aktar | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — İçe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 / Matroska bulunur. | / | / | ~ — İçe aktar · 5.1 | / | / | / | ~ — Dışa aktar · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Dışa aktar :: Oynatma kontrolleri için bir Uzamsal Ses miksini dışa aktarır. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 / Matroska bulunur. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Yalnızca içe aktarma. Uyumlu bir harici FFmpeg kurulumu gerekir. | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 bulunur. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 / Matroska bulunur. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında Matroska bulunur. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 bulunur. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MP4 / Matroska bulunur. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Windows’ta içe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — İçe aktar | / | / | / | / | / | ~ — İçe aktar | / | ~ — Windows’ta içe aktar |
| WMA Lossless / Voice / Professional | ~ — İçe aktar :: Yalnızca korumasız dosyalar. | ~ — İçe aktar :: Yalnızca korumasız dosyalar. | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | ? — Windows DLMS | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. | / | / | / | / | / | ? — WMA | / | ~ — Windows’ta içe aktar · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Kullanılabilir modlar FFmpeg derlemesine bağlıdır. | / | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında MOV bulunur. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — İçe aktar :: İsteğe bağlı masaüstü geliştirme kod çözücüsü ham `.wb+` mono core sesi destekler. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Other uncompressed files üzerinden kullanılabilir. | ~ — İçe aktar · libsndfile | ~ — İçe aktar · libsndfile | ~ — İçe aktar · μ-law WAV | ? — G.711 | / | ~ — İçe aktar | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Dışa aktar :: Dışa aktarmak için Diğer sıkıştırılmamış dosyalar altında RAW ve VOX ADPCM’yi seçin. | ~ — İçe aktar | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında WAV bulunur. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında Matroska bulunur. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Yalnızca dışa aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında WAV bulunur. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında Matroska bulunur. | / | / | / | / | / | / | / | / |
| G.729 | ~ — İçe aktar | ~ — İçe aktar | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | / | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında WAV bulunur. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: Yalnızca içe aktarma. Desteklenen kapsayıcılar arasında Matroska bulunur. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — İçe aktar :: AEA’da ATRAC1; WAV ve OMA’da ATRAC3 veya ATRAC3plus. | ~ — İçe aktar :: AEA’da ATRAC1; WAV ve OMA’da ATRAC3 veya ATRAC3plus. | ~ — FFmpeg :: Yalnızca içe aktarma. İsteğe bağlı FFmpeg kitaplığı gerekir. | / | ~ — FFmpeg :: Yalnızca içe aktarma. Dosyayı dosya yöneticisinden sürükleyerek projeye kopyalayın. Bu yöntem FFmpeg kullanır. | ~ — FFmpeg :: AVI içindeki ATRAC3'ü içe aktarır. | / | / | / | / | / | / | / | / |
| Matroska ses | ~ — İçe aktar :: Bağımsız `.mka`, kullanılabilir tarayıcı kod çözücüsüne bağlıdır. | ~ — FFmpeg :: Yalnızca içe aktarma. Bağımsız `.mka` uyumlu harici FFmpeg gerektirir. | + — FFmpeg | / | / | ~ — FFmpeg :: Bağımsız `.mka` dosyalarını içe aktarır. | / | / | ~ — İçe aktar | / | / | / | / | / |
| REX / REX2 | ~ — İçe aktar :: Mono ve stereo döngüler (`.rex`, `.rcy`, `.rx2`, `.rex2`) içe aktarılırken kaynak temposu korunur. **Kaynak monitörü**, klibin dalga biçiminde salt okunur dilim kılavuzlarını gösterir. | ~ — İçe aktar :: Mono ve stereo döngüler (`.rex`, `.rcy`, `.rx2`, `.rex2`) içe aktarılırken kaynak temposu korunur. **Kaynak monitörü**, klibin dalga biçiminde salt okunur dilim kılavuzlarını gösterir. | / | / | / | ~ — İçe aktar | / | ~ — İçe aktar | / | ~ — İçe aktar | ~ — İçe aktar | / | ? — REX :: Eski Logic sürümlerinde ReCycle içe aktarımı belgelenmişti. Logic Pro 13 desteği henüz doğrulanmadı. | ~ — İçe aktar :: REX Paylaşımlı Kitaplığı gerekir. |

**Soundscaper Web (M4A).** AAC-LC kodlaması tarayıcı WebCodecs desteği gerektirir.

Codec ve kapsayıcı sınırları için [dışa aktarma biçimleri başvurusuna](/reference/generated/formats/) bakın.

Biçim kaynakları arasında [Audacity FFmpeg kılavuzu](https://www.audacityteam.org/manual/installing-ffmpeg/), [Audition içe aktarma başvurusu](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), [REAPER’ın okunabilir ve yazılabilir biçimleri](https://www.reaper.fm/about.php) ve [Bitwig özellik listesi](https://www.bitwig.com/feature-list/) bulunur.
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Dışa aktarma ve teslimat

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Özel kodlayıcı ayarları | ~ — biçim başına denetimler; özel FFmpeg bağımsız değişkenleri kullanılamaz | ~ — biçim başına denetimler; özel FFmpeg bağımsız değişkenleri kullanılamaz | + — özel bir FFmpeg hedefi | + — format başına seçenekler |
| Dışa aktarma kuyruğu | + — duraklat, iptal et, yeniden dene ve yeniden sırala | + — duraklat, iptal et, yeniden dene ve yeniden sırala | / — Export Multiple bir iş kuyruğu değil, sıralı tek bir işlemdir | ~ — kuyruk kontrolü olmadan Toplu İşleme |
| Tek geçişte stemler ve alternatifler | + — karışım ile birlikte kuyruğa alınır | + — karışım ile birlikte kuyruğa alınır | ~ — Export Multiple her parçayı ayrı yazar, ancak miks ile alternatif renderları birlikte kuyruğa almaz | ~ — stem başına tek karışım indirme |
| Bölge bazlı teslimat | + — bölge başına meta veri, boşluklar ve solmalar ile mastering dizileri | + — bölge başına meta veri, boşluklar ve solmalar ile mastering dizileri | + — Export Multiple etiketli her bölgeyi kendi dosyasına yazar | + — ayrı dosyalara dışa aktarma işaretçileri |
| Dışa aktarmada ses düzeyi normalizasyonu | + — teslimat planının bir parçası | + — teslimat planının bir parçası | ~ — önce efekti çalıştırın | + — Ses Düzeyini Eşleştir |
| Dither ve kanal eşleme | + — açık kontroller | + — açık kontroller | ~ — tercihlerde dither | + — açık kontroller |
| Teslimat raporu | + — iş başına kalemlendirilmiş | + — iş başına kalemlendirilmiş | / | / |
| Render kuyruğu yeniden başlatmadan sonra korunur | / — kalıcı render kurtarma Desktop gerektirir | + — çökme günlüğüyle sıfırıncı bayttan yeniden başlar | / | / |

Soundscaper Desktop, desteklenen dışa aktarma biçimlerinde yapılandırılmış FFmpeg'i kullanabilir; mevcut düzenleyici rastgele FFmpeg bağımsız değişkenlerini veya tüm FFmpeg kodlayıcılarını sunmaz. Kayıtlı hedefler için [Dışa aktarma biçimleri](/reference/generated/formats/) sayfasına bakın. Audacity'nin [dışa aktarma akışı](https://www.audacityteam.org/manual/getting-started/export-your-audio/), isteğe bağlı FFmpeg kurulumu ile biçimler ekler. Audition sabit bir dosya yazıcıları kümesi ve [Adobe Media Encoder'a aktarma](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html) sunar.

## Diğer araçlarla değişim

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Audacity projeleri | + — AUP, AUP3 ve AUP4 içe; uyumluluk raporuyla AUP3 ve AUP4 dışa | + — AUP, AUP3 ve AUP4 içe; uyumluluk raporuyla AUP3 ve AUP4 dışa | + — AUP, AUP3 ve AUP4 içe aktarma; AUP4 dışa aktarma, AUP3 dışa aktarma yok | / |
| Audition oturumları | / — SESX içe aktarma Desktop gerektirir | ~ — atlanan öğeleri bildiren raporla `.sesx` ses içe aktarma; dışa aktarma yok | / — sabitlenmiş sürümde SESX içe aktarma yok | + — yerel |
| EDL | ~ — CMX3600 sınıfı dışa aktarma, içe aktarma yok | ~ — CMX3600 sınıfı dışa aktarma, içe aktarma yok | / | / |
| OpenTimelineIO | ~ — yalnızca dışa aktarma | ~ — yalnızca dışa aktarma | / | / |
| FCPXML | ~ — yalnızca dışa aktarma | ~ — yalnızca dışa aktarma | / | + — içe ve dışa aktarma |
| DAWproject | + — bir değişim raporu ile içe ve dışa aktarma | + — bir değişim raporu ile içe ve dışa aktarma | / | / |
| OMF | / | / | / | ~ — içe ve dışa aktarma |
| Bir video editörüyle çift yönlü geçiş | ~ — medyayı kopyalamadan aynı projeyi Framescaper'a devreder | ~ — medyayı kopyalamadan aynı projeyi Framescaper'a devreder | / | + — Premiere Pro ile Dynamic Link |
| Etiket ve işaretçi değişimi | + — içe ve dışa aktarma | + — içe ve dışa aktarma | + — içe ve dışa aktarma | + — işaretçi listeleri |

Audition kaynaklı `.sesx` dosyasını Soundscaper'a aktarma ve hangi ses ayarlarının taşındığıyla raporda nelerin atlandığı için [Proje dosyaları](/projects-and-data/project-files/) bölümüne bakın.

## Video

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Referans için video içe aktarma | + — zaman çizelgesinde, bağlı ses ile | + — zaman çizelgesinde, bağlı ses ile | / | ~ — tek video izi, yalnızca önizleme |
| Video zaman çizelgesi düzenleme | ~ — temel düzenleme, tam yüzey Framescaper'da | ~ — temel düzenleme, tam yüzey Framescaper'da | / | / |
| Video dışa aktarma | ~ — tarayıcı WebCodecs gerekli kodekleri desteklediğinde MP4 ve WebM | + — doğrulanmış masaüstü kodek sağlayıcısıyla MP4 ve WebM | / | / — yalnızca ses |
| Kompozit, renk düzeltme ve efektler | ~ — Framescaper'da, aynı projede | ~ — Framescaper'da, aynı projede | / | / |

## Makine yardımı

Desktop asistanı, isteğe bağlı model ağırlıkları ve eşleşen yerel motor kurulduktan sonra kullanılabilir; bu iş akışları Web'de kullanılamaz. Model Manager ikisini de kurar. Kullanılabilir iş akışları ve modeller için [Yerel asistan](/reference/generated/local-assistance/) bölümüne bakın.

| Yetenek | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Konuşma iyileştirme | / — yalnızca Desktop asistanı | + — isteğe bağlı model ve motor kurulu olduğunda | / | + — Enhance Speech |
| Transkripsiyon ve konuşmacı ayırma | / — yalnızca Desktop asistanı | + — isteğe bağlı modeller ve motorlar kurulu olduğunda | / | / — transkripsiyonlar Premiere Pro'da bulunur |
| Kaynak ayırma (stemlere bölme) | / — yalnızca Desktop asistanı | + — isteğe bağlı model ve motor kurulu olduğunda | / | / |
| Otomatik kısma (ducking) | + — Auto Duck efekti | + — Auto Duck efekti | + — Auto Duck efekti | + — Essential Sound ducking |
| Ritim ve çekim algılama | / — ritim algılama Desktop gerektirir; çekim algılama Framescaper'dadır | ~ — isteğe bağlı modelle ritim algılama; çekim algılama Framescaper'dadır | / | ~ — Remix müziği otomatik olarak yeniden zamanlar |
| Tamamen kendi makinenizde çalışır | + — tarayıcıda yerel işleme; model çıkarımı yok | + — model kurulumundan sonra yerel işleme ve çevrimdışı çıkarım | + — hiç çıkarım yok | ~ — bazı özellikler Adobe bulutunda işlenir |
| Modeller isteğe bağlı ve kaldırılabilir | / — Web'de model kurulumu gerekmez | + — ayrı indirilen, özet sabitli, silinebilir | + — kurulacak bir şey yok | / — uygulama ile birlikte paketlenmiştir |

## Farkların toplamı

Audacity 4 tek geçişli bir düzenleyicidir. Sabitlenmiş sürümde veri yolları, gönderimler, parça veya efekt otomasyon şeritleri ve makrolar yoktur. Klip kazanç zarfları, klip içindeki ses düzeyinin otomasyonunu sağlar. Soundscaper bu düzenleme modelini korur; ayrıca parça ve efekt otomasyonu, miksaj ve teslimatın yanı sıra Audacity'nin sunmadığı kayıt, video ve alışveriş özelliklerini ekler.

Audition, restorasyon derinliği, Premiere Pro ile çift yönlü proje aktarımı ve ambisonics konularında hâlâ öndedir. Soundscaper ise sürükleyici ses teslimatı, proje yönetimi ve diğer ikisinin desteklemediği donanımlarda tarayıcıda çalışmasıyla öne çıkar.

Audacity kullanıyorsanız, projeyi nasıl taşıyacağınızı öğrenmek için [Proje dosyaları ve Audacity alışverişi](/projects-and-data/project-files/) bölümüne bakın.
