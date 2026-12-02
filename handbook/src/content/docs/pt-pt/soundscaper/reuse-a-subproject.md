---
title: "Reutilizar um projecto guardado como áudio associado"
description: "Insira um projecto guardado noutro arranjo e acompanhe as edições posteriores."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"pt-PT"} -->

Insira um projecto guardado noutro arranjo e acompanhe as edições posteriores.

## Antes de começar

Na versão para desktop, guardar o projeto filho como um ficheiro `.sscape`. No navegador, guardá-lo na mesma biblioteca de projetos local. Concluir a sua mistura primeiro. Renderizar e confirmar o processamento nativo de plug-in ativo para áudio antes de usar o renderizador de subprojeto de fundo.

## Passos

1. Abrir o projeto principal. Na versão para desktop, escolher **Ficheiro > Insert subproject** e selecionar o ficheiro do projeto filho. No navegador, escolher **Ficheiro > Subprojects**, selecionar o projeto filho em **Project to insert or relink**, depois escolher **Insert subproject**.
2. A mistura publicada aparece numa nova faixa. Abrir **Ficheiro > Subprojects** para gerir o link.
3. Seleccione a ligação em **Linked subprojects** e escolha **Open subproject** para editar o subordinado. Guarde-o e regresse ao principal para ouvir o áudio actualizado.
4. Escolha **Pin current audio** para manter esta revisão ou **Make independent audio** para deixar de acompanhar o subordinado.

## Verificar o resultado

A colocação no projecto principal mantém-se quando o subordinado é actualizado. Reproduza o áudio depois da actualização e verifique o início e o fim. Uma mistura subordinada mais curta é preenchida com silêncio dentro do intervalo publicado original.

## Limites e recuperação

A duração publicada e o layout de canal permanecem fixos; inserir outra colocação para um intervalo diferente. Um ficheiro principal portátil inclui o áudio instalado, mas não o projeto filho editável. Transferir o projeto filho separadamente. Escolher **Relink to project file** na versão para desktop ou **Relink to selected project** no navegador. Links cíclicos são recusados.
