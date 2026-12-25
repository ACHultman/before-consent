/**
 * Sources for the "what regulators have said" section. Kept apart from the
 * findings on purpose: the tool reports what a browser did, and these are
 * other people's statements about the law.
 */
export interface Source {
  title: string;
  who: string;
  date: string;
  url: string;
  /** One sentence, paraphrased, about what the source says. */
  says: string;
}

export const REGULATORS_NOTE =
  "This section is not legal advice and is not a conclusion about this site. It lists what courts and regulators have published about storing or reading information on a device before consent. Whether any request above needed consent depends on its purpose, on where the visitor and the site are, and on facts a request log does not contain.";

export const REGULATORS: Source[] = [
  {
    title: "Directive 2002/58/EC (ePrivacy), Article 5(3), as amended by 2009/136/EC",
    who: "European Union",
    date: "2009",
    url: "https://www.legislation.gov.uk/eudr/2002/58/article/5",
    says: "Storing information on a user's device, or reading information stored there, is allowed only with the user's consent given after clear and comprehensive information, except where strictly necessary for a service the user asked for.",
  },
  {
    title: "Case C-673/17 Planet49, press release No 125/19",
    who: "Court of Justice of the EU",
    date: "1 October 2019",
    url: "https://curia.europa.eu/jcms/upload/docs/application/pdf/2019-10/cp190125en.pdf",
    says: "Consent to cookies is not valid when it is given by a pre-checked box the user has to deselect, whether or not the stored information is personal data.",
  },
  {
    title: "Guidelines 05/2020 on consent under Regulation 2016/679, version 1.1",
    who: "European Data Protection Board",
    date: "4 May 2020",
    url: "https://www.edpb.europa.eu/system/files/documents/files/file1/edpb_guidelines_202005_consent_en.pdf",
    says: "Access to a service must not be made conditional on consenting to storage on the device (paragraph 39), and scrolling or swiping through a page is not a clear and affirmative action (paragraph 86).",
  },
  {
    title: "Report of the work undertaken by the Cookie Banner Taskforce",
    who: "European Data Protection Board",
    date: "17 January 2023",
    url: "https://www.edpb.europa.eu/system/files/documents/2023-01/edpb_20230118_report_cookie_banner_taskforce_en.pdf",
    says: "By default, no cookies that require consent can be set without consent (paragraph 7). Most authorities on the taskforce treated a banner with an accept button and no reject option on the same layer as an infringement; a few did not (paragraph 8). The report calls its positions a minimum threshold, not recommendations.",
  },
  {
    title: "Guidelines 2/2023 on the technical scope of Article 5(3) of the ePrivacy Directive, version 2.0",
    who: "European Data Protection Board",
    date: "7 October 2024",
    url: "https://www.edpb.europa.eu/system/files/documents/2024-10/edpb_guidelines_202302_technical_scope_art_53_eprivacydirective_v2_en_0.pdf",
    says: "Article 5(3) is not only about cookies. The guidelines work through tracking pixels, tracking URLs and unique identifiers, and treat collecting an identifier through a tracking URL or pixel as gaining access to the device (paragraph 51).",
  },
  {
    title: "Délibération n° 2020-091: lignes directrices sur les cookies et autres traceurs",
    who: "CNIL (France)",
    date: "17 September 2020",
    url: "https://www.cnil.fr/sites/cnil/files/atoms/files/lignes_directrices_de_la_cnil_sur_les_cookies_et_autres_traceurs.pdf",
    says: "Consent has to be collected before any action that stores information on the device or reads information stored there (paragraph 4, in French).",
  },
  {
    title: "Guidance note: cookies and other tracking technologies",
    who: "Data Protection Commission (Ireland)",
    date: "April 2020",
    url: "https://www.dataprotection.ie/sites/default/files/uploads/2020-04/Guidance%20note%20on%20cookies%20and%20other%20tracking%20technologies.pdf",
    says: "Pre-checked boxes, sliders or other controls set to on by default are not permitted, and scrolling is not consent.",
  },
  {
    title: "Case C-604/22 IAB Europe, press release No 44/24",
    who: "Court of Justice of the EU",
    date: "7 March 2024",
    url: "https://curia.europa.eu/jcms/upload/docs/application/pdf/2024-03/cp240044en.pdf",
    says: "A TC string holds a user's preferences, and where it can be linked to an identifier such as an IP address it is personal data. This is why this tool shows only an excerpt of one by default.",
  },
  {
    title: "Guidelines on privacy and online behavioural advertising",
    who: "Office of the Privacy Commissioner of Canada",
    date: "revised 2025",
    url: "https://www.priv.gc.ca/en/privacy-topics/technology/online-privacy-tracking-cookies/tracking-and-ads/gl_ba_1112/",
    says: "A different model from the EU's: opt-out consent for behavioural advertising can be reasonable if there is clear notice at or before collection, an easy opt-out that takes effect immediately and persists, and no sensitive data. It also says not to use tracking that people cannot decline, such as device fingerprinting. The same request log reads differently under this rule.",
  },
];
