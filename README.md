# MGU CarPlay WAN Monitor (ID7)

**Versione 0.1.0 — monitor-only, nessun forwarding attivo.**

Questo repository è una sorgente per BMW MGU Store. Installa un piccolo servizio Node.js avviato da systemd e una dashboard web locale per visualizzare:

- stato del servizio `mgu-uplink`;
- associazioni Wi-Fi rilevate da `iw` (SSID mascherato);
- route IPv4/IPv6 nella tabella 110;
- interfacce Linux, indirizzi IP e stato del link;
- contatori RX/TX e andamento del traffico;
- presenza di un'interfaccia candidata CarPlay.

La release **non** configura NAT, IPv6 Router Advertisement, DNS64/NAT64, IP forwarding, firewall o route. Non dichiara che Internet sia stato inoltrato all'iPhone. Questa scelta evita di modificare la rete della vettura prima di aver identificato l'effettivo percorso CarPlay della specifica HU_MGU.

## Installazione via MGU Store (senza ENET)

1. Crea un repository GitHub **pubblico** vuoto.
2. Estrai questo ZIP sul PC nella cartella del repository. Il file `mgu-repo.json` deve rimanere nella radice del branch `main`.
3. Pubblica con Git (o GitHub Desktop), preservando il bit eseguibile del servizio. Da una shell nella cartella del repository:

   ```sh
   git add .
   git update-index --chmod=+x native/reski_carplay_wan_monitor/mgu-carplay-wan.js
   git commit -m "Add MGU CarPlay WAN Monitor"
   git push -u origin main
   ```

   Se il repository è appena creato e non ha ancora un branch locale, crea prima `main` con `git checkout -b main`.
4. In auto, apri **MGU Store → Settings → Add source**.
5. Inserisci `OWNER/REPOSITORY` (oppure l'URL GitHub), seleziona **Branch → main**.
6. Torna alla pagina Store, aggiorna l'elenco e installa **CarPlay WAN Monitor**.
7. Dopo l'installazione, il servizio parte automaticamente. Non è richiesto riavvio per questa versione.

Il formato `mgu-repo.json` è quello Repo tree previsto da MGU Store. I tool nativi possono essere dichiarati con un `service` e installati come servizio del sistema. Vedi la documentazione MGU Store: https://github.com/robertnisipeanu/mgu-store/blob/main/docs/PUBLISHING.md

## Dashboard

La dashboard è una pagina web locale, non una tile RHMI nativa nel menu Apps del display iDrive. Il tool si installa e si gestisce in MGU Store; per vedere la GUI apri Safari sull'iPhone mentre è collegato alla rete Wi-Fi della vettura. La dashboard è servita dalla MGU sulla porta TCP **8765** e usa l'indirizzo IP della MGU. Sulle installazioni che espongono la MGU all'indirizzo standard `172.16.222.97`, l'URL è:

`http://172.16.222.97:8765/`

Se questo indirizzo non risponde, l'IP effettivo può essere diverso: non assumere che l'indirizzo standard sia quello della rete CarPlay della propria auto.

Endpoint locali:

- `/` dashboard HTML;
- `/api/status` stato JSON;
- `/api/diagnostics.txt` rapporto diagnostico senza password/SSID completi;
- `/healthz` health check.

Il server accetta richieste solo da indirizzi locali (loopback, link-local, RFC1918 e ULA). Espone solo API GET, non offre comandi per cambiare la rete e non include credenziali Wi-Fi.

## Stato e limiti della release

| Funzione | 0.1.0 |
|---|---|
| Installazione da MGU Store repo branch | Sì, dopo pubblicazione del repository |
| Servizio systemd | Sì |
| Dashboard web locale | Sì |
| Rilevamento `mgu-uplink` / route table 110 | Sì, best effort |
| Contatori interfacce | Sì |
| Identificazione certa del segmento CarPlay | No, candidato euristico |
| Prova di connettività Internet end-to-end | No |
| NAT / IPv6 RA / DNS64 / NAT64 | No |
| Forwarding Internet verso iPhone | **No, disabilitato** |

## Rimozione

MGU Store → Installed → CarPlay WAN Monitor → Remove. Il tool possiede solo il proprio servizio e i propri file; non crea regole firewall o route da rimuovere.

## Requisiti

- BMW MGU / iDrive 7 (ID7), accesso MGU Store e MGU Uplink già installato.
- `node`, `ip`, `iw` e `systemctl` nel sistema MGU (la mancanza di un comando appare come stato non disponibile, non causa modifiche alla rete).

## Sicurezza

Non caricare log che contengano VIN, indirizzi MAC, SSID completi, password, token o chiavi. Il rapporto di questo servizio cerca di evitare questi dati, ma va comunque controllato prima di condividerlo.
