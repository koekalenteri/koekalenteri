---
title: Maksuraportti
audience: admin
order: 45
covers:
  - src/pages/admin/PaymentReportPage.tsx
  - src/pages/admin/EventPaymentReportPage.tsx
  - src/pages/admin/paymentReportPage/**
  - src/lib/paymentReport.ts
  - src/lambda/lib/paymentReport.ts
  - src/lambda/GetPaymentReportFunction/**
  - src/lambda/GetEventPaymentReportFunction/**
---

Maksuraportti kokoaa yhdistyksen kokeiden maksut ja palautukset kuukaudelta. Sen avulla koesihteeri
tai rahastonhoitaja voi verrata Koekalenterin tietoja Paytrailin kuukausiraporttiin ja tehdä
kirjanpidon tositteet. Yhden kokeen maksuista ja palautuksista saa
oman raporttinsa, josta kerrotaan sivun lopussa.

## Raportin avaaminen

Raportti on ylläpidon valikossa kohdassa **{t:paymentReport.title}**, ja sen näkevät kaikki, joilla on
rooli yhdistyksessä. Jos yhdistyksiä on useita, valitse yhdistys kohdasta *{t:organization}*; ainoa
yhdistys on valittu valmiiksi. *{t:paymentReport.month}* on aluksi edellinen kuukausi. Myös kuluvan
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

## Kenen nimi on maksajana

*{t:paymentReport.columns.payer}* on nimi, joka on kirjoitettu ilmoittautumiselle. Se ei ole
maksutilin omistajan nimi, eikä Koekalenteri tiedä sitä: jos koemaksu on maksettu toisen henkilön
tililtä, Paytrailin raportissa voi olla eri nimi. Etsi silloin sama maksu tai palautus viitteen, summan
ja ajan perusteella.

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

## Yhden kokeen raportti

Kokeen maksut ja palautukset saa myös omaan raporttiinsa, vaikka ne jakautuvat usealle kuukaudelle.
Avaa koe ja paina *{t:eventManagement.tabs.management}* -paneelin *{t:eventManagement.actions}*-osiossa
**{t:paymentReport.title}**, tai valitse koe tapahtumalistasta ja paina listan yläpuolella
**{t:paymentReport.title}**. Perutun kokeen raportti avautuu listasta. Kokeen
päivän jälkeen peruttu koe näkyy listassa vasta, kun **{t:showFinishedEvents}** on päällä. Puhelimella listan yläpuolella
ei ole tätä painiketta. Raportin näkevät ne, joilla on rooli kokeen nykyisessä järjestäjäyhdistyksessä.

!shot[EventPaymentReportPage/event-payment-report] Yhden kokeen maksuraportti

Raportissa ovat kokeen kaikki toteutuneet maksut ja palautukset aikajärjestyksessä, myös perutuilta
ja kesken jääneiltä ilmoittautumisilta. Rivit, maksajien nimet ja Excel-tiedosto ovat samanlaiset kuin
kuukauden raportissa, ja summat ovat koko kokeen summat. Kesken oleva palautus tulee raporttiin, kun se
valmistuu.

Raportti kootaan kokeen ilmoittautumisista. Jos ilmoittautumista ei enää ole Koekalenterissa, sen maksu
tai palautus ei ole kokeen raportissa eikä sen summissa. Yhdistyksen kuukausiraportissa se on, ja
rivillä lukee *{t:paymentReport.registrationMissing}*.
