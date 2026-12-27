---
title: Maksuraportti
audience: admin
order: 45
covers:
  - src/pages/admin/PaymentReportPage.tsx
  - src/pages/admin/EventPaymentReportPage.tsx
  - src/pages/admin/paymentReportPage/**
  - src/lib/paymentReport.ts
  - src/lambda/lib/payments/paymentReport.ts
  - src/lambda/GetPaymentReportFunction/**
  - src/lambda/GetEventPaymentReportFunction/**
  - src/lib/settlement.ts
  - src/lambda/lib/payments/settlement.ts
  - src/lambda/GetSettlementsFunction/**
  - src/lambda/GetSettlementReportFunction/**
  - src/lambda/RequestSettlementReportFunction/**
---

Maksuraportti kokoaa yhdistyksen kokeiden maksut ja palautukset kuukaudelta. Sen avulla koesihteeri
tai rahastonhoitaja voi verrata Koekalenterin tietoja Paytrailin kuukausiraporttiin ja tehdä
kirjanpidon tositteet. Saman raportin saa myös yhdestä Paytrailin tilityksestä, jolloin sitä voi verrata
tiliotteeseen, ja yhdestä kokeesta. Niistä kerrotaan sivun lopussa.

## Raportin avaaminen

Raportti on ylläpidon valikossa kohdassa **{t:paymentReport.title}**, ja sen näkevät kaikki, joilla on
rooli yhdistyksessä. Jos yhdistyksiä on useita, valitse yhdistys kohdasta *{t:organization}*; ainoa
yhdistys on valittu valmiiksi. Yhdistyksen yläpuolelta valitaan, onko raportti kuukaudelta
(**{t:paymentReport.scope.month}**) vai yhdestä tilityksestä (**{t:paymentReport.scope.settlement}**).
Aluksi valittuna on kuukausi, ja *{t:paymentReport.month}* on edellinen kuukausi. Myös kuluvan
kuukauden voi valita, mutta sen raportti täydentyy vielä. Tulevaa kuukautta ei voi valita.

!shot[PaymentReportPage/payment-report] Yhdistyksen maksuraportti kuukaudelta

## Mitä raportissa on

Maksu ja palautus ovat sen kuukauden raportissa, jona raha on Suomen aikaa liikkunut, eivät kokeen
kuukauden. Kun marraskuussa palautetaan elokuun kokeen maksu, palautus on marraskuun raportissa.

- Kesken oleva palautus ei ole raportissa. Se tulee sen kuukauden raporttiin, jolloin se valmistuu.
- Suoraan Paytrailin kauppiaspaneelissa tehty palautus ei ole raportissa eikä sen summissa, koska
  Koekalenteri ei saa siitä tietoa. Ota se huomioon, jos summat eroavat Paytrailin raportista.
- Kahdesti veloitettu maksu on mukana, ja sen lajina on *{t:paymentReport.kind.duplicate}*.
- Epäonnistunut tai kesken jäänyt maksu ei ole mukana, koska rahaa ei ole liikkunut.
- Raportti kuuluu yhdistykselle, joka on kokeen järjestäjä nyt. Jos järjestäjä on vaihdettu maksun
  jälkeen, maksu on uuden järjestäjän raportissa.
- Jos raportti kertoo maksuista tai palautuksista, joiden koetta ei löydy, kokeen tietoja ei enää ole
  Koekalenterissa. Järjestäjää ei voi päätellä, joten sama huomautus näkyy kaikille yhdistyksille. Jos
  summat eroavat Paytrailin raportista, tarkista sieltä, kuuluuko puuttuva maksu tai palautus
  yhdistyksellesi. Jos vain ilmoittautuminen puuttuu, maksu tai palautus on raportissa ja sen summissa,
  ja rivillä lukee *{t:paymentReport.registrationMissing}*, myös ilmoittautumisen nykyisen maksajan
  tilalla.

Taulukon yläpuolella ovat kuukauden summat:

| Rivi | Mitä se kertoo |
| --- | --- |
| *{t:paymentReport.totals.payments}* | maksujen määrä ja summa |
| *{t:paymentReport.totals.refunds}* | palautusten määrä ja summa, miinusmerkkisenä |
| *{t:paymentReport.totals.net}* | maksut vähennettynä palautuksilla |
| *{t:paymentReport.totals.handlingCost}* | palautuksista yhdistykselle jääneet käsittelykulut |

Käsittelykulut ovat omalla rivillään, koska ne eivät ole erillinen tilitapahtuma: raha tuli jo
maksun mukana. Paytrailin omat maksut eivät ole mukana missään summassa: Paytrail vähentää ne
tilityksestä.

Yksittäisen tilityksen raportin voi hakea Paytrailista, ja siitä kerrotaan sivun lopussa. Kun se on haettu,
kuukauden raportissa on sen maksujen ja palautusten riveillä kolme tietoa lisää:

- *{t:paymentReport.columns.settlement}* kertoo, missä tilityksessä raha oli. Tilityksen tuntee
  maksupäivästä ja viitteestä. Jos raportti haettiin ennen kuin Paytrail antoi maksupäivän, rivillä on
  tilityksen luontipäivä, ja raportin hakeminen uudelleen päivittää sen. Jos sama maksu on kahdessa
  tilityksessä, rivillä on se, jonka raportti haettiin ensin.
- *{t:paymentReport.columns.fee}* on kulu, jonka Paytrail on ilmoittanut tapahtumalle. Se on tyhjä, jos sitä
  ei saatu raportista. Sivulla kulu on pyöristetty senttiin, Excel-tiedostossa sitä ei ole pyöristetty.
- *{t:paymentReport.columns.reportedPayer}* on maksajan nimi, jos Paytrail on antanut sen.

Muilla riveillä nämä ovat tyhjiä. Poikkeus on palautus, jonka omaa tilitysraporttia ei ole haettu: sen rivillä
voi silti olla maksajan nimi palautetun maksun tilityksestä. Sarakkeet näkyvät vain, jos jollakin rivillä on
niihin tieto. Kuluja ei lasketa yhteen, koska summasta puuttuisivat niiden tilitysten kulut, joiden raporttia ei
ole haettu. Jos kokeen järjestäjä on vaihdettu, uuden järjestäjän raportissa ei näy edellisen järjestäjän
tilitystä, sen kulua eikä siinä annettua maksajan nimeä.

## Kenen nimi on maksajana

*{t:paymentReport.columns.payer}* on nimi, joka on kirjoitettu ilmoittautumiselle. Se ei ole
maksutilin omistajan nimi: jos koemaksu on maksettu toisen henkilön tililtä, Paytrailin raportissa voi
olla eri nimi. Etsi silloin sama maksu tai palautus viitteen, summan ja ajan perusteella.

Jos Paytrail on antanut maksajan nimen, se on omassa sarakkeessaan
*{t:paymentReport.columns.reportedPayer}*. Nimi tulee maksun tilityksen raportista, joten sarake on tyhjä
myös silloin, kun raporttia ei ole haettu tai tilitys on maksettu toiselle yhdistykselle. Palautuksen rivillä
on palautetun maksun maksajan nimi, mutta jos tilinumero pyydettiin sähköpostilla, sarake on tyhjä.

Palautuksen rivillä on palautetun maksun maksaja. Jos Paytrail on pyytänyt palautusta varten
tilinumeron sähköpostilla, rivillä on se henkilö, jolta tilinumero pyydettiin.

Vanhoihin maksuihin ja vanhoihin palautuksiin, joita varten tilinumero pyydettiin sähköpostilla,
maksajan nimeä ei ole tallennettu. Niillä raportti näyttää ilmoittautumisen nykyisen maksajan, ja
nimen alla lukee *{t:paymentReport.payerSource.current}*. Nimi on voitu muuttaa maksun tai
palautuksen jälkeen.

## Excel-tiedosto

**{t:paymentReport.download}** lataa saman kuukauden rivit Excel-tiedostona. Summat ovat euroja, ja
palautukset ovat miinusmerkkisiä, joten summasarakkeen voi laskea yhteen sellaisenaan. Sarake
*{t:paymentReport.columns.payerSource}* kertoo jokaisella rivillä, onko maksaja tallentunut
maksutapahtumaan vai onko hän ilmoittautumisen nykyinen maksaja.

Tiedostossa on lisäksi tunnukset, joita sivun taulukossa ei ole:
*{t:paymentReport.columns.transactionId}*, palautuksilla
*{t:paymentReport.columns.paymentTransactionId}* sekä *{t:paymentReport.columns.reference}*. Tiedostossa
on ihmisten nimiä, joten säilytä sitä kuten muutakin yhdistyksen kirjanpitoaineistoa.

## Yhden tilityksen raportti

Tilitys on summa, jonka Paytrail on maksanut yhdistyksen tilille yhdellä kertaa. Tilityksen raportti
kertoo, mistä maksuista ja palautuksista summa koostuu ja paljonko Paytrail on vähentänyt siitä kuluja.

Valitse **{t:paymentReport.scope.settlement}**. Koekalenteri hakee Paytrailista luettelon yhdistyksen
tilityksistä, ja *{t:paymentReport.settlement.choice}*-kentässä on valmiina uusin. Tilityksen tuntee
maksupäivästä ja viitteestä. Paytrail ei anna viitettä kaikille tilityksille, ja silloin näkyy vain päivä.

Paina **{t:paymentReport.settlement.fetch}**. Paytrail lähettää raportin hetken kuluttua, ja sivu näyttää
sen, kun se tulee. Jos raportti ei tule minuutissa, sivu kertoo siitä, ja
**{t:paymentReport.settlement.lookAgain}** katsoo, onko se jo tullut. Haettu raportti jää Koekalenteriin,
eikä sitä tarvitse hakea seuraavalla kerralla. **{t:paymentReport.settlement.fetchAgain}** pyytää
Paytrailista uuden raportin. Aiempi raportti näkyy, kunnes uusi tulee, ja jos uusi ei tule, aiempi jää.

!shot[PaymentReportPage/settlement-report] Yhden tilityksen maksuraportti

Taulukon yläpuolella ovat tilityksen summat:

| Rivi | Mitä se kertoo |
| --- | --- |
| *{t:paymentReport.totals.payments}* | luettelossa olevien maksujen määrä ja summa |
| *{t:paymentReport.totals.refunds}* | luettelossa olevien palautusten määrä ja summa, miinusmerkkisenä |
| *{t:paymentReport.settlement.totals.unlisted}* | Koekalenterin maksut ja palautukset, joiden tiedot ovat puutteelliset, esimerkiksi koska koetta ei enää ole |
| *{t:paymentReport.settlement.totals.unknown}* | Paytrailin tapahtumat, joita Koekalenteri ei tunne, esimerkiksi kauppiaspaneelissa tehdyt palautukset |
| *{t:paymentReport.settlement.totals.fees}* | tilityksen tapahtumien kulut yhteensä, myös niiden, jotka eivät ole luettelossa, miinusmerkkisenä. Jos sivu kertoo, että jonkin tapahtuman kulu puuttuu tai sitä ei voinut lukea, se ei ole mukana |
| *{t:paymentReport.settlement.totals.deposit}* | edellä olevat rivit yhteensä |

Kahta keskimmäistä riviä ei näy, jos sellaisia tapahtumia ei ole.

**Vertaa laskettua tilitystä Paytrailin omaan tilitysraporttiin.** Paytrailin kuukausimaksu ja rahat,
jotka yhdistys on siirtänyt Paytrailiin palautuksia varten, eivät ole Koekalenterin saamissa tiedoissa.
Siksi tiliotteen summa voi poiketa lasketusta, vaikka kaikki rivit olisivat oikein.

Joskus rivillä *{t:paymentReport.settlement.totals.deposit}* lukee
*{t:paymentReport.settlement.noSum}*. Silloin raportissa on jotain, minkä takia summa voisi olla väärä,
ja sivu kertoo syyt. Katso tilityksen summa siinä tapauksessa Paytrailin tilitysraportista. Rivillä
*{t:paymentReport.settlement.totals.fees}* lukee samoin, jos raportista ei saanut yhtään kulua.

Taulukossa ovat samat tiedot kuin kuukauden raportissa, mutta sarake *{t:paymentReport.columns.fee}* on siinä
aina, eikä siinä ole saraketta *{t:paymentReport.columns.settlement}*, koska kaikki rivit ovat samasta tilityksestä.
Kulu on tyhjä, jos Paytrail ei ole ilmoittanut sitä.

- Jos Paytrailin summa on eri kuin Koekalenterin, rivillä näkyvät molemmat. Tilityksen summissa on silloin
  Paytrailin summa.
- Paytrailin kuluissa voi olla sentin osia. Rivillä kulu on pyöristetty senttiin, mutta summa pyöristetään
  vasta lopuksi. Siksi rivien kulut yhteensä voivat poiketa summasta hieman.
- Maksu tai palautus on sen yhdistyksen tilityksessä, jolle raha on maksettu, vaikka kokeen järjestäjä
  olisi sen jälkeen vaihdettu.

**{t:paymentReport.download}** lataa samat rivit Excel-tiedostona. Rivien alla kerrotaan, mikä tilitys on kyseessä
ja milloin sen raportti on haettu, ja niiden jälkeen tulevat tilityksen summat ja huomautukset. Maksupäivä
(tai luontipäivä, jos maksupäivä ei ole tiedossa) ja viite ovat myös tiedoston nimessä. Sarakkeessa
*{t:paymentReport.columns.reportedAmount}* on jokaisen rivin summa Paytrailin mukaan ja sarakkeessa
*{t:paymentReport.columns.fee}* pyöristämätön kulu.

Jos Paytrailiin on lähetetty liian monta pyyntöä, sivu kertoo, milloin voit yrittää uudelleen. Jos
yhdistyksellä ei ole Koekalenterissa Paytrail-tiliä, tilityksiä ei voi hakea, mutta kuukauden raportti
toimii.

## Yhden kokeen raportti

Kokeen maksut ja palautukset saa myös omaan raporttiinsa, vaikka ne jakautuvat usealle kuukaudelle.
Avaa koe ja paina *{t:eventManagement.tabs.management}* -paneelin *{t:eventManagement.actions}*-osiossa
**{t:paymentReport.title}**, tai valitse koe tapahtumalistasta ja paina listan yläpuolella
**{t:paymentReport.title}**. Perutun kokeen raportti avautuu listasta. Kokeen
päivän jälkeen peruttu koe näkyy listassa vasta, kun **{t:showFinishedEvents}** on päällä. Puhelimella listan yläpuolella
ei ole tätä painiketta. Raportin näkevät ne, joilla on rooli kokeen nykyisessä järjestäjäyhdistyksessä.

!shot[EventPaymentReportPage/event-payment-report] Yhden kokeen maksuraportti

Raportissa ovat kokeen kaikki toteutuneet maksut ja palautukset aikajärjestyksessä, myös perutuilta
ja kesken jääneiltä ilmoittautumisilta. Rivit, tilitykset, maksajien nimet ja Excel-tiedosto ovat samanlaiset kuin
kuukauden raportissa, ja summat ovat koko kokeen summat. Kesken oleva palautus tulee raporttiin, kun se
valmistuu.

Raportti kootaan kokeen ilmoittautumisista. Jos ilmoittautumista ei enää ole Koekalenterissa, sen maksu
tai palautus ei ole kokeen raportissa eikä sen summissa. Yhdistyksen kuukausiraportissa se on, ja
rivillä lukee *{t:paymentReport.registrationMissing}*.
