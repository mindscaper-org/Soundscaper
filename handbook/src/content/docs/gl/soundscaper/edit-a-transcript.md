---
title: "Recortar o audio falado a partir da transcrición"
description: "Selecciona palabras nunha transcrición temporizada para navegar e editar o audio correspondente."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"gl"} -->

Selecciona palabras nunha transcrición temporizada para navegar e editar o audio correspondente.

## Antes de comezar

Abre un proxecto que conteña fala. Para xerar unha nova transcrición cómpre a aplicación de escritorio, un modelo local compatible instalado e o teu consentimento explícito. Pódese usar unha transcrición temporizada existente sen xerala de novo.

## Pasos

1. Abre **Editar > Transcript-based editing**.
2. Escolle **Generate transcript** cando estea dispoñible e sigue as indicacións sobre o modelo e os permisos. Agarda a que remate o procesamento das pistas de audio.
3. Fai clic nunha palabra para ir ao seu audio. Fai dobre clic para seleccionala e comproba o intervalo resaltado na liña de tempo.
4. Co foco na transcrición, preme **Backspace** ou **Eliminar** para eliminar as palabras seleccionadas e o audio asociado. Escoita a unión e usa **Desfacer** se cómpre.

## Comprobar o resultado

A transcrición e a edición de audio cambian xuntas e a pasaxe seleccionada faise visible sen cambiar o zoom. Garda, pecha e volve abrir o panel para seguir traballando coa transcrición conservada.

## Separar a gravación por falantes

1. Selecciona a gravación transcrita na aplicación de escritorio. Abre **Analizar > Fala > Identificar falantes**, analiza a gravación e aplica **Transcrición con atribución de falantes** na revisión do resultado.
2. Selecciona o clip de audio ou a súa pista e escolle **Editar > Split by Speaker**. Cada falante detectado terá unha pista editable cos clips nas súas posicións orixinais na liña de tempo.
3. Activa o son das pistas das persoas que queiras escoitar. Silencia a pista orixinal para escoitar só o resultado da separación. Usa **Desfacer** para eliminar todas as pistas novas xuntas.

O editor web pode separar unha gravación que xa teña unha transcrición con atribución de falantes. Cada clip conserva o son dese segmento, incluídas as voces que se superpoñen.

## Renderizar o audio coa súa transcrición {#render-audio-with-its-transcript}

Escolle **Pistas > Mesturar e renderizar** para renderizar as pistas coas transcricións existentes. Os clips renderizados amosan o texto temporizado en **Editar > Transcript-based editing**, mesmo cando as voces se superpoñen na mestura. As transcricións quedan asociadas aos clips cando gardas e volves abrir o proxecto.

## Límites e recuperación

A transcrición e a temporización das palabras poden ser incorrectas: escoita antes de eliminar. O editor web indica que a xeración só está dispoñible na aplicación de escritorio; non descarga nin executa un modelo. A transcrición axuda na edición, pero non garante un rexistro literal. Garda unha [instantánea](/soundscaper/save-session-snapshots/) antes de facer cortes importantes no diálogo.
