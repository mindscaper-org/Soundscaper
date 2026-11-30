---
title: "Odtwarzaj MIDI przez instrument"
description: "Wybierz syntezator do nut MIDI i zachowaj edytowalne wykonanie."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"pl"} -->

Wybierz syntezator do nut MIDI i zachowaj edytowalne wykonanie.

## Zanim zaczniesz

Otwórz lub zaimportuj MIDI albo utwórz nową ścieżkę w Soundscaper. Wbudowane opcje odtwarzania różnią się od opcjonalnych natywnych instrumentów. Instrumenty będące natywnymi wtyczkami wymagają aplikacji komputerowej i włączonej, zgodnej wtyczki.

## Kroki

1. Jeśli potrzebujesz ścieżki, wybierz **Menu ścieżek > Dodaj nową ścieżkę > MIDI track (beta)**.
2. Otwórz **Okno > Piano roll (beta)**. Kliknij puste miejsce na siatce, aby dodać nutę. Kliknij prawym przyciskiem myszy nutę, aby ją usunąć lub zaznacz ją i naciśnij **Delete**. Przeciągnij pasek w torze prędkości, aby zmienić siłę uderzenia nuty.
3. Wy­bierz **Instrument** poniżej **Efekty** w nagłówku ścieżki MIDI. W przypadku natywnego instrumentu otwórz **Instrument settings**, aby dostosować jego dźwięk i zapisać ustawienie wstępne.
4. Rozpocznij odtwarzanie, sprawdź nuty i podtrzymanie, a następnie zapisz projekt i otwórz go ponownie.

## Sprawdź wynik

Powinien być słyszalny wybrany instrument, a nuty powinny pozostać edytowalne w pianorollu. Ustawienia instrumentu i presety powinny wrócić po ponownym otwarciu, jeśli wymagana wtyczka jest zainstalowana.

## Eksportuj z różnymi kanałami MIDI

Wy­bierz **Plik > Eksportuj inne > Export MIDI with channel mapping**, aby przypisać kanał wyjściowy dla każdej ścieżki w pliku MIDI. Odtwarzanie w projekcie zachowuje istniejące przypisania kanałów.

## Ograniczenia i odzyskiwanie

Instrumenty natywne są dostępne dla ścieżek MIDI, a nie zwykłych ścieżek audio. Zapisany preset nie zawiera pliku binarnego wtyczki ani jej zewnętrznych bibliotek. Dołączone instrumenty są domyślnie włączone w obsługiwanych pakietach komputerowych; inne mogą wymagać [Plugin Manager](/soundscaper/use-desktop-plugins/). Przed poleganiem na tym samym brzmieniu sprawdź odtwarzanie i eksport na komputerze docelowym.
