---
title: "Editar áudio falado através da transcrição"
description: "Seleccione palavras numa transcrição temporizada para navegar até ao áudio e editá-lo."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"pt-PT"} -->

Seleccione palavras numa transcrição temporizada para navegar até ao áudio e editá-lo.

## Antes de começar

Abra um projecto com fala. A geração de uma nova transcrição requer a aplicação para computador, um modelo local compatível instalado e o seu consentimento explícito. Pode utilizar uma transcrição temporizada existente sem a gerar novamente.

## Passos

1. Abra **Editar > Transcript-based editing**.
2. Quando disponível, escolha **Generate transcript** e siga as indicações relativas ao modelo e às permissões. Aguarde que as faixas de áudio terminem o processamento.
3. Clique numa palavra para navegar até ao áudio correspondente. Faça duplo clique numa palavra para a seleccionar e verifique o intervalo realçado na linha temporal.
4. Com o foco na transcrição, prima **Backspace** ou **Eliminar** para remover as palavras seleccionadas e o áudio associado. Ouça a junção e utilize **Desfazer** se necessário.

## Verificar o resultado

A transcrição e a edição de áudio são feitas em conjunto, e o trecho seleccionado fica visível sem alterar a ampliação. Guarde, feche e volte a abrir o painel para continuar a trabalhar com a transcrição mantida.

## Separar a gravação por orador

1. Seleccione a gravação transcrita na aplicação de computador. Abra **Analisar > Fala > Identificar oradores**, analise a gravação e aplique **Transcrição com atribuição** na revisão do resultado.
2. Seleccione o clipe de áudio ou a respectiva faixa e escolha **Editar > Split by Speaker**. Cada orador detectado recebe uma faixa editável com clipes nas posições originais da linha temporal.
3. Reactive o som das faixas dos oradores que quer ouvir. Silencie a faixa original para ouvir apenas o resultado da separação. Utilize **Desfazer** para remover todas as novas faixas de uma só vez.

O editor Web pode separar uma gravação que já tenha uma transcrição com atribuição de oradores. Cada clipe mantém o som tal como foi ouvido nesse segmento, incluindo as vozes sobrepostas.

## Renderizar o áudio com a transcrição {#render-audio-with-its-transcript}

Escolha **Faixas > Misturar e Renderizar** para renderizar as faixas com as transcrições existentes. Os clipes renderizados mostram o texto sincronizado em **Editar > Transcript-based editing**, incluindo as falas que se sobrepõem na mistura. As transcrições mantêm-se associadas aos clipes renderizados quando guarda e volta a abrir o projecto.

## Limites e recuperação

A transcrição e a temporização das palavras podem estar incorrectas: ouça antes de eliminar. O editor Web explica que a geração só está disponível na versão para computador, sem descarregar ou executar um modelo. A transcrição é um apoio à edição, não um registo literal garantido. Mantenha um [instantâneo](/soundscaper/save-session-snapshots/) antes de fazer cortes de diálogo substanciais.
