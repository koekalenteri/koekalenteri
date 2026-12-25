---
title: Tilastot
audience: admin
order: 60
covers:
  - src/pages/admin/OrganizerStatsPage.tsx
  - src/pages/admin/EventBreakdownPage.tsx
  - src/pages/StatsPage.tsx
  - src/pages/components/stats/**
---

Koekalenteri laskee tilastot itse päättyneistä kokeista. Tulevat kokeet ovat mukana vain yhdistyksen
maksuissa, jäsenten osuudessa ja tuomarien työmäärässä sekä luokittain ladattavassa tiedostossa.
Tilastoja on kolmella sivulla: yhdistyksen omat tilastot ylläpidon valikossa, koko maan tilastot
yläpalkissa ja koekalenterin pääkäyttäjän tapahtumaerittely. Jokaisen kaavion otsikossa on i-kuvake,
joka kertoo, mistä luvuista kaavio on laskettu ja mitä siitä on jätetty pois.

## Yhdistyksen tilastot

Ylläpidon valikon **{t:stats.admin.overviewTitle}** näyttää sen yhdistyksen luvut, johon sinulla
on oikeus; jos yhdistyksiä on useita, ne valitaan kohdasta *{t:organization}*. *{t:stats.year}*
rajaa yhteen vuoteen ne kaaviot ja taulukon, jotka ovat koemuodon ja luokan valintojen yläpuolella.
Sivun alaosan kaaviot näyttävät aina kaikki vuodet. Kuluva vuosi on valmiina valittuna. Muut
valittavat ovat vuosia, joiden kokeisiin jollakin yhdistyksistäsi on ilmoittautumisia, myös
silloin, kun olet valinnut yhdistyksistä yhden.

Luvut päivittyvät öisin, joten tänään tehty ilmoittautuminen, maksu tai palautus näkyy niissä
huomenna. Vain valmis ilmoittautuminen lasketaan: maksuvaiheeseen jäänyt ei näy luvuissa, eikä
myöskään kahdesti maksettu ilmoittautuminen tai sen palautus.

| Kaavio tai taulukko | Mitä se kertoo |
| --- | --- |
| *{t:stats.admin.title}* | maksetut ja palautetut summat kuukausittain |
| *{t:stats.admin.reserveCancelledTitle}* | alkaneiden kokeiden varasijalle jääneet ja perutut ilmoittautumiset kuukausittain |
| *{t:stats.admin.memberShareTitle}* | kuinka suuri osa osallistujista oli yhdistyksen jäseniä |
| *{t:stats.admin.judgeWorkloadTitle}* | taulukko: monessako yhdistyksen kokeessa kukin tuomari on toiminut ja monessako toimii vielä |

Tuomarien työmäärässä ovat mukana myös tulevat kokeet, erillään pidetyistä. *{t:stats.admin.judgeHeldEvents}*
ovat jo päättyneet kokeet, *{t:stats.admin.judgeUpcomingEvents}* ne, joiden viimeinen päivä ei ole vielä
ohi, ja *{t:stats.admin.judgeTotalEvents}* näiden summa. Taulukko on järjestetty yhteismäärän mukaan
suurimmasta pienimpään, ja pitkä lista vierii omassa laatikossaan. Luonnoksia, alustavia ja
peruttuja kokeita ei lasketa, ja luvut päivittyvät öisin.

Sivun alaosan kaaviot lasketaan koemuodolle ja luokalle, jotka valitaan kohdista
*{t:stats.admin.eventType}* ja *{t:stats.admin.class}*: *{t:stats.admin.capacityTitle}*,
*{t:stats.admin.demandTitle}* ja *{t:stats.admin.cancellationRateTitle}*. Peruutusprosentti
lasketaan kaikista ilmoittautuneista, myös varasijalta peruneista. Luokat ovat viralliset luokat
ALO, AVO ja VOI. Epävirallisen kokeen omat luokat lasketaan yhteen koemuodon nimellä, kuten koe
jossa ei ole luokkia, vaikka niiden koodi olisi ALO, AVO tai VOI.

!shot[CapacityUtilizationChart/capacity-all-classes] Osallistujat ja paikat kuukausittain yhdelle koemuodolle

## Koko maan tilastot

Yläpalkin **{t:stats.title}** on jokaisen ylläpito-oikeuden haltijan nähtävissä ja kokoaa kaikkien
yhdistysten kokeet. Sen yläosa kulkee vuosittain: *{t:stats.participationTrend}*,
*{t:stats.retentionTitle}* ja *{t:stats.fillRate}*. Alaosa lasketaan valitulle vuodelle:
jakaumat koemuodoittain ja luokittain, koira–ohjaaja-parien osallistumiskerrat, koirien määrä
ohjaajaa kohden ja osallistujaprosentti roduittain. *{t:stats.breedDistribution}* näyttää rotujen
osuudet vuosittain vierekkäin.

!shot[RetentionChart/retention] Uudet ja palaavat koirakot vuosittain

## Tapahtumaerittely

Koekalenterin pääkäyttäjän valikossa on **{t:stats.admin.eventBreakdownTitle}**: taulukko, jossa
ovat valitun vuoden kokeet, starttipaikat, startit, eri ohjaajat, varasijalle jääneet, peruutukset
ja jäsenten startit yhdistyksittäin ja koemuodoittain, välisummineen. **{t:stats.admin.eventBreakdownExport}**
lataa saman taulukon Excel-tiedostona.

## Kokeet luokittain

Samalla sivulla **{t:stats.admin.eventClassStatsExport}** lataa valitun kauden kokeet Excel-tiedostona
luokka kerrallaan, kaikkien yhdistysten kokeista. Kausi on vuosi, jona koe alkaa. Tiedosto lasketaan
latauksen hetkellä, joten siinä ovat myös tulevat ja alustavat kokeet. Luonnokset, perutut ja
poistetut kokeet jäävät pois. Laskeminen voi kestää hetken, ja sen ajan painikkeessa pyörii
latausmerkki. Jos lataus epäonnistuu, sivu kertoo siitä ilmoituksella.

Jokainen rivi on yhden kokeen yksi luokka: yhdistys, paikkakunta, kokeen päivät, koemuoto, tila,
ilmoittautumisaika, etusijat, osallistumismaksu ja jäsenten osallistumismaksu, luokka ja sen päivät,
luokan paikat, ilmoittautuneet, peruneet, etusijalla olleet, varasijalta nostetut sekä luokan
ilmoittautumisista maksettu ja palautettu summa. Monena päivänä pidetty luokka on yksi rivi, jolla
päivät luetellaan ja paikat lasketaan yhteen, koska koira ilmoittautuu luokkaan eikä päivään.
Kokeella, jossa ei ole luokkia, on yksi rivi ilman luokkaa. Jos paikat on annettu vain koko kokeelle
ja luokkia on useita, luokan paikoiksi tulee 0. Tiedostossa ei ole nimiä, rekisterinumeroita eikä
muita henkilötietoja, vain lukumääriä ja summia.

Ilmoittautuneisiin lasketaan myös myöhemmin peruneet, ja heidän määränsä on lisäksi omassa
sarakkeessaan. Maksu on kokeen perushinta; varhaisen ilmoittautumisen, rodun ja muut hinnat eivät
ole tiedostossa. Alustavalla kokeella, jolle ei ole vielä annettu maksua, maksusarakkeet ovat
tyhjiä.

Varasijalta nostetuksi lasketaan koira, joka oli varasijalla, kun varasijailmoitus lähetettiin, ja
joka nyt osallistuu tai sai sen jälkeen koepaikkailmoituksen. Kaksi tapausta jää luvusta pois:
luokka, jonka varasijoille ei lähetetty varasijailmoitusta, ja ennen kesäkuuta 2025 varasijalta
nostettu koira, joka perui sen jälkeen.
