---
title: "Reutilizar um projeto salvo como áudio vinculado"
description: "Insira um projeto salvo em outro arranjo e acompanhe as edições feitas nele depois."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"pt-BR"} -->

Insira um projeto salvo em outro arranjo e acompanhe as edições feitas nele depois.

## Antes de começar

Na área de trabalho, salve o projeto filho como um arquivo `.sscape`. No navegador, salve-o na mesma biblioteca de projetos local. Finalize sua mixagem primeiro. Renderize e comprometa o processamento nativo do plug-in ativo para áudio antes de usar o renderizador de subprojeto em segundo plano.

## Etapas

1. Abra o projeto pai. Na área de trabalho, escolha **Arquivo > Insert subproject** e selecione o arquivo do projeto filho. No navegador, escolha **Arquivo > Subprojects**, selecione o filho em **Project to insert or relink**, em seguida, escolha **Insert subproject**.
2. A mixagem publicada aparece em uma nova faixa. Abra **Arquivo > Subprojects** para gerenciar o link.
3. Selecione o vínculo em **Linked subprojects** e escolha **Open subproject** para editar o filho. Salve-o e volte ao pai para ouvir o áudio atualizado.
4. Escolha **Pin current audio** para manter esta revisão ou **Make independent audio** para parar de acompanhar o filho.

## Verifique o resultado

A posição do pai permanece a mesma quando o filho é atualizado. Reproduza o áudio depois da atualização e verifique o início e o fim. Uma mixagem filha mais curta recebe silêncio até o limite publicado original.

## Limites e recuperação

A duração publicada e o layout do canal permanecem fixos; insira outro posicionamento para um intervalo diferente. Um arquivo pai portátil inclui o áudio instalado, mas não o projeto filho editável. Transfira o filho separadamente. Escolha **Relink to project file** na área de trabalho ou **Relink to selected project** no navegador. Links cíclicos são recusados.
