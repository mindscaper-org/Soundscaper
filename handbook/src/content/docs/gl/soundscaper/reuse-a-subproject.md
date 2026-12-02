---
title: "Reutilizar un proxecto gardado como audio ligado"
description: "Insire un proxecto gardado noutro arranxo e segue as súas modificacións posteriores."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"gl"} -->

Insire un proxecto gardado noutro arranxo e segue as súas modificacións posteriores.

## Antes de comezar

En escritorio, garda o subproxecto como un ficheiro `.sscape`. No navegador, garda-o na mesma biblioteca de proxectos locais. Termina a súa mestura primeiro. Renderiza e confirma o procesamento nativo de plugin activo ao audio antes de usar o renderizador de subproxecto en segundo plano.

## Pasos

1. Abre o proxecto principal. En escritorio, escolle **Ficheiro > Insert subproject** e selecciona o ficheiro do subproxecto. No navegador, escolle **Ficheiro > Subprojects**, selecciona o subproxecto baixo **Project to insert or relink**, entón escolle **Insert subproject**.
2. A mestura publicada aparece nunha nova pista. Abre **Ficheiro > Subprojects** para xestionar o vínculo.
3. Selecciona a ligazón en **Linked subprojects** e escolle **Open subproject** para editar o fillo. Gárdao e volve ao proxecto principal para escoitar o audio actualizado.
4. Escolle **Pin current audio** para conservar esta revisión ou **Make independent audio** para deixar de seguir o fillo.

## Comprobar o resultado

A posición no proxecto principal mantense cando se actualiza o fillo. Reprodúceo despois da actualización e comproba o comezo e o final. Se a mestura do fillo é máis curta, énchese con silencio dentro do intervalo publicado orixinal.

## Límites e recuperación

A duración publicada e o deseño de canles permanecen fixos; insira outro posicionamento para un rango diferente. Un ficheiro de proxecto principal portátil inclúe o audio instalado, pero non o proxecto de subproxecto editable. Transfíreo por separado. Elixe **Relink to project file** en escritorio ou **Relink to selected project** no navegador. Os vínculos cíclicos son rexeitados.
