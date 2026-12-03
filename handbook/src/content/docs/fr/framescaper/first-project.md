---
title: "Votre premier projet Framescaper"
description: "Importez une vidéo, effectuez un montage sur la ligne de temps et préparez la séquence pour l'exportation."
sidebar:
  order: 2
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"aya-expanse:32b","modelDigest":"1603440383bd5504dc7afd01c0407b425b988dde650a8dc1a737433baa3cd432"},"factPacketSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"83fefbe7938b1dd66b89b827a463b208e607e2c56a71d23f52ed51a29ed2d86a","targetLocale":"fr"} -->

## 1. Importer une vidéo

Sélectionnez **Fichier → Importer** et choisissez une vidéo prise en charge. La vidéo importée et son audio extrait entrent dans le Bac de projet en tant qu'élément médiatique unique et sont généralement placés sur des pistes liées adjacentes.

La vidéo originale est stockée en tant que média de projet. Les affiches et les miniatures de filmstrip sont des aperçus jetables et peuvent être régénérés.

Sur ordinateur, choisissez **Fichier > Importer CineForm en MP4** pour modifier un fichier MOV CineForm. Cela nécessite une installation externe compatible de FFmpeg, configurée dans **Édition > Préférences > Général**. Le projet enregistre une copie SDR H.264 avec l’AAC de la première piste audio, si elle existe. Le fichier MOV sélectionné reste sur le disque.

## 2. Examiner la source et la séquence

Utilisez le Moniteur source pour inspecter le matériel avant de le placer ou de l'ajuster. Utilisez l'Aperçu vidéo pour inspecter la séquence composée.

Les modifications liées de l'image et du son déplacent, divisent, rognent et étirent ensemble à moins que vous ne les déliez explicitement. Jouez à travers chaque modification pour vérifier à la fois l'image et le son.

## 3. Organiser et terminer

Utilisez les commandes d'édition de la chronologie pour les coupes et les déplacements ordinaires. Framescaper expose également des effets vidéo, de géométrie, de composition, de séquences imbriquées et de commandes multicaméra lorsque la sélection actuelle les prend en charge.

Enregistrez le projet local, puis continuez vers [l'exportation vidéo](/framescaper/video-export/).