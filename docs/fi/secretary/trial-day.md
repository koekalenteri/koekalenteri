---
title: Koepäivä ja tulokset
audience: secretary
order: 40
covers:
  - src/pages/admin/EventStationsPage.tsx
  - src/pages/admin/components/DroppedTasksDialog.tsx
  - src/pages/admin/eventStationsPage/**
  - src/pages/admin/EventResultsPage.tsx
  - src/pages/admin/eventResultsPage/**
  - src/pages/admin/StationResultsPage.tsx
  - src/pages/LiveEntryPage.tsx
  - src/pages/components/stationScoring/**
  - src/pages/admin/eventViewPage/infoPanel/ResultsPublishing.tsx
  - src/pages/admin/components/KcIdLookupButton.tsx
  - src/pages/admin/components/StartDaySelector.tsx
---

Koepäivänä koesihteerin työ on kirjata, mitä koirakot tekivät, ja saada tulokset osallistujien
nähtäville. Tapahtumasivun **{t:eventManagement.tabs.management}** -paneelin osio
*{t:eventManagement.results.title}* kokoaa kaiken tähän kuuluvan: suorituspaikkojen määrittelyn,
tulosten syötön ja luokittaisen julkaisun. Tallentaminen ja julkaiseminen ovat kaksi eri asiaa:
syötetty tulos näkyy vain ylläpidossa, kunnes luokka julkaistaan.

!shot[ResultsPublishing/results-publishing] Tulosten julkaisu luokittain, alla suorituspaikat ja tulosten syöttö

## Ennen kokeen alkua

Tarkista tapahtumasivulta, että koe on liitetty Kennelliiton kokeeseen (*{t:event.kcGuidLinked}*).
Liitosta ei tarvita tulosten syöttämiseen, mutta tulossivu muistuttaa puuttuvasta liitoksesta ja
tarjoaa painikkeen **{t:event.kcIdLookup}**, jolla kokeen voi liittää Kennelliiton kokeeseen
poistumatta sivulta. Jos lista näyttää kokeen mutta ei anna valita sitä, Kennelliitto ei ole vielä
antanut kokeelle tunnistetta: liittämistä voi yrittää myöhemmin uudelleen.

Koepaikalla tarvittava starttilista avautuu paneelin *{t:eventManagement.actions}*-osion
painikkeella **{t:eventManagement.startList.secretary}**. Kirjautuneena myös julkisella
starttilistalla on painikkeet **{t:copyStartList}**, joka kopioi listan tekstinä esimerkiksi
foorumille, ja **{t:downloadStartList}**, joka lataa sen taulukkona.

Luokkasihteerille, joka kirjaa oman luokkansa starttinumerot, annetaan
*Ilmoittautumisajan jälkeen* -ohjeen mukainen linkki. Linkki avaa yhden luokan numerot ilman
kirjautumista, ja tallennus kertoo heti, jos numero on jo toisella koiralla tai ei kuulu luokalle.

!shot[StartNumbersEntry/start-numbers-entry-class-link] Luokkasihteerin näkymä omaan luokkaansa

## Suorituspaikat

NOWT-kokeessa koirakot tekevät rastinsa tuomarien suorituspaikoilla, ja pisteet kirjataan
rasteittain. Rasti on yksi 20 pisteen suoritus, ja kokeessa on tavallisesti neljä tai viisi rastia.
Suorituspaikat määritellään omalla sivullaan, jonka paneelin painike
**{t:eventManagement.stations}** avaa; painike näkyy vain niissä koemuodoissa, joissa pisteet
kirjataan rasteilla. Rata rakennetaan yleensä vasta koepaikalla, joten sivu on erillään kokeen
tiedoista. Epävirallinen koe, joka noudattelee NOWT-koetta, saa samat suorituspaikat ja rastit.

NOWT:ta noudattelevalla epävirallisella kokeella rastin enimmäispisteet voivat olla muut, ja pisteet
voidaan antaa puolen pisteen tarkkuudella, esimerkiksi Hankinomessa 0–30 puolikkain. Ne asetetaan
suorituspaikkasivun kohdassa **{t:event.exerciseScoringTitle}**: *{t:event.exerciseMaxPoints}* ja
*{t:event.exerciseHalfPoints}*. Pariton enimmäispistemäärä vaatii puolikkaat pisteet, koska kahteen
osaan jaetun rastin osat ovat silloin puolen pisteen arvoisia. Pistekenttään puolikas kirjoitetaan
pilkulla tai pisteellä, esimerkiksi 29,5. Kenttä pyöristää pisteet alaspäin kokeen pisteaskeleeseen:
kokonaisin pistein pisteytettävässä kokeessa 29,5 kirjautuu 29:ksi. Kun kokeeseen on tallennettu tuloksia tai suorituspaikan vuoroja, pisteytystä ei voi
enää muuttaa.

!shot[EventStationsPage/event-stations-scoring] Hankinomen rastit 0–30 puolikkain

Jokaiselle koepäivälle lisätään omat suorituspaikkansa painikkeella **{t:event.stationAdd}**, ja ne
numeroidaan päivän sisällä yhdestä alkaen. Suorituspaikalle kirjataan *{t:event.stationParts}*,
*{t:event.stationDogsAtOnce}* ja *{t:event.stationJudges}*, jotka valitaan kokeen tuomareista.
Tehtävien määrä ja koiramäärä ovat paikan oletuksia sen rasteille. Kaksi tehtävää jakaa rastin kahteen
yhtä suureen osaan, NOWT:ssa 10 pisteen osiin.
*{t:event.stationDogsAtOnce}* kertoo, montako koiraa otetaan kerralla samaan vuoroon. Aiemmin
kahteen osaan tallennettu paikka luetaan yhtenä rastina kahdessa osassa, joten sen tulokset
säilyvät ennallaan. Tarpeeton suorituspaikka poistetaan painikkeella
**{t:event.stationRemove}**, ja loput numeroituvat uudelleen.

Suorituspaikat ja ryhmät seuraavat kokeen päiviä. Kun kokeen alkamispäivää siirretään, suorituspaikat
ja niiden ryhmät siirtyvät yhtä monta päivää. Kun päivä jää kokeesta pois, sen suorituspaikat ja
ryhmät poistuvat. Suorituspaikka, jolla on jo ajettu vuoroja, pysyy päivällään: kokeen päiviä ei voi
muuttaa niin, että se siirtyisi tai poistuisi. Jos muutos poistaisi koirilta jo kirjattuja pisteitä,
Koekalenteri kysyy ensin.

**{t:event.rotation.title}.** Päivän suorituspaikkojen alla kerrotaan, missä järjestyksessä ja missä
paikoissa kukin ryhmä tekee rastinsa. Ilman ryhmiä jokainen luokka tekee yhden rastin kullakin päivän
suorituspaikalla numerojärjestyksessä, kuten ennenkin. Painike **{t:event.rotation.add}** lisää
ryhmän: ryhmä on luokka tai luokan koenumeroväli (*{t:event.rotation.firstNumber}* ja
*{t:event.rotation.lastNumber}* jätetään tyhjiksi, kun ryhmä on koko luokka). Ryhmän rivillä ovat
sen rastit järjestyksessä, ja kullekin rastille valitaan suorituspaikka, tehtävien määrä ja
*{t:event.stationDogsAtOnce}*; muuten noudatetaan paikan oletusta. Sama suorituspaikka voi olla
useammalla rastilla, peräkkäin tai erillään: kaksi rastia samassa paikassa ovat kaksi saraketta, ja
kahden tuomarin koe voi kiertää paikat kahdesti (1, 2, 1, 2). Kun rastin suorituspaikkaa vaihdetaan,
rastin tehtävien määrä ja koiramäärä pysyvät samoina, myös kun ne olivat vanhan paikan oletuksia. **+** lisää
rastin samaan suorituspaikkaan kuin ryhmän viimeinen rasti, ja valinta
*{t:event.rotation.visitNone}* poistaa rastin, kun ryhmällä on muitakin rasteja; koko ryhmä
poistetaan sen omalla roskakoripainikkeella. Jos ryhmällä on muu määrä kuin neljä tai viisi rastia,
sivu varoittaa siitä mutta tallentaa.

Päivän ensimmäinen ryhmä tekee yhden rastin kullakin suorituspaikalla numerojärjestyksessä. Seuraava
ryhmä ehdotetaan edellisen perusteella, koska ryhmät kiertävät yleensä samaan suuntaan: ryhmä
aloittaa paikasta, johon edellinen siirtyi ensimmäisestä paikastaan, ja jatkaa samassa järjestyksessä.
Peräkkäin toistuva paikka pysyy peräkkäisenä, joten edellisen 1, 2, 3, 3 antaa 2, 3, 1, 1 ja 1, 1, 2, 3
antaa 2, 2, 3, 1. Rastin tehtävien määrä ja
koiramäärä pysyvät rastin numerolla. Luokaksi tulee ensimmäinen luokka ilman ryhmää; kun kaikilla
päivän luokilla on ryhmä, luokaksi tulee edellisen ryhmän luokka, *{t:event.rotation.firstNumber}* on
edellisen ryhmän viimeinen numero plus yksi ja *{t:event.rotation.lastNumber}* jää tyhjäksi.
Ehdotusta voi muokata kuten mitä tahansa ryhmää, myös vaihtamalla sen luokan.

Esimerkiksi kolmen luokan kokeessa ALO tekee rastit 1, 2, 3 ja 4 suorituspaikoilla 1, 2, 3 ja 3, AVO
paikoilla 3, 1, 2 ja 2 ja VOI paikoilla 2, 3, 1 ja 1, jolloin jokaisen luokan enimmäispistemäärä on 80.
Kun ensimmäiselle ryhmälle on lisätty neljäs rasti paikkaan 3 ennen kahden muun lisäämistä, ne saavat
paikat 2, 3, 1, 1 ja 3, 1, 2, 2, ja esimerkin järjestykseen riittää vaihtaa niiden luokat keskenään.
Yhden luokan kokeessa suoritusjärjestys jaetaan koenumeroilla, esimerkiksi numerot 1 - 8 aloittavat
paikasta 1 ja 9 - 16 paikasta 2.

Suorituspaikkojen alla näkyy jokainen paikka sellaisena kuin ryhmät sille saapuvat rastin numeron
mukaan, esimerkiksi "Suorituspaikka 1: ALO (rasti 1), AVO (rasti 2), VOI (rastit 3 ja 4)". Paikan
vuoroon nostetaan jonon kärjessä olevan koiran rastin koiramäärä, ja ryhmä, joka tekee paikassa kaksi
rastia, jonottaa sinne kerran kummallekin: ensin kaikki ryhmän koirat rastille 3, sitten rastille 4.
Lähtölistan odotusarvio laskee jäljellä olevat vuorot samoin, ryhmittäin ja rasteittain.

Saman luokan numerovälit eivät saa mennä päällekkäin, eikä koko luokan ryhmän rinnalla voi olla saman
luokan numeroväliä. Jos luokka on jaettu numeroväleihin ja jokin osallistuja jää kaikkien välien
ulkopuolelle, sivu luettelee syyt eikä tallenna. Kun päivän suorituspaikka poistetaan, sen rastit
poistuvat kaikista suoritusjärjestyksistä, ja ryhmä, jolle ei jää yhtään rastia, poistuu. Jos koiran
numero myöhemmin muuttuu välien ulkopuolelle, koira kuuluu lähimpään ryhmään: viimeisen välin
jälkeen viimeiseen, ensimmäistä väliä ennen ensimmäiseen ja välien välissä alempaan; koira ilman
numeroa kuuluu ensimmäiseen ryhmään. Koiran rastit tehdään aina sen oman koepäivän suorituspaikoilla.

!shot[EventStationsPage/event-stations-rotation] Kolmen luokan suoritusjärjestys: jokainen luokka aloittaa eri suorituspaikasta ja tekee kaksi viimeistä rastiaan samassa paikassa

**{t:save}** tallentaa suorituspaikat ja suoritusjärjestyksen kokeen tietoihin. Jos koirille on jo
kirjattu tuloksia, tallennus laskee niiden pisteet, enimmäispisteet, prosentin ja palkinnon uudelleen
uuden suoritusjärjestyksen mukaan, joten sijoitukset ja Omakoiraan lähtevät tulokset vastaavat
tulostaulukkoa. Sama koskee luokkien muuttamista kokeen tiedoissa. Jos koiralle tulee rasti, jota ei
ole vielä pisteytetty, koiran palkinto poistuu, kunnes rasti on pisteytetty. Jo lähetetty tulos, joka
muuttuu, on *Omakoira*-sarakkeessa tilassa *{t:results.kennelliitto.badge.changed}* ja lähetetään
uudelleen.

Onnistunut tallennus palaa tapahtumasivulle. Otsikon vieressä oleva **{t:results.backToEvent}** vie
samaan paikkaan. Jos muutoksia ei ole tallennettu, sivu kysyy ensin: **{t:unsavedChanges.stay}** jää
sivulle, ja **{t:unsavedChanges.leave}** hylkää muutokset. Sama kysymys tulee, jos sivulta poistuu
sivuvalikosta tai selaimen paluupainikkeella. **{t:cancel}** hylkää muutokset heti kysymättä.

Kirjatut pisteet kuuluvat rastille, jolle ne kirjattiin: rasti 3 pysyy rastina 3, vaikka sen
suorituspaikka tai ryhmän suoritusjärjestys muuttuu. Kun esimerkiksi neljä suorituspaikkaa korjataan
kolmeksi niin, että kolmas paikka tekee rastit 3 ja 4, jokaisen koiran rastien 1, 2, 3 ja 4 pisteet
säilyvät ennallaan, eikä tallennus kysy mitään. Pisteen tuomari on sen suorituspaikan tuomari, jossa
ryhmä tekee rastin: kirjattu tuomari pysyy, kun hän on paikan tuomareita, ja muuten tuomariksi
luetaan paikan ensimmäinen tuomari. Omakoiraan lähtevät tuomarit luetaan samoin.

Pisteet poistuvat vain, kun rasti poistuu suoritusjärjestyksestä tai rastin tehtävien määrä muuttuu, koska
pisteitä ei silloin voi lukea samalle rastille. Poistuvat pisteet luetellaan ennen tallennusta
koirittain.
**{t:event.resultTasksDropped.confirm}** tallentaa muutoksen ja poistaa pisteet, eivätkä ne palaa,
vaikka muutos perutaan myöhemmin. **{t:cancel}** jättää muutoksen tallentamatta.

!shot[DroppedTasksDialog/dropped-tasks] Muutos poistaisi kolmen koiran kirjattuja pisteitä

Huomaa: jos suoritusjärjestyksen keskelle lisätään rasti sen jälkeen, kun pisteitä on kirjattu, sen
jälkeisten rastien numerot kasvavat yhdellä, mutta kirjatut pisteet pysyvät vanhoilla numeroillaan.
Lisää rasti silloin järjestyksen loppuun tai tarkista tulostaulukko tallennuksen jälkeen.

Kun tulokset on luovutettu ylituomarille tai hyväksytty, muutosta, joka muuttaisi kirjattuja
tuloksia, ei tallenneta. Muutos, joka ei muuta yhdenkään koiran tulosta, tallentuu silti.

## Tulosten syöttö

Paneelin painike **{t:eventManagement.enterResults}** aktivoituu, kun koe on alkanut, ja avaa
sivun **{t:results.title}**. Otsikon alla näkyvät kokeen päivä, tyyppi, paikka ja nimi, kuten
suorituspaikkojen ja starttinumeroiden sivuillakin. Monipäiväisessä kokeessa
valitaan ensin päivä, ja luokat ovat omilla välilehdillään. Sivulla ovat vain osallistujiksi nostetut koirakot starttijärjestyksessä.
Epävirallisen kokeen, joka noudattelee virallista koetta, tulokset syötetään kuten siinä kokeessa.

**Rasteilla pisteytettävä koe (NOWT).** Jokaisella rastilla on oma sarakkeensa rastin numerolla,
"Rasti 1", "Rasti 2" ja niin edelleen, riippumatta siitä, missä suorituspaikassa ryhmä rastin teki.
Kahteen osaan jaetun rastin osat ovat omissa sarakkeissaan, esimerkiksi "Rasti 2, osa 1/2". Koiran
rivillä on kenttä vain sen oman ryhmän rasteille. Pisteet kirjoitetaan kenttään, jonka vieressä näkyy
rastin enimmäispistemäärä. Jos suorituspaikalla on yksi tuomari, hänen nimensä näkyy sarakkeen
otsikossa; useamman tuomarin paikalla tuomari valitaan kentän alta ja valinta siirtyy seuraavalle
koirakolle. Koiran nimi, rekisterinumero ja ohjaaja ovat samassa sarakkeessa *{t:results.column.team}*.
Nollalle voi kirjata syyn kenttään *{t:results.zeroFault}*. Kentän voi jättää tyhjäksi, mikä on sama
kuin valinta *{t:results.zeroFaultUnknown}*.
Tulos lasketaan riville itsestään sääntöjen mukaan: yksikin nolla
estää palkintosijan, ja rivin alla näkyy pisteiden summa. Valinnalla *{t:results.scope}* sivun
voi rajata yhteen suorituspaikkaan, jolloin näkyvissä ovat vain siellä tehdyt rastit; tulos jää
silloin pois, koska se riippuu muistakin paikoista. Valinnassa ovat vain näytettävän päivän
suorituspaikat, ja rajattuna sivulla ovat vain ne koirakot, joiden ryhmä käy paikassa. Rajatussa näkymässä
tallentuvat vain kyseisen suorituspaikan rastit. Jos olet syöttänyt pisteet toisen suorituspaikan rastille,
ne jäävät tallentamatta ja sivu kertoo siitä varoituksella. Pisteet ovat tallella näkymässä
*{t:results.scopeAll}*, ja ne tallennetaan siellä.

!shot[ResultsTable/results-entry-nowt] NOWT-luokan pisteet rasteittain, toisen koirakon ohjaaja keskeytti suorituspaikalla 1

**Muut koemuodot.** Tulos on tuomarin päätös ja se valitaan kentästä *{t:results.column.result}*:
palkintosija 1–3, nolla tai viiva, NOU- ja NKM-kokeessa vain hyväksytty tai hylätty. Vieressä on
*{t:results.judge}*, jos luokalla on useampi tuomari.

!shot[ResultsTable/results-entry-nou] NOU-kokeen tulokset: tuomari ja tulos

**Tuloksen saaneen koiran siirto.** Kun koira siirretään toiseen päivään tai luokkaan tai sen
starttinumero vaihtuu, rasteilla pisteytettävän kokeen tulos lasketaan itsestään uudelleen uuden ryhmän
rastien mukaan. Muutos voi koskea myös koiria, joiden numero siirrossa vaihtuu. Jos joltakin koiralta
katoaisi kirjattuja pisteitä, koska uudessa ryhmässä ei ole samaa rastia tai se on jaettu eri tavalla,
muutosta ei tallenneta lainkaan. Ilmoitus nimeää koirat ja kertoo, minkä rastien pisteet katoaisivat.
Tyhjennä silloin ne pisteet sivulla **{t:results.title}** ja tee muutos uudelleen. Muissa koemuodoissa
tulos säilyy päivän vaihtuessa, mutta luokkaa ei voi vaihtaa ennen kuin tuomarin antama tulos on
poistettu, koska se on annettu vanhassa luokassa. Rasteilla pisteytettävässä kokeessa SERT ja vara-SERT
on poistettava ennen siirtoa luokkaan, jossa niitä ei jaeta. Kun koira siirretään varasijalle tai peruneisiin, sen tulos jää
ennalleen. Jos koiraa ei voi tuloksensa vuoksi palauttaa osallistujiin uuteen paikkaan, palauta se
ensin entiselle paikalleen (sama päivä, luokka ja numero ryhmässä), poista tulos ja siirrä koira vasta sitten. Kun tulokset on luovutettu
ylituomarille, muutos, joka muuttaisi tuloksia, ei enää onnistu, eikä tuloksen saanutta koiraa voi
siirtää toiseen päivään. Luokan tai päivän vaihto voi vapauttaa siirretyn koiran starttinumeron
([Ilmoittautumisajan jälkeen](/docs/secretary/after-entry-closes)).

**Keskeytys.** Kentästä *{t:results.interruption}* kirjataan, jos koirakon koe päättyi kesken.
Taulukossa kenttä näkyy rivillä pelkkänä viivana, kunnes keskeytys valitaan.
Working testissä (NOWT) vaihtoehdot ja niiden tulokset sääntöjen mukaan ovat:

- *{t:results.retirement.handlerChoice}*: tulos on nolla. Jos tuomarin mielestä koiralla olisi vielä
  ollut mahdollisuus palkintosijoille, ruksataan *{t:results.couldStillHavePlaced}*, jolloin tulos on
  viiva.
- *{t:results.retirement.injury}* tai *{t:results.retirement.illness}*: tuomari keskeytti kokeen, ja
  tulos on viiva, jonka perässä on julkaistulla listalla merkintä *{t:results.marks.interrupted}*.
- *{t:results.retirement.judgeStopped}*: tulos on nolla ja merkintä *{t:results.marks.interrupted}*.

Ohjaajan keskeytys ei saa merkintää *{t:results.marks.interrupted}*, kuten ei Kennelliiton
jalostustietojärjestelmässäkään. Kaikkien suorituspaikkojen näkymässä kysytään lisäksi
*{t:results.outcomeAt}*, eli millä rastilla koe päättyi, esimerkiksi "Rasti 3 (suorituspaikka 3)":
ryhmä voi käydä samassa paikassa useammin, joten paikka ei yksin kerro, mikä käynti oli kyseessä.
Keskeytys kirjataan rastille kuten pisteetkin, ja se pysyy sillä rastilla, vaikka suoritusjärjestys
muuttuu.
Keskeytyksen jälkeiset rastit koiran suoritusjärjestyksessä näkyvät tekstinä
*{t:results.notReached}*, myös yhteen suorituspaikkaan rajatussa näkymässä. Siihen asti
saadut pisteet säilyvät ja niitä voi muokata, ja rivin alla näkyy niiden summa koko suoritusjärjestyksen
enimmäispisteitä vasten. Sama summa lähtee Omakoiraan. Jos Omakoira ei ota sitä vastaan tälle
tulokselle, tulos lähtee pisteillä 0, ja lähetysikkuna kertoo pisteet, jotka kirjataan Omakoiraan käsin. Jos myöhemmälle rastille on jo kirjattu
pisteet, kenttä jää näkyviin ja pisteet lasketaan summaan, joten ne voi tarvittaessa poistaa. Kun
valintana on *{t:results.outcomeAtUnknown}*, mikään rasti ei näy keskeytettynä.

Muissa koemuodoissa kentästä kirjataan vain *{t:results.retirement.judgeStopped}*. Tulos on sääntöjen
mukaan nolla, NOME-A-kokeessa joskus viiva, ja julkaistulla listalla sen perässä on merkintä
*{t:results.marks.interrupted}*. Jo kirjattu palkintosija ei voi saada keskeytystä rinnalleen, eikä muissa
kuin NOME-A-kokeissa viivakaan; poista ensin tulos.

NOME-A-kokeessa keskeytyksen tulos on viiva, jos tuomarit jättivät laatuarvostelun antamatta: ruksaa
silloin *{t:results.assessmentWithheld}*. Hylkäävästä virheestä tai heikosta kokonaissuorituksesta
keskeytetyn kokeen tulos on nolla, ja ruutu jää tyhjäksi. Ruutu ja kenttä *{t:results.column.result}*
seuraavat toisiaan: kun keskeytys on kirjattu, viivan valinta ruksaa ruudun ja nollan valinta tyhjentää
sen.

Keskeytys kysytään vain koemuodoissa, joissa Kennelliitto sen kirjaa (NOME-A, NOME-B, NKM ja NOWT).
Taipumuskokeessa (NOU) keskeytystä ei ole, joten kenttää ei näytetä. Jos NOU-koirakolle on aiemmin
kirjattu keskeytys, kenttä näkyy sen rivillä, jotta keskeytyksen voi poistaa.

!shot[ResultsTable/results-entry-nome-b] NOME-B-luokan tulokset: keskeytys tuloksen vieressä

**Sertifikaatti.** Kentästä *{t:results.certificate}* kirjataan koiralle tuomarien antama
*{t:results.certificates.cert}* tai *{t:results.certificates.resCert}*. Kenttä on NOME-A-kokeessa ja
NOWT-kokeen VOI-luokassa, myös niiden SM-kokeissa. Epävirallisessa kokeessa kenttää ei ole, vaikka koe
noudattelisi NOME-A- tai NOWT-koetta. Taulukossa se näkyy rivillä pelkkänä viivana, kunnes
sertifikaatti valitaan. Merkintä lähtee Omakoiraan tuloksen mukana, ja sen poistaa valinta
*{t:results.certificateNone}*.

Sivu huomauttaa kentän alla, jos merkinnässä on tarkistettavaa: tulos ei ole 1. palkinto, koiria on alle
kuusi, sama sertifikaatti on toisellakin koiralla tai NOWT-kokeessa SERT on muulla kuin voittajalla tai
vara-SERT muulla kuin toiseksi sijoittuneella. Sijoitus lasketaan näkyvissä olevista pisteistä. NOWT-kokeessa verrataan saman päivän VOI-koiria,
NOME-A-kokeessa ja SM-kokeissa koko kokeen koiria. Mukaan lasketaan kaikki osallistujiksi nostetut
koirat, myös ne, joilla ei vielä ole tulosta. Huomautus ei estä tallennusta, sillä sertifikaatista päättävät tuomarit. Riistojen tai damien
määrää sivu ei tiedä, eikä se tarkista sijoitusta NOME-A-kokeessa eikä SM-kokeissa, joten ne on
tarkistettava itse.

Yhteen suorituspaikkaan rajatussa näkymässä kenttää ei ole. Jos olet valinnut sertifikaatin ja tallennat
rajatussa näkymässä, sivu varoittaa, että sertifikaatti jäi tallentamatta: se on tallella näkymässä
*{t:results.scopeAll}*. Jos koira, jolla on sertifikaatti, on luokassa, jossa niitä ei jaeta, kenttä näkyy
sen rivillä, jotta sertifikaatin voi poistaa.

Puhelimella koirakot ovat allekkain omina kortteinaan samoilla kentillä.

**{t:results.save}** tallentaa vain muuttuneet rivit; **{t:cancel}** hylkää muutokset. Jos sivulta
poistuu tallentamatta, sivu kysyy ensin: **{t:unsavedChanges.stay}** jää sivulle, ja
**{t:unsavedChanges.leave}** hylkää muutokset. Välilehden sulkemisesta tai uudelleenlataamisesta
varoittaa selain itse.

Toisen koesihteerin tallennukset päivittyvät sivulle itsestään. Jos muokkaat koiran riviä, kun joku tallentaa saman koiran tuloksia, tallennus muuttaa vain ne tiedot, joita itse muutit. Toisen kirjaama sertifikaatti säilyy ja näkyy rivillä heti, ellet ole itse muuttanut sitä. NOWT-kokeessa sama koskee keskeytystä, ja toisen tallentamat pisteet säilyvät tallentajineen, mutta ne tulevat näkyviin vasta tallennuksen jälkeen. Muissa koemuodoissa tulos, tuomari ja keskeytys ovat yksi kokonaisuus. Kun rivillä on tallentamattomia muutoksia, vaikka vain sertifikaatti, ne näkyvät tallennukseen asti sellaisina kuin ne sinulla ovat. Jos sama rasti, keskeytys, sertifikaatti tai tällainen kokonaisuus on ehditty kirjata muualla toisin kuin itse sen muutit, tallennus pysähtyy ikkunaan
**{t:results.conflictTitle}**, joka näyttää molemmat versiot ja kysyy, kumpi jää voimaan;
**{t:results.conflictResolve}** tallentaa valinnat. Ikkuna kertoo, kuka on tallentanut tuloksen viimeksi, ja näyttää
kummankin version tuloksen, pisteet ja ne rastit, joiden pisteet, nollan syy tai tuomari eroavat. Se näyttää myös,
miten kierros päättyi, kuka koiran tuomitsi ja minkä sertifikaatin se sai, jos versiot eroavat niissä. Yhteen
suorituspaikkaan rajatussa näkymässä se näyttää vain kyseisen suorituspaikan pisteet ja keskeytyksen ja kertoo,
kuka on tallentanut ne viimeksi. Tallentajan nimi puuttuu, jos suorituspaikalla ei ole koiralle
pisteitä tai jos ristiriita koskee keskeytystä, joka on jommassakummassa versiossa kirjattu muualle kuin
kyseisen suorituspaikan rastille. Muut rivit on tallennettu jo silloin. Kun tallennat valinnan ja
valittuna on tallennettu versio, se näkyy rivillä heti ja omat muokkauksesi siltä riviltä poistuvat. Jos oman versiosi
tallennus epäonnistuu, ikkuna jää auki niiden koirakoiden osalta ja syötetyt pisteet säilyvät; jos koirakko on sillä välin
kirjattu muualla taas toisin, ikkuna näyttää uuden version. Jos valittuna on oma versiosi, tallentuvat muokkauksesi ja tallennetun version
muut pisteet.

Koko kierroksen tallennus ei muuta rastin kirjaajaa eikä tallennusaikaa, jos rastin tieto ei muutu.

Virallisessa kokeessa sarake *{t:results.kennelliitto.column}* kertoo jokaisen koiran kohdalla,
onko sen tulos Omakoirassa: *{t:results.kennelliitto.badge.sent}*,
*{t:results.kennelliitto.badge.changed}*, *{t:results.kennelliitto.badge.unsent}*,
*{t:results.kennelliitto.badge.blocked}*, *{t:results.kennelliitto.badge.sentGone}* tai
*{t:results.kennelliitto.badge.failed}*. Sarake näyttää saman kuin lähetysikkuna: sivu kysyy koirien
tilan avautuessaan ja aina hetken kuluttua siitä, kun koirien tuloksia on tallennettu, myös
toisen sihteerin tallentamina. Tulos on muuttunut, kun Omakoiraan lähtevä tieto on
toinen kuin lähetetty, oli muutos koiran omassa tuloksessa, sertifikaatissa, sijoituksessa toisen koiran tuloksen takia,
tuomareissa tai koiran tiedoissa. Tallennus ilman muutosta ei muuta tilaa. Poikkeus on ulkomainen koira,
jota ei ole vielä lähetetty: lähetysikkuna kysyy siitä Kennelliitolta ja voi sitten kertoa, ettei tulosta
voi lähettää tai että Kennelliitto tuntee koiran toisella numerolla, ja sarake näyttää sen vasta
lähetyksen jälkeen. *{t:results.kennelliitto.badge.blocked}*: tulosta ei voi lähettää, ja tilan päälle vietäessä näkyy syy;
korjaa tulos tai koiran tiedot. *{t:results.kennelliitto.badge.sentGone}*: tulos on Omakoirassa, mutta
koiralla ei ole enää tulosta tässä; kirjaa tulos uudelleen, tai jätä koira pois luovutuksesta, kun
luovutusikkuna kysyy sitä. Jos Kennelliittoa ei saada kysyttyä tai koe on jo luovutettu, sarake näyttää
vain viimeisimmän lähetyksen tuloksen. Tulossivu lukee kokeen tilan
Kennelliitosta avautuessaan, joten tuomarille luovutettu koe avautuu vain luettavaksi myös silloin,
kun se on luovutettu suoraan Omakoirassa. Lähetyksestä ja tulosten korjaamisesta lähetyksen jälkeen
kerrotaan sivulla [Ilmoittautumisajan jälkeen](/docs/secretary/after-entry-closes), kohdassa
*Tulosten lähetys Kennelliittoon*.

## Tulosten julkaisu

Tulokset julkaistaan luokittain paneelin painikkeella **{t:eventManagement.results.publish}**, ja
kalenteri pyytää vahvistuksen. Julkaisu edellyttää, että luokan starttilista on julkaistu, että koe
on alkanut ja että päivän koirakoista ainakin yhdelle on syötetty tulos. Siihen asti rivillä lukee,
mikä puuttuu: *{t:eventManagement.results.startListRequired}* tai
*{t:eventManagement.results.noResults}*. Julkaistu
tulos näkyy julkisella starttilistalla koirakon rivin viimeisenä rivinä, ja myöhemmin tallennetut
korjaukset näkyvät siellä sellaisinaan. **{t:eventManagement.results.hide}** piilottaa
rivin tulokset uudelleen. Kokeessa, jossa ei ole luokkia (esimerkiksi NOU), on koetyypin mukaan
nimetty rivi, joka julkaisee koko kokeen tulokset.

Useampipäiväisessä kokeessa jokaisella luokalla on oma rivi kullekin koepäivälle, ja jokainen päivä
julkaistaan ja piilotetaan erikseen. Ensimmäisen päivän tulokset voi julkaista heti päivän
päätteeksi, eikä toisen päivän tuloksia näytetä, ennen kuin myös se päivä on julkaistu. Päivää ei
voi julkaista ennen kuin se on alkanut.

Julkaisu koskee vain Koekalenteria: se ei lähetä tuloksia Kennelliittoon.
