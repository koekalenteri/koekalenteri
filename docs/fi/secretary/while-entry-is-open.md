---
title: Ilmoittautumisaikana
audience: secretary
order: 20
covers:
  - src/pages/admin/EventViewPage.tsx
  - src/pages/admin/eventViewPage/ClassEntrySelection.tsx
  - src/pages/admin/eventViewPage/classEntrySelection/**
  - src/pages/admin/eventViewPage/InfoPanel.tsx
  - src/pages/admin/eventViewPage/RefundDialog.tsx
  - src/pages/admin/eventViewPage/RegistrationDialogBase.tsx
  - src/pages/admin/eventViewPage/RegistrationEditDialog.tsx
---

Ilmoittautumisaikana kalenteri tekee suurimman osan työstä itse: ilmoittautumiset kertyvät, maksut
kirjautuvat ja ilmoittautujat muokkaavat ja peruvat omia ilmoittautumisiaan omilla linkeillään.
Koesihteerille jää seuranta ja ne peruutukset ja palautukset, jotka eivät tule kalenterin kautta.

## Ilmoittautumisten seuranta

Valitse koe tapahtumalistauksesta ja paina **{t:registrations}** — tai tuplaklikkaa koetta.
Tapahtumasivulla jokaisella luokalla on oma välilehtensä, ja luokan ilmoittautumiset on jaettu
kolmeen osaan:

| Osa | Ketä siinä on |
| --- | --- |
| Osallistujat | koepaikan saaneet, ryhmiteltyinä koepäivän ja -ryhmän mukaan |
| Ilmoittautuneet | kaikki muut ilmoittautuneet; ilmoittautumisaikana siis käytännössä kaikki |
| Peruneet | ilmoittautumisen peruneet, perumisen syineen |

Jokainen uusi ilmoittautuminen tulee kohtaan *Ilmoittautuneet* ja pysyy siellä, kunnes koesihteeri
siirtää sen osallistujiin ilmoittautumisajan päätyttyä.

Koiran tiedot voi tarkistaa Koiranetistä: rekisterinumeron vieressä oleva kuvake avaa koiran sivun
uuteen välilehteen. Rekisterinumeron klikkaus kopioi numeron. Jos Koiranet ei tunne numeroa, se avaa
etusivunsa, jonka haulla koiraa voi etsiä nimellä.

!shot[ClassEntrySelection/class-entry-selection-groups-and-reserve] Luokan ilmoittautumiset kolmessa osassa

Oikean laidan **{t:eventManagement.tabs.management}** -paneeli näyttää luokittain, montako on nostettu
osallistujiin, montako on varasijalla ja mitä koekalenteri odottaa seuraavaksi. Sen
*{t:eventManagement.tabs.auditTrail}*-välilehti listaa kaiken, mitä kokeelle on tehty.

!shot[InfoPanel/info-panel] Tapahtuman hallinta -paneeli

Seuranta ei sinänsä vaadi toimenpiteitä. Jos ilmoittautumisia tulee niin paljon, että kokeeseen
hankitaan lisätuomari, kokeen tietoja muokataan tapahtumalistauksen **{t:edit}**-painikkeella:
tuomari lisätään Tuomarit-osioon, ja koepaikkojen määrä nostetaan osiossa
**{t:event.classesSectionTitle}**, jonka nimi on luokattomassa kokeessa **{t:event.placesSectionTitle}**.

## Peruutuksen kirjaaminen

Ilmoittautuja voi perua itse vahvistusviestinsä linkistä, ja silloin peruutus näkyy kohdassa
*Peruneet* perumisen syyn kanssa. Kaikki eivät kuitenkaan tee niin, vaan lähettävät peruutuksen
sähköpostilla — silloin koesihteeri kirjaa sen:

- avaa ilmoittautumisen rivin oikean laidan valikko (⋮) ja valitse **{t:registration.actions.cancel}**, tai
- raahaa ilmoittautuminen kohtaan *Peruneet*.

Peruutus tulee voimaan heti. Perutut säilyvät näkyvissä omassa osiossaan, joten tieto ei katoa.

## Maksun palautus

Jos ilmoittautuminen perutaan hyväksyttävästä syystä, maksun voi palauttaa heti. Avaa
ilmoittautumisen rivin valikko (⋮) ja valitse **{t:registration.actions.refundPayment}**.

!shot[RefundDialog/refund-dialog-open] Maksun palautus

Ikkuna näyttää ensin ilmoittautumisen ostoskorin sellaisena kuin se on nyt ja listaa sen alla
ilmoittautumisen maksut. Valitse palautettava maksu, niin ikkuna kertoo, kuka on merkitty sen
maksajaksi ([Maksuliikenne](/docs/admin/payments) kertoo, mistä nimi tulee). Kirjaa tarvittaessa
*{t:registration.refundDialog.handlingCost}*, joka jää yhdistykselle, ja lisää halutessasi sisäinen kommentti — se ei näy
ilmoittautujalle. **{t:refund}** tekee palautuksen Paytrailin kautta. Raha palautuu maksutavalle, jolla
maksu tehtiin, tai tilille, jonka numeron Paytrail kysyy sähköpostilla ilmoittautumisen maksajalta.
Palautettu summa näkyy sen jälkeen ilmoittautumisen rivillä. Kesken oleva palautus näkyy ikkunassa ja on
vähennetty palautettavasta, kunnes se on tehty tai epäonnistunut.

Jos luokkalistojen yläpuolella on ilmoitus *{t:registration.duplicatePayments.title}*, koiran
ilmoittautuminen on maksettu kahdesti, ja se maksu odottaa palautustasi. Palauta se ilmoituksen
riviltä; [Maksuliikenne](/docs/admin/payments) kertoo enemmän.

Palautuksen voi tehdä myös suoraan Paytrailin kauppiasportaalissa, yleensä yhdistyksen
rahastonhoitaja. Silloin rahastonhoitaja tarvitsee maksupäivän ja maksajan nimen. Molemmat näkyvät
palautusikkunassa, kun maksu on valittu: maksun aika listalla ja maksajaksi merkitty sen alla. Sulje
ikkuna sitten **{t:cancel}**-painikkeella, sillä palautus tehdään kauppiasportaalissa.

## Hinnan muuttuminen

Jos muokkaat ilmoittautumista ja sen hinta muuttuu, kalenteri kysyy tallennuksen jälkeen, haluatko
lähettää maksupyynnön, kun maksettavaa on jäljellä ja ilmoittautuja voi sen maksaa.
[Maksupyyntö](/docs/secretary/after-entry-closes) kertoo enemmän.
