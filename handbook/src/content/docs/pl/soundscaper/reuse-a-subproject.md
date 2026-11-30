---
title: "Użyj zapisanego projektu jako połączonego audio"
description: "Wstaw zapisany projekt do innej aranżacji i uwzględniaj jego późniejsze zmiany."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"pl"} -->

Wstaw zapisany projekt do innej aranżacji i uwzględniaj jego późniejsze zmiany.

## Zanim zaczniesz

Na komputerze zapisz projekt potomny jako plik `.sscape`. W przeglądarce zapisz go w tej samej lokalnej bibliotece projektów. Najpierw zakończ jego miks. Wyrenderuj i zatwierdź aktywne przetwarzanie natywnego wtyku do dźwięku przed użyciem podprojektu renderującego w tle.

## Kroki

1. Otwórz projekt nadrzędny. Na komputerze wybierz **Plik > Insert subproject** i wybierz plik projektu potomnego. W przeglądarce wybierz **Plik > Subprojects**, wybierz potomny pod **Project to insert or relink**, a następnie wybierz **Insert subproject**.
2. Opublikowany miks pojawia się na nowym torze. Otwórz **Plik > Subprojects**, aby zarządzać połączeniem.
3. Zaznacz łącze w sekcji **Linked subprojects** i wybierz **Open subproject**, aby edytować projekt podrzędny. Zapisz go, a potem wróć do nadrzędnego, by odsłuchać zaktualizowane audio.
4. Wybierz **Pin current audio**, aby zachować tę wersję, albo **Make independent audio**, aby przestać śledzić projekt podrzędny.

## Sprawdź wynik

Po aktualizacji projektu podrzędnego położenie jego audio w projekcie nadrzędnym nie zmienia się. Po odświeżeniu odtwórz je i sprawdź początek oraz koniec. Krótszy miks podrzędny zostanie uzupełniony ciszą w pierwotnie opublikowanym zakresie.

## Ograniczenia i odzyskiwanie

Publikowana długość i układ kanałów pozostają stałe; wstaw inną pozycję dla innego zakresu. Przenośny plik projektu nadrzędnego zawiera wbudowany dźwięk, ale nie edytowalny projekt potomny. Przenieś potomny oddzielnie. Wybierz **Relink to project file** na komputerze lub **Relink to selected project** w przeglądarce. Cykliczne połączenia są odrzucane.
