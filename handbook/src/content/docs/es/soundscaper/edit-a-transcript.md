---
title: "Cortar el audio hablado a partir de la transcripción"
description: "Selecciona palabras en una transcripción temporizada para navegar hasta su audio y editarlo."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"es"} -->

Selecciona palabras en una transcripción temporizada para navegar hasta su audio y editarlo.

## Antes de empezar

Abre un proyecto con habla. Para generar una transcripción nueva se necesita la aplicación de escritorio, un modelo local compatible instalado y tu consentimiento explícito. Puedes usar una transcripción temporizada existente sin generarla otra vez.

## Pasos

1. Abre **Editar > Transcript-based editing**.
2. Cuando esté disponible, elige **Generate transcript** y sigue las indicaciones sobre el modelo y los permisos. Espera a que terminen de procesarse las pistas de audio.
3. Haz clic en una palabra para ir a su audio. Haz doble clic para seleccionarla y comprueba el intervalo resaltado en la línea de tiempo.
4. Con el foco en la transcripción, pulsa **Backspace** o **Eliminar** para eliminar las palabras seleccionadas y el audio asociado. Escucha la unión y usa **Deshacer** si hace falta.

## Comprobar el resultado

La transcripción y la edición de audio cambian a la vez; el pasaje seleccionado se hace visible sin modificar el zoom. Guarda, cierra y vuelve a abrir el panel para seguir trabajando con la transcripción conservada.

## Separar la grabación por hablante

1. Selecciona la grabación transcrita en la aplicación de escritorio. Abre **Analizar > Voz > Identificar hablantes**, analiza la grabación y aplica **Transcripción con atribución** al revisar el resultado.
2. Selecciona el clip de audio o su pista y elige **Editar > Split by Speaker**. Cada hablante detectado obtiene una pista editable con los clips en sus posiciones originales de la línea de tiempo.
3. Anula el silencio de las pistas de los hablantes que quieras oír. Silencia la pista original para escuchar solo el resultado de la separación. Usa **Deshacer** para eliminar todas las pistas nuevas a la vez.

El editor web puede separar una grabación que ya tenga una transcripción con atribución. Cada clip contiene el audio tal como se oye en ese segmento, incluidas las voces que se solapan.

## Renderizar audio con su transcripción {#render-audio-with-its-transcript}

Elige **Menú de pistas > Mezclar y renderizar** para renderizar las pistas con sus transcripciones existentes. Los clips renderizados muestran el texto sincronizado en **Editar > Transcript-based editing**, incluso si hay voces simultáneas en la mezcla. Las transcripciones siguen asociadas a los clips al guardar y volver a abrir el proyecto.

## Límites y recuperación

La transcripción y la temporización de las palabras pueden ser incorrectas: escucha antes de borrar. El editor web explica que la generación solo está disponible en la aplicación de escritorio y no descarga ni ejecuta un modelo. La transcripción ayuda a editar, pero no garantiza un registro literal. Guarda una [instantánea](/soundscaper/save-session-snapshots/) antes de hacer cortes importantes en un diálogo.
