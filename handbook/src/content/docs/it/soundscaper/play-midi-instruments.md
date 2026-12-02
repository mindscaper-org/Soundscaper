---
title: "Riprodurre MIDI con uno strumento"
description: "Scegli un sintetizzatore per le note MIDI e conserva l’esecuzione modificabile."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"it"} -->

Scegli un sintetizzatore per le note MIDI e conserva l’esecuzione modificabile.

## Prima di iniziare

Apri o importa MIDI oppure crea una nuova traccia in Soundscaper. Le opzioni di riproduzione integrate variano in base agli strumenti nativi facoltativi. Gli strumenti come plug-in nativi richiedono l’app desktop e il plug-in corrispondente abilitato.

## Passaggi

1. Se ti serve una traccia, scegli **Tracce > Aggiungi nuova traccia > MIDI track (beta)**.
2. Apri **Finestra > Piano roll (beta)**. Clicca in un punto vuoto della griglia per aggiungere una nota. Clicca con il tasto destro su una nota per rimuoverla, oppure selezionala e premi **Delete** (Canc). Trascina una barra nella corsia della velocità per modificare l'intensità con cui viene suonata una nota.
3. Scegli **Instrument** sotto **Effetti** nell'intestazione della traccia MIDI. Per uno strumento nativo, apri **Instrument settings** per regolare il suo suono e salvare una preset.
4. Avvia la riproduzione, controlla le note e il sustain, quindi salva e riapri il progetto.

## Verificare il risultato

Dovresti sentire lo strumento selezionato mentre le note restano modificabili nel piano roll. Le impostazioni e le preimpostazioni dello strumento dovrebbero tornare alla riapertura se il plug-in richiesto è installato.

## Esporta con canali MIDI diversi

Scegli **File > Altri formati di esportazione > Export MIDI with channel mapping** per assegnare il canale di uscita per ogni traccia nel file MIDI. La riproduzione nel progetto mantiene le assegnazioni dei canali esistenti.

## Limiti e recupero

Gli strumenti nativi sono disponibili sulle tracce MIDI, non sulle normali tracce audio. Una preimpostazione salvata non include il binario del plug-in né le relative librerie esterne. Gli strumenti inclusi sono abilitati per impostazione predefinita nei pacchetti desktop supportati; altri potrebbero richiedere il [Gestore plug-in](/soundscaper/use-desktop-plugins/). Verifica riproduzione ed esportazione sul computer di destinazione prima di fare affidamento sullo stesso timbro.
