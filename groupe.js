// Le groupe est protégé par un code d'accès choisi à sa création.
// L'emplacement des données dans Firebase est calculé à partir de ce code (PBKDF2-SHA-256) :
// il ne figure nulle part dans le site ni dans ce dépôt, et sans le code on ne peut pas les trouver.

/** Sel fixe propre à ce site : ne pas le changer, sinon le groupe deviendrait introuvable. */
export const KEY_SALT = "velotaf-acces-v1";
export const KEY_ITERATIONS = 250000;
/** Longueur minimale du code d'accès. */
export const MIN_PASS_LENGTH = 8;

/**
 * Ancien emplacement du groupe, quand il n'avait pas de code d'accès (il était visible dans ce dépôt public).
 * À la création du groupe protégé, son administrateur y récupère les réglages et les inscriptions,
 * puis vide l'ancien emplacement.
 */
export const LEGACY_GROUP_CODE = "9YVr3yck4YuE";
