# 3uTools : cartographie et architecture d'un agent iOS (rea-app)

Date : 6 décembre 2026. Analyse **statique, en lecture seule** des installations présentes sur le PC Windows (`C:\Program Files\3uTools9`, 586 Mo, et `C:\Program Files (x86)\3uToolsV3`, 297 Mo). Rien n'a été exécuté ni modifié. Méthode : tables d'imports/exports PE (`objdump -p`) et chaînes (`strings`). Aucun code de 3uTools n'est copié ici : seuls les noms d'API publiques et de services Apple sont relevés, dans un but d'interopérabilité.

Légende : **[obs]** observé dans les binaires · **[inf]** déduction · **[hyp]** hypothèse à valider.

## 1. Ce qu'est 3uTools techniquement

- Application **C++ / Qt 5** x64 (Qt WebEngine pour les pages web embarquées, FFmpeg pour les médias, SQLCipher pour les bases chiffrées). [obs]
- `3uTools.exe` n'est qu'une coquille UI : toute la logique appareil est dans des DLL `idm_*.dll` (« iDevice Manager ») qui exportent une API C plate. [obs]
- Les `idm_*.dll` **n'importent pas `MobileDevice.dll` d'Apple** : ils parlent eux-mêmes les protocoles (plist + OpenSSL), à la manière de libimobiledevice. [obs] Ils s'appuient sur le **service « Apple Mobile Device Service »** de Windows (usbmuxd d'Apple, TCP 127.0.0.1:27015) pour joindre l'appareil (`AMDServiceIsRun`, `kLibUSBMuxVersion`, `usbmuxd-???`). [obs/inf]
- `libidevicerestore.dll` = un fork de **idevicerestore + libirecovery** (exports `irecv_*`, `ios_restore`, `ios_rqshsh`). [obs]
- `librxpc.dll` et `libidm_go.dll` sont en **Go (cgo)**. `librxpc` gère le **tunnel RemoteXPC d'iOS 17+** (`start_tunnel`, `start_tap`, `wait_tunnel`) et s'en sert pour la capture d'écran et la localisation simulée. [obs] C'est l'équivalent du `tunneld` de pymobiledevice3 ou de go-ios. [inf]
- `itunesFlashDll/` embarque une copie de la pile Apple (MobileDevice.dll, CoreFoundation, AirTrafficHost) pour le flash via `iTunesFlash.exe`, en secours. [obs]
- `iCloudDll/` embarque la pile iCloud Windows (AOSKit, CoreADI, `Anisette.exe`) pour générer les en-têtes Anisette des requêtes iCloud. [obs]

## 2. Carte fonctionnelle → services Apple

| Module 3uTools [obs] | Fonctions exportées (extrait)                                                                                                               | Services / protocoles Apple utilisés                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `idm_info`           | lecture infos, batterie détaillée, disque, IORegistry, pair record, redémarrage, recovery, mode développeur, Wi-Fi debug, check iCloud/FMIP | `lockdownd` (GetValue), `diagnostics_relay`, `mobile.battery`                          |
| `idm_fm`             | gestionnaire de fichiers (File2Dev, File2PC, DelDir)                                                                                        | `com.apple.afc`, `afc2` (jailbreak), `house_arrest` (conteneurs d'apps)                |
| `idm_app`            | liste/installe/désinstalle/archive les apps, icônes, fond d'écran, profils MDM et provisioning                                              | `installation_proxy`, `springboardservices`, `MCInstall`, `misagent`                   |
| `idm_backup`         | sauvegarde/restauration, chiffrement, décodage des backups                                                                                  | `mobilebackup2`                                                                        |
| `idm_datamgr`        | contacts, notes, calendriers, signets, livres, SMS                                                                                          | `mobilesync` + lecture des bases SQLite issues du backup                               |
| `idm_media`          | musique, sonneries, photos, playlists                                                                                                       | `atc` (AirTrafficHost), AFC                                                            |
| `idm_other`          | capture d'écran, localisation simulée, processus, syslog, signature d'IPA, `iproxy`                                                         | `screenshotr`, `dt.simulatelocation`, `instruments.remoteserver` (DTX), `syslog_relay` |
| `libidevicerestore`  | flash/restauration firmware, SHSH                                                                                                           | mode Recovery/DFU (USB brut), TSS d'Apple                                              |
| `librxpc` (Go)       | tunnel iOS 17+, capture, localisation                                                                                                       | RemoteXPC / RSD / CoreDevice via tunnel TUN                                            |
| `idm_jb*`, `idm_aia` | jailbreak, activation, contournement d'assistant                                                                                            | **hors périmètre (voir §5)**                                                           |

## 3. Architecture proposée pour l'agent [hyp]

Objectif supposé : un agent pilotable par LLM (MCP) qui fait l'essentiel de 3uTools sur Windows, construit sur des briques **open source** plutôt que sur les DLL de 3uTools.

```
 Agent LLM (Claude Code, Cursor…) ──MCP──► rea-device (serveur MCP, TypeScript)
                                              │  outils : device.list, device.info, apps.*, files.*,
                                              │  backup.*, screen.capture, location.set, syslog.tail,
                                              │  restore.* (confirmation obligatoire)
                                              ▼
                                  Moteur appareil (sidecar)
                                  pymobiledevice3 (Python) — recommandé
                                  ou go-ios (binaire Go unique, sortie JSON)
                                              │
                ┌─────────────────────────────┼─────────────────────────────┐
                ▼                             ▼                             ▼
   usbmuxd (Apple Mobile Device     tunnel RSD iOS 17+ (TUN,      libirecovery / idevicerestore
   Service, 127.0.0.1:27015)        droits admin sous Windows)     (Recovery/DFU, flash)
```

Choix et raisons :

- **Serveur MCP en TypeScript** : même pile que rea-app (Node 22+, contrats MCP, `Result`, gestion de processus de `src/process/`). Il peut vivre dans `src/device/` ou dans un paquet séparé.
- **pymobiledevice3 comme moteur** : c'est la bibliothèque ouverte la plus complète aujourd'hui (lockdown, AFC, installation_proxy, mobilebackup2, DVT/instruments, localisation, tunnels iOS 17+, restore). go-ios est l'alternative si on veut un seul exécutable sans Python. libimobiledevice (C) est moins à jour pour iOS 17+.
- **Usage de REA lui-même** : REA sert à continuer l'étude de 3uTools (désassemblage ciblé des `idm_*.dll` avec Ghidra/IDA, capture du trafic usbmux avec la capture réseau) quand un comportement précis reste flou, par exemple l'ordre exact des requêtes `diagnostics_relay` pour la batterie détaillée.
- **Sécurité par défaut** : opérations destructrices (restore, effacement, désinstallation, profils) derrière une confirmation explicite ; journal des actions.

Plan par étapes :

1. **MVP lecture** : liste des appareils, infos, batterie, stockage, apps installées, syslog. Zéro écriture.
2. **Fichiers et apps** : AFC/house_arrest, install/désinstall IPA, capture d'écran.
3. **Sauvegardes** : backup/restore mobilebackup2, lecture contacts/SMS/notes depuis le backup.
4. **iOS 17+ et outils dev** : tunnel RSD, localisation simulée, processus.
5. **Firmware** : flash/restore via idevicerestore, avec garde-fous.

## 4. Questions qui orientent la suite

1. Quelles fonctions de 3uTools veux-tu en premier (infos, fichiers, apps, backups, flash, localisation…) ?
2. Plateforme cible : Windows uniquement, ou aussi macOS/Linux ?
3. Forme de « l'agent » : serveur MCP piloté par un LLM, application avec UI, ou service/CLI local ?
4. Moteur : Python (pymobiledevice3) accepté, ou tu veux un binaire unique (go-ios) ?
5. Le code va dans ce fork de REA (`src/device/`) ou dans un dépôt dédié ?

## 5. Périmètre exclu

Contournement d'Activation Lock/iCloud, saut d'assistant d'activation sur un appareil qui n'est pas à toi, et redistribution des DLL ou binaires Apple/3uTools. Le jailbreak de ses propres appareils reste possible via des outils publics, mais n'est pas proposé dans le MVP.

## Sources

- [libimobiledevice](https://libimobiledevice.org/)
- [pymobiledevice3 (PyPI)](https://pypi.org/project/pymobiledevice3/4.1.1)
- [imobiledevice-net](https://www.github.com/libimobiledevice-win32/imobiledevice-net)
