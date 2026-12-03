---
title: "Srovnání Soundscaperu"
description: "Porovnejte Soundscaper Web a Desktop s Audacity 4 a Adobe Audition při nahrávání, úpravách, mixování, distribuci a výměně dat."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"cs"} -->

Soundscaper znovu implementuje Audacity 4 na webu a přidává produkční vrstvu. Adobe Audition je komerční nástroj pro postprodukci, se kterým se oba obvykle srovnávají. Tato stránka porovnává Soundscaper Web a Desktop, Audacity 4 a Audition, abyste zjistili, která edice již zvládne to, co potřebujete.

## Jak číst tuto stránku

Každá buňka začíná barevným symbolem, za kterým následuje vysvětlující podrobnost:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — podporováno nebo použitelné
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — omezený rozsah, závislost na platformě nebo nutnost náhradního řešení
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — nedostupné nebo nepoužitelné

Poznámky čtěte společně se symboly. Volitelný zásuvný modul, model nebo kodek sám o sobě neznamená, že je podporovaná funkce na počítači omezená; poznámka uvádí, co je třeba nainstalovat. Web a Desktop mají samostatné sloupce, takže omezení prohlížeče nesnižuje hodnocení desktopové verze.

Řádky popisují funkce, ne příkazy v menu. Přesný seznam příkazů naleznete v [Příkazy a zkratky](/reference/generated/commands/), a co každý produkt umožňuje, naleznete v
[Funkce produktu](/reference/generated/product-capabilities/).

### Odkud pocházejí tyto tvrzení

- Řádky **Soundscaper** vycházejí z tohoto úložiště: profilů funkcí produktu, manifestu akcí za běhu, registru exportních formátů a bran podpory kodeků v prohlížeči a na počítači.
  Nativní cílové balíčky pro počítače vytváří CI úložiště nebo balení pro daný cíl. Balíček funkci povolí až po přípravě a ověření přesně odpovídajícího výsledku; řádky uvádějí, kdy je balíček stále potřeba.
- Řádky **Audacity 4** vycházejí z inventáře upstream připnutého v tomto úložišti, verze `4.0.0` při commitu `4c177d43`, a zahrnují změny viditelné uživatelům až do oficiálního [vydání `4.0.1`](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) při commitu `d82386ce`. Funkce, které upstream registruje, ale ponechává vypnuté nebo zakomentované v nabídce, jsou takto označené. Pokud funkce není v auditovaném inventáři ani poznámkách k vydání, uvádíme, že tam není, nikoli že chybí trvale. Kreslení vzorků, obálky zesílení klipu a import starších projektů popisuje také oficiální [seznam změn 4.0](https://www.audacityteam.org/changelog/) a [příručka zesílení klipu](https://www.audacityteam.org/manual/clips/clip-gain/).
- Řádky pro **Audition** pocházejí z publikované dokumentace Adobe pro aktuální vydání. Nejsou ověřeny proti běžící sestavě.

## Platforma a pojmy

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Licence | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, open source | / — proprietární a uzavřená |
| Náklady | + — zdarma | + — zdarma | + — zdarma | / — předplatné Creative Cloud |
| Spouští se v prohlížeči | + — Chromium, Firefox a WebKit | / — zabalená aplikace | / — pouze desktop | / — pouze desktop |
| Sestavy pro desktop | / — použijte webovou verzi | + — Windows a Linux na x64 a ARM64, macOS na ARM64 | + — Windows (instalační nebo přenosná verze), macOS a Linux | ~ — Windows a macOS, bez Linuxu |
| Funguje bez účtu | + — účet neexistuje | + — účet neexistuje | + — přihlášení pouze pro audio.com | / — vyžaduje přihlášené předplatné |
| Ukládání projektů v cloudu | / — vyloučeno designem zaměřeným na lokální prostředí | / — vyloučeno designem zaměřeným na lokální prostředí | + — ukládání a sdílení prostřednictvím audio.com | ~ — soubory Creative Cloud, relace se nesynchronizují |
| Systémové požadavky | + — spouští se všude, kde běží aktuální prohlížeč | + — Windows, Linux nebo macOS na podporovaných architekturách počítačů | ~ — podstatně vyšší než u Audacity 3 | ~ — třída profesionální pracovní stanice |

## Model projektu a relace

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Nativní formát projektu | + — `.sscape`, bezstratná přenosná archiva | + — `.sscape`, bezstratná přenosná archiva | + — `.aup4` | + — `.sesx` |
| Otevírání projektů Audacity | + — import AUP, AUP3 a AUP4; export AUP3 a AUP4 | + — import AUP, AUP3 a AUP4; export AUP3 a AUP4 | + — import AUP, AUP3 a AUP4; export AUP4, bez exportu AUP3 | / |
| Nedestruktivní časová osa klipů | + | + | + | + — vícestopý editor |
| Samostatný editor souboru | + — editor zdrojové křivky ve vlastnostech klipu | + — editor zdrojové křivky ve vlastnostech klipu | ~ — úpravy se aplikují přímo v časové ose | + — editor vlnového tvaru |
| Mono a stereo obsah na jednom stopě | + — stopa obsahuje buď mono nebo stereo | + — stopa obsahuje buď mono nebo stereo | / — stopa je mono nebo stereo | / — kanálový formát je pevně stanoven pro stopu |
| Vložené složky stop | + — libovolná hloubka, s možností vrácení a routováním | + — libovolná hloubka, s možností vrácení a routováním | / | ~ — pouze sběrnice submix, bez složek stop |
| Koš projektu | + — organizuje soubory a slouží jako schránka | + — organizuje soubory a slouží jako schránka | / | ~ — panel Soubory zobrazuje otevřené soubory |
| Automatické ukládání a obnova po pádu | + — automatické ukládání, zámky a obalové soubory pro obnovu | + — automatické ukládání, zámky a obalové soubory pro obnovu | + | + |
| Značky a pojmenované oblasti | + — první třída, s navigací a chováním ripple | + — první třída, s navigací a chováním ripple | ~ — stopy s popisky | + — značky a rozsahy |
| Mapy tempa a taktových znaků | + — uspořádané mapy vyhodnocené s přesností vzorku | + — uspořádané mapy vyhodnocené s přesností vzorku | ~ — jedno tempo a taktový znak projektu | ~ — jedno tempo relace |

## Záznam

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Vícestopý záznam | + — více zdrojů najednou | + — více zdrojů najednou | ~ — jedno vstupní zařízení najednou | + — vícevstupní a vícekanálové rozhraní |
| Současný záznam mikrofonu a zvuku z počítače | ~ — vestavěné tam, kde prohlížeč a operační systém zpřístupňují zvuk obrazovky | + — mikrofon a zpětná smyčka plochy ve Windows; jinde se používá vstup zpětné smyčky | / | ~ — vyžaduje zařízení loopback operačního systému |
| Časovaný záznam | + | + | + | / |
| Záznam aktivovaný zvukem | + — s nastavitelnou prahovou hodnotou | + — s nastavitelnou prahovou hodnotou | + — s nastavitelnou prahovou hodnotou | / |
| Odpočet před nahráváním | + — s ohledem na mapu tempa, zvládá složené metrum | + — s ohledem na mapu tempa, zvládá složené metrum | ~ — záznam úvodu | ~ — předběh jako součást punch and roll |
| Punch záznam | + — jedna transakce, výchozí a routované zachycení | + — jedna transakce, výchozí a routované zachycení | / | + — punch and roll |
| Smyčkový záznam do nahrávek | + — jedna dráha na průchod, připojeno ke stejné skupině | + — jedna dráha na průchod, připojeno ke stejné skupině | / | ~ — nahrávky na jednom klipu, vybrané ze seznamu |
| Comping nahrávek | + — poslech, povýšení, úprava oblastí compu, sploštění jako jedna vracitelná úprava | + — poslech, povýšení, úprava oblastí compu, sploštění jako jedna vracitelná úprava | / | / — žádný editor compu |
| Monitorování a měření vstupu | + | + | + | + |

## Úpravy časové osy

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Varianty ripple edit | + — pro klip, pro stopu a pro všechny stopy, při řezu a smazání | + — pro klip, pro stopu a pro všechny stopy, při řezu a smazání | + — stejné tři, při řezu a smazání | ~ — ripple delete pro výběr nebo mezery |
| Rozdělení, spojení a rozdělení na tichých místech | + | + | + | ~ — rozdělení a ořez, bez spojení klipů |
| Skupiny klipů | + | + | + | + |
| Zisk (gain) klipu | + | + | + | + |
| Tonální výška a rychlost pro každý klip | + — úprava, renderování nebo reset | + — úprava, renderování nebo reset | + — úprava, renderování nebo reset | ~ — stretch zůstává editovatelný, tonální výška je efekt |
| Sledování změn tempa | + — klipy se natahují, když se mapa pohybuje | + — klipy se natahují, když se mapa pohybuje | + | / |
| Kvantizace a groove s ohledem na beaty | + — warp mapy s nastavitelnou intenzitou groove | + — warp mapy s nastavitelnou intenzitou groove | / | / |
| Přichycení k nulovým průchodům | + | + | + | + |
| Kreslení na úrovni vzorků | + | + | + — dostupné při přiblížení na jednotlivé vzorky | + — ve vlnovém editoru |
| Editace pouze pomocí klávesnice | + — každý editační prvek má navigační akci | + — každý editační prvek má navigační akci | + — akce úprav, časovou osu a svislá pravítka stop lze ovládat klávesnicí | ~ — rozsáhlé zkratky, některé panely vyžadují myš |

## Spektrální práce a restaurování

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Zobrazení spektrogramu | + — s nastavením pro každou stopu | + — s nastavením pro každou stopu | + — s nastavením pro každou stopu | + — zobrazení frekvence a tonální výšky |
| Výběr ohraničený frekvencemi | + | + | + | + — marquee a lasso |
| Spektrální štětec | + | + | + | + — paintbrush a spot healing |
| Smazání nebo zesílení spektrální oblasti | + — obě jako přímé akce | + — obě jako přímé akce | + — obě jako přímé akce | ~ — aplikovat efekt na výběr |
| Oprava krátkých poškození | + — Repair | + — Repair | + — Repair | + — Auto Heal a Spot Healing Brush |
| Širokopásmové potlačení šumu | + — s zachyceným profilem | + — s zachyceným profilem | + — s zachyceným profilem | + — Noise Reduction, Adaptive Noise Reduction, DeNoise |
| Odstranění dozvuku | / — asistence pouze v desktopové verzi | + — Reduce Reverb po instalaci volitelného modelu a enginu | / | + — DeReverb |
| Nástroje pro klikání, hučení a sibilanci | ~ — odstranění kliknutí a De-esser; bez samostatného odstranění brumu | ~ — odstranění kliknutí a De-esser; bez samostatného odstranění brumu | ~ — pouze Click Removal | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Diagnostický panel | ~ — Find Clipping jako analyzér | ~ — Find Clipping jako analyzér | ~ — Find Clipping jako analyzér | + — diagnostika s opravou pro jednotlivé problémy |

## Efekty a zásuvné moduly

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Vestavěná sada efektů | + — efekty odvozené z Audacity, přibalené zásuvné moduly Nyquist a vlastní efekty jako Bitcrusher a De-esser | + — efekty odvozené z Audacity, přibalené zásuvné moduly Nyquist a vlastní efekty jako Bitcrusher a De-esser | + — 30 vestavěných efektů v připnutém sestavení | + — přibližně padesát, včetně multibandové dynamiky |
| Reálný časový efektový rack pro každý stopu | + — širší sada reálného času než ve výchozím kódu | + — širší sada reálného času než ve výchozím kódu | + | + — šestnáct slotů na klip, stopu a master |
| Parametrický EQ | + — nový parametrický EQ s automatizovatelnými pásmy | + — nový parametrický EQ s automatizovatelnými pásmy | ~ — Filter Curve a Graphic EQ | + — parametrické, grafické a FFT filtry |
| Předvolby efektů | + — aplikovat, uložit, importovat, exportovat | + — aplikovat, uložit, importovat, exportovat | + — aplikovat, uložit, importovat, exportovat | + |
| Makra a dávkové řetězce | + — uložená knihovna mokr s šablonami | + — uložená knihovna mokr s šablonami | / — připnutá build verze má zakomentované menu Makra | + — Oblíbené a Batch Process |
| Formáty třetích stran plug-inů | / — nativní zásuvné moduly vyžadují desktopovou verzi | + — VST3, CLAP, AU, LV2, Linux LADSPA a Vamp; podle platformy, se souhlasem a izolací | + — VST3, AU, LV2 a Nyquist, s manažerem plug-inů | ~ — VST3 a AU na macOS, bez CLAP nebo LV2 |
| Skriptování Nyquist | + — balíčkové plug-iny a prompt Nyquist | + — balíčkové plug-iny a prompt Nyquist | + — balíčkové plug-iny a prompt Nyquist | / |
| Izolované balíčky efektů | ~ — prověřené balíčky WebAssembly, jeden je dodáván a externí jsou izolovány | ~ — prověřené balíčky WebAssembly, jeden je dodáván a externí jsou izolovány | / | / |
| Virtuální nástroje | / | / | / | / |

## Mixáž, routování a automatizace

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mixér s kanálovými pruhy | + | + | ~ — ovládání stop a master stopa | + |
| Buse a submixy | + — vnořené, s cyklickou validací | + — vnořené, s cyklickou validací | / | + — bus stopy |
| Sends | + — pre a post fader, více přiřazení | + — pre a post fader, více přiřazení | / | + — pre a post fader |
| Skupiny VCA | + | + | / | / |
| Vstup sidechain | + | + | / | + — přes sends |
| Cue a control-room mixy | + | + | / | / |
| Kompenzace zpoždění plug-inů | + — přehrávání, monitorování, buse, sidechainy, render a freeze | + — přehrávání, monitorování, buse, sidechainy, render a freeze | ~ — nevyjádřeno v připnutých zdrojích | + |
| Dráhy automatizace | + — gain, pan, mute, sends, buse a parametry plug-inů | + — gain, pan, mute, sends, buse a parametry plug-inů | ~ — obálky zesílení klipu; bez automatizačních stop pro stopy a efekty | + — hlasitost, pan a parametry efektů |
| Režimy automatizace | + — read, trim, touch, latch a write | + — read, trim, touch, latch a write | / | ~ — read, write, latch a touch, bez trim |
| Tvary křivek | + — line, hold a curve | + — line, hold a curve | ~ — pouze obálky zesílení klipu | + — lineární a spline |
| Zamrznutí stopy | + — freeze, unfreeze a commit bez ztráty stavu | + — freeze, unfreeze a commit bez ztráty stavu | / | ~ — bounce do nové stopy |

## Metrování a analýza

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Měřič hlasitosti | + — ve stylu EBU R 128, s historií | + — ve stylu EBU R 128, s historií | / — efekt Normalizace hlasitosti, ale bez měřiče | + — Loudness Radar podle ITU-R BS.1770 |
| Měřič fáze a korelace | + | + | / | + — měřič fáze a analýza |
| Měření surround | + | + | / | ~ — až 5.1 |
| Spektrální graf | + — Plot Spectrum | + — Plot Spectrum | ~ — registrováno, ale v pevně dané verzi je zakomentováno v menu Analyzovat | + — Frequency Analysis |
| Klipování a RMS ve vlnovém tvaru | + — přepínače projektu s přepsáním RMS pro jednotlivé stopy | + — přepínače projektu s přepsáním RMS pro jednotlivé stopy | + — oba, přepínatelné pro každý projekt | ~ — indikátory klipování, RMS v Amplitude Statistics |
| Kontrast srozumitelnosti řeči | + — analyzátor kontrastu | + — analyzátor kontrastu | ~ — registrováno, ale v pevně dané verzi je zakomentováno v menu Analyzovat | / |

V Soundscaperu otevřete nabídku **Zobrazení stopy** a přepněte **Půlvlnu** nebo **Zobrazit RMS v průběhu**. Výchozí zobrazení, frekvence třípásmové výhybky a nastavení spektrogramu najdete v **Úpravy → Předvolby → Zobrazení stopy**.

## Kanály a immersivní zvuk

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Počet kanálů na soubor | + — až 32 pro formáty PCM | + — až 32 pro formáty PCM | ~ — monofonní a stereofonní stopy | + — až 32 ve vlnovém editoru |
| Surround mixáž | + — postele až 7.1.4 | + — postele až 7.1.4 | / | ~ — až 5.1 |
| Objektový zvuk | + — objekty vedle postelí | + — objekty vedle postelí | / | / |
| Autoring ADM a průchod | + — BW64/ADM s kontrolami shody | + — BW64/ADM s kontrolami shody | / | / |
| Binaurální render | + — pojmenovaný binaurální model | + — pojmenovaný binaurální model | / | ~ — binauralizér pro ambisonics |
| Ambisonics | / | / | / | + — první řád, s VR pannerem |

## Podpora formátů souborů {#file-format-support}

`+` znamená import i export. `~` znamená pouze import nebo export. Najeďte ukazatelem pro směr, omezení kodeku a případný potřebný software.
`/` znamená, že v kontrolovaných pracovních postupech není k dispozici. `?` znamená, že přesný kodek nebo kontejner zůstává neověřený.

| Formát | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Import | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Import | ~ — Import v systému macOS | + — :: Čtení a zápis závisí na platformě a metadatech souboru. | / | ~ — Import v systému macOS | / | / | ~ — Import v systému macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — Import :: Čte zvuk BWF. Obecný export WAV nezapisuje vysílací metadata. | + | + — :: Oficiální binární soubory čtou BWF a mohou do exportu WAV zapisovat vysílací metadata. | + | + | + | + — :: WAV mixy obsahují časovou referenci Broadcast Wave. | / | + — :: Importuje a exportuje Broadcast Wave, včetně velkých zvukových souborů. | / | + | + |
| RF64 | + | + | + — :: Dostupné v části Ostatní nekomprimované soubory. | + | ~ — Import :: Prověřený registr exportu zvuku nabízí WAV a W64. Ardour může také nahrávat do RF64. | + | / | + | + | / | + — :: Importuje a exportuje zvukové soubory větší než 4 GB, včetně RF64. | / | / — :: Alternativy CAF / ADM. Běžný PCM mix nedokumentuje obecný výstup RF64. | + |
| BW64 | + | + | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | / | / | + | / | ~ — Import :: Obecný vstup BW64 je podporován. ADM BWF má vlastní řádek. | ~ — Import :: Výstup velkých souborů používá RF64. | / | / | / | / — :: ADM BWF je uvedeno samostatně. | / — :: ADM BWF je uvedeno samostatně. |
| ADM BWF | + | + | / | / | / | / — Externí zásuvné moduly | / | + — :: Import a export masterů Dolby Atmos ADM. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Import | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio čte WavPack a exportuje jej z přibaleného editoru Edison. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Import :: Prověřený seznam formátů dokumentuje čtení MP2. | + | / | ~ — Import | / | / | / | / | ~ — Import |
| MP3 | + | + | + | + | + — :: Oficiální binární soubory obsahují podporu kódování; zdrojová a distribuční sestavení závisejí na konfiguraci libsndfile nebo FFmpeg. | + | + | + | ~ — Import | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Export Ogg Opus je povolen v oficiálních binárních souborech; ostatní sestavení vyžadují vhodnou verzi libsndfile. | + | + | / | ~ — Import | / | / | ~ — Export :: Bitwig dokumentuje výstup Opus. V jeho seznamu importu Opus chybí. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Import | + | ~ — Import | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | ? — MPC :: Adobe uvádí MPC. Její starší průvodce formáty spojuje tuto příponu s knihovnou libsndfile, která čte zvuk samplů Akai MPC. | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Vyžaduje volitelnou knihovnu FFmpeg. | ~ — Import :: Samostatný export vyžaduje předání do Adobe Media Encoder. | ~ — FFmpeg :: Pouze pro import. | + — :: Kodér operačního systému / FFmpeg. Dostupné kodéry a kontejnery závisejí na platformě a nakonfigurovaném video backendu / FFmpeg. | + | + — Mac :: Export M4A je zdokumentován v macOS; AAC v souboru MOV je samostatná možnost video mixu. | ~ — Import | + | ~ — Import v systému macOS :: Zvuk AAC v exportovaném videu je samostatný pracovní postup. | ~ — Import | + | ~ — Import :: Cubase čte M4A. Přibalené rozšíření SpectraLayers Go nabízí export AAC. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — Import | ? — ADTS | ~ — Import | ~ — Import | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — Import :: Závisí na dekodéru AAC v prohlížeči. | + | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | ~ — Import | ~ — FFmpeg :: Pouze pro import. | ~ — FFmpeg :: Pouze pro import. | ~ — Export | ? — HE-AAC | ~ — Import · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — Import |
| AC-3 | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4 / Matroska. | / | / | ~ — Import | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4 / Matroska. | / | / | ~ — Import · 5.1 | / | / | / | ~ — Export · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Export :: Exportuje mix prostorového zvuku pro kontrolu přehrávání. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Pouze pro import. Vyžaduje kompatibilní externí instalaci FFmpeg. | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Import v systému Windows | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — Import | / | / | / | / | / | ~ — Import | / | ~ — Import v systému Windows |
| WMA Lossless / Voice / Professional | ~ — Import :: Pouze nechráněné soubory. | ~ — Import :: Pouze nechráněné soubory. | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | ? — Windows DLMS | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. | / | / | / | / | / | ? — WMA | / | ~ — Import v systému Windows · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Dostupné režimy závisejí na sestavení FFmpeg. | / | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Import :: Volitelný desktopový vývojový dekodér podporuje surový mono core zvuk `.wb+`. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Dostupné v části Ostatní nekomprimované soubory. | ~ — Import · libsndfile | ~ — Import · libsndfile | ~ — Import · μ-law WAV | ? — G.711 | / | ~ — Import | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Export :: Při exportu vyberte v části Ostatní nekomprimované soubory možnosti RAW a VOX ADPCM. | ~ — Import | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří WAV. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Pouze pro export. Vyžaduje volitelnou knihovnu FFmpeg. | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří WAV. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — Import | ~ — Import | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | / | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří WAV. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Pouze pro import. Mezi podporované kontejnery patří Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Import :: ATRAC1 v AEA a ATRAC3 nebo ATRAC3plus ve WAV a OMA. | ~ — Import :: ATRAC1 v AEA a ATRAC3 nebo ATRAC3plus ve WAV a OMA. | ~ — FFmpeg :: Pouze pro import. Vyžaduje volitelnou knihovnu FFmpeg. | / | ~ — FFmpeg :: Pouze pro import. Zkopírujte soubor do projektu přetažením ze správce souborů. Tato cesta používá FFmpeg. | ~ — FFmpeg :: Importuje ATRAC3 v souborech AVI. | / | / | / | / | / | / | / | / |
| Zvuk Matroska | ~ — Import :: Samostatný `.mka` závisí na dostupném dekodéru v prohlížeči. | ~ — FFmpeg :: Pouze pro import. Samostatný `.mka` vyžaduje kompatibilní externí FFmpeg. | + — FFmpeg | / | / | ~ — FFmpeg :: Importuje samostatné soubory `.mka`. | / | / | ~ — Import | / | / | / | / | / |
| REX / REX2 | ~ — Import :: Import mono a stereo smyček (`.rex`, `.rcy`, `.rx2`, `.rex2`) zachovává tempo zdroje. **Monitor zdroje** zobrazuje v průběhu klipu značky dělení pouze pro čtení. | ~ — Import :: Import mono a stereo smyček (`.rex`, `.rcy`, `.rx2`, `.rex2`) zachovává tempo zdroje. **Monitor zdroje** zobrazuje v průběhu klipu značky dělení pouze pro čtení. | / | / | / | ~ — Import | / | ~ — Import | / | ~ — Import | ~ — Import | / | ? — REX :: Starší verze Logic dokumentovaly import ReCycle. Podpora v Logic Pro 13 zůstává neověřená. | ~ — Import :: Vyžaduje sdílenou knihovnu REX. |

**Soundscaper Web (M4A).** Kódování AAC-LC vyžaduje podporu WebCodecs v prohlížeči.

Omezení kodeků a kontejnerů najdete v [referenci exportních formátů](/reference/generated/formats/).

Zdroje informací o formátech zahrnují [průvodce FFmpeg od Audacity](https://www.audacityteam.org/manual/installing-ffmpeg/), [referenci importu v Audition](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), [čitelné a zapisovatelné formáty REAPER](https://www.reaper.fm/about.php) a [seznam funkcí Bitwig](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Export a dodávka

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Vlastní nastavení kodéru | ~ — ovládání pro jednotlivé formáty; vlastní argumenty FFmpeg nejsou k dispozici | ~ — ovládání pro jednotlivé formáty; vlastní argumenty FFmpeg nejsou k dispozici | + — vlastní cíl FFmpeg | + — možnosti pro každý formát |
| Fronta exportu | + — pozastavení, zrušení, opakování a přeuspořádání | + — pozastavení, zrušení, opakování a přeuspořádání | / — Export Multiple je jediná sekvenční operace, nikoli fronta úloh | ~ — Batch Process bez ovládání fronty |
| Stemy a alternativy v jednom průchodu | + — zařazeny do fronty společně s mixem | + — zařazeny do fronty společně s mixem | ~ — Export Multiple ukládá každou stopu zvlášť, ale nezařazuje mix a alternativní renderování společně do fronty | ~ — jeden mixdown na stem |
| Dodávka podle oblastí | + — masterovací sekvence s metadaty pro každou oblast, mezerami a přechody | + — masterovací sekvence s metadaty pro každou oblast, mezerami a přechody | + — Export Multiple ukládá každou označenou oblast do samostatného souboru | + — export značek do samostatných souborů |
| Normalizace hlasitosti při exportu | + — součást plánu dodávky | + — součást plánu dodávky | ~ — nejdříve spustit efekt | + — Match Loudness |
| Dither a mapování kanálů | + — explicitní ovládací prvky | + — explicitní ovládací prvky | ~ — dither v nastaveních | + — explicitní ovládací prvky |
| Zpráva o dodávce | + — položkově pro každý úkol | + — položkově pro každý úkol | / | / |
| Fronta renderu přežije restart | / — trvalé obnovení renderování vyžaduje desktopovou verzi | + — začíná znovu od nultého bajtu se záznamem o pádu | / | / |

Soundscaper Desktop může pro podporované exportní formáty používat nakonfigurovaný FFmpeg; aktuální editor nenabízí libovolné argumenty FFmpeg ani všechny jeho enkodéry. Zaregistrované cíle najdete v části [Exportní formáty](/reference/generated/formats/). [Exportní postup](https://www.audacityteam.org/manual/getting-started/export-your-audio/) Audacity přidává formáty pomocí volitelné instalace FFmpeg. Audition nabízí pevnou sadu zapisovačů souborů a [předání do Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Výměna s jinými nástroji

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Projekty Audacity | + — import AUP, AUP3 a AUP4; export AUP3 a AUP4 se zprávou o kompatibilitě | + — import AUP, AUP3 a AUP4; export AUP3 a AUP4 se zprávou o kompatibilitě | + — import AUP, AUP3 a AUP4; export AUP4, bez exportu AUP3 | / |
| Audition-Sitzungen | / — import SESX vyžaduje Desktop | ~ — import audia `.sesx` se zprávou o vynechaných položkách; bez exportu | / — v připnutém sestavení není import SESX | + — nativní |
| EDL | ~ — export třídy CMX3600, bez importu | ~ — export třídy CMX3600, bez importu | / | / |
| OpenTimelineIO | ~ — pouze export | ~ — pouze export | / | / |
| FCPXML | ~ — pouze export | ~ — pouze export | / | + — import a export |
| DAWproject | + — import a export, se zprávou o výměně | + — import a export, se zprávou o výměně | / | / |
| OMF | / | / | / | ~ — import a export |
| Obousměrná výměna s video editorem | ~ — předává stejný projekt do Framescaperu bez kopírování médií | ~ — předává stejný projekt do Framescaperu bez kopírování médií | / | + — Dynamic Link s Premiere Pro |
| Výměna štítků a značek | + — import a export | + — import a export | + — import a export | + — seznamy značek |

Informace o tom, která nastavení zvuku se při importu `.sesx` z Audition přenesou a co zpráva označí jako vynechané, najdete v části [Soubory projektů](/projects-and-data/project-files/).

## Video

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Import videa pro referenci | + — na časové ose, s propojeným zvukem | + — na časové ose, s propojeným zvukem | / | ~ — jedna video stopa, pouze náhled |
| Úpravy video časové osy | ~ — základní úpravy, plná funkčnost je v Framescaperu | ~ — základní úpravy, plná funkčnost je v Framescaperu | / | / |
| Export videa | ~ — MP4 a WebM tam, kde WebCodecs v prohlížeči podporuje potřebné kodeky | + — MP4 a WebM s ověřeným poskytovatelem desktopových kodeků | / | / — pouze zvuk |
| Kompozitní úpravy, barevné korekce a efekty | ~ — v Framescaperu, na stejném projektu | ~ — v Framescaperu, na stejném projektu | / | / |

## Pomoc stroje

Asistence v desktopové verzi je k dispozici po instalaci volitelných vah modelu a odpovídajícího nativního enginu; tyto pracovní postupy nejsou dostupné ve Webu. Správce modelů nainstaluje obojí. Dostupné postupy a modely uvádí [Místní asistence](/reference/generated/local-assistance/).

| Funkce | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Zlepšení řeči | / — asistence pouze v desktopové verzi | + — s nainstalovaným volitelným modelem a enginem | / | + — Enhance Speech |
| Transkripce a diarizace | / — asistence pouze v desktopové verzi | + — s nainstalovanými volitelnými modely a enginy | / | / — transkripty jsou v Premiere Pro |
| Separace zdrojů do stemů | / — asistence pouze v desktopové verzi | + — s nainstalovaným volitelným modelem a enginem | / | / |
| Automatické utlumení | + — efekt Auto Duck | + — efekt Auto Duck | + — efekt Auto Duck | + — utlumení Essential Sound |
| Detekce beatů a záběrů | / — detekce dob vyžaduje Desktop; detekce záběrů je ve Framescaperu | ~ — detekce dob s volitelným modelem; detekce záběrů je ve Framescaperu | / | ~ — Remix automaticky mění tempo hudby |
| Běží zcela na vašem stroji | + — místní zpracování v prohlížeči; bez inference modelu | + — místní zpracování a offline inference po instalaci modelu | + — žádná inferencí | ~ — některé funkce zpracovává v cloudu Adobe |
| Modely jsou volitelné a odstranitelné | / — ve Webu se modely neinstalují | + — staženo samostatně, s pevným otiskem, odstranitelné | + — nic k instalaci | / — zabudováno do aplikace |

## Na co se rozdíly sumují

Audacity 4 je editor s jediným průchodem. V připnutém sestavení nemá sběrnice, odesílání, automatizační stopy pro stopy ani efekty a makra. Obálky zesílení klipu umožňují automatizovat hlasitost uvnitř klipu. Soundscaper zachovává tento model úprav a přidává automatizaci stop a efektů, mixování a distribuci i funkce nahrávání, videa a výměny, kterými se Audacity nezabývá.

Audition stále vyniká hloubkou obnovy, výměnou projektů s Premiere Pro a ambisonickým zvukem. Soundscaper nabízí lepší prostorovou distribuci, správu projektů a možnost běhu v prohlížeči na hardwaru, který ostatní dva nepodporují.

Pokud již pracujete v Audacity, v části [Soubory projektů a výměna s Audacity](/projects-and-data/project-files/) najdete informace o přenosu projektu.
