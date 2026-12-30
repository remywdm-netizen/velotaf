// Filet de sécurité : si le site n'a pas démarré au bout de 6 secondes (ancienne version gardée en cache,
// navigateur trop ancien…), on l'explique au lieu de laisser une page vide.
// Numéro de version : le même « ?v= » partout dans index.html, app.js et store.js ; l'augmenter à chaque mise à jour
// oblige les navigateurs à recharger tous les fichiers ensemble.
window.addEventListener("load", function () {
  setTimeout(function () {
    var ids = ["view-lock", "view-home", "view-who", "view-main"], shown = false;
    for (var i = 0; i < ids.length; i++) { var el = document.getElementById(ids[i]); if (el && !el.hidden) shown = true; }
    var banner = document.getElementById("banner");
    if (shown || !banner || !banner.hidden) return;
    banner.className = "banner err";
    banner.textContent = "Le site n'a pas pu démarrer. Rechargez la page. Si cela continue, fermez l'onglet et rouvrez le lien. (Ne supprimez pas les données du site : vous perdriez votre prénom et vos droits sur cet appareil.)";
    banner.hidden = false;
  }, 6000);
});
