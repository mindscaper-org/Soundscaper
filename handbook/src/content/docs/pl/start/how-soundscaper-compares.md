---
title: "Jak Soundscaper wypada na tle konkurencji"
description: "Porównanie Soundscaper Web i Desktop z Audacity 4 oraz Adobe Audition pod kątem nagrywania, edycji, miksowania, przygotowania materiałów i wymiany projektów."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"pl"} -->

Soundscaper odtwarza Audacity 4 w przeglądarce i dodaje do niego warstwę produkcyjną. Adobe Audition to komercyjne narzędzie postprodukcyjne, z którym zwykle porównuje się oba produkty. Ta strona zestawia Soundscaper Web, Soundscaper Desktop, Audacity 4 i Audition, aby pomóc ustalić, która wersja już spełnia Twoje potrzeby.

## Jak czytać tę stronę

Każda komórka zaczyna się od symbolu oznaczonego kolorem, po którym następuje objaśnienie:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — obsługiwane lub ma zastosowanie
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — ograniczony zakres, zależność od platformy albo obejście
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — niedostępne lub nie dotyczy

Czytaj objaśnienia razem z symbolami. Opcjonalna instalacja wtyczki, modelu lub kodeka sama w sobie nie ogranicza obsługiwanej funkcji desktopowej; objaśnienie wskazuje, co trzeba zainstalować. Web i Desktop mają osobne kolumny, więc ograniczenie przeglądarki nie obniża oceny wersji Desktop.

Wiersze opisują możliwości, a nie polecenia menu. Pełny wykaz poleceń znajdziesz w sekcji [Polecenia i skróty](/reference/generated/commands/), a informacje o funkcjach dostępnych w każdym programie — w sekcji
[Możliwości produktu](/reference/generated/product-capabilities/).

### Skąd pochodzą te twierdzenia

- Wiersze dotyczące **Soundscaper** opierają się na danych z tego repozytorium: profilach możliwości produktów, manifeście akcji środowiska uruchomieniowego, rejestrze formatów eksportu oraz kontrolach obsługi kodeków w przeglądarce i na desktopie.
  Natywne pakiety docelowe dla desktopu są generowane przez CI repozytorium lub pakowanie dla danego celu. Pakiet udostępnia funkcję dopiero po przygotowaniu i zweryfikowaniu dokładnie odpowiadającego mu pakietu; wiersze wskazują, kiedy pakiet nadal jest wymagany.
- Wiersze dotyczące **Audacity 4** bazują na inwentaryzacji upstream przypiętej w tym repozytorium: `4.0.0` w commicie `4c177d43`, z uwzględnieniem widocznych dla użytkownika zmian do oficjalnego wydania [`4.0.1`](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) w commicie `d82386ce`. Funkcja zarejestrowana upstream, lecz wyłączona lub zakomentowana w menu, jest tak oznaczona. Funkcja bez wpisu w sprawdzonej inwentaryzacji ani informacjach o wydaniu jest opisana jako nieobecna w tych materiałach, a nie jako trwale nieobecna. Rysowanie próbek, obwiednie głośności klipu i import starszych projektów opisano również w oficjalnym [dzienniku zmian 4.0](https://www.audacityteam.org/changelog/) i [podręczniku głośności klipu](https://www.audacityteam.org/manual/clips/clip-gain/).
- Wiersze dotyczące **Audition** pochodzą z opublikowanej dokumentacji Adobe dla bieżącej
  wersji. Nie są one weryfikowane w działającej kompilacji.

## Platforma i terminologia

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Licencja | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, open source | / — własnościowa i zamknięta |
| Koszt | + — bezpłatny | + — bezpłatny | + — bezpłatny | / — subskrypcja Creative Cloud |
| Działa w przeglądarce | + — Chromium, Firefox i WebKit | / — aplikacja desktopowa | / — tylko na komputerach | / — tylko na komputerach |
| Wersje komputerowe | / — użyj wersji przeglądarkowej | + — Windows i Linux na x64 i ARM64, macOS na ARM64 | + — Windows (instalator lub wersja przenośna), macOS, Linux | ~ — Windows i macOS, brak Linuxa |
| Działa bez konta | + — konto nie jest wymagane | + — konto nie jest wymagane | + — logowanie jest wymagane tylko w audio.com | / — wymagana jest aktywna subskrypcja i zalogowanie |
| Chmurowe przechowywanie projektów | / — wykluczone przez lokalny model działania | / — wykluczone przez lokalny model działania | + — zapisywanie i udostępnianie przez audio.com | ~ — pliki Creative Cloud, sesje nie są synchronizowane |
| Wymagania systemowe | + — działa wszędzie tam, gdzie działa aktualna przeglądarka | + — Windows, Linux lub macOS na obsługiwanych architekturach desktopowych | ~ — znacznie wyższe niż w Audacity 3 | ~ — wymagania typowe dla profesjonalnej stacji roboczej |

## Model projektu i sesji

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Natywny format projektu | + — `.sscape`, przenośne archiwum bezstratne | + — `.sscape`, przenośne archiwum bezstratne | + — `.aup4` | + — `.sesx` |
| Otwieranie projektów Audacity | + — import AUP, AUP3 i AUP4; eksport AUP3 i AUP4 | + — import AUP, AUP3 i AUP4; eksport AUP3 i AUP4 | + — import AUP, AUP3 i AUP4; eksport AUP4, bez eksportu AUP3 | / |
| Nieniszcząca oś czasu klipów | + | + | + | + — edytor wielościeżkowy |
| Dedykowany edytor pojedynczego pliku | + — edytor przebiegu źródłowego w ustawieniach klipu | + — edytor przebiegu źródłowego w ustawieniach klipu | ~ — zmiany są wprowadzane bezpośrednio na osi czasu | + — edytor przebiegu fali |
| Treść mono i stereo na jednej ścieżce | + — ścieżka zawiera jedno lub drugie | + — ścieżka zawiera jedno lub drugie | / — ścieżka jest mono lub stereo | / — format kanału jest ustalony dla ścieżki |
| Zagnieżdżone foldery ścieżek | + — dowolna głębokość, z możliwością cofania i kierowania sygnału | + — dowolna głębokość, z możliwością cofania i kierowania sygnału | / | ~ — tylko szyny miksów podrzędnych, brak folderów ścieżek |
| Zasobnik projektu | + — porządkuje pliki i pełni też funkcję schowka | + — porządkuje pliki i pełni też funkcję schowka | / | ~ — panel Pliki wyświetla otwarte pliki |
| Automatyczne zapisywanie i odzyskiwanie po awarii | + — automatyczny zapis, blokady i pakiety danych odzyskiwania | + — automatyczny zapis, blokady i pakiety danych odzyskiwania | + | + |
| Markery i nazwane regiony | + — pełnoprawne, z nawigacją i zachowaniem przesuwania przy edycji | + — pełnoprawne, z nawigacją i zachowaniem przesuwania przy edycji | ~ — ścieżki etykiet | + — markery i zakresy |
| Mapy tempa i metrum | + — uporządkowane mapy wyznaczane z dokładnością do próbki | + — uporządkowane mapy wyznaczane z dokładnością do próbki | ~ — jedno tempo i metrum projektu | ~ — jedno tempo sesji |

## Nagrywanie

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Nagrywanie wielościeżkowe | + — kilka źródeł jednocześnie | + — kilka źródeł jednocześnie | ~ — jedno urządzenie wejściowe naraz | + — interfejsy z wieloma wejściami i obsługą wielu kanałów |
| Jednoczesne nagrywanie mikrofonu i dźwięku z komputera | ~ — wbudowane, jeśli przeglądarka i system operacyjny udostępniają dźwięk ekranu | + — mikrofon i przechwytywanie dźwięku pulpitu w Windows; inne systemy wymagają wejścia loopback | / | ~ — wymaga systemowego urządzenia loopback |
| Nagrywanie o wyznaczonej porze | + | + | + | / |
| Nagrywanie aktywowane dźwiękiem | + — z ustawialnym progiem | + — z ustawialnym progiem | + — z ustawialnym progiem | / |
| Odliczanie przed nagraniem | + — uwzględnia mapę tempa i obsługuje metrum złożone | + — uwzględnia mapę tempa i obsługuje metrum złożone | ~ — nagrywanie z wyprzedzeniem | ~ — wstępne nagranie jako część dogrywania z przewijaniem |
| Nagrywanie z dogrywką | + — jedna operacja, przechwytywanie domyślne i kierowane sygnałem | + — jedna operacja, przechwytywanie domyślne i kierowane sygnałem | / | + — dogrywanie z przewijaniem |
| Nagrywanie w pętli do wielu ujęć | + — osobna ścieżka dla każdego przejścia, dodawana do tej samej grupy | + — osobna ścieżka dla każdego przejścia, dodawana do tej samej grupy | / | ~ — ujęcia na jednym klipie, wybierane z listy |
| Łączenie najlepszych fragmentów ujęć | + — odsłuchiwanie, wybór, edycja regionów złożonego ujęcia i spłaszczenie ich w jedną operację z możliwością cofnięcia | + — odsłuchiwanie, wybór, edycja regionów złożonego ujęcia i spłaszczenie ich w jedną operację z możliwością cofnięcia | / | / — brak edytora do łączenia ujęć |
| Monitorowanie i mierniki wejścia | + | + | + | + |

## Edycja osi czasu

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Warianty edycji z przesuwaniem | + — dla każdego klipu, dla każdej ścieżki i dla wszystkich ścieżek; przy wycinaniu i usuwaniu | + — dla każdego klipu, dla każdej ścieżki i dla wszystkich ścieżek; przy wycinaniu i usuwaniu | + — te same trzy warianty, przy wycinaniu i usuwaniu | ~ — usuwanie z przesuwaniem dla zaznaczenia lub luki |
| Dzielenie, łączenie i dzielenie w miejscach ciszy | + | + | + | ~ — dzielenie i przycinanie, brak łączenia klipów |
| Grupy klipów | + | + | + | + |
| Wzmocnienie klipu | + | + | + | + |
| Wysokość dźwięku i tempo dla każdego klipu | + — regulacja, renderowanie lub reset | + — regulacja, renderowanie lub reset | + — regulacja, renderowanie lub reset | ~ — rozciąganie pozostaje edytowalne, zmiana wysokości dźwięku jest efektem |
| Podążanie za zmianami tempa | + — klipy rozciągają się wraz ze zmianami mapy | + — klipy rozciągają się wraz ze zmianami mapy | + | / |
| Kwantyzacja i groove uwzględniające rytm | + — mapy rozciągania z regulowaną siłą groove | + — mapy rozciągania z regulowaną siłą groove | / | / |
| Przyciąganie do zerowych przejść | + | + | + | + |
| Rysowanie na poziomie próbek | + | + | + — dostępne po powiększeniu do pojedynczych próbek | + — w edytorze przebiegu fali |
| Edycja wyłącznie z klawiatury | + — każda podstawowa akcja edycji ma akcję nawigacji | + — każda podstawowa akcja edycji ma akcję nawigacji | + — operacje edycji, oś czasu i pionowe linijki ścieżek można obsługiwać klawiaturą | ~ — rozbudowane skróty klawiszowe, niektóre panele wymagają myszy |

## Prace spektralne i restaurowanie

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Widok spektrogramu | + — z ustawieniami dla każdej ścieżki | + — z ustawieniami dla każdej ścieżki | + — z ustawieniami dla każdej ścieżki | + — wyświetlacze częstotliwości i wysokości tonu |
| Zaznaczanie z ograniczeniem częstotliwości | + | + | + | + — ramka i lasso |
| Pędzel spektralny | + | + | + | + — pędzel i punktowa naprawa |
| Usuwanie lub wzmocnienie regionu spektralnego | + — oba jako bezpośrednie akcje | + — oba jako bezpośrednie akcje | + — oba jako bezpośrednie akcje | ~ — zastosowanie efektu do zaznaczenia |
| Naprawa krótkich uszkodzeń | + — Naprawa | + — Naprawa | + — Naprawa | + — Auto Heal i pędzel punktowej naprawy |
| Redukcja szumów szerokopasmowych | + — z przechwyconym profilem | + — z przechwyconym profilem | + — z przechwyconym profilem | + — Noise Reduction, Adaptive Noise Reduction, DeNoise |
| Redukcja pogłosu | / — asystent tylko w wersji Desktop | + — Reduce Reverb po zainstalowaniu opcjonalnego modelu i silnika | / | + — DeReverb |
| Narzędzia do usuwania trzasków, przydźwięku i sybilantów | ~ — Click Removal i De-esser; brak osobnego narzędzia do usuwania przydźwięku | ~ — Click Removal i De-esser; brak osobnego narzędzia do usuwania przydźwięku | ~ — tylko Click Removal | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| Panel diagnostyczny | ~ — Find Clipping jako narzędzie analityczne | ~ — Find Clipping jako narzędzie analityczne | ~ — Find Clipping jako narzędzie analityczne | + — diagnostyka i naprawa poszczególnych problemów |

## Efekty i wtyczki

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Zestaw wbudowanych efektów | + — efekty pochodzące z Audacity, dołączone wtyczki Nyquist i własne efekty, takie jak Bitcrusher i De-esser | + — efekty pochodzące z Audacity, dołączone wtyczki Nyquist i własne efekty, takie jak Bitcrusher i De-esser | + — 30 wbudowanych efektów w przypiętej wersji | + — około pięćdziesięciu, w tym wielopasmowe efekty dynamiczne |
| Zestaw efektów działających w czasie rzeczywistym dla każdej ścieżki | + — szerszy zestaw efektów niż w wersji źródłowej | + — szerszy zestaw efektów niż w wersji źródłowej | + | + — szesnaście miejsc na efekty dla klipu, ścieżki i miksu głównego |
| Korektor parametryczny | + — nowy korektor parametryczny z pasmami obsługującymi automatykę | + — nowy korektor parametryczny z pasmami obsługującymi automatykę | ~ — Filter Curve i Graphic EQ | + — filtry parametryczne, graficzne i FFT |
| Presety efektów | + — stosowanie, zapisywanie, importowanie i eksportowanie | + — stosowanie, zapisywanie, importowanie i eksportowanie | + — stosowanie, zapisywanie, importowanie i eksportowanie | + |
| Makra i łańcuchy wsadowe | + — zapisana biblioteka makr z szablonami | + — zapisana biblioteka makr z szablonami | / — przypięta wersja wyłącza menu Makra | + — Ulubione i Batch Process |
| Formaty wtyczek innych firm | / — wtyczki natywne wymagają Desktop | + — VST3, CLAP, AU, LV2, Linux LADSPA i Vamp; zależnie od platformy, za zgodą i w izolacji | + — VST3, AU, LV2 i Nyquist, z menedżerem wtyczek | ~ — VST3 oraz AU na macOS, brak CLAP i LV2 |
| Skrypty Nyquist | + — dołączone wtyczki i konsola poleceń Nyquist | + — dołączone wtyczki i konsola poleceń Nyquist | + — dołączone wtyczki i konsola poleceń Nyquist | / |
| Izolowane pakiety efektów | ~ — sprawdzone pakiety WebAssembly; jeden jest dołączony, a zewnętrzne działają w izolacji | ~ — sprawdzone pakiety WebAssembly; jeden jest dołączony, a zewnętrzne działają w izolacji | / | / |
| Instrumenty wirtualne | / | / | / | / |

## Miksowanie, routing i automatyzacja

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Mikser z paskami kanałów | + | + | ~ — elementy sterujące ścieżką i ścieżka główna | + |
| Szyny i submiksy | + — zagnieżdżone, z walidacją cyklu | + — zagnieżdżone, z walidacją cyklu | / | + — ścieżki szyn |
| Wysyłki (Sends) | + — przed tłumikiem kanału i za nim, wiele przypisań | + — przed tłumikiem kanału i za nim, wiele przypisań | / | + — przed tłumikiem kanału i za nim |
| Grupy VCA | + | + | / | / |
| Wejście sygnału sterującego (sidechain) | + | + | / | + — przez wysyłki |
| Miksy odsłuchowe i reżyserskie | + | + | / | / |
| Kompensacja opóźnień wtyczek | + — odtwarzanie, monitorowanie, szyny, sidechainy, render i zamrażanie | + — odtwarzanie, monitorowanie, szyny, sidechainy, render i zamrażanie | ~ — niewidoczne w przypiętych źródłach | + |
| Ścieżki automatyzacji | + — wzmocnienie, panoramowanie, wyciszenie, wysyłki, szyny i parametry wtyczek | + — wzmocnienie, panoramowanie, wyciszenie, wysyłki, szyny i parametry wtyczek | ~ — obwiednie głośności klipu; brak ścieżek automatyzacji toru i efektów | + — głośność, panoramowanie i parametry efektów |
| Tryby automatyzacji | + — odczyt, korekta, dotyk, zatrzask i zapis | + — odczyt, korekta, dotyk, zatrzask i zapis | / | ~ — odczyt, zapis, zatrzask i dotyk; brak korekty |
| Kształty krzywych | + — linia, podtrzymanie i krzywa | + — linia, podtrzymanie i krzywa | ~ — tylko obwiednie głośności klipu | + — liniowa i spline |
| Zamrażanie ścieżki | + — zamrażanie, odmrażanie i zatwierdzanie bez utraty stanu | + — zamrażanie, odmrażanie i zatwierdzanie bez utraty stanu | / | ~ — konwersja do nowej ścieżki |

## Pomiar i analiza

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Miernik głośności | + — zgodny ze stylem EBU R 128, z historią | + — zgodny ze stylem EBU R 128, z historią | / — dostępny jest efekt normalizacji głośności, ale brak miernika | + — Loudness Radar zgodny z ITU-R BS.1770 |
| Miernik fazy i korelacji | + | + | / | + — miernik fazy i analiza |
| Pomiar dźwięku przestrzennego | + | + | / | ~ — do 5.1 |
| Wykres widma | + — Plot Spectrum | + — Plot Spectrum | ~ — polecenie jest zarejestrowane, ale w przypiętej wersji zakomentowane w menu Analiza | + — Frequency Analysis |
| Przesterowania i RMS na przebiegu fali | + — ustawienie projektu z możliwością nadpisania RMS dla ścieżek | + — ustawienie projektu z możliwością nadpisania RMS dla ścieżek | + — oba wskazania można włączać osobno dla projektu | ~ — wskaźniki przesterowania; RMS w statystykach amplitudy |
| Analiza kontrastu zrozumiałości mowy | + — analizator Contrast | + — analizator Contrast | ~ — polecenie jest zarejestrowane, ale w przypiętej wersji zakomentowane w menu Analiza | / |

W Soundscaper otwórz menu **Track visualization** ścieżki, aby włączyć lub wyłączyć **Half-wave** albo **Show RMS in waveform**. Widok domyślny, częstotliwości podziału pasm 3-drożnej zwrotnicy i ustawienia spektrogramu znajdują się w **Edit → Preferences → Track display**.

## Kanały i dźwięk immersyjny

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Liczba kanałów w pliku | + — do 32 dla formatów PCM | + — do 32 dla formatów PCM | ~ — ścieżki mono i stereo | + — do 32 w edytorze przebiegu fali |
| Miksowanie dźwięku przestrzennego | + — warstwy kanałów do 7.1.4 | + — warstwy kanałów do 7.1.4 | / | ~ — do 5.1 |
| Dźwięk oparty na obiektach | + — obiekty obok warstw kanałów | + — obiekty obok warstw kanałów | / | / |
| Tworzenie i przekazywanie ADM | + — BW64/ADM z kontrolą zgodności ze standardem | + — BW64/ADM z kontrolą zgodności ze standardem | / | / |
| Renderowanie binauralne | + — model binauralny o określonej nazwie | + — model binauralny o określonej nazwie | / | ~ — binauralizator dla ambisoniki |
| Ambisonika | / | / | / | + — pierwszego rzędu, z panoramowaniem VR |

## Obsługa formatów plików {#file-format-support}

`+` oznacza import i eksport. `~` oznacza tylko import lub tylko eksport. Najedź kursorem, aby zobaczyć kierunek, ograniczenia kodeka i wymagane dodatkowe oprogramowanie.
`/` oznacza, że funkcja jest niedostępna w sprawdzonych przepływach pracy. `?` oznacza, że dokładny kodek lub kontener nie został jeszcze zweryfikowany.

| Format | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — Import | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — Import | ~ — Import w systemie macOS | + — :: Odczyt i zapis zależą od platformy oraz metadanych pliku. | / | ~ — Import w systemie macOS | / | / | ~ — Import w systemie macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — Import :: Odczytuje dźwięk BWF. Zwykły eksport WAV nie zapisuje metadanych emisji. | + | + — :: Oficjalne pliki binarne odczytują BWF i mogą zapisywać metadane emisji w eksportowanych plikach WAV. | + | + | + | + — :: Bounce WAV zawiera odniesienie czasowe Broadcast Wave. | / | + — :: Importuje i eksportuje Broadcast Wave, w tym duże pliki audio. | / | + | + |
| RF64 | + | + | + — :: Dostępne w sekcji Inne nieskompresowane pliki. | + | ~ — Import :: Sprawdzony rejestr eksportu audio obsługuje WAV i W64. Ardour może też nagrywać do RF64. | + | / | + | + | / | + — :: Importuje i eksportuje pliki audio większe niż 4 GB, w tym RF64. | / | / — :: Alternatywy CAF / ADM. Zwykły bounce PCM nie dokumentuje ogólnego wyjścia RF64. | + |
| BW64 | + | + | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | / | / | + | / | ~ — Import :: Obsługiwane jest ogólne wejście BW64. ADM BWF ma osobny wiersz. | ~ — Import :: Wyjście dużych plików używa RF64. | / | / | / | / — :: ADM BWF opisano osobno. | / — :: ADM BWF opisano osobno. |
| ADM BWF | + | + | / | / | / | / — Zewnętrzne wtyczki | / | + — :: Import i eksport masterów Dolby Atmos ADM. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — Import | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio odczytuje WavPack i eksportuje go z dołączonego edytora Edison. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — Import :: Sprawdzona lista formatów dokumentuje odczyt MP2. | + | / | ~ — Import | / | / | / | / | ~ — Import |
| MP3 | + | + | + | + | + — :: Oficjalne pliki binarne zawierają obsługę kodowania; kompilacje źródłowe i dystrybucyjne zależą od konfiguracji libsndfile lub FFmpeg. | + | + | + | ~ — Import | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: Eksport Ogg Opus jest włączony w oficjalnych plikach binarnych; inne kompilacje wymagają odpowiedniej wersji libsndfile. | + | + | / | ~ — Import | / | / | ~ — Eksport :: Bitwig dokumentuje wyjście Opus. Na jego liście importu brakuje Opus. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — Import | + | ~ — Import | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | ? — MPC :: Adobe wymienia MPC. Starszy przewodnik po formatach przypisuje to rozszerzenie do biblioteki libsndfile, która odczytuje dźwięk z samplerów Akai MPC. | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: Wymaga opcjonalnej biblioteki FFmpeg. | ~ — Import :: Samodzielny eksport wymaga osobnego przekazania do Adobe Media Encoder. | ~ — FFmpeg :: Tylko import. | + — :: Kodek systemowy / FFmpeg. Dostępne kodeki i kontenery zależą od platformy oraz skonfigurowanego zaplecza wideo / FFmpeg. | + | + — Mac :: Eksport M4A jest udokumentowany w systemie macOS; AAC w pliku MOV to osobna opcja eksportu wideo. | ~ — Import | + | ~ — Import w systemie macOS :: Dźwięk AAC w eksportowanym wideo korzysta z osobnego procesu. | ~ — Import | + | ~ — Import :: Cubase odczytuje M4A. Dołączone rozszerzenie SpectraLayers Go oferuje eksport AAC. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — Import | ? — ADTS | ~ — Import | ~ — Import | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — Import :: Zależy od dekodera AAC przeglądarki. | + | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | ~ — Import | ~ — FFmpeg :: Tylko import. | ~ — FFmpeg :: Tylko import. | ~ — Eksport | ? — HE-AAC | ~ — Import · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — Import |
| AC-3 | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4 / Matroska. | / | / | ~ — Import | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — Import | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4 / Matroska. | / | / | ~ — Import · 5.1 | / | / | / | ~ — Eksport · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — Eksport :: Eksportuje miks dźwięku przestrzennego do sprawdzenia odtwarzania. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: Tylko import. Wymaga zgodnej zewnętrznej instalacji FFmpeg. | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — Import w systemie Windows | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — Import | / | / | / | / | / | ~ — Import | / | ~ — Import w systemie Windows |
| WMA Lossless / Voice / Professional | ~ — Import :: Tylko pliki niezabezpieczone. | ~ — Import :: Tylko pliki niezabezpieczone. | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | ? — Windows DLMS | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. | / | / | / | / | / | ? — WMA | / | ~ — Import w systemie Windows · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: Dostępne tryby zależą od kompilacji FFmpeg. | / | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — Import :: Opcjonalny desktopowy dekoder deweloperski obsługuje surowy dźwięk mono core `.wb+`. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: Dostępne w sekcji Inne nieskompresowane pliki. | ~ — Import · libsndfile | ~ — Import · libsndfile | ~ — Import · μ-law WAV | ? — G.711 | / | ~ — Import | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — Eksport :: Aby wyeksportować, wybierz RAW i VOX ADPCM w sekcji Inne pliki nieskompresowane. | ~ — Import | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: WAV. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: Tylko eksport. Wymaga opcjonalnej biblioteki FFmpeg. | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: WAV. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — Import | ~ — Import | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | / | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: WAV. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Tylko import. Obsługiwane kontenery obejmują: Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — Import :: ATRAC1 w AEA oraz ATRAC3 lub ATRAC3plus w WAV i OMA. | ~ — Import :: ATRAC1 w AEA oraz ATRAC3 lub ATRAC3plus w WAV i OMA. | ~ — FFmpeg :: Tylko import. Wymaga opcjonalnej biblioteki FFmpeg. | / | ~ — FFmpeg :: Tylko import. Skopiuj plik do projektu, przeciągając go z menedżera plików. Ta metoda używa FFmpeg. | ~ — FFmpeg :: Importuje ATRAC3 z plików AVI. | / | / | / | / | / | / | / | / |
| Audio Matroska | ~ — Import :: Samodzielny `.mka` zależy od dekodera dostępnego w przeglądarce. | ~ — FFmpeg :: Tylko import. Samodzielny `.mka` wymaga zgodnego zewnętrznego FFmpeg. | + — FFmpeg | / | / | ~ — FFmpeg :: Importuje samodzielne pliki `.mka`. | / | / | ~ — Import | / | / | / | / | / |
| REX / REX2 | ~ — Import :: Import pętli mono i stereo (`.rex`, `.rcy`, `.rx2`, `.rex2`) zachowuje tempo źródłowe. **Monitor źródła** pokazuje na przebiegu klipu znaczniki podziału, które można tylko odczytać. | ~ — Import :: Import pętli mono i stereo (`.rex`, `.rcy`, `.rx2`, `.rex2`) zachowuje tempo źródłowe. **Monitor źródła** pokazuje na przebiegu klipu znaczniki podziału, które można tylko odczytać. | / | / | / | ~ — Import | / | ~ — Import | / | ~ — Import | ~ — Import | / | ? — REX :: Starsze wersje Logic dokumentowały import ReCycle. Obsługa w Logic Pro 13 nie została jeszcze potwierdzona. | ~ — Import :: Wymaga współdzielonej biblioteki REX. |

**Soundscaper Web (M4A).** Kodowanie AAC-LC wymaga obsługi WebCodecs w przeglądarce.

Ograniczenia kodeków i kontenerów opisano w [wykazie formatów eksportu](/reference/generated/formats/).

Źródła informacji o formatach obejmują [przewodnik FFmpeg Audacity](https://www.audacityteam.org/manual/installing-ffmpeg/), [opis importu w Audition](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), [formaty odczytu i zapisu REAPER](https://www.reaper.fm/about.php) oraz [listę funkcji Bitwig](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## Eksport i dostawa

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Niestandardowe ustawienia kodera | ~ — ustawienia dla każdego formatu; własne argumenty FFmpeg są niedostępne | ~ — ustawienia dla każdego formatu; własne argumenty FFmpeg są niedostępne | + — własny cel FFmpeg | + — opcje dla każdego formatu |
| Kolejka eksportu | + — pauza, anulowanie, ponowna próba i zmiana kolejności | + — pauza, anulowanie, ponowna próba i zmiana kolejności | / — Export Multiple to pojedyncza operacja sekwencyjna, a nie kolejka zadań | ~ — Batch Process bez kontroli kolejki |
| Ścieżki składowe i wersje alternatywne w jednym przebiegu | + — dodawane do kolejki razem z miksem | + — dodawane do kolejki razem z miksem | ~ — Export Multiple zapisuje każdą ścieżkę osobno, ale nie kolejkuje razem miksu i alternatywnych renderów | ~ — osobny miks dla każdej ścieżki składowej |
| Eksport region po regionie | + — sekwencje masteringu z metadanymi dla każdego regionu, przerwami i płynnymi przejściami | + — sekwencje masteringu z metadanymi dla każdego regionu, przerwami i płynnymi przejściami | + — Export Multiple zapisuje każdy oznaczony region do osobnego pliku | + — eksport znaczników do osobnych plików |
| Normalizacja głośności przy eksporcie | + — część planu dostarczenia materiału | + — część planu dostarczenia materiału | ~ — najpierw trzeba uruchomić efekt | + — Match Loudness |
| Dithering i mapowanie kanałów | + — jawne ustawienia | + — jawne ustawienia | ~ — dithering w preferencjach | + — jawne ustawienia |
| Raport dostawy | + — szczegółowe zestawienie dla każdego zadania | + — szczegółowe zestawienie dla każdego zadania | / | / |
| Kolejka renderowania zachowuje się po restarcie | / — trwałe odzyskiwanie renderowania wymaga Desktop | + — wznawia od zera, korzystając z dziennika awarii | / | / |

Soundscaper Desktop może używać skonfigurowanego FFmpeg dla obsługiwanych formatów eksportu; bieżący edytor nie udostępnia dowolnych argumentów FFmpeg ani wszystkich enkoderów FFmpeg. Zobacz [Formaty eksportu](/reference/generated/formats/) dla zarejestrowanych celów. [Eksport w Audacity](https://www.audacityteam.org/manual/getting-started/export-your-audio/) obsługuje dodatkowe formaty po opcjonalnej instalacji FFmpeg. Audition oferuje stały zestaw zapisujących formaty narzędzi oraz [przekazanie do Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## Wymiana z innymi narzędziami

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Projekty Audacity | + — import AUP, AUP3 i AUP4; eksport AUP3 i AUP4 z raportem zgodności | + — import AUP, AUP3 i AUP4; eksport AUP3 i AUP4 z raportem zgodności | + — import AUP, AUP3 i AUP4; eksport AUP4, bez eksportu AUP3 | / |
| Sesje Audition | / — import SESX wymaga Desktop | ~ — import audio z `.sesx` z raportem pominięć; brak eksportu | / — brak importu SESX w przypiętej wersji | + — natywny |
| EDL | ~ — eksport w formacie klasy CMX3600, brak importu | ~ — eksport w formacie klasy CMX3600, brak importu | / | / |
| OpenTimelineIO | ~ — tylko eksport | ~ — tylko eksport | / | / |
| FCPXML | ~ — tylko eksport | ~ — tylko eksport | / | + — import i eksport |
| DAWproject | + — import i eksport, z raportem wymiany | + — import i eksport, z raportem wymiany | / | / |
| OMF | / | / | / | ~ — import i eksport |
| Współpraca z edytorem wideo | ~ — przekazuje ten sam projekt do Framescaper bez kopiowania plików multimedialnych | ~ — przekazuje ten sam projekt do Framescaper bez kopiowania plików multimedialnych | / | + — Dynamic Link z Premiere Pro |
| Wymiana etykiet i znaczników | + — import i eksport | + — import i eksport | + — import i eksport | + — listy znaczników |

Informacje o imporcie do Soundscaper plików `.sesx` pochodzących z Audition, obsługiwanych ustawieniach audio oraz pominięciach wymienionych w raporcie znajdziesz w sekcji [Pliki projektów](/projects-and-data/project-files/).

## Wideo

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Import wideo jako materiału referencyjnego | + — na osi czasu, z powiązanym dźwiękiem | + — na osi czasu, z powiązanym dźwiękiem | / | ~ — jedna ścieżka wideo, tylko podgląd |
| Edycja osi czasu wideo | ~ — podstawowy zakres edycji; pełny zestaw funkcji jest w Framescaper | ~ — podstawowy zakres edycji; pełny zestaw funkcji jest w Framescaper | / | / |
| Eksport wideo | ~ — MP4 i WebM, jeśli WebCodecs przeglądarki obsługuje wymagane kodeki | + — MP4 i WebM ze zweryfikowanym dostawcą kodeków Desktop | / | / — tylko dźwięk |
| Kompozycja, korekcja kolorów i efekty | ~ — w Framescaper, w tym samym projekcie | ~ — w Framescaper, w tym samym projekcie | / | / |

## Pomoc maszynowa

Funkcje asystenta są dostępne w Desktop po zainstalowaniu opcjonalnych wag modelu i pasującego natywnego silnika; w Web te procesy są niedostępne. Model Manager instaluje oba składniki. Zobacz [Lokalny asystent](/reference/generated/local-assistance/) — dostępne procesy i modele.

| Funkcja | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| Poprawa jakości mowy | / — asystent tylko w wersji Desktop | + — po zainstalowaniu opcjonalnego modelu i silnika | / | + — Enhance Speech |
| Transkrypcja i diarizacja | / — asystent tylko w wersji Desktop | + — po zainstalowaniu opcjonalnych modeli i silników | / | / — transkrypcje są dostępne w Premiere Pro |
| Separacja źródeł na ścieżki składowe | / — asystent tylko w wersji Desktop | + — po zainstalowaniu opcjonalnego modelu i silnika | / | / |
| Automatyczne tłumienie | + — efekt Auto Duck | + — efekt Auto Duck | + — efekt Auto Duck | + — tłumienie Essential Sound |
| Wykrywanie rytmu i ujęć | / — wykrywanie rytmu wymaga Desktop; wykrywanie ujęć jest w Framescaper | ~ — wykrywanie rytmu z opcjonalnym modelem; wykrywanie ujęć jest w Framescaper | / | ~ — Remix automatycznie zmienia tempo muzyki |
| Całe przetwarzanie odbywa się na Twoim urządzeniu | + — lokalne przetwarzanie w przeglądarce; bez wnioskowania modelu | + — lokalne przetwarzanie i wnioskowanie offline po instalacji modelu | + — brak wnioskowania | ~ — niektóre funkcje są przetwarzane w chmurze Adobe |
| Modele są opcjonalne i można je usunąć | / — w Web nie trzeba instalować modeli | + — pobierane osobno, przypięte do sumy kontrolnej i możliwe do usunięcia | + — nic do instalacji | / — wbudowane w aplikację |

## Co oznaczają różnice

Audacity 4 to edytor działający w jednym przebiegu. Przypięta wersja nie ma magistral, wysyłek, ścieżek automatyzacji ścieżek ani efektów i makr. Obwiednie głośności klipu umożliwiają automatyzację głośności wewnątrz klipu. Soundscaper zachowuje ten model edycji, a ponadto dodaje automatyzację ścieżek i efektów, miksowanie i przygotowanie materiałów do dostarczenia, a także nagrywanie, wideo i wymianę projektów, których Audacity nie oferuje.

Audition nadal oferuje bardziej zaawansowane narzędzia restauracji dźwięku, wymianę projektów z Premiere Pro i obsługę ambisoniki. Soundscaper wyróżnia się przygotowaniem materiału immersyjnego do dostarczenia, obsługą projektów oraz działaniem w przeglądarce na sprzęcie, którego pozostałe programy nie obsługują.

Jeśli już pracujesz w Audacity, zobacz
[pliki projektowe i wymiana z Audacity](/projects-and-data/project-files/) ,
aby dowiedzieć się, jak przenieść projekt.
