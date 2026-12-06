# Parité fonctionnelle avec 3uTools

Objectif : couvrir les fonctions de 3uTools en les **réécrivant** sur des briques
ouvertes, sans charger ni redistribuer les DLL de 3uTools ou d'Apple.

## 1. Inventaire des binaires (6 décembre 2026, lecture seule)

332 fichiers PE dans les deux installations (`3uTools9` x64 : 232, `3uToolsV3`
x86, ancienne version : 100).

| Catégorie            | 3uTools9 | 3uToolsV3 | Rôle                                                 |
| -------------------- | -------- | --------- | ---------------------------------------------------- |
| Propres à 3uTools    | 50       | 24        | logique métier (`idm_*`, `lib*`, exécutables)        |
| Pile Apple embarquée | 25       | 6         | MobileDevice, CoreFoundation, AirTrafficHost, iCloud |
| Qt 5                 | 37       | 31        | interface                                            |
| FFmpeg / images      | 11       | 13        | conversion vidéo, sonneries, HEIC                    |
| Tierces génériques   | 43       | 23        | OpenSSL, curl, zlib, SQLite/SQLCipher, ICU, 7-Zip…   |
| Runtime MSVC         | 66       | 3         | sans intérêt                                         |

Modules propres à 3uTools9 et ce qu'ils exportent :

| Module                             | Rôle observé (exports)                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `idm_info`                         | infos, batterie, disque, IORegistry, pair record, iCloud/FMIP, mode dev, Wi-Fi debug, recovery, reboot |
| `idm_fm`                           | fichiers AFC / house_arrest                                                                            |
| `idm_app`                          | apps, icônes, fond d'écran, profils MDM et provisioning, ipcc, effacement MDM                          |
| `idm_backup`                       | sauvegarde/restauration, mot de passe, décodage, effacement                                            |
| `idm_datamgr`                      | contacts, notes, calendrier, signets, livres, SMS                                                      |
| `idm_media`                        | musique, sonneries, podcasts, playlists, photos/albums                                                 |
| `idm_other`                        | capture, localisation simulée, processus, syslog, signature IPA, iproxy, clé USB bootable              |
| `idm_sync`                         | synchronisation                                                                                        |
| `idm_jb*`, `idm_813`               | jailbreak (iOS 6 à 9, 8.1.3)                                                                           |
| `idm_aia`                          | activation, saut de l'assistant, AppSync                                                               |
| `libidevicerestore`                | flash, SHSH, recovery/DFU (fork idevicerestore + libirecovery)                                         |
| `librxpc` (Go)                     | tunnel RemoteXPC iOS 17+, capture, localisation                                                        |
| `libidm_go` (Go)                   | liste appareils, backup, sysdiagnose                                                                   |
| `libicloudpd`                      | téléchargement des photos iCloud (connexion + 2FA)                                                     |
| `iTunesdll/libitab64`, `asrp64`    | connexion Apple ID (SRP) et achat App Store                                                            |
| `libacmr` (Go)                     | connexion compte développeur, génération certificat et profil                                          |
| `libitunesfix`                     | réparation pilotes USB Apple, test du service AMD                                                      |
| `download.dll` (Go)                | téléchargeur P2P (firmwares, apps)                                                                     |
| `libimagecompare`, `libphoto`      | comparaison d'images, base Photos                                                                      |
| `files/adb` (`adb.exe`, `hdc.exe`) | Android et HarmonyOS                                                                                   |
| `files/patchtools`                 | 7-Zip                                                                                                  |

## 2. Matrice de parité

État : ✅ fait dans l'agent · 🟡 prévu, brique ouverte identifiée · ⛔ exclu

| Fonction 3uTools                                                     | Brique ouverte                                       | État                               |
| -------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------- |
| Liste des appareils, infos, IMEI, état d'activation                  | pymobiledevice3 lockdown                             | ✅                                 |
| Batterie détaillée                                                   | diagnostics_relay                                    | ✅                                 |
| Stockage                                                             | lockdown disk_usage                                  | ✅                                 |
| Apps installées                                                      | installation_proxy                                   | ✅                                 |
| Syslog temps réel                                                    | syslog_relay                                         | ✅                                 |
| Profils MDM et provisioning (liste)                                  | mobile_config, misagent                              | ✅                                 |
| Gestionnaire de fichiers (lire, exporter)                            | AFC, house_arrest                                    | ✅                                 |
| Export photos/vidéos (DCIM)                                          | AFC                                                  | ✅                                 |
| Capture d'écran                                                      | screenshotr / DVT                                    | ✅ (nécessite l'image développeur) |
| Icônes, fond d'écran                                                 | springboardservices                                  | ✅                                 |
| Rapports de plantage                                                 | crashreportcopymobile                                | ✅                                 |
| Envoi/suppression de fichiers                                        | AFC                                                  | ✅ (confirmation)                  |
| Installer/désinstaller IPA, ipcc                                     | installation_proxy                                   | ✅ (confirmation)                  |
| Installer/supprimer un profil                                        | mobile_config                                        | ✅ (confirmation)                  |
| Renommer, redémarrer, éteindre, recovery                             | lockdown, diagnostics                                | ✅ (confirmation)                  |
| Sauvegarde/restauration, chiffrement, mot de passe                   | mobilebackup2                                        | 🟡                                 |
| Contacts, calendriers, signets                                       | mobilesync                                           | 🟡                                 |
| SMS, notes, WhatsApp depuis une sauvegarde                           | lecture SQLite des backups                           | 🟡                                 |
| Localisation simulée, processus                                      | DVT / tunnel iOS 17+                                 | 🟡                                 |
| Mode développeur, Wi-Fi debug, image développeur                     | amfi, mounter                                        | 🟡                                 |
| Sortie de recovery, infos DFU                                        | libirecovery / pymobiledevice3 irecv                 | 🟡                                 |
| Flash firmware, vérif SHSH                                           | pymobiledevice3 restore / idevicerestore, tsschecker | 🟡 (confirmation forte)            |
| Téléchargement des firmwares                                         | API ipsw.me + vérif SHA                              | 🟡                                 |
| Sonneries, musique                                                   | AFC + base iTunes_Control / ATC                      | 🟡 (complexe)                      |
| Ajout de photos dans la photothèque                                  | pas de voie ouverte fiable                           | 🟡 (à étudier avec REA)            |
| Signature IPA avec ton propre certificat                             | zsign                                                | 🟡                                 |
| Vérif iCloud/Find My (lecture)                                       | lockdown values                                      | 🟡                                 |
| Photos iCloud de ton propre compte                                   | icloudpd                                             | 🟡                                 |
| Android / HarmonyOS                                                  | adb / hdc                                            | 🟡                                 |
| Réparation des pilotes Apple sous Windows                            | réinstallation Apple Devices                         | 🟡 (guide)                         |
| Jailbreak d'anciens iOS                                              | outils publics (checkra1n, palera1n)                 | 🟡 (hors MVP)                      |
| Contournement d'activation, saut d'assistant sur appareil verrouillé | —                                                    | ⛔                                 |
| AppSync (apps non signées)                                           | —                                                    | ⛔                                 |
| Achat App Store et connexion Apple ID par protocole privé            | —                                                    | ⛔                                 |
| Téléchargement P2P de 3uTools                                        | —                                                    | ⛔ (inutile)                       |

## 3. Pourquoi ne pas charger les DLL

- Elles sont propriétaires, sans documentation, et leur licence interdit cet usage.
- Elles changent à chaque version de 3uTools ; l'agent casserait sans prévenir.
- Elles n'existent que sous Windows ; les briques ouvertes couvrent Windows, macOS et Linux.
- REA reste l'outil pour comprendre un comportement précis d'une DLL et le réimplémenter.
