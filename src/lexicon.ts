/**
 * Button labels, for banners no adapter recognises. A label matches when,
 * after normalising, it equals one of these exactly. Substring matching was
 * tried on paper and rejected: "accept" is inside "do not accept".
 *
 * Twelve languages. The lists are what I have seen and could check, not what
 * a native speaker would write, and they will be wrong in places.
 */

export type Intent = "reject" | "accept" | "manage" | "save";

const WORDS: Record<Intent, Record<string, string[]>> = {
  reject: {
    en: [
      "reject all", "reject", "reject all cookies", "reject cookies", "decline", "decline all", "decline all cookies",
      "decline cookies", "deny", "deny all", "refuse", "refuse all", "disagree", "i disagree", "do not accept",
      "i do not accept", "do not consent", "only necessary", "necessary only", "only necessary cookies",
      "necessary cookies only", "use necessary cookies only", "essential only", "only essential cookies",
      "essential cookies only", "continue without accepting", "continue without agreeing", "reject non-essential",
      "reject non-essential cookies", "reject optional cookies", "reject additional cookies", "reject all optional cookies",
      "strictly necessary only", "allow necessary only", "allow only necessary", "disagree and close",
    ],
    fr: [
      "tout refuser", "refuser", "refuser tout", "je refuse", "continuer sans accepter", "tout rejeter", "rejeter",
      "refuser les cookies", "refuser tous les cookies", "refuser et fermer", "cookies essentiels uniquement",
    ],
    de: [
      "alle ablehnen", "ablehnen", "nur notwendige", "nur notwendige cookies", "nur erforderliche", "nur erforderliche cookies",
      "nur essenzielle cookies", "nur essenzielle", "nicht akzeptieren", "verweigern", "alles ablehnen",
      "nur technisch notwendige", "ablehnen und schließen", "nicht zustimmen",
    ],
    es: [
      "rechazar todo", "rechazar", "rechazar todas", "rechazar todas las cookies", "rechazar cookies", "denegar",
      "no aceptar", "solo necesarias", "continuar sin aceptar", "rechazar y cerrar", "solo cookies necesarias",
    ],
    it: [
      "rifiuta tutto", "rifiuta", "rifiuta tutti", "rifiuto", "continua senza accettare", "nega", "solo necessari",
      "rifiuta tutti i cookie", "rifiuta e chiudi", "solo cookie necessari",
    ],
    nl: [
      "alles weigeren", "weigeren", "alles afwijzen", "afwijzen", "alleen noodzakelijke", "alleen noodzakelijk",
      "niet akkoord", "alle cookies weigeren", "alleen noodzakelijke cookies",
    ],
    pt: [
      "rejeitar tudo", "rejeitar", "recusar", "recusar tudo", "rejeitar todos", "apenas necessários",
      "rejeitar todos os cookies", "recusar todos", "não aceitar",
    ],
    sv: ["avvisa alla", "avvisa", "neka", "neka alla", "endast nödvändiga", "bara nödvändiga", "avböj", "avböj alla"],
    da: ["afvis alle", "afvis", "kun nødvendige", "afslå", "afslå alle", "kun nødvendige cookies"],
    no: ["avvis alle", "avvis", "kun nødvendige", "avslå", "avslå alle", "bare nødvendige"],
    pl: ["odrzuć wszystkie", "odrzuć", "odrzucam", "nie zgadzam się", "tylko niezbędne", "odmawiam"],
    fi: ["hylkää kaikki", "hylkää", "vain välttämättömät", "kiellä", "kiellä kaikki", "salli vain välttämättömät"],
  },
  accept: {
    en: [
      "accept all", "accept", "accept all cookies", "accept cookies", "i accept", "agree", "i agree", "agree to all",
      "allow all", "allow all cookies", "allow cookies", "yes, i agree", "yes i agree", "accept and continue",
      "agree and continue", "agree and close", "accept and close", "accept & close", "accept & continue", "consent",
      "accept additional cookies", "accept optional cookies", "agree & close", "yes, i accept", "allow",
    ],
    fr: [
      "tout accepter", "accepter", "accepter tout", "j'accepte", "j accepte", "accepter et fermer", "accepter et continuer",
      "accepter les cookies", "accepter tous les cookies", "autoriser tous les cookies", "accepter & fermer",
    ],
    de: [
      "alle akzeptieren", "akzeptieren", "zustimmen", "alle zulassen", "einverstanden", "akzeptieren und weiter",
      "alle cookies akzeptieren", "ich stimme zu", "alles akzeptieren", "zustimmen und weiter", "akzeptieren und schließen",
    ],
    es: [
      "aceptar todo", "aceptar", "aceptar todas", "aceptar todas las cookies", "acepto", "aceptar y continuar",
      "permitir todas", "aceptar cookies", "aceptar y cerrar", "permitir todo",
    ],
    it: [
      "accetta tutto", "accetta", "accetta tutti", "accetto", "accetta e chiudi", "accetta e continua", "consenti tutti",
      "accetta tutti i cookie", "accetta i cookie",
    ],
    nl: [
      "alles accepteren", "accepteren", "akkoord", "alle cookies accepteren", "ik ga akkoord", "alles toestaan",
      "cookies accepteren", "accepteer alles", "accepteer",
    ],
    pt: [
      "aceitar tudo", "aceitar", "aceitar todos", "aceito", "aceitar todos os cookies", "permitir todos", "aceitar cookies",
      "concordo",
    ],
    sv: ["acceptera alla", "acceptera", "godkänn alla", "godkänn", "tillåt alla", "acceptera alla cookies", "jag godkänner"],
    da: ["accepter alle", "accepter", "tillad alle", "ok til alle", "accepter alle cookies", "tillad alle cookies"],
    no: ["godta alle", "godta", "aksepter alle", "aksepter", "tillat alle", "godta alle cookies", "jeg godtar"],
    pl: ["akceptuj wszystkie", "akceptuję", "zaakceptuj wszystkie", "zgadzam się", "akceptuj", "zaakceptuj", "akceptuję wszystkie"],
    fi: ["hyväksy kaikki", "hyväksy", "salli kaikki", "hyväksy kaikki evästeet", "hyväksyn"],
  },
  manage: {
    en: [
      "manage options", "manage preferences", "manage cookies", "cookie settings", "cookies settings", "settings",
      "preferences", "customize", "customise", "more options", "options", "manage settings", "let me choose",
      "show purposes", "set preferences", "manage my cookies", "customize settings", "customise settings",
      "manage choices", "manage my choices", "cookie preferences", "manage cookie preferences", "view options",
    ],
    fr: [
      "paramétrer", "personnaliser", "gérer mes choix", "gérer les cookies", "paramètres", "paramétrer les cookies",
      "je choisis", "gérer les options", "paramètres des cookies", "personnaliser mes choix",
    ],
    de: [
      "einstellungen", "cookie-einstellungen", "cookie einstellungen", "einstellungen verwalten", "optionen verwalten",
      "anpassen", "mehr optionen", "auswahl anpassen", "einstellungen anpassen", "individuelle einstellungen",
    ],
    es: ["configurar", "gestionar opciones", "configuración", "personalizar", "más opciones", "configurar cookies", "gestionar cookies"],
    it: ["gestisci opzioni", "personalizza", "impostazioni", "gestisci preferenze", "più opzioni", "gestisci cookie"],
    nl: ["instellingen", "opties beheren", "voorkeuren beheren", "aanpassen", "meer opties", "cookie-instellingen", "cookie instellingen"],
    pt: ["gerir opções", "definições", "personalizar", "configurações", "gerenciar opções", "mais opções", "gerir cookies"],
    sv: ["inställningar", "hantera alternativ", "anpassa", "cookieinställningar", "hantera cookies"],
    da: ["indstillinger", "tilpas", "administrer", "cookieindstillinger", "vis detaljer"],
    no: ["innstillinger", "tilpass", "administrer alternativer", "flere valg"],
    pl: ["ustawienia", "zarządzaj opcjami", "dostosuj", "ustawienia zaawansowane"],
    fi: ["asetukset", "hallinnoi asetuksia", "mukauta", "evästeasetukset"],
  },
  save: {
    en: [
      "save", "save and exit", "save & exit", "save preferences", "save settings", "confirm my choices", "confirm choices",
      "save my choices", "confirm selection", "save and close", "save choices", "confirm", "save my preferences",
    ],
    fr: ["enregistrer", "valider mes choix", "enregistrer et fermer", "enregistrer mes choix", "valider", "confirmer mes choix"],
    de: ["speichern", "auswahl speichern", "auswahl bestätigen", "speichern und schließen", "einstellungen speichern", "auswahl akzeptieren"],
    es: ["guardar", "guardar y salir", "confirmar mis preferencias", "guardar preferencias", "guardar configuración"],
    it: ["salva", "salva ed esci", "conferma le mie scelte", "salva preferenze", "salva e chiudi"],
    nl: ["opslaan", "keuze opslaan", "opslaan en afsluiten", "voorkeuren opslaan", "selectie opslaan"],
    pt: ["guardar", "salvar", "confirmar as minhas escolhas", "guardar preferências", "salvar preferências"],
    sv: ["spara", "spara inställningar", "spara och stäng", "bekräfta mina val"],
    da: ["gem", "gem indstillinger", "gem og luk", "bekræft valg"],
    no: ["lagre", "lagre innstillinger", "lagre og lukk", "bekreft valg"],
    pl: ["zapisz", "zapisz ustawienia", "zapisz i zamknij", "potwierdź wybór"],
    fi: ["tallenna", "tallenna asetukset", "tallenna valinnat", "vahvista valinnat"],
  },
};

/** Lowercase, straighten apostrophes, drop punctuation and symbols at the edges, collapse spaces. */
export function normaliseLabel(label: string): string {
  return label
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\s\u00a0]+/g, " ")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .trim();
}

const INDEX = new Map<string, { intent: Intent; language: string }[]>();
for (const [intent, languages] of Object.entries(WORDS) as [Intent, Record<string, string[]>][]) {
  for (const [language, labels] of Object.entries(languages)) {
    for (const label of labels) {
      const key = normaliseLabel(label);
      const list = INDEX.get(key) ?? [];
      list.push({ intent, language });
      INDEX.set(key, list);
    }
  }
}

/** Which intents a label could carry, with the language of the list it was found in. */
export function matchLabel(label: string): { intent: Intent; language: string }[] {
  return INDEX.get(normaliseLabel(label)) ?? [];
}

/** The lexicon as plain data, for passing into the page. */
export function lexiconFor(intent: Intent): string[] {
  return [...INDEX.entries()].filter(([, hits]) => hits.some((hit) => hit.intent === intent)).map(([label]) => label);
}

export const LANGUAGES = Object.keys(WORDS.reject);

/** Words that mark an element or its container as being about consent. Used on ids, classes and nearby text. */
export const CONSENT_CONTEXT =
  /cookie|consent|gdpr|rgpd|dsgvo|privacy|datenschutz|einwilligung|confidentialit|privacidad|privacidade|samtycke|samtykke|zgod|evästee|keks|cmp\b|onetrust|didomi|truste|usercentrics|cookiebot|qc-cmp|sp_message|fc-consent/i;
