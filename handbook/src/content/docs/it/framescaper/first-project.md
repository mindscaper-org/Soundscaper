---
title: "Il tuo primo progetto Framescaper"
description: "Importa un video, effettua una modifica della timeline e prepara la sequenza per l'esportazione."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"it"} -->

## 1. Importa un video

Scegli **File → Importa** e seleziona un video supportato. Il video importato e il suo audio estratto entrano nel Project Bin come un unico elemento multimediale e vengono normalmente posizionati su tracce collegate adiacenti.

Il video originale viene memorizzato come mezzo del progetto. I poster e i thumbnail della filmstrip sono anteprime eliminabili e possono essere rigenerati.

Su desktop, scegli **File > Importa CineForm come MP4** per modificare un MOV CineForm. È necessaria un’installazione esterna compatibile di FFmpeg, configurata in **Modifica > Preferenze > Generale**. Il progetto salva una copia SDR H.264 con l’AAC della prima traccia audio, se presente. Il MOV selezionato resta sul disco.

## 2. Rivedi la fonte e la sequenza

Usa il Source Monitor per ispezionare il materiale prima di posizionarlo o modificarlo. Usa l'anteprima video per ispezionare la sequenza composta.

Le modifiche di immagini e audio collegate si muovono, si dividono, si tagliano e si allungano insieme a meno che non vengano esplicitamente scollegate. Riproduci ogni modifica per verificare sia l'immagine che il suono.

## 3. Organizza e rifinisci

Usa i comandi di modifica della timeline per i tagli e gli spostamenti ordinari. Framescaper espone anche effetti video, geometria, compositing, sequenze annidate e comandi multicamera quando la selezione corrente li supporta.

Salva il progetto locale, quindi continua con [l'esportazione video](/framescaper/video-export/).