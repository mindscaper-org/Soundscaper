---
title: "Tagliare l’audio parlato tramite la trascrizione"
description: "Seleziona parole in una trascrizione temporizzata per raggiungere e modificare l’audio corrispondente."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"it"} -->

Seleziona parole in una trascrizione temporizzata per raggiungere e modificare l’audio corrispondente.

## Prima di iniziare

Apri un progetto che contiene parlato. La generazione di una nuova trascrizione richiede l’app desktop, un modello locale compatibile installato e il tuo consenso esplicito. Puoi usare una trascrizione temporizzata esistente senza generarla di nuovo.

## Passaggi

1. Apri **Modifica > Transcript-based editing**.
2. Quando disponibile, scegli **Generate transcript** e segui le richieste relative a modello e autorizzazioni. Attendi che l’elaborazione delle tracce audio sia terminata.
3. Fai clic su una parola per raggiungere il relativo audio. Fai doppio clic per selezionarla e controlla l’intervallo evidenziato sulla timeline.
4. Quando la trascrizione è attiva, premi **Backspace** o **Elimina** per rimuovere le parole selezionate e l’audio associato. Ascolta il raccordo e usa **Annulla** se serve.

## Verificare il risultato

La trascrizione e la modifica audio cambiano insieme; il passaggio selezionato diventa visibile senza cambiare lo zoom. Salva, chiudi e riapri il pannello per continuare a lavorare sulla trascrizione conservata.

## Separare la registrazione per parlante

1. Seleziona la registrazione trascritta nell’applicazione desktop. Apri **Analizza > Parlato > Identifica i parlanti**, analizza la registrazione e applica **Trascrizione con attribuzione** dalla schermata di revisione del risultato.
2. Seleziona la clip audio o la sua traccia, quindi scegli **Modifica > Split by Speaker**. Ogni parlante rilevato ottiene una traccia modificabile, con le clip nelle loro posizioni originali sulla timeline.
3. Riattiva l’audio delle tracce dei parlanti che vuoi ascoltare. Disattiva l’audio della traccia originale per ascoltare solo il risultato della separazione. Usa **Annulla** per rimuovere tutte le nuove tracce insieme.

L’editor web può separare una registrazione con una trascrizione che attribuisce già il parlato. Ogni clip conserva il suono del segmento corrispondente, comprese le eventuali voci sovrapposte.

## Eseguire il rendering dell’audio con la trascrizione {#render-audio-with-its-transcript}

Scegli **Tracce > Mix e rendering** per eseguire il rendering delle tracce con le loro trascrizioni esistenti. Le clip risultanti mostrano il testo sincronizzato in **Modifica > Transcript-based editing**, anche per le voci sovrapposte in un mix. Le trascrizioni restano associate alle clip renderizzate dopo il salvataggio e la riapertura del progetto.

## Limiti e recupero

La trascrizione e la temporizzazione delle parole possono essere errate: ascolta prima di eliminare. L’editor web spiega che la generazione è disponibile solo nell’app desktop e non scarica né esegue un modello. La trascrizione aiuta a modificare, ma non è una registrazione letterale garantita. Conserva un’[istantanea](/soundscaper/save-session-snapshots/) prima di tagliare dialoghi in modo sostanziale.
