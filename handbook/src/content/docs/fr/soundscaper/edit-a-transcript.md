---
title: "Couper l’audio parlé depuis sa transcription"
description: "Sélectionnez les mots d’une transcription minutée pour parcourir et monter l’audio correspondant."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"fr"} -->

Sélectionnez les mots d’une transcription minutée pour parcourir et monter l’audio correspondant.

## Avant de commencer

Ouvrez un projet contenant des paroles. La génération d’une nouvelle transcription exige l’application de bureau, un modèle local compatible installé et votre consentement explicite. Une transcription déjà minutée peut être utilisée sans la générer de nouveau.

## Étapes

1. Ouvrez **Édition > Transcript-based editing**.
2. Si l’option est disponible, choisissez **Generate transcript**, puis suivez les demandes concernant le modèle et les autorisations. Attendez que le traitement des pistes audio se termine.
3. Cliquez sur un mot pour accéder à son audio. Double-cliquez sur un mot pour le sélectionner, puis vérifiez la plage surlignée dans la timeline.
4. Lorsque la transcription est active, appuyez sur **Backspace** ou **Supprimer** pour supprimer les mots sélectionnés et l’audio associé. Écoutez la jonction et utilisez **Annuler** si nécessaire.

## Vérifier le résultat

La transcription et le montage audio sont synchronisés ; le passage sélectionné devient visible sans modifier le zoom. Enregistrez le projet, fermez le panneau puis rouvrez-le pour continuer à travailler sur la transcription conservée.

## Séparer l’enregistrement par intervenant

1. Sélectionnez l’enregistrement transcrit dans l’application de bureau. Ouvrez **Analyser > Parole > Identification des intervenants**, analysez l’enregistrement, puis appliquez **Transcription attribuée** depuis la fenêtre de vérification du résultat.
2. Sélectionnez le clip audio ou sa piste, puis choisissez **Édition > Split by Speaker**. Chaque intervenant détecté dispose d’une piste modifiable dont les clips restent à leur position d’origine dans la timeline.
3. Réactivez le son des pistes des intervenants que vous souhaitez entendre. Coupez le son de la piste d’origine pour écouter uniquement le résultat de la séparation. Utilisez **Annuler** pour supprimer toutes les nouvelles pistes à la fois.

L’éditeur web peut séparer un enregistrement qui possède déjà une transcription attribuée. Chaque clip contient le son tel qu’il était audible dans le segment correspondant, y compris les voix qui se chevauchent.

## Effectuer le rendu audio avec la transcription {#render-audio-with-its-transcript}

Choisissez **Menu des pistes > Mixage & Rendu** pour effectuer le rendu des pistes avec leurs transcriptions existantes. Les clips rendus affichent le texte synchronisé dans **Édition > Transcript-based editing**, y compris les paroles qui se chevauchent dans un mixage. Les transcriptions restent associées aux clips rendus après l’enregistrement et la réouverture du projet.

## Limites et récupération

La transcription et le minutage des mots peuvent être erronés : écoutez avant de supprimer. Dans l’éditeur Web, un message indique que la génération est réservée à l’application de bureau ; aucun modèle n’est téléchargé ou exécuté. La transcription est une aide au montage, pas un compte rendu mot à mot garanti. Conservez un [instantané](/soundscaper/save-session-snapshots/) avant les coupes importantes dans un dialogue.
