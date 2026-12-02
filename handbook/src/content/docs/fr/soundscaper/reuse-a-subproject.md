---
title: "Réutiliser un projet enregistré comme audio lié"
description: "Insérez un projet enregistré dans un autre arrangement et suivez ses modifications ultérieures."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"9f5647bcb9f4fb49517255d8aa1cde239dbb6f4f7cae1a76941c1c157d41f6ac","targetLocale":"fr"} -->

Insérez un projet enregistré dans un autre arrangement et suivez ses modifications ultérieures.

## Avant de commencer

Dans l’application de bureau, enregistrez le projet enfant dans un fichier `.sscape`. Dans le navigateur, enregistrez-le dans la même bibliothèque locale de projets. Terminez d’abord son mixage. Rendez et appliquez les traitements des plug-ins natifs actifs à l’audio avant de lancer le rendu du sous-projet en arrière-plan.

## Étapes

1. Ouvrez le projet parent. Sur ordinateur, choisissez **Fichier > Insert subproject** et sélectionnez le fichier du projet enfant. Dans le navigateur, choisissez **Fichier > Subprojects**, sélectionnez l'enfant sous **Project to insert or relink**, puis choisissez **Insert subproject**.
2. Le mix publié apparaît sur une nouvelle piste. Ouvrez **Fichier > Subprojects** pour gérer le lien.
3. Sélectionnez le lien dans **Linked subprojects**, puis choisissez **Open subproject** pour modifier l’enfant. Enregistrez-le, puis revenez au parent pour écouter l’audio actualisé.
4. Choisissez **Pin current audio** pour conserver cette version ou **Make independent audio** pour cesser de suivre le projet enfant.

## Vérifier le résultat

La position du parent reste fixe lorsque l’enfant est actualisé. Après l’actualisation, écoutez le passage et vérifiez son début et sa fin. Si le mix de l’enfant est plus court, du silence complète la plage publiée initiale.

## Limites et récupération

La durée publiée et la configuration des canaux restent fixes. Ajoutez un autre placement pour utiliser une plage différente. Le fichier portable du projet parent contient l’audio intégré. Transférez le projet enfant modifiable séparément. Choisissez **Relink to project file** dans l’application de bureau ou **Relink to selected project** dans le navigateur. Les liens cycliques sont refusés.
