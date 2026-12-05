---
title: "Edytuj mowę za pomocą transkrypcji"
description: "Zaznaczaj słowa w transkrypcji z oznaczeniami czasu, aby przechodzić do audio i je edytować."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"pl"} -->

Zaznaczaj słowa w transkrypcji z oznaczeniami czasu, aby przechodzić do audio i je edytować.

## Zanim zaczniesz

Otwórz projekt zawierający mowę. Generowanie nowej transkrypcji wymaga aplikacji komputerowej, zgodnego zainstalowanego modelu lokalnego i Twojej wyraźnej zgody. Istniejącej transkrypcji z czasami można używać bez ponownego generowania.

## Kroki

1. Otwórz **Edytuj > Transcript-based editing**.
2. Jeśli opcja jest dostępna, wybierz **Generate transcript** i odpowiedz na pytania dotyczące modelu oraz uprawnień. Poczekaj, aż przetwarzanie ścieżek audio się zakończy.
3. Kliknij słowo, aby przejść do jego audio. Kliknij je dwukrotnie, aby je zaznaczyć, a następnie sprawdź podświetlony zakres na osi czasu.
4. Gdy fokus znajduje się w transkrypcji, naciśnij **Backspace** lub **Usuń**, aby usunąć zaznaczone słowa i powiązane z nimi audio. Odsłuchaj łączenie fragmentów i w razie potrzeby użyj **Cofnij**.

## Sprawdź wynik

Transkrypcja i edycja audio są ze sobą powiązane; zaznaczony fragment staje się widoczny bez zmiany powiększenia. Zapisz projekt, zamknij panel i otwórz go ponownie, aby kontynuować pracę z zachowaną transkrypcją.

## Podziel nagranie według mówców

1. W aplikacji komputerowej wybierz nagranie z transkrypcją. Otwórz **Analiza > Mowa > Identyfikuj mówców**, przeanalizuj nagranie i podczas przeglądania wyniku zastosuj **Transkrypcja z przypisaniem mówców**.
2. Wybierz klip audio lub jego ścieżkę, a następnie użyj **Edytuj > Split by Speaker**. Każdy wykryty mówca otrzyma edytowalną ścieżkę z klipami w ich pierwotnych pozycjach na osi czasu.
3. Wyłącz wyciszenie ścieżek mówców, których chcesz usłyszeć. Wycisz pierwotną ścieżkę, aby odsłuchać sam wynik podziału. Użyj **Cofnij**, aby usunąć wszystkie nowe ścieżki naraz.

Edytor internetowy może podzielić nagranie z istniejącą transkrypcją z przypisanymi mówcami. Każdy klip zachowuje dźwięk danego fragmentu, w tym nakładające się głosy.

## Renderuj dźwięk razem z transkrypcją {#render-audio-with-its-transcript}

Wybierz **Menu ścieżek > Mieszanie i renderowanie**, aby wyrenderować ścieżki wraz z istniejącymi transkrypcjami. Wyrenderowane klipy wyświetlają tekst zsynchronizowany z dźwiękiem w **Edytuj > Transcript-based editing**, również gdy wypowiedzi nakładają się w miksie. Po zapisaniu i ponownym otwarciu projektu transkrypcje pozostają związane z wyrenderowanymi klipami.

## Ograniczenia i odzyskiwanie

Transkrypcja i synchronizacja słów mogą być błędne: przed usunięciem odsłuchaj materiał. Edytor internetowy informuje, że generowanie jest dostępne wyłącznie w wersji komputerowej; nie pobiera ani nie uruchamia modelu. Transkrypcja pomaga w edycji, ale nie gwarantuje zapisu słowo w słowo. Przed większymi cięciami dialogu zachowaj [migawkę](/soundscaper/save-session-snapshots/).
