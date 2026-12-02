---
title: "Lire du MIDI avec un instrument"
description: "Choisissez un synthétiseur pour les notes MIDI tout en conservant l’interprétation modifiable."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gemma3:12b","modelDigest":"f4031aab637d1ffa37b42570452ae0e4fad0314754d17ded67322e4b95836f8a"},"factPacketSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"878f7ce68487fd6386c4b2268fe42db2fe6901e1c38d3ea755ff248eda3a95a8","targetLocale":"fr"} -->

Choisissez un synthétiseur pour les notes MIDI tout en conservant l’interprétation modifiable.

## Avant de commencer

Ouvrez ou importez un fichier MIDI, ou créez une piste dans Soundscaper. Les options de lecture intégrées varient selon les instruments natifs facultatifs. Les instruments sous forme de plug-ins natifs exigent l’application de bureau et le plug-in correspondant activé.

## Étapes

1. Pour créer une piste, choisissez **Menu des pistes > Ajouter une nouvelle piste > MIDI track (beta)**.
2. Ouvrez **Fenêtre > Piano roll (beta)**. Cliquez dans une zone vide de la grille pour ajouter une note. Pour supprimer une note, faites un clic droit dessus ou sélectionnez-la et appuyez sur **Delete** (Suppr). Faites glisser une barre dans la piste de vélocité pour modifier la force avec laquelle la note est jouée.
3. Choisissez **Instrument** sous **Effets** dans l’en-tête de la piste MIDI. Pour un instrument natif, ouvrez **Instrument settings** pour ajuster le son et enregistrer un préréglage.
4. Lancez la lecture, vérifiez les notes et leur maintien, puis enregistrez et rouvrez le projet.

## Vérifier le résultat

Vous devez entendre l’instrument choisi tandis que les notes restent modifiables dans le rouleau de piano. Les paramètres de l’instrument et les préréglages doivent être restaurés à la réouverture si le plug-in requis est installé.

## Exporter avec d’autres canaux MIDI

Choisissez **Fichier > Autres exportations > Export MIDI with channel mapping** pour définir le canal de sortie de chaque piste dans le fichier MIDI. La lecture dans le projet conserve les canaux déjà attribués.

## Limites et récupération

Les instruments natifs sont proposés sur les pistes MIDI, pas sur les pistes audio ordinaires. Un préréglage enregistré n’inclut ni le binaire du plug-in ni ses bibliothèques externes. Les instruments fournis sont activés par défaut dans les paquets de bureau compatibles ; d’autres instruments peuvent nécessiter le [Gestionnaire de plug-ins](/soundscaper/use-desktop-plugins/). Vérifiez la lecture et l’export sur l’ordinateur destinataire avant de compter sur le même timbre.
