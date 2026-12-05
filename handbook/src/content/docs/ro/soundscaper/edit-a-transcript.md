---
title: "Editează vorbirea prin transcriere"
description: "Selectează cuvinte dintr-o transcriere temporizată pentru a naviga la audio și a-l edita."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"ro"} -->

Selectează cuvinte dintr-o transcriere temporizată pentru a naviga la audio și a-l edita.

## Înainte de a începe

Deschide un proiect care conține vorbire. Generarea unei transcrieri noi necesită aplicația desktop, un model local compatibil instalat și consimțământul tău explicit. Poți folosi o transcriere temporizată existentă fără să o generezi din nou.

## Pași

1. Deschide **Editează > Transcript-based editing**.
2. Alege **Generate transcript** când este disponibil și urmează solicitările despre model și permisiuni. Așteaptă până când pistele audio termină procesarea.
3. Fă clic pe un cuvânt pentru a naviga la audio-ul lui. Fă dublu clic pentru a-l selecta, apoi verifică intervalul evidențiat pe linia temporală.
4. Cu focalizarea în transcriere, apasă **Backspace** sau **Ștergeți** pentru a elimina cuvintele selectate și audio-ul asociat. Ascultă îmbinarea și folosește **Revenire** dacă este necesar.

## Verifică rezultatul

Transcrierea și editarea audio se modifică împreună, iar pasajul selectat devine vizibil fără a schimba zoomul. Salvează, închide și redeschide panoul pentru a continua lucrul cu transcrierea păstrată.

## Împarte înregistrarea pe vorbitori

1. Selectează înregistrarea transcrisă în aplicația desktop. Deschide **Meniuri de analiză > Vorbe > Identificare vorbitori**, analizează înregistrarea, apoi aplică **Transcriere cu atribuirea vorbitorilor** la verificarea rezultatului.
2. Selectează clipul audio sau pista lui, apoi alege **Editează > Split by Speaker**. Fiecare vorbitor detectat primește o pistă editabilă, cu clipuri în pozițiile lor inițiale pe axa temporală.
3. Reactivează sunetul pistelor vorbitorilor pe care vrei să îi auzi. Pune pe mut pista originală pentru a asculta doar rezultatul separării. Folosește **Revenire** pentru a elimina toate pistele noi deodată.

Editorul web poate împărți o înregistrare care are deja o transcriere cu vorbitorii atribuiți. Fiecare clip păstrează sunetul din segmentul respectiv, inclusiv vocile care se suprapun.

## Randează materialul audio cu transcrierea {#render-audio-with-its-transcript}

Alege **Meniu Piste > Mixare & Randare** pentru a randa pistele cu transcrierile lor existente. Clipurile randate afișează textul sincronizat în **Editează > Transcript-based editing**, inclusiv când în mix se suprapun replici. Transcrierile rămân atașate clipurilor randate când salvezi și redeschizi proiectul.

## Limite și recuperare

Transcrierea și temporizarea cuvintelor pot fi greșite: ascultă înainte de a șterge. Editorul web explică faptul că generarea este disponibilă numai pe desktop și nu descarcă sau rulează un model. Transcrierea este un ajutor la editare, nu o înregistrare textuală garantată. Păstrează un [instantaneu](/soundscaper/save-session-snapshots/) înainte de a face tăieturi ample în dialog.
