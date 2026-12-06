---
title: "Editar áudio falado pela transcrição"
description: "Selecione palavras em uma transcrição cronometrada para navegar até o áudio e editá-lo."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"pt-BR"} -->

Selecione palavras em uma transcrição cronometrada para navegar até o áudio e editá-lo.

## Antes de começar

Abra um projeto com fala. A geração de uma nova transcrição exige o aplicativo para desktop, um modelo local compatível instalado e seu consentimento explícito. Uma transcrição existente com marcações de tempo pode ser usada sem gerá-la novamente.

## Etapas

1. Abra **Editar > Transcript-based editing**.
2. Quando disponível, escolha **Generate transcript** e siga as solicitações de modelo e permissão. Aguarde até que as faixas de áudio terminem de processar.
3. Clique em uma palavra para navegar até o áudio dela. Clique duas vezes para selecioná-la e confira o intervalo destacado na linha do tempo.
4. Com o foco na transcrição, pressione **Backspace** ou **Excluir** para remover as palavras selecionadas e o áudio associado. Ouça a emenda e use **Desfazer** se necessário.

## Verifique o resultado

A transcrição e o áudio são editados juntos; o trecho selecionado fica visível sem alterar o zoom. Salve, feche e reabra o painel para continuar trabalhando com a transcrição mantida.

## Separar a gravação por falante

1. Selecione a gravação transcrita no aplicativo para desktop. Abra **Analisar > Fala > Identificar Oradores**, analise a gravação e aplique **Transcrição com atribuição** na revisão do resultado.
2. Selecione o clipe de áudio ou a faixa dele e escolha **Editar > Split by Speaker**. Cada falante detectado recebe uma faixa editável com clipes nas posições originais da linha do tempo.
3. Reative o som das faixas dos falantes que você quer ouvir. Silencie a faixa original para ouvir só o resultado da separação. Use **Desfazer** para remover todas as faixas novas de uma vez.

O editor web pode separar uma gravação que já tenha uma transcrição com atribuição de falantes. Cada clipe mantém o áudio como ele é ouvido naquele trecho, incluindo as vozes que se sobrepõem.

## Renderizar o áudio com a transcrição {#render-audio-with-its-transcript}

Escolha **Faixas > Mixar e renderizar** para renderizar as faixas com as transcrições existentes. Os clipes renderizados mostram o texto sincronizado em **Editar > Transcript-based editing**, inclusive quando há falas sobrepostas na mixagem. As transcrições ficam vinculadas aos clipes renderizados quando você salva e reabre o projeto.

## Limites e recuperação

A transcrição e o tempo das palavras podem estar errados: ouça antes de excluir. O editor web informa que a geração está disponível apenas no desktop; ele não baixa nem executa um modelo. A transcrição é um recurso de edição, não um registro literal garantido. Mantenha um [instantâneo](/soundscaper/save-session-snapshots/) antes de fazer cortes extensos no diálogo.
