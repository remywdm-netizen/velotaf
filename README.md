# Vélotaf

Site web pour organiser un groupe qui va au travail à vélo, en semaine comme le week-end.

- **Le prochain trajet** : qui fait l'aller, qui fait le retour, à quelle heure chacun part le matin et repart le soir, et d'où il part le matin.
- **La semaine** : planning du lundi au dimanche ; toucher une de ses cases ouvre le réglage du jour (aller, retour, horaires, point de départ).
- **Annonces** : « 5 min de retard », « Crevaison », « Je ne viens pas »… ou un message libre.
- **Ce mois-ci** : nombre de trajets, kilomètres roulés et CO₂ évité.
- **Réglages** : point de rendez-vous, heures de départ, distance, arrivée, itinéraire.

Le site héberge **un seul groupe**. Pas de compte à créer : on ouvre le site et chaque cycliste choisit
son prénom, retenu sur son téléphone. Le site fonctionne sur mobile et peut être ajouté à l'écran d'accueil.

Les données sont stockées dans **Firebase Firestore** (gratuit pour cet usage) et le site est hébergé sur
**GitHub Pages** (gratuit). Aucun serveur à gérer.

---

## Mise en route (≈ 10 minutes)

### 1. Créer la base de données Firebase

1. Allez sur <https://console.firebase.google.com> et connectez-vous avec un compte Google.
2. **Créer un projet** (ex. `velotaf`). Google Analytics n'est pas nécessaire.
3. Dans le menu **Créer → Firestore Database** : **Créer une base de données**, choisissez un emplacement
   européen (ex. `europe-west9` Paris), puis démarrez en **mode production**.
4. Onglet **Règles** de Firestore : remplacez tout le contenu par celui du fichier [`firestore.rules`](firestore.rules),
   puis **Publier**.
5. Revenez à la **vue d'ensemble du projet**, cliquez sur l'icône **Web `</>`** pour ajouter une application web
   (nom libre, pas besoin de Firebase Hosting). Firebase affiche un bloc `firebaseConfig = { … }`.
6. Copiez ces valeurs dans [`firebase-config.js`](firebase-config.js) et faites un commit.
7. Menu **Créer → Authentication** : **Commencer**, onglet **Méthode de connexion**, choisissez **Anonyme**,
   activez-le puis **Enregistrer**. C'est invisible pour les cyclistes : cela sert à reconnaître chaque appareil,
   pour que seuls les administrateurs puissent modifier les réglages du groupe.

Ces valeurs ne sont pas secrètes : elles identifient le projet. La protection vient des règles Firestore.

### 2. Publier le site avec GitHub Pages

1. Sur GitHub, dans le dépôt : **Settings → Pages**.
2. **Source** : *Deploy from a branch*, branche `main`, dossier `/ (root)`, **Save**.
3. Après une minute, le site est en ligne à `https://<votre-compte>.github.io/<nom-du-depot>/`.

### 3. Créer le groupe

1. Ouvrez le site et touchez **« Créez-le »** : choisissez le nom du groupe, un **code d'accès**
   (8 caractères minimum, une petite phrase par exemple) et votre prénom. Vous en devenez l'administrateur.
   Si cet appareil administrait déjà l'ancien groupe sans code, ses réglages et ses inscriptions sont repris,
   puis l'ancien emplacement est vidé.
2. Remplissez les réglages (rendez-vous, horaires, distance).
3. Envoyez aux collègues **le lien d'invitation** (bouton « Copier » en haut du planning), en message privé.
   Ou donnez-leur l'adresse du site et le code d'accès.

Le code d'accès ne peut pas être récupéré : notez-le. L'emplacement des données est calculé à partir de lui
(PBKDF2-SHA-256, 250 000 tours) ; il n'apparaît ni dans le site ni dans ce dépôt.

---

## Essayer sans rien configurer

Tant que `firebase-config.js` est vide, le site tourne en **mode démo** : tout reste dans votre navigateur.
Pour le lancer sur votre ordinateur :

```bash
python3 -m http.server 8000
# puis ouvrez http://localhost:8000
```

(Un simple double-clic sur `index.html` ne suffit pas : les modules JavaScript exigent un serveur.)

---

## Sécurité et vie privée

### Ce que voit l'extérieur (Google, GitHub, un curieux)

- **Les données sont chiffrées dans le navigateur** (AES-256-GCM) avant d'être envoyées. Nom du groupe,
  rendez-vous, itinéraire, prénoms, trajets, horaires et annonces : Firebase ne stocke qu'un bloc illisible.
  La clé vient du code d'accès et ne quitte jamais les téléphones.
- Firebase ne voit en clair que des identifiants anonymes et aléatoires (appareils, administrateurs, fiches)
  et le nombre de fiches du groupe.
- Le site n'appelle que deux services Google : la connexion anonyme et la base Firestore.
  Les polices et le SDK Firebase sont hébergés sur le site lui-même : aucune requête vers Google Fonts ou gstatic.
- Aucune statistique de visite, aucun traceur. La page demande à ne pas être indexée par les moteurs
  de recherche et ne transmet aux autres sites que son adresse, jamais le lien d'invitation.
- Le dépôt GitHub ne contient aucune donnée du groupe.

### Accès au groupe

- **Le planning n'est lisible qu'avec le code d'accès ou le lien d'invitation.** L'adresse du site seule ne donne
  accès à rien. Le lien d'invitation vaut le code : envoyez-le en privé, ne le publiez pas.
- Si le code ou le lien a fuité, recréez le groupe avec un nouveau code (bouton « Quitter le groupe sur cet
  appareil », puis « Créez-le ») et envoyez le nouveau lien.
- Il est impossible de lister les groupes existants (règle `allow list: if false`), et il faut être connecté
  (connexion anonyme Firebase) pour lire quoi que ce soit.
- Seuls les administrateurs peuvent modifier les réglages.
- La page refuse de charger du code venant d'ailleurs que du site, de Firebase et de Google Fonts
  (politique de sécurité du contenu, CSP).
- Seuls les prénoms, les jours cochés et les annonces des 2 dernières heures sont stockés (elles s'effacent ensuite). Les jours de plus de 2 mois
  sont effacés automatiquement à la prochaine modification de chaque cycliste.
- Les règles vérifient la forme et la taille des données envoyées.

### Protections supplémentaires conseillées (console Google, 5 minutes)

1. **Restreindre la clé d'API au site** : [console.cloud.google.com](https://console.cloud.google.com) → projet
   `velotaf-fde7a` → *API et services* → *Identifiants* → la clé « Browser key » → *Restrictions relatives aux
   applications* : **Sites Web**, ajoutez `https://remywdm-netizen.github.io/*` (et `http://localhost:8000/*`
   pour les essais). Enregistrez.
2. **Alerte de budget** : *Facturation* → *Budgets et alertes*, si vous avez activé la facturation.

Pour ne garder qu'un groupe, la console Firebase permet de supprimer à la main un groupe créé par erreur.

## Utilisation

- Trois onglets : **Trajet** (prochain trajet, statistiques du mois, récompenses, itinéraire), **Semaine** (grille
  des 7 jours, toucher une case pour régler ses horaires) et **Discussion** (annonces effacées au bout de 2 h ;
  une pastille compte les nouveaux messages).
- **Badges de récompense** à 100, 500 et 1 000 km parcourus. Chaque aller ou retour coché compte la distance du
  groupe (réglage « Distance aller »). Les trajets de plus de 35 jours restent comptés dans le total.
- **iPhone, écran d'accueil** : ouvrez le planning (après avoir choisi votre prénom), puis Partager → « Sur l'écran
  d'accueil ». Si l'icône demande le code, collez votre lien personnel dans le champ.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `index.html` | Structure de la page |
| `style.css` | Mise en forme (clair et sombre) |
| `app.js` | Logique : planning, annonces, statistiques, réglages |
| `groupe.js` | Paramètres du code d'accès (sel, nombre de tours) et ancien emplacement du groupe |
| `demarrage.js` | Message d'aide si le site ne démarre pas (au lieu d'une page vide) |
| `store.js` | Accès aux données (Firestore, ou navigateur en mode démo) |
| `firebase-config.js` | Configuration Firebase à remplir |
| `firestore.rules` | Règles de sécurité à coller dans la console Firebase |
| `manifest.webmanifest`, `icon.svg` | Ajout à l'écran d'accueil du téléphone |
| `fonts/` | Polices Barlow et JetBrains Mono (licence SIL OFL) |
| `vendor/firebase/` | SDK Firebase 10.12.2 (licence Apache-2.0), hébergé sur le site |

## Limites connues

- Seuls les **administrateurs** modifient les réglages (rendez-vous, horaires, distance, itinéraire). La personne
  qui crée le groupe en est administratrice ; elle peut cocher d'autres membres dans les réglages.
- Le droit d'administrateur est lié à l'appareil et au navigateur. Si l'administrateur change de téléphone,
  un autre administrateur doit lui redonner le droit. S'il n'y en a pas d'autre, modifiez le champ `admins`
  du groupe dans la console Firebase (Firestore → `groups` → le groupe).
- **Chaque prénom est verrouillé sur les appareils de son propriétaire** (5 au plus : téléphone, icône de l'écran
  d'accueil, ordinateur…) : personne d'autre ne peut modifier ses trajets (les règles Firebase le vérifient).
  Sur un autre appareil, le prénom apparaît avec un cadenas 🔒. On relie un appareil de plus avec son lien personnel.
- Si quelqu'un change de téléphone (ou vide son navigateur), un administrateur ouvre **Réglages → Prénoms
  verrouillés → Libérer** ; la personne rouvre le lien d'invitation et reprend son prénom, avec ses trajets.
- **Lien personnel** (bouton « Mon lien perso ») : il ouvre le groupe à votre nom sur un autre appareil, sans
  administrateur. La barre d'adresse le contient pendant que vous êtes dans le planning : c'est ce qui permet à
  l'icône de l'écran d'accueil de l'iPhone (qui a sa propre mémoire, séparée de Safari) de vous reconnaître.
  Ne le partagez pas. Firebase ne garde que son empreinte.
- **Code administrateur** : créé avec le groupe (et remplaçable dans Réglages), il n'est affiché qu'une fois.
  Sur un nouveau téléphone, l'administrateur ouvre le lien d'invitation, touche « Administrateur sur un nouvel
  appareil ? », saisit le code, puis touche deux fois son prénom 🔒 pour le reprendre. Firebase ne garde que
  l'empreinte SHA-256 du code ; les règles vérifient la preuve côté serveur.
