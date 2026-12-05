---
title: "Stříhat mluvený zvuk podle přepisu"
description: "Výběrem slov v časovaném přepisu přejděte na příslušný zvuk a upravte jej."
diataxis: how-to
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-6-luna","modelProvider":"codex-subagent"},"factPacketSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","model":"gpt-6","modelProvider":"codex","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"d4ef0e8a09e3b6b8e61f25241e13f68f2818448eb689afd1f3a8c455a0ba776d","targetLocale":"cs"} -->

Výběrem slov v časovaném přepisu přejděte na příslušný zvuk a upravte jej.

## Než začnete

Otevřete projekt s řečí. Vytvoření nového přepisu vyžaduje desktopovou aplikaci, kompatibilní nainstalovaný místní model a váš výslovný souhlas. Existující časovaný přepis lze použít bez nového generování.

## Postup

1. Otevřete **Úpravy > Transcript-based editing**.
2. Pokud je dostupná volba **Generate transcript**, zvolte ji a potvrďte požadavky na model a oprávnění. Počkejte na dokončení zpracování zvukových stop.
3. Kliknutím na slovo přejdete na jeho zvuk. Dvojklikem slovo vyberete a zkontrolujete zvýrazněný rozsah na časové ose.
4. Když je aktivní přepis, stisknutím **Backspace** nebo **Delete** odstraňte vybraná slova a související zvuk. Poslechněte si spojení a v případě potřeby zvolte **Zpět**.

## Kontrola výsledku

Přepis a zvuk se upraví společně a vybraná pasáž se zobrazí, aniž by se změnilo přiblížení. Projekt uložte, zavřete panel a znovu jej otevřete, chcete-li pokračovat s uloženým přepisem.

## Rozdělení nahrávky podle mluvčích

1. V aplikaci pro stolní počítače vyberte nahrávku s přepisem. Otevřete **Analyzovat > Řeč > Identifikovat mluvčí**, analyzujte nahrávku a při kontrole výsledku použijte **Přepis s přiřazením mluvčích**.
2. Vyberte zvukový klip nebo jeho stopu a zvolte **Úpravy > Split by Speaker**. Pro každého rozpoznaného mluvčího vznikne upravitelná stopa s klipy na původních místech časové osy.
3. Zrušte ztlumení stop mluvčích, které chcete slyšet. Chcete-li poslouchat jen výsledek rozdělení, ztlumte původní stopu. Příkazem **Zpět** odstraníte všechny nové stopy najednou.

Webový editor může rozdělit nahrávku, která už má přepis s přiřazenými mluvčími. Každý klip obsahuje zvuk tak, jak v daném úseku zazněl, včetně překrývajících se hlasů.

## Vykreslení zvuku s přepisem {#render-audio-with-its-transcript}

Zvolte **Stopy > Sloučit a vykreslit**, chcete-li vykreslit stopy i s jejich přepisy. Vykreslené klipy zobrazí časovaný text v **Úpravy > Transcript-based editing**, včetně překrývající se řeči v mixu. Přepisy zůstanou u vykreslených klipů po uložení a opětovném otevření projektu.

## Omezení a obnova

Přepis i časování slov mohou být chybné; před odstraněním si zvuk poslechněte. Webový editor vysvětluje, že generování je dostupné pouze v desktopové aplikaci, a model nestahuje ani nespouští. Přepis pomáhá při úpravách, ale nezaručuje doslovný záznam. Před většími střihy dialogu si uložte [snímek relace](/soundscaper/save-session-snapshots/).
