# Biddr flows

Two diagrams of how a car goes through Biddr, written in Mermaid (GitHub shows them as pictures).
They follow `DECISIONS.md` (the source of truth); if a decision changes, update the diagram too.
Last checked against `main` on 2026-12-18.

Not shown, to keep them readable: Featured listings (optional paid placement), bidding blocks caused by an unpaid cancellation fee, and the admin tools for blocks and notices (`DECISIONS.md` 28).

## 1. Submitting and checking a listing

```mermaid
flowchart TD
    A["Müüja täidab /sell vormi<br/>auto, fotod, hind ja soovitud reserv"] --> B{"Äriklient?"}
    B -->|Jah| B1["Äriprofiil: VIES ja adminikontroll<br/>ilma selleta ei saa ajastada"]
    B -->|Ei| C
    B1 --> C["Müüja teeb 'Verify your car'<br/>registreerimistunnistus, VIN-plaadi ja armatuurlaua foto koodiga,<br/>identiteet Stripe Identity'ga"]
    C --> D["Müüja vajutab Submit for checking"]
    D --> E["Automaatkontroll<br/>Claude loeb VIN-i, läbisõidu, koodi ja omaniku,<br/>kood võrdleb, Google Vision otsib pilte"]
    E --> F{"Tulemus"}
    F -->|Roheline| G["Tavaline sisuülevaatus"]
    F -->|Kollane| H["Admin: Needs a check<br/>vaatab põhjused ja väärtused"]
    F -->|Punane| I["Kuulutus peatatud automaatselt,<br/>müüja näeb, mis ei klappinud"]
    H --> G
    I --> J{"Müüja parandab<br/>või admin kirjutab üle põhjusega"}
    J -->|Parandus| E
    J -->|Admini ülekirjutus| G
    G --> K{"Müüja lisas valikulise<br/>dealeri ülevaatuse või carVerticali aruande?"}
    K -->|Jah| L["Admin kontrollib aruande<br/>volitatud dealer, VIN, läbisõit, alla 90 päeva"]
    K -->|Ei| M
    L -->|Vastuvõetud| M["Admin kinnitab sisu"]
    L -->|Tagasi lükatud| N["Müüja valib: uus aruanne,<br/>kuulutus ilma või loobumine 30 päeva jooksul"]
    N --> M
    M --> O["Admin määrab reservi ja ajastab oksjoni<br/>kuni 7 päeva"]
    O --> P["Upcoming ja seejärel LIVE"]
```

Sources: `DECISIONS.md` 3 (inspections), 16 (fake-listing checks), 17 (seller edits), 20 (business sellers).

## 2. Auction, payment and handover

```mermaid
flowchart TD
    A["LIVE oksjon kuni 7 päeva<br/>viimase 2 minuti pakkumine pikendab lõppu 2 min"] --> B["Ostja teeb pakkumise<br/>kaardile bronn = ostjatasu + 20%, max €3 500"]
    B --> A
    A --> X["Admin võib: peatada ja jätkata, pikendada,<br/>tühistada pakkumise, tühistada tulemuse"]
    A --> C{"Oksjon lõpeb"}
    C -->|"Pakkumisi ei olnud"| D["Ended, bronne pole"]
    C -->|"Reserv täidetud või reservi pole"| E["Müüdud"]
    C -->|"Reserv täitmata, pakkumisi oli"| F["7-päevane müük pärast oksjonit<br/>müüja pakub autot kuni 3 kõrgeimale pakkujale järjest,<br/>pakkumised ja vastupakkumised 48 h"]
    F -->|"Kokkulepe"| E2["Müüdud pärast oksjonit<br/>kokkulepitud hinnaga"]
    F -->|"Kokkulepet pole"| D2["Reserve not met"]
    E --> G["Kaotajate bronnid vabastatakse<br/>võitja bronn läheb ostjatasuks"]
    E2 --> G
    D2 --> H["Kõik bronnid vabastatakse"]
    G --> I["Võitjalt võetakse ostjatasu automaatselt kaardilt<br/>5%, min €350, max €3 500, KM-ga"]
    I --> J{"Makse õnnestus?"}
    J -->|Jah| K["Arve ja tšekk PDF-ina e-kirjaga<br/>kontaktid avanevad, sõnumid Biddris"]
    J -->|"Vaja kinnitust"| L["Võitja vajutab Complete payment"]
    L --> J
    J -->|"Ei maksa 72 h jooksul"| M["Buyer didn't pay<br/>pakkumisblokk ja teine võimalus järgmistele pakkujatele 48 h"]
    K --> N["Ostja ja müüja leppivad kokku<br/>kontroll ja raha üleandmine nende vahel"]
    N --> O["Müüja märgib Sale completed"]
    N -.-> P["Probleem: Report a problem<br/>admin võib kirjutada, blokeerida, tagastada ostjatasu"]
    Q["Müüja loobub aktiivsest oksjonist ilma Biddri nõusolekuta"] -.-> R["Tühistamistasu arve müüjale<br/>14 päeva, pärast tähtaega blokk"]
```

Sources: `DECISIONS.md` 5 (bidding and the hold), 12 (paying for a won car, unpaid buyer), 12a (sale after the auction), 14 (messages and reports), 15 (emails), 23 (cancellation fee), 25 (cancel a bid, void a result), 28 (pause and extend).
