# Brochures vervangen

De bestanden `30.pdf` en `40.pdf` zijn tijdelijke brochure-placeholders voor jaarnota-adviezen.

De rapporten koppelen brochures aan adviescapaciteiten. De huidige productbestanden heten:

| Adviescapaciteit | Brochurebestand | Gebruik |
| --- | --- | --- |
| 96 kWh | `112.pdf` | Beschikbare brochure voor het 112,53 kWh-systeem; de adviesberekening blijft 96 kWh en vermeldt dat dit geen exacte capaciteitsmatch is. |
| 232 kWh | `All-In-One 232 kWh leaflet.pdf` | ES232/115K-A/EU |
| 261 kWh | `261.pdf` | Standaard rapporten |
| 261 kWh | `261 hybride.pdf` | PV- en jaarnota-rapporten, waar de hybride uitvoering relevant is |

De brochures voor 64, 2090 en 5015 kWh worden nog steeds op hun adviescapaciteit gekoppeld. Publiceer de gewijzigde bestanden opnieuw voor Azure.

`scripts/create-brochure-placeholders.mjs` maakt alleen ontbrekende placeholders aan en overschrijft geen bestaande brochures.

De brochure `2.5_22.5.pdf` bevat systemen van 7,68 / 10,24 / 12,8 / 15,36 / 17,92 / 20,48 / 23,04 kWh. Deze exacte capaciteiten delen dezelfde brochure; de losse module van 2,56 kWh is geen zelfstandige adviesoptie.
