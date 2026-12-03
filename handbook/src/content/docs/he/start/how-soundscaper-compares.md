---
title: "השוואת Soundscaper"
description: "השוו בין Soundscaper Web ו-Desktop לבין Audacity 4 ו-Adobe Audition בהקלטה, עריכה, מיקס, מסירה והחלפה."
sidebar:
  order: 3
---
<!-- docs-ai-provenance: {"basedOnProvenance":{"model":"gpt-5.6-luna"},"factPacketSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","model":"gpt-6-luna","modelProvider":"codex-subagent","operation":"translate","promptVersion":"docs-translate-v1","schemaVersion":1,"sourceLocale":"en","sourceSha256":"40b04dc035c478e31f5993fb39598506f3eb95c39c7e3a1ec2696a05cef304b5","targetLocale":"he"} -->

Soundscaper מממש מחדש את Audacity 4 באינטרנט ומוסיף לו שכבת הפקה. Adobe Audition הוא כלי הפוסט-פרודקשן המסחרי ששניהם נמדדים מולו בדרך כלל. עמוד זה משווה בין Soundscaper Web ו-Desktop,‏ Audacity 4 ו-Audition כדי להראות איזו מהדורה כבר מבצעת את העבודה הדרושה לכם.

## כיצד לקרוא בדף זה

כל תא מתחיל בסמל צבעוני ולאחריו פירוט ההסבר:

- <span class="verdict verdict--yes" role="img" aria-label="Supported">+</span> — נתמך או חל
- <span class="verdict verdict--partial" role="img" aria-label="Limited">~</span> — היקף מוגבל, תלוי פלטפורמה או דורש מעקף
- <span class="verdict verdict--no" role="img" aria-label="Unavailable">/</span> — אינו זמין או אינו חל

קראו את ההערות לצד הסמלים. התקנה של תוסף, מודל או קודק אופציונלי אינה הופכת לבדה יכולת נתמכת ב-Desktop למוגבלת; ההערה מציינת מה נדרש להתקין. ל-Web ול-Desktop יש עמודות נפרדות, ולכן מגבלת דפדפן אינה מפחיתה את דירוג Desktop.

השורות מתארות יכולות, ולא פקודות תפריט. לרשימת הפקודות המדויקת ראו [פקודות וקיצורי מקשים](/reference/generated/commands/), ולמה שכל מוצר מאפשר ראו
[יכולות המוצר](/reference/generated/product-capabilities/).

### מאיפה נובעות טענות אלו

- שורות **Soundscaper** מבוססות על מאגר זה: פרופילי יכולות המוצר, מניפסט פעולות בזמן ריצה, מרשם פורמטי הייצוא ושערי קודקים לדפדפן ולשולחן העבודה.
  CI של המאגר או אריזת היעד יוצרים מטענים מקוריים ליעדי Desktop. חבילה מאפשרת יכולת רק לאחר הכנה ואימות של התוצאה התואמת המדויקת; השורות מציינות מתי המטען עדיין נדרש.
- שורות **Audacity 4** מתחילות במלאי upstream המקובע במאגר זה, גרסה `4.0.0` ב-commit‏ `4c177d43`, וכוללות שינויים גלויים למשתמש עד [הגרסה הרשמית `4.0.1`](https://github.com/audacity/audacity/blob/Audacity-4.0.1/CHANGELOG.txt) ב-commit‏ `d82386ce`. יכולת ש-upstream רושם אך משאיר מושבתת או מעיר מחוץ לתפריט מתועדת בהתאם. אם יכולת אינה מופיעה במלאי שנבדק או בהערות הגרסה, מצוין שאינה נמצאת שם ולא שהיא נעדרת לצמיתות. ציור דגימות, מעטפות הגבר קליפ וייבוא פרויקטים ישנים מתועדים גם ב[יומן השינויים הרשמי של 4.0](https://www.audacityteam.org/changelog/) וב[מדריך הגבר הקליפ](https://www.audacityteam.org/manual/clips/clip-gain/).
- שורות **Audition** נובעות מהתיעוד שפורסם על ידי Adobe לגרסה הנוכחית. הן אינן מאומתות מול בנייה פעילה.

## פלטפורמה ומונחים

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| רישיון | + — AGPL-3.0-only | + — AGPL-3.0-only | + — GPL, קוד פתוח | / — קנייני וסגור |
| עלות | + — חינם | + — חינם | + — חינם | / — מנוי Creative Cloud |
| רץ בדפדפן | + — Chromium, Firefox, ו-WebKit | / — יישום ארוז | / — שולחן עבודה בלבד | / — שולחן עבודה בלבד |
| בניית שולחן עבודה | / — השתמשו במהדורת הדפדפן | + — Windows ו-Linux על x64 ו-ARM64, macOS על ARM64 | + — Windows (מתקין או נייד), macOS ו-Linux | ~ — Windows ו-macOS, ללא Linux |
| עובד ללא חשבון | + — אין חשבון | + — אין חשבון | + — התחברות רק עבור audio.com | / — נדרש מנוי מחובר |
| אחסון פרויקטים בענן | / — מושמט עקב עיצוב local-first | / — מושמט עקב עיצוב local-first | + — שמירה ושיתוף דרך audio.com | ~ — קבצי Creative Cloud, סשנים אינם מסונכרנים |
| דרישות מערכת | + — רץ בכל מקום שדפדפן עדכני רץ | + — Windows, Linux או macOS בארכיטקטורות שולחן העבודה הנתמכות | ~ — הועלו באופן משמעותי לעומת Audacity 3 | ~ — מחשב עבודה מקצועי |

## מודל פרויקט וסשן

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| פורמט פרויקט נייטיבי | + — `.sscape`, ארכיון נייד ללא אובדן | + — `.sscape`, ארכיון נייד ללא אובדן | + — `.aup4` | + — `.sesx` |
| פתיחת פרויקטים של Audacity | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP3 ו-AUP4 | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP3 ו-AUP4 | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP4 ללא ייצוא AUP3 | / |
| ציר זמן לקליפים ללא הרס | + | + | + | + — עורך רב-ערוצי |
| עורך קובץ יחיד ייעודי | + — עורך צורת גל המקור במאפייני הקליפ | + — עורך צורת גל המקור במאפייני הקליפ | ~ — עריכות מיושמות במקום בציר הזמן | + — עורך גל קול |
| תוכן מונו וסטריאו בערוץ אחד | + — ערוץ מחזיק באחד מהם | + — ערוץ מחזיק באחד מהם | / — ערוץ הוא מונו או סטריאו | / — פורמט ערוץ קבוע לכל ערוץ |
| תיקיות ערוצים מקוננות | + — בכל עומק, ניתן לבטל, עם הולכה | + — בכל עומק, ניתן לבטל, עם הולכה | / | ~ — רק בסיסי submix, ללא ערוצי תיקיות |
| תיקיית פרויקט | + — מארגנת קבצים ומשמשת גם כלוח דביקה | + — מארגנת קבצים ומשמשת גם כלוח דביקה | / | ~ — לוח הקבצים מציג קבצים פתוחים |
| שמירה אוטומטית והחלמה מפגיעה | + — שמירה אוטומטית, נעילות וסביבות החלמה | + — שמירה אוטומטית, נעילות וסביבות החלמה | + | + |
| סימנים ואזורים ממוזוהים | + — ברמה הראשונה, עם ניווט והתנהגות ripple | + — ברמה הראשונה, עם ניווט והתנהגות ripple | ~ — ערוצי תוויות | + — סימנים וטווחים |
| מפות קצב וחתימה | + — מפות מסודרות המפורשות בדיוק דגימה | + — מפות מסודרות המפורשות בדיוק דגימה | ~ — קצב וחתימה אחדים לפרויקט | ~ — קצב אחד לסשן |

## הקלטה

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| הקלטה רב-ערוצית | + — כמה מקורות בו-זמנית | + — כמה מקורות בו-זמנית | ~ — מכשיר קלטת אחד בכל פעם | + — ממשקי multi-input ו-multichannel |
| קול מיקרופון וקול שולחן עבודה יחד | ~ — מובנה במקום שבו הדפדפן ומערכת ההפעלה חושפים את שמע התצוגה | + — מיקרופון ולולאת שמע של שולחן העבודה ב-Windows; במערכות אחרות משתמשים בכניסת לולאת שמע | / | ~ — דורש מכשיר loopback של מערכת ההפעלה |
| הקלטה מתוזמנת | + | + | + | / |
| הקלטה מופעלת על ידי קול | + — עם סף הגדרה | + — עם סף הגדרה | + — עם סף הגדרה | / |
| ספירה לפני ההקלטה | + — מודע למפת קצב, מטפל במטרה מורכבת | + — מודע למפת קצב, מטפל במטרה מורכבת | ~ — הקלטת lead-in | ~ — pre-roll כחלק מ-punch and roll |
| הקלטה ב-punch | + — עסקה אחת, לכידה ברירת מחדל והולכה | + — עסקה אחת, לכידה ברירת מחדל והולכה | / | + — punch and roll |
| הקלטה בלולאה לתוך לקחים | + — מסלול אחד לכל מעבר, מוסיף לאותה קבוצה | + — מסלול אחד לכל מעבר, מוסיף לאותה קבוצה | / | ~ — לקחים על קליפ אחד, נבחרים מרשימה |
| Comping של לקחים | + — האזנה, קידום, עריכת אזורים של comp, שטוחה כעריכה אחת ניתנת לבטול | + — האזנה, קידום, עריכת אזורים של comp, שטוחה כעריכה אחת ניתנת לבטול | / | / — אין עורך comp |
| ניטור ומדידת קלט | + | + | + | + |

## עריכת ציר זמן

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| וריאנטים של עריכת Ripple | + — לכל קליפ, לכל מסלול ולכל המסלולים, בחיתוך ובמחיקה | + — לכל קליפ, לכל מסלול ולכל המסלולים, בחיתוך ובמחיקה | + — שלושת הוריאנטים האלה, בחיתוך ובמחיקה | ~ — מחיקת ripple על בחירה או על רווח |
| פיצול, חיבור ופיצול בשקט | + | + | + | ~ — פיצול וחתוך, ללא חיבור קליפים |
| קבוצות קליפים | + | + | + | + |
| עוצמת קליפ | + | + | + | + |
| גובה ומהירות לכל קליפ | + — התאמה, רינדור או איפוס | + — התאמה, רינדור או איפוס | + — התאמה, רינדור או איפוס | ~ — מתיחה נשארת ניתנת לעריכה, גובה הוא אפקט |
| מעקב אחר שינויי קצב | + — הקליפים מתמתחים כאשר המפה זזה | + — הקליפים מתמתחים כאשר המפה זזה | + | / |
| קוונטיזציה מודעת לפעימות ו-groove | + — מפות warp עם עוצמת groove מתכווננת | + — מפות warp עם עוצמת groove מתכווננת | / | / |
| צמידה למעברי אפס | + | + | + | + |
| ציור ברמת דגימה | + | + | + — זמין בהגדלה עד לדגימות בודדות | + — בעורך הגל האקוסטי |
| עריכה במקלדת בלבד | + — לכל אבן בניין עריכה יש פעולת ניווט | + — לכל אבן בניין עריכה יש פעולת ניווט | + — אפשר לנווט במקלדת בפעולות העריכה, בציר הזמן ובסרגלים האנכיים של הרצועות | ~ — קיצורי מקלדת נרחבים, חלק מהלוחות דורשים עכבר |

## עבודה ספקטרלית ושחזור

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| תצוגת ספקטרוגרם | + — עם הגדרות לכל מסלול | + — עם הגדרות לכל מסלול | + — עם הגדרות לכל מסלול | + — תצוגות תדר וגובה |
| בחירה מוגבלת בתדר | + | + | + | + — marquee ו-lasso |
| מברשת ספקטרלית | + | + | + | + — מברשת ציור וריפוי נקודתי |
| מחיקה או הגברת אזור ספקטרלי | + — שניהם כפעולות ישירות | + — שניהם כפעולות ישירות | + — שניהם כפעולות ישירות | ~ — יישום אפקט על הבחירה |
| תיקון נזק קצר | + — Repair | + — Repair | + — Repair | + — Auto Heal ו-Spot Healing Brush |
| הפחתת רעש רחב-סרט | + — עם פרופיל שנלכד | + — עם פרופיל שנלכד | + — עם פרופיל שנלכד | + — Noise Reduction, Adaptive Noise Reduction, DeNoise |
| הסרת הד | / — סיוע ב-Desktop בלבד | + — Reduce Reverb לאחר התקנת מודל ומנוע אופציונליים | / | + — DeReverb |
| כלים לטקטוק, גלגול וסיבילנס | ~ — הסרת נקישות ו-De-esser; אין מסיר זמזום ייעודי | ~ — הסרת נקישות ו-De-esser; אין מסיר זמזום ייעודי | ~ — רק Click Removal | + — DeClicker, DeHummer, DeEsser, Click/Pop Eliminator |
| לוח אבחון | ~ — Find Clipping כמנתח | ~ — Find Clipping כמנתח | ~ — Find Clipping כמנתח | + — אבחון עם תיקון לכל בעיה |

## אפקטים ותוספים

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| סוּיט אפקטים מובנה | + — אפקטים שמקורם ב-Audacity, תוספי Nyquist כלולים ואפקטים מקוריים כגון Bitcrusher ו-De-esser | + — אפקטים שמקורם ב-Audacity, תוספי Nyquist כלולים ואפקטים מקוריים כגון Bitcrusher ו-De-esser | + — 30 אפקטים מובנים בגרסה המקובעת | + — כחמישים, כולל דינמיקה רב-תדרית |
| מדף אפקטים בזמן אמת לכל מסלול | + — סט בזמן אמת רחב יותר מהעליון | + — סט בזמן אמת רחב יותר מהעליון | + | + — שש עשרה חלונות לכל קליפ, מסלול ומאסטר |
| EQ פרמטרי | + — EQ פרמטרי חדש עם פסים אוטומטיים | + — EQ פרמטרי חדש עם פסים אוטומטיים | ~ — Filter Curve ו-Graphic EQ | + — מסננים פרמטריים, גרפיים ו-FFT |
| קיצורי אפקטים | + — יישום, שמירה, ייבוא, ייצוא | + — יישום, שמירה, ייבוא, ייצוא | + — יישום, שמירה, ייבוא, ייצוא | + |
| מקרו ושרשראות batch | + — ספריית מקרו שמורה עם תבניות | + — ספריית מקרו שמורה עם תבניות | / — הגרסה הקבועה מתייגת את תפריט Macros כהערה | + — Favorites ו-Batch Process |
| פורמטי תוספים של צד שלישי | / — תוספים מקוריים דורשים Desktop | + — VST3, CLAP, AU, LV2, Linux LADSPA ו-Vamp; תלויי פלטפורמה, בהסכמה ובבידוד | + — VST3, AU, LV2 ו-Nyquist, עם מנהל תוספים | ~ — VST3, ו-AU ב-macOS, אין CLAP או LV2 |
| תסריטי Nyquist | + — תוספים מובנים והממשק של Nyquist | + — תוספים מובנים והממשק של Nyquist | + — תוספים מובנים והממשק של Nyquist | / |
| חבילות אפקטים מבודדות | ~ — חבילות WebAssembly שעברו בדיקה, אחת מוציאה ואחרות מוגדרות | ~ — חבילות WebAssembly שעברו בדיקה, אחת מוציאה ואחרות מוגדרות | / | / |
| כלי נגינה וירטואליים | / | / | / | / |

## ערבוב, הולכה ואוטומציה

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| מערבב עם פסי ערוצים | + | + | ~ — בקרות מסלול ומסלול מאסטר | + |
| בוסים ותת-ערבובים | + — מקוננים, עם אימות מחזורי | + — מקוננים, עם אימות מחזורי | / | + — מסלולי bus |
| שידורים (Sends) | + — לפני ואחרי פידר, הקצאות מרובות | + — לפני ואחרי פידר, הקצאות מרובות | / | + — לפני ואחרי פידר |
| קבוצות VCA | + | + | / | / |
| קלט Sidechain | + | + | / | + — דרך שידורים |
| ערבובי Cue וחדר בקרה | + | + | / | / |
| פיצוי השהיית תוספים | + — ניגון, ניטור, בוסים, sidechains, רנדר וקיפאון | + — ניגון, ניטור, בוסים, sidechains, רנדר וקיפאון | ~ — לא חשוף במקורות הקבועים | + |
| מסלולי אוטומציה | + — רמה, פאן, השתקה, שידורים, בוסים ופרמטרי תוספים | + — רמה, פאן, השתקה, שידורים, בוסים ופרמטרי תוספים | ~ — מעטפות הגבר קליפ; אין ערוצי אוטומציה לרצועה או לאפקט | + — רמה, פאן ופרמטרי אפקטים |
| מצבי אוטומציה | + — קריאה, חיתוך, מגע, נעילה וכתיבה | + — קריאה, חיתוך, מגע, נעילה וכתיבה | / | ~ — קריאה, כתיבה, נעילה ומגע, אין חיתוך |
| צורות עקומות | + — קו, החזקה ועקומה | + — קו, החזקה ועקומה | ~ — מעטפות הגבר קליפ בלבד | + — לינארי ו-spline |
| קיפאון מסלול | + — קיפאון, ביטול קיפאון וסיום ללא אובדן מצב | + — קיפאון, ביטול קיפאון וסיום ללא אובדן מצב | / | ~ — bounce למסלול חדש |

## מדידה וניתוח

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| מד עוצמת קול | + — בסגנון EBU R 128, עם היסטוריה | + — בסגנון EBU R 128, עם היסטוריה | / — אפקט Normalization של עוצמת קול אך ללא מד | + — Loudness Radar לפי ITU-R BS.1770 |
| מד פאזה וקורלציה | + | + | / | + — מד פאזה וניתוח |
| מדידת סאונד | + | + | / | ~ — עד 5.1 |
| גרף ספקטרום | + — Plot Spectrum | + — Plot Spectrum | ~ — רשום, אך בגרסה הקבועה הוא מוצא מהתפריט Analyze | + — Frequency Analysis |
| חיתוך ו-RMS בגל הקול | + — מתגים בפרויקט עם עקיפות RMS לכל רצועה | + — מתגים בפרויקט עם עקיפות RMS לכל רצועה | + — שניהם, מוחלפים לפי פרויקט | ~ — אינדיקטורים לחיתוך, RMS בסטטיסטיקות אמפליטודה |
| ניגודיות להבנת דיבור | + — מנתח ניגודיות | + — מנתח ניגודיות | ~ — רשום, אך בגרסה הקבועה הוא מוצא מהתפריט Analyze | / |

ב-Soundscaper, פתחו ברצועה את תפריט **תצוגת רצועה** כדי להפעיל או לכבות **חצי גל** או **הצגת RMS בצורת הגל**. תצוגת ברירת המחדל, תדרי חיתוך של שלושה תחומים והגדרות הספקטרוגרמה נמצאים תחת **עריכה → העדפות → תצוגת רצועה**.

## ערוצים ואודיו טבולתי

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ערוצים לכל קובץ | + — עד 32 לפורמטי PCM | + — עד 32 לפורמטי PCM | ~ — רצועות מונו וסטריאו | + — עד 32 בעורך הגל הקול |
| ערבוב סאונד | + — מיטות עד 7.1.4 | + — מיטות עד 7.1.4 | / | ~ — עד 5.1 |
| אודיו מבוסס אובייקטים | + — אובייקטים לצד מיטות | + — אובייקטים לצד מיטות | / | / |
| יצירה ו-Hoover של ADM | + — BW64/ADM עם בדיקות התאמה | + — BW64/ADM עם בדיקות התאמה | / | / |
| רינדור בינאורלי | + — מודל בינאורלי מוגדר | + — מודל בינאורלי מוגדר | / | ~ — binauraliser עבור אמביוניקס |
| אמביוניקס | / | / | / | + — סדרה ראשונה, עם VR panner |

## תמיכה בפורמטים של קבצים {#file-format-support}

`+` מציין ייבוא וייצוא. `~` מציין ייבוא בלבד או ייצוא בלבד. יש לרחף כדי לראות את הכיוון, מגבלות המקודד וכל תוכנה נוספת שנדרשת.
`/` פירושו שאינו זמין בתהליכי העבודה שנבדקו. `?` פירושו שהמקודד או המכולה המדויקים עדיין לא אומתו.

| פורמט | Soundscaper<br>Web | Soundscaper<br>Desktop | Audacity<br>4.0.2 | Audition<br>27.0 | Ardour<br>9.10 | REAPER<br>7.86 | Hindenburg<br>Pro 2 | Pro Tools<br>Studio 2026.11.1 | SoundCraft<br>0.20.1 | FL Studio<br>2026 | Ableton Live<br>13 Suite (beta 26) | Bitwig Studio<br>6.1 | Apple Logic Pro<br>13.0 for Mac | Cubase Pro<br>16.0.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WAV | + | + | + | + | + | + | + | + | + | + | + | + | + | + |
| AIFF | + | + | + | + | + | + | + | + | + | ~ — Edison | + | ~ — ייבוא | + | + |
| Sound Designer II (SD2) | / | / | / | ~ — ייבוא | ~ — ייבוא ב־macOS | + — :: קריאה וכתיבה תלויות בפלטפורמה ובמטא־נתונים של הקובץ. | / | ~ — ייבוא ב־macOS | / | / | ~ — ייבוא ב־macOS | / | ? — SD2 | / |
| BWF | + | + | ~ — ייבוא :: קורא שמע BWF. ייצוא WAV רגיל אינו כותב מטא־נתוני שידור. | + | + — :: קובצי הבינארי הרשמיים קוראים BWF ויכולים לכתוב מטא־נתוני שידור בייצוא WAV. | + | + | + | + — :: בבאונס WAV נכללת הפניה לזמן של Broadcast Wave. | / | + — :: מייבא ומייצא Broadcast Wave, כולל קובצי שמע גדולים. | / | + | + |
| RF64 | + | + | + — :: זמין דרך קבצים לא דחוסים אחרים. | + | ~ — ייבוא :: רישום ייצוא השמע שנבדק כולל WAV ו־W64. Ardour יכול גם להקליט ל־RF64. | + | / | + | + | / | + — :: מייבא ומייצא קובצי שמע מעל 4 GB, כולל RF64. | / | / — :: חלופות CAF / ADM. באונס PCM רגיל אינו מתעד פלט RF64 כללי. | + |
| BW64 | + | + | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | / | / | + | / | ~ — ייבוא :: קלט BW64 כללי נתמך. ל־ADM BWF יש שורה נפרדת. | ~ — ייבוא :: פלט של קבצים גדולים משתמש ב־RF64. | / | / | / | / — :: ADM BWF מכוסה בנפרד. | / — :: ADM BWF מכוסה בנפרד. |
| ADM BWF | + | + | / | / | / | / — תוספים חיצוניים | / | + — :: ייבוא וייצוא של מאסטר Dolby Atmos ADM. | / | / | / | / | + — ADM BWF64 | + — ADM export |
| FLAC | + | + | + | + | + | + | + | / | + | + | + | + | ~ — ייבוא | + |
| WavPack | + | + | + | / | / | + | / | / | / | + — Edison :: FL Studio קורא WavPack ומייצא אותו מעורך Edison הכלול. | / | / | / | / |
| MP2 | + | + | + | + | / | ~ — ייבוא :: רשימת הפורמטים שנבדקה מתעדת קריאת MP2. | + | / | ~ — ייבוא | / | / | / | / | ~ — ייבוא |
| MP3 | + | + | + | + | + — :: הקבצים הבינאריים הרשמיים כוללים תמיכה בקידוד; גרסאות מקור/הפצה תלויות בתצורת libsndfile או FFmpeg. | + | + | + | ~ — ייבוא | + | + — 320 kbps CBR | + | + | + |
| Opus | + | + | + | / | + — :: ייצוא Ogg Opus מופעל בקבצים הבינאריים הרשמיים; גרסאות אחרות דורשות libsndfile מתאים. | + | + | / | ~ — ייבוא | / | / | ~ — ייצוא :: Bitwig מתעד פלט Opus. רשימת הייבוא שלו אינה כוללת Opus. | / | + — SpectraLayers Go |
| Ogg Vorbis | + | + | + | + | + | + | / | / | ~ — ייבוא | + | ~ — ייבוא | + | / | + |
| Musepack (MPC) | / | / | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | ? — MPC :: Adobe מציינת את MPC. מדריך הפורמטים הישן שלה מקשר את הסיומת ל-libsndfile, שקורא אודיו מסמפלרים של Akai MPC. | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | / | / | / | / | / | / | / | / | / |
| AAC (M4A) | + | + | + — FFmpeg :: נדרשת ספריית FFmpeg אופציונלית. | ~ — ייבוא :: ייצוא עצמאי דורש העברה נפרדת ל־Adobe Media Encoder. | ~ — FFmpeg :: ייבוא בלבד. | + — :: מקודד מערכת ההפעלה / FFmpeg. המקודדים והמארזים הזמינים תלויים בפלטפורמה ובתשתית הווידאו / FFmpeg שהוגדרה. | + | + — Mac :: ייצוא M4A מתועד ב־macOS; AAC בקובץ MOV הוא אפשרות נפרדת של באונס וידאו. | ~ — ייבוא | + | ~ — ייבוא ב־macOS :: שמע AAC בווידאו שיוצא הוא תהליך עבודה נפרד. | ~ — ייבוא | + | ~ — ייבוא :: Cubase קורא M4A. ההרחבה SpectraLayers Go הכלולה מאפשרת ייצוא AAC. |
| AAC-LC (ADTS) | + | + | + — FFmpeg | ~ — ייבוא | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — ייבוא | ? — ADTS | ~ — ייבוא | ~ — ייבוא | / | / | ? — ADTS | ? — ADTS | ? — ADTS |
| HE-AAC v1 (M4A) | ~ — ייבוא :: תלוי במפענח AAC של הדפדפן. | + | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | ~ — ייבוא | ~ — FFmpeg :: ייבוא בלבד. | ~ — FFmpeg :: ייבוא בלבד. | ~ — ייצוא | ? — HE-AAC | ~ — ייבוא · AAC-LC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ? — HE-AAC | ~ — ייבוא |
| AC-3 | + | + | + — FFmpeg | ~ — ייבוא | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4 / Matroska. | / | / | ~ — ייבוא | / | / | / | / | + — SpectraLayers Go |
| E-AC-3 (Dolby Digital Plus) | + | + | + — FFmpeg | ~ — ייבוא | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4 / Matroska. | / | / | ~ — ייבוא · 5.1 | / | / | / | ~ — ייצוא · Atmos MP4 | / |
| Dolby AC-4 L4 (MP4) | / | / | / | / | / | / | / | / | / | / | / | / | ~ — ייצוא :: מייצא מיקס של אודיו מרחבי לבדיקת השמעה. | / |
| DTS Core | + | + | + — FFmpeg | / | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4 / Matroska. | / | / | / | / | / | / | / | / |
| DTS-HD | / | ~ — FFmpeg :: ייבוא בלבד. נדרשת התקנת FFmpeg חיצונית ותואמת. | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4 / Matroska. | / | / | / | / | / | / | / | / |
| Meridian Lossless Packing (MLP) | + | + | + — FFmpeg | / | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את Matroska. | / | / | / | / | / | / | / | / |
| Dolby TrueHD | + | + | + — FFmpeg | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MP4 / Matroska. | / | / | / | / | / | / | / | / |
| WMA Standard | + | + | + — FFmpeg | ~ — ייבוא ב־Windows | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — ייבוא | / | / | / | / | / | ~ — ייבוא | / | ~ — ייבוא ב־Windows |
| WMA Lossless / Voice / Professional | ~ — ייבוא :: קבצים לא מוגנים בלבד. | ~ — ייבוא :: קבצים לא מוגנים בלבד. | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | ? — Windows DLMS | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. | / | / | / | / | / | ? — WMA | / | ~ — ייבוא ב־Windows · WMA Pro |
| AMR-NB / AMR-WB | + | + | + — FFmpeg :: המצבים הזמינים תלויים בבניית FFmpeg. | / | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את MOV. | / | / | / | / | / | / | / | / |
| AMR-WB+ | / | ~ — ייבוא :: מפענח הפיתוח למחשב שולחני, בהצטרפות מרצון, תומך בשמע ליבה מונופוני גולמי `.wb+`. | / | / | / | / | / | / | / | / | / | / | / | / |
| aptX Classic / aptX HD | + | + | + — FFmpeg | / | / | / | / | / | / | / | / | / | / | / |
| G.711 A-law / μ-law (WAV) | + | + | + — :: זמין דרך קבצים לא דחוסים אחרים. | ~ — ייבוא · libsndfile | ~ — ייבוא · libsndfile | ~ — ייבוא · μ-law WAV | ? — G.711 | / | ~ — ייבוא | + — Windows ACM | / | ? — G.711 | / | / |
| Dialogic VOX | / | / | ~ — ייצוא :: לייצוא, יש לבחור RAW ו-VOX ADPCM תחת קבצים לא דחוסים אחרים. | ~ — ייבוא | / | / | / | / | / | / | / | / | / | / |
| G.722 / G.723.1 | + | + | + — FFmpeg | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את WAV. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את Matroska. | / | / | / | / | / | / | / | / |
| G.726 | + | + | ~ — FFmpeg :: ייצוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את WAV. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את Matroska. | / | / | / | / | / | / | / | / |
| G.729 | ~ — ייבוא | ~ — ייבוא | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | / | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את WAV. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: ייבוא בלבד. הקונטיינרים הנתמכים כוללים את Matroska. | / | / | / | / | / | / | / | / |
| ATRAC | ~ — ייבוא :: ATRAC1 ב־AEA ו־ATRAC3 או ATRAC3plus ב־WAV וב־OMA. | ~ — ייבוא :: ATRAC1 ב־AEA ו־ATRAC3 או ATRAC3plus ב־WAV וב־OMA. | ~ — FFmpeg :: ייבוא בלבד. נדרשת ספריית FFmpeg אופציונלית. | / | ~ — FFmpeg :: ייבוא בלבד. העתיקו את הקובץ לפרויקט על ידי גרירתו ממנהל הקבצים. המסלול הזה משתמש ב־FFmpeg. | ~ — FFmpeg :: מייבא ATRAC3 מקובצי AVI. | / | / | / | / | / | / | / | / |
| שמע Matroska | ~ — ייבוא :: קובץ `.mka` עצמאי תלוי במפענח הדפדפן הזמין. | ~ — FFmpeg :: ייבוא בלבד. קובץ `.mka` עצמאי דורש FFmpeg חיצוני תואם. | + — FFmpeg | / | / | ~ — FFmpeg :: מייבא קובצי `.mka` עצמאיים. | / | / | ~ — ייבוא | / | / | / | / | / |
| REX / REX2 | / | / | / | / | / | ~ — ייבוא | / | ~ — ייבוא | / | ~ — ייבוא | ~ — ייבוא | / | ? — REX :: גרסאות Logic ישנות תיעדו ייבוא של ReCycle. התמיכה ב-Logic Pro 13 עדיין לא אומתה. | ~ — ייבוא :: נדרשת ספריית REX משותפת. |

**Soundscaper Web (M4A).** קידוד AAC-LC דורש תמיכה של הדפדפן ב־WebCodecs.

למידע על מגבלות מקודדים ומארזים, ראו את [מדריך הפורמטים לייצוא](/reference/generated/formats/).

מקורות המידע על הפורמטים כוללים את [מדריך FFmpeg של Audacity](https://www.audacityteam.org/manual/installing-ffmpeg/), את [מדריך הייבוא של Audition](https://helpx.adobe.com/ca/audition/using/supported-file-formats.html), את [הפורמטים שניתנים לקריאה ולכתיבה ב־REAPER](https://www.reaper.fm/about.php) ואת [רשימת התכונות של Bitwig](https://www.bitwig.com/feature-list/).
[FFmpeg](https://ffmpeg.org/general.html#Supported-File-Formats_002c-Codecs-or-Features) · [libavformat](https://ffmpeg.org/ffmpeg-formats.html#Raw-muxers)
[Audition](https://helpx.adobe.com/audition/desktop/importing-recording-and-playing/supported-file-formats.html) · [libsndfile](https://libsndfile.github.io/libsndfile/formats.html) · [Logic Pro](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=315) · [Logic Pro Atmos MP4](https://help.apple.com/pdf/logicpromac/en_US/logic-pro-mac-user-guide.pdf#page=1019)
[Pro Tools](https://kb.avid.com/pkb/articles/en_US/Knowledge/Pro-Tools-Audio-File-Type-and-Session-Support) · [Cubase Pro](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_supported_compressed_audio_file_formats_r.html?contentId=IMaiM7RTON49ptS5MG3nXQ) · [SpectraLayers Go](https://download.steinberg.net/downloads_software/SpectraLayers_13/help/Go/_spectralayers_editions_comparison.html)
[SoundCraft](https://github.com/storytold/soundcraft/blob/v0.20.1/docs/file-format-parity.md) · [Hindenburg PRO](https://hindenburg.com/academy/guides/guides-hindenburg-pro/) · [Hindenburg PRO 2.05 AAC / BWF](https://www.amazona.de/test-hindenburg-pro-daw-fuer-sprachproduktionen/#export-und-publizieren)
[FL Studio WAV](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/fformats_sample_wav.htm) · [Edison](https://www.image-line.com/fl-studio-learning-content/fl-studio-online-manual/html/plugins/Edison_3.htm) · [Windows ACM](https://learn.microsoft.com/en-us/windows/win32/multimedia/microsoft-corporation-product-identifiers) · [Ableton Live](https://help.ableton.com/hc/en-us/articles/211427589-Supported-Audio-File-Formats) · [Bitwig Studio](https://www.bitwig.com/userguide/latest/exporting_audio/)
[Ardour 9.10 FFmpeg](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfileimportable.cc#L53-L101) · [Ardour 9.10 M4A](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/ffmpegfilesource.cc#L74-L92) · [REAPER 7.x](https://www.reaper.fm/download-old.php?ver=7x) · [REAPER 7.86](https://dlx.reaper.fm/userguide/html/)
[Audacity 4.0.2 Raw Data](https://github.com/audacity/audacity/blob/7472497768314bcd4c641ef6dc91e366d92b2fcc/src/appshell/qml/Audacity/AppShell/appmenumodel.cpp#L941-L956) · [Audacity VOX export](https://manual.audacityteam.org/man/other_uncompressed_files_export_options.html) · [Audition CS5.5 formats](https://helpx.adobe.com/jp/audition/kb/cpsid_90374.html) · [libsndfile MPC](https://github.com/libsndfile/libsndfile/blob/1.2.2/src/command.c)
[FL Studio REX](https://www.image-line.com/fl-studio-learning/fl-studio-online-manual/html/fformats_sample_rex.htm) · [Ableton Live REX](https://help.ableton.com/hc/en-us/articles/115001134410-Supported-sample-formats) · [Cubase Pro REX](https://www.steinberg.help/r/cubase-pro/16.0/en/cubase_nuendo/topics/importing_audio_and_midi/importing_audio_and_midi_importing_recycle_files_t.html) · [Logic Pro 10.1 ReCycle](https://help.apple.com/logicpro/mac/10.1/en.lproj/lgcpa4f450b1.html)
[Ardour 9.10 SD2](https://github.com/Ardour/ardour/blob/9.10/libs/ardour/audiofilesource.cc#L340-L350) · [Pro Tools SD2](https://apps.avid.com/ProToolsHelp/versioncurrent/enu/Content/Pro%20Tools%20Reference%20Guide/Part3_Sessions_Projects_Tracks/Audio_Conversion_on_Import.htm) · [Logic Pro SDII](https://support.apple.com/en-ie/111899)


## ייצוא והעברה

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| הגדרות מקודד מותאמות אישית | ~ — פקדים לכל פורמט; ארגומנטים מותאמים של FFmpeg אינם זמינים | ~ — פקדים לכל פורמט; ארגומנטים מותאמים של FFmpeg אינם זמינים | + — יעד FFmpeg מותאם אישית | + — אפשרויות לפי פורמט |
| תור ייצוא | + — השהיה, ביטול, ניסיון חוזר, וסדר מחדש | + — השהיה, ביטול, ניסיון חוזר, וסדר מחדש | / — Export Multiple היא פעולה רציפה אחת, לא תור משימות | ~ — Batch Process ללא שליטה בתור |
| סטמים ואלטרנטיבות בעברת אחת | + — בתור יחד עם הערבוב | + — בתור יחד עם הערבוב | ~ — Export Multiple כותאת כל רצועה בנפרד, אך אינה מתזמנת יחד את המיקס והרינדורים החלופיים | ~ — mixdown אחד לכל סטם |
| העברה אזור-אחר-אזור | + — רצפי mastering עם מטא-נתונים, רווחים ו-fades לכל אזור | + — רצפי mastering עם מטא-נתונים, רווחים ו-fades לכל אזור | + — Export Multiple כותבת כל אזור מתויג לקובץ משלו | + — ייצוא סימנים לקבצים נפרדים |
| נרמול עוצמת קול בייצוא | + — חלק מתוכנית ההעברה | + — חלק מתוכנית ההעברה | ~ — הרצת האפקט קודם | + — Match Loudness |
| Dither ומיפוי ערוצים | + — בקרות מפורשות | + — בקרות מפורשות | ~ — dither בהעדפות | + — בקרות מפורשות |
| דוח העברה | + — מפורט לפי משימה | + — מפורט לפי משימה | / | / |
| תור רינדור שורד את ההפעלה מחדש | / — שחזור רינדור מתמשך דורש Desktop | + — מתחיל מחדש מבית אפס באמצעות יומן קריסות | / | / |

Soundscaper Desktop יכול להשתמש ב-FFmpeg שהוגדר עבור פורמטי הייצוא הנתמכים; העורך הנוכחי אינו חושף ארגומנטים שרירותיים של FFmpeg או את כל המקודדים שלו. היעדים הרשומים מופיעים ב[פורמטי הייצוא](/reference/generated/formats/). [תהליך הייצוא](https://www.audacityteam.org/manual/getting-started/export-your-audio/) של Audacity מוסיף פורמטים באמצעות התקנה אופציונלית של FFmpeg. Audition מציע קבוצה קבועה של כותבי קבצים ו[העברה ל-Adobe Media Encoder](https://helpx.adobe.com/uk/audition/desktop/saving-and-exporting/saving-exporting-files1.html).

## חילופי מידע עם כלים אחרים

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| פרויקטים של Audacity | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP3 ו-AUP4 עם דוח תאימות | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP3 ו-AUP4 עם דוח תאימות | + — ייבוא AUP, AUP3 ו-AUP4; ייצוא AUP4 ללא ייצוא AUP3 | / |
| הפעלות Audition | / — ייבוא SESX דורש Desktop | ~ — ייבוא שמע `.sesx` עם דוח השמטות; אין ייצוא | / — אין ייבוא SESX בגרסה המקובעת | + — מקורי |
| EDL | ~ — ייצוא ברמת CMX3600, ללא ייבוא | ~ — ייצוא ברמת CMX3600, ללא ייבוא | / | / |
| OpenTimelineIO | ~ — ייצוא בלבד | ~ — ייצוא בלבד | / | / |
| FCPXML | ~ — ייצוא בלבד | ~ — ייצוא בלבד | / | + — ייבוא וייצוא |
| DAWproject | + — ייבוא וייצוא, עם דוח החלפה | + — ייבוא וייצוא, עם דוח החלפה | / | / |
| OMF | / | / | / | ~ — ייבוא וייצוא |
| מעגל עבודה עם עורך וידאו | ~ — מעביר את אותו הפרויקט ל-Framescaper ללא העתקת מדיה | ~ — מעביר את אותו הפרויקט ל-Framescaper ללא העתקת מדיה | / | + — Dynamic Link עם Premiere Pro |
| החלפת תוויות וסמנים | + — ייבוא וייצוא | + — ייבוא וייצוא | + — ייבוא וייצוא | + — רשימות סמנים |

לייבוא `.sesx` שמקורו ב-Audition, עיינו ב[קובצי הפרויקט](/projects-and-data/project-files/) כדי לדעת אילו הגדרות שמע עוברות ומה הדוח מסמן כהשמטה.

## וידאו

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| ייבוא וידאו להפניה | + — על ציר הזמן, עם אודיו מקושר | + — על ציר הזמן, עם אודיו מקושר | / | ~ — מסלול וידאו אחד, תצוגה מקדימה בלבד |
| עריכת ציר זמן וידאו | ~ — עריכה בסיסית, הממשק המלא הוא Framescaper | ~ — עריכה בסיסית, הממשק המלא הוא Framescaper | / | / |
| ייצוא וידאו | ~ — MP4 ו-WebM כאשר WebCodecs בדפדפן תומך בקודקים הנדרשים | + — MP4 ו-WebM עם ספק קודקים מאומת לשולחן העבודה | / | / — אודיו בלבד |
| קומפוזינג, גריידינג ואפקטים | ~ — ב-Framescaper, באותו פרויקט | ~ — ב-Framescaper, באותו פרויקט | / | / |

## סיוע מכונתי

סיוע Desktop זמין לאחר התקנת משקולות מודל אופציונליות ומנוע מקורי תואם; תהליכי עבודה אלה אינם זמינים ב-Web. מנהל המודלים מתקין את שניהם. עיינו ב[סיוע מקומי](/reference/generated/local-assistance/) לתהליכי העבודה ולמודלים הזמינים.

| יכולת | Soundscaper Web | Soundscaper Desktop | Audacity 4 | Audition |
| --- | --- | --- | --- | --- |
| שיפור דיבור | / — סיוע ב-Desktop בלבד | + — לאחר התקנת מודל ומנוע אופציונליים | / | + — Enhance Speech |
| תמלול וזיהוי דובר | / — סיוע ב-Desktop בלבד | + — לאחר התקנת מודלים ומנועים אופציונליים | / | / — התמלולים נמצאים ב-Premiere Pro |
| הפרדת מקורות ל-STEMS | / — סיוע ב-Desktop בלבד | + — לאחר התקנת מודל ומנוע אופציונליים | / | / |
| דיאקינג אוטומטי | + — אפקט Auto Duck | + — אפקט Auto Duck | + — אפקט Auto Duck | + — דיאקינג ב-Essential Sound |
| זיהוי פס וזיהוי צילומים | / — זיהוי פעימות דורש Desktop; זיהוי שוטים נמצא ב-Framescaper | ~ — זיהוי פעימות באמצעות מודל אופציונלי; זיהוי שוטים ב-Framescaper | / | ~ — Remix משנה את קצב המוזיקה אוטומטית |
| רץ לחלוטין על המכשיר שלך | + — עיבוד מקומי בדפדפן; ללא הסקת מודלים | + — עיבוד מקומי והסקה לא מקוונת לאחר התקנת המודל | + — אין 추론 (inference) כלל | ~ — חלק מהתכונות מעובדות בענן של Adobe |
| מודלים הם אופציונליים וניתנים להסרה | / — אין התקנת מודלים ב-Web | + — מורדים בנפרד, מקובעים באמצעות digest, ניתנים למחיקה | + — אין מה להתקין | / — מכללים עם האפליקציה |

## מה ההבדלים מצטברים אליהם

Audacity 4 הוא עורך במעבר יחיד. בגרסה המקובעת אין אפיקים, שליחות, ערוצי אוטומציה לרצועות או לאפקטים, או מאקרו. מעטפות הגבר קליפ מספקות אוטומציית עוצמה בתוך קליפ. Soundscaper שומר על מודל העריכה הזה ומוסיף אוטומציה לרצועות ולאפקטים, מיקס ומסירה, וכן תכונות הקלטה, וידאו והחלפה שאינן מטופלות ב-Audacity.

Audition עדיין מוביל בעומק השחזור, בהחלפה עם Premiere Pro ובשמע Ambisonics. Soundscaper בולט במסירה אימרסיבית, בניהול פרויקטים וביכולת לפעול בדפדפן על חומרה ששני האחרים אינם תומכים בה.

אם אתם כבר עובדים ב-Audacity, עיינו ב[קובצי הפרויקט והחלפה עם Audacity](/projects-and-data/project-files/) כדי ללמוד כיצד להעביר פרויקט.
