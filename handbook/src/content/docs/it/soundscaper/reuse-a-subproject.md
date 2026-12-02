---
title: "Riutilizzare un progetto salvato come audio collegato"
description: "Inserisci un progetto salvato in un’altra disposizione e segui le modifiche successive."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"it"} -->

Inserisci un progetto salvato in un’altra disposizione e segui le modifiche successive.

## Prima di iniziare

Su desktop, salva il progetto figlio come file `.sscape`. Nel browser, salvalo nella stessa libreria di progetti locali. Completa prima il suo mix. Esegui il rendering e conferma l'elaborazione nativa del plug-in attivo sull'audio prima di utilizzare il renderer di sottoprogetto in background.

## Passaggi

1. Apri il progetto principale. Su desktop, scegli **File > Insert subproject** e seleziona il file del progetto figlio. Nel browser, scegli **File > Subprojects**, seleziona il progetto figlio in **Project to insert or relink**, quindi scegli **Insert subproject**.
2. Il mix pubblicato appare su una nuova traccia. Apri **File > Subprojects** per gestire il collegamento.
3. Seleziona il collegamento in **Linked subprojects** e scegli **Open subproject** per modificare il figlio. Salvalo e torna al progetto principale per ascoltare l’audio aggiornato.
4. Scegli **Pin current audio** per mantenere questa revisione o **Make independent audio** per smettere di seguire il progetto figlio.

## Verificare il risultato

La posizione nel progetto principale rimane invariata quando il figlio si aggiorna. Dopo l’aggiornamento, riproducilo e controlla l’inizio e la fine. Se il mix del figlio è più breve, il silenzio riempie la durata pubblicata originale.

## Limiti e recupero

La durata pubblicata e il layout dei canali rimangono fissi; inserisci un altro posizionamento per un intervallo diverso. Un file principale portatile include l'audio installato, ma non il progetto figlio modificabile. Trasferisci il progetto figlio separatamente. Scegli **Relink to project file** su desktop o **Relink to selected project** nel browser. I collegamenti ciclici non sono ammessi.
