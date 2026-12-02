---
title: "Reutilizează un proiect salvat ca audio conectat"
description: "Inserează un proiect salvat într-un alt aranjament și urmărește editările sale ulterioare."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"ro"} -->

Inserează un proiect salvat într-un alt aranjament și urmărește editările sale ulterioare.

## Înainte de a începe

Pe desktop, salvați copilul ca fișier `.sscape`. În browser, salvați-l în aceeași bibliotecă locală de proiecte. Finalizați mixul său inițial. Randați și confirmați procesarea nativă a plugin-ului activ în audio înainte de a utiliza renderer-ul subproiectului de fundal.

## Pași

1. Deschideți proiectul principal. Pe desktop, alegeți **Fișier > Insert subproject** și selectați fișierul proiectului copil. În browser, alegeți **Fișier > Subprojects**, selectați copilul sub **Project to insert or relink**, apoi alegeți **Insert subproject**.
2. Mixul publicat apare pe o pistă nouă. Deschideți **Fișier > Subprojects** pentru a gestiona legătura.
3. Selectează legătura din **Linked subprojects** și alege **Open subproject** pentru a edita copilul. Salvează-l și revino la părinte pentru a asculta audio-ul actualizat.
4. Alege **Pin current audio** pentru a păstra această revizie sau **Make independent audio** pentru a nu mai urmări proiectul copil.

## Verifică rezultatul

Poziția în proiectul părinte rămâne aceeași când copilul se actualizează. Redă audio-ul după reîmprospătare și verifică începutul și sfârșitul. Un mixaj copil mai scurt este completat cu liniște în intervalul publicat inițial.

## Limite și recuperare

Durata publicată și dispunerea canalelor rămân fixe; inserați o altă plasare pentru un interval diferit. Un fișier principal portabil include audio-ul instalat, dar nu proiectul copil editabil. Transferați copilul separat. Alegeți **Relink to project file** pe desktop sau **Relink to selected project** în browser. Legăturile ciclice sunt refuzate.
