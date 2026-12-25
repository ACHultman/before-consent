import type { BrowserContext, ElementHandle, Frame, Page } from "playwright";

import { judge, readConsentState, signature } from "./consent-state.js";
import { CONSENT_CONTEXT, lexiconFor, type Intent } from "./lexicon.js";
import type { CmpId, ConsentOutcome } from "./types.js";
import { Deadline, MAX_FRAMES, within } from "./within.js";

/**
 * Finding and operating a consent banner.
 *
 * There are six adapters for platforms whose markup is known, and a fallback
 * that reads button labels. An adapter is a list of plans; a plan is a list
 * of steps; a step is "click the first visible one of these". Nothing here
 * types into a field, submits a form or follows a link.
 *
 * The outcome says what was clicked and what was read back afterwards.
 * "verified" is only ever set by consent-state.ts.
 */

type Choice = "reject" | "accept";

/** A step target: a CSS selector, optionally narrowed to elements whose label carries an intent. */
interface Target {
  css: string;
  intent?: Intent;
}
type Step = (string | Target)[];
interface Plan {
  /** Fixed phrase for the report. */
  name: string;
  steps: Step[];
}

interface Adapter {
  id: Exclude<CmpId, "tcf-generic" | "heuristic">;
  /** Elements whose presence means the platform is on the page. */
  markers: string;
  /** Globals whose presence means the same. */
  globals: string[];
  reject: Plan[];
  accept: Plan[];
}

const ADAPTERS: Adapter[] = [
  {
    id: "onetrust",
    markers: "#onetrust-banner-sdk, #onetrust-consent-sdk",
    globals: ["OneTrust", "OnetrustActiveGroups"],
    reject: [
      { name: "reject button on the banner", steps: [["#onetrust-reject-all-handler"]] },
      {
        name: "preference centre, then refuse all",
        steps: [["#onetrust-pc-btn-handler"], [".ot-pc-refuse-all-handler"]],
      },
      {
        name: "preference centre, then confirm the choices as presented",
        steps: [["#onetrust-pc-btn-handler"], [".save-preference-btn-handler"]],
      },
    ],
    accept: [{ name: "accept button on the banner", steps: [["#onetrust-accept-btn-handler"]] }],
  },
  {
    id: "cookiebot",
    markers: "#CybotCookiebotDialog",
    globals: ["Cookiebot", "CookieConsent"],
    reject: [
      {
        name: "decline button on the dialog",
        steps: [["#CybotCookiebotDialogBodyButtonDecline", "#CybotCookiebotDialogBodyLevelButtonLevelOptinDeclineAll"]],
      },
    ],
    accept: [
      {
        name: "allow-all button on the dialog",
        steps: [["#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll", "#CybotCookiebotDialogBodyButtonAccept"]],
      },
    ],
  },
  {
    id: "didomi",
    markers: "#didomi-host, #didomi-notice, #didomi-popup",
    globals: ["Didomi", "didomiOnReady"],
    reject: [
      {
        name: "disagree control on the notice",
        steps: [["#didomi-notice-disagree-button", ".didomi-continue-without-agreeing"]],
      },
      {
        name: "learn more, disagree to all, save",
        steps: [["#didomi-notice-learn-more-button"], ["#btn-toggle-disagree"], ["#btn-toggle-save"]],
      },
    ],
    accept: [{ name: "agree button on the notice", steps: [["#didomi-notice-agree-button"]] }],
  },
  {
    id: "quantcast",
    markers: ".qc-cmp2-container, #qc-cmp2-ui",
    globals: [],
    reject: [
      { name: "disagree button on the summary", steps: [[{ css: ".qc-cmp2-summary-buttons button", intent: "reject" }]] },
      {
        name: "more options, reject all, save and exit",
        steps: [
          [{ css: ".qc-cmp2-summary-buttons button", intent: "manage" }],
          [{ css: "#qc-cmp2-ui button", intent: "reject" }],
          [{ css: "#qc-cmp2-ui button", intent: "save" }],
        ],
      },
    ],
    accept: [{ name: "agree button on the summary", steps: [[{ css: ".qc-cmp2-summary-buttons button", intent: "accept" }]] }],
  },
  {
    id: "usercentrics",
    markers: "#usercentrics-root, #usercentrics-cmp-ui",
    globals: ["UC_UI"],
    reject: [
      { name: "deny-all button in the shadow root", steps: [["[data-testid='uc-deny-all-button']"]] },
      {
        name: "more information, then deny all",
        steps: [["[data-testid='uc-more-button']"], ["[data-testid='uc-deny-all-button']"]],
      },
    ],
    accept: [{ name: "accept-all button in the shadow root", steps: [["[data-testid='uc-accept-all-button']"]] }],
  },
  {
    id: "trustarc",
    markers: "#truste-consent-track, #consent_blackbar #truste-consent-content, .truste_box_overlay",
    globals: ["truste"],
    reject: [
      { name: "required-only button on the bar", steps: [["#truste-consent-required"]] },
      {
        name: "open the preference frame, then reject all",
        steps: [["#truste-show-consent"], [".rejectAll", ".declineAll", ".required"]],
      },
    ],
    accept: [{ name: "accept button on the bar", steps: [["#truste-consent-button"]] }],
  },
];

const STEP_TIMEOUT = 4000;
/** The longest one choice may take, from looking for the notice to the last click. The longest flow on the fixtures takes about ten seconds. */
const CHOICE_BUDGET_MS = 60_000;
const UNRESPONSIVE = "The page did not answer the browser within three seconds, so no notice was looked for. A page that keeps its main thread busy does that.";
const OUT_OF_TIME = "Looking for and operating the notice took more than 60 seconds, so it was cut short. A page with many frames, or one that answers slowly, does that.";
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Found {
  handle: ElementHandle<Element>;
  frame: Frame;
}

/**
 * Runs in a frame. Finds visible, clickable elements matching `css`, walking
 * into open shadow roots, and when `labels` is given keeps those whose label
 * is one of them. With `needContext`, the element must also sit inside
 * something that looks like a consent notice. Returns the best element, or
 * null. It returns the element itself and nothing read from it.
 */
function pick(args: { css: string; labels: string[] | null; needContext: boolean; context: string }): Element | null {
  const context = new RegExp(args.context, "i");
  const labels = args.labels ? new Set(args.labels) : null;
  const normalise = (label: string): string =>
    label
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\u2018\u2019\u02bc`]/g, "'")
      .replace(/[\s\u00a0]+/g, " ")
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
      .trim();

  const collect = (root: Document | ShadowRoot, out: Element[]): void => {
    for (const el of root.querySelectorAll(args.css)) out.push(el);
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) collect(el.shadowRoot, out);
    }
  };
  const visible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return false;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
    if (style.pointerEvents === "none") return false;
    return !(el as HTMLButtonElement).disabled;
  };
  const parentOf = (el: Element): Element | null => {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
  };
  // A frame whose whole document is the notice: common for platforms that serve the banner from their own origin.
  let framedNotice = false;
  try {
    framedNotice = window.top !== window.self && context.test(document.body.textContent.slice(0, 4000));
  } catch {
    framedNotice = false;
  }
  const inContext = (el: Element): boolean => {
    if (framedNotice) return true;
    for (let node: Element | null = el, depth = 0; node && depth < 25; node = parentOf(node), depth++) {
      if (node === document.body || node === document.documentElement) break;
      const named = `${node.id} ${typeof node.className === "string" ? node.className : ""} ${node.getAttribute("aria-label") ?? ""}`;
      if (context.test(named)) return true;
      const style = getComputedStyle(node);
      const overlay =
        style.position === "fixed" || style.position === "sticky" || node.getAttribute("role") === "dialog" || node.hasAttribute("aria-modal");
      if (overlay && context.test(node.textContent.slice(0, 4000))) return true;
    }
    return false;
  };
  // The parent in the tree the browser dispatches a click through: a slot for slotted content, a host for a shadow root.
  const composedParent = (node: Element): Element | null => {
    if (node.assignedSlot) return node.assignedSlot;
    return parentOf(node);
  };
  const sameDocument = (resolved: URL): boolean => resolved.origin === location.origin && resolved.pathname === location.pathname && resolved.search === location.search;
  /** A link is only a button if clicking it loads nothing: a javascript: URL, or a fragment of this very document in this very tab. */
  const linkGoesNowhere = (link: Element): boolean => {
    const href = (link.getAttribute("href") ?? link.getAttribute("xlink:href") ?? "").trim();
    if (href.toLowerCase().startsWith("javascript:")) return true;
    // An empty href reloads the page. A fragment does not, unless a <base> points it somewhere else.
    if (!href.startsWith("#")) return false;
    const target = (link.getAttribute("target") ?? document.querySelector("base[target]")?.getAttribute("target") ?? "").trim().toLowerCase();
    if (target !== "" && target !== "_self") return false;
    try {
      return sameDocument(new URL(href, document.baseURI));
    } catch {
      return false;
    }
  };
  /**
   * Clicking a submit control submits its form. The only form this tool will submit is one that
   * goes nowhere (no action, not a POST, no other tab) and has nothing in it but checkboxes, radios
   * and buttons, which is how some notices build their panel of toggles. The control's own
   * formaction, formmethod and formtarget override the form's, so they are read first.
   */
  const submitIsHarmless = (control: Element): boolean => {
    const type = (control.getAttribute("type") ?? "").toLowerCase();
    const submits = (control.tagName === "BUTTON" && type !== "button" && type !== "reset") || (control.tagName === "INPUT" && (type === "submit" || type === "image"));
    if (!submits) return true;
    const owner = (control as HTMLButtonElement).form;
    if (!owner) return true;
    const action = (control.getAttribute("formaction") ?? owner.getAttribute("action") ?? "").trim();
    const method = (control.getAttribute("formmethod") ?? owner.getAttribute("method") ?? "get").trim().toLowerCase();
    const target = (control.getAttribute("formtarget") ?? owner.getAttribute("target") ?? document.querySelector("base[target]")?.getAttribute("target") ?? "").trim().toLowerCase();
    if (action !== "" || method === "post" || (target !== "" && target !== "_self")) return false;
    // With no action the form goes to the document's URL, which a <base> can move.
    try {
      if (!sameDocument(new URL(document.baseURI))) return false;
    } catch {
      return false;
    }
    const passive = new Set(["checkbox", "radio", "hidden", "button", "submit", "reset", "image"]);
    for (const field of Array.from(owner.elements)) {
      if (field.tagName === "BUTTON" || field.tagName === "FIELDSET" || field.tagName === "OUTPUT" || field.tagName === "OBJECT") continue;
      if (field.tagName === "INPUT" && passive.has((field.getAttribute("type") ?? "text").toLowerCase())) continue;
      return false;
    }
    return true;
  };
  /** One element on the click's path, or under the pointer: is activating it something this tool may do? */
  const inert = (node: Element): boolean => {
    if ((node.tagName === "A" || node.tagName === "a" || node.tagName === "AREA") && (node.hasAttribute("href") || node.hasAttribute("xlink:href"))) return linkGoesNowhere(node);
    if (node.tagName === "BUTTON" || node.tagName === "INPUT") return submitIsHarmless(node);
    if (node.tagName === "LABEL") {
      // A click on a label is a click on its control, wherever in the page that is.
      const control = (node as HTMLLabelElement).control;
      return control ? submitIsHarmless(control) : true;
    }
    return true;
  };
  const harmless = (el: Element): boolean => {
    // The click bubbles through every ancestor, across shadow boundaries. A link or a submit button anywhere on that path acts on it.
    for (let node: Element | null = el, depth = 0; node && depth < 60; node = composedParent(node), depth++) {
      if (!inert(node)) return false;
    }
    // The click lands at the centre of the control, which may be something inside it: a link wrapped in a div that looks like a button.
    const inside = el.querySelectorAll("a, area, button, input, label");
    if (inside.length > 40) return false;
    for (const node of Array.from(inside)) {
      if (!inert(node)) return false;
    }
    return true;
  };

  const all: Element[] = [];
  collect(document, all);
  let best: Element | null = null;
  let bestScore = -1;
  for (const el of all) {
    if (!visible(el) || !harmless(el)) continue;
    if (labels) {
      // An empty string has to fall through to the next source, which ?? would not do.
      const label = normalise(
        // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
        (el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute("aria-label") || el.getAttribute("title") || "",
      );
      if (label.length === 0 || label.length > 60 || !labels.has(label)) continue;
    }
    const contextual = inContext(el);
    if (args.needContext && !contextual) continue;
    const score = (contextual ? 2 : 0) + (el.tagName === "BUTTON" ? 1 : 0);
    if (score > bestScore) {
      best = el;
      bestScore = score;
    }
  }
  return best;
}

async function findIn(frame: Frame, target: Target, needContext: boolean, deadline: Deadline): Promise<Found | null> {
  if (deadline.over) return null;
  try {
    // A frame that never gets a script context would hold this forever.
    const handle = await within(
      frame.evaluateHandle(pick, {
        css: target.css,
        labels: target.intent ? lexiconFor(target.intent) : null,
        needContext,
        context: CONSENT_CONTEXT.source,
      }),
      deadline.cap(4000),
      null,
    );
    if (!handle) return null;
    const element = handle.asElement();
    if (!element) {
      await handle.dispose();
      return null;
    }
    return { handle: element, frame };
  } catch {
    // The frame navigated or was detached. It has no banner we can use.
    return null;
  }
}

/** Search the page's frames, main document first. Not past the frame cap, and not past the deadline. */
async function find(page: Page, step: Step, needContext: boolean, deadline: Deadline): Promise<{ found: Found; target: Target } | null> {
  for (const entry of step) {
    const target = typeof entry === "string" ? { css: entry } : entry;
    for (const frame of page.frames().slice(0, MAX_FRAMES)) {
      if (deadline.over) return null;
      const found = await findIn(frame, target, needContext, deadline);
      if (found) return { found, target };
    }
  }
  return null;
}

async function waitFor(page: Page, step: Step, needContext: boolean, timeout: number, deadline: Deadline): Promise<{ found: Found; target: Target } | null> {
  const until = Date.now() + timeout;
  for (;;) {
    const hit = await find(page, step, needContext, deadline);
    if (hit || Date.now() >= until || deadline.over) return hit;
    await pause(250);
  }
}

async function describeLocation(found: Found, page: Page): Promise<string> {
  const inShadow = await within(found.handle.evaluate((el) => el.getRootNode() instanceof ShadowRoot), 2000, false);
  const where = found.frame === page.mainFrame() ? "main document" : "iframe";
  return inShadow ? `${where}, inside a shadow root` : where;
}

async function click(found: Found): Promise<boolean> {
  try {
    await found.handle.click({ timeout: 3000 });
    return true;
  } catch {
    // Covered by another layer, or moving. A synthetic click is the same event to the page's handler.
    try {
      return await within(
        found.handle.evaluate((el) => {
          (el as HTMLElement).click();
          return true;
        }),
        3000,
        false,
      );
    } catch {
      return false;
    }
  }
}

/**
 * What became of a control after it was clicked. "hidden" was seen: the element is gone from its
 * document or cannot be seen in it. "detached" was not: the document itself went away, as when the
 * click reloaded the page, and the element can no longer be asked.
 */
async function fate(found: Found, timeout: number, deadline: Deadline): Promise<"hidden" | "detached" | "visible"> {
  const until = Date.now() + timeout;
  for (;;) {
    // An element that does not answer in time is taken as still there: "gone" has to be seen, not assumed.
    const state = await within(
      found.handle
        .evaluate((el) => {
          if (!el.isConnected) return "hidden" as const;
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) return "hidden" as const;
          // Walk up through shadow hosts: a hidden ancestor hides the control.
          for (let node: Element | null = el; node; ) {
            const style = getComputedStyle(node);
            if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return "hidden" as const;
            const root: Node = node.getRootNode();
            node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
          }
          return "visible" as const;
        })
        .catch(() => "detached" as const),
      deadline.cap(2000),
      "visible" as const,
    );
    if (state !== "visible") return state;
    if (Date.now() >= until || deadline.over) return "visible";
    await pause(200);
  }
}

/**
 * True once the notice has closed. When the click replaced the document, the control cannot say,
 * so the new document is searched for the same control: a notice that comes straight back did not close.
 */
async function closed(page: Page, found: Found, step: Step, needContext: boolean, timeout: number, deadline: Deadline): Promise<boolean> {
  const state = await fate(found, timeout, deadline);
  if (state !== "detached") return state === "hidden";
  await within(page.waitForLoadState("domcontentloaded").catch(() => undefined), deadline.cap(4000), undefined);
  // The same wait a notice gets to appear on a first load would be longer. This is a second look, not a second audit.
  return (await waitFor(page, step, needContext, 1500, deadline)) === null;
}

const describeTarget = (target: Target): string => (target.intent ? `${target.css} labelled as "${target.intent}"` : target.css);

interface Attempt {
  ran: boolean;
  dismissed: boolean;
  steps: string[];
  location: string | null;
}

async function runPlan(page: Page, plan: Plan, firstTimeout: number, deadline: Deadline): Promise<Attempt> {
  const steps: string[] = [];
  let location: string | null = null;
  let last: { found: Found; step: Step } | null = null;
  for (const [index, step] of plan.steps.entries()) {
    const hit = await waitFor(page, step, false, index === 0 ? firstTimeout : STEP_TIMEOUT, deadline);
    if (!hit) {
      if (index === 0) return { ran: false, dismissed: false, steps: [], location: null };
      steps.push(`step ${index + 1} of "${plan.name}" found nothing to click`);
      return { ran: true, dismissed: false, steps, location };
    }
    location = await describeLocation(hit.found, page);
    if (!(await click(hit.found))) {
      steps.push(`could not click ${describeTarget(hit.target)}`);
      return { ran: true, dismissed: false, steps, location };
    }
    steps.push(`clicked ${describeTarget(hit.target)} (${location})`);
    last = { found: hit.found, step };
    await pause(400);
  }
  return { ran: true, dismissed: last ? await closed(page, last.found, last.step, false, 3000, deadline) : false, steps, location };
}

/** The fallback: find a control by its label, inside something that looks like a consent notice. */
async function runHeuristic(page: Page, choice: Choice, firstTimeout: number, deadline: Deadline): Promise<Attempt & { sawBanner: boolean }> {
  const any = "button, [role='button'], a, input[type='button'], input[type='submit'], span[onclick], div[onclick]";
  const byIntent = (intent: Intent): Step => [{ css: any, intent }];
  const steps: string[] = [];

  const direct = await waitFor(page, byIntent(choice), true, firstTimeout, deadline);
  if (direct) {
    const location = await describeLocation(direct.found, page);
    if (!(await click(direct.found))) return { ran: true, dismissed: false, steps: [`could not click a control labelled as "${choice}"`], location, sawBanner: true };
    steps.push(`clicked a control labelled as "${choice}" (${location})`);
    await pause(400);
    return { ran: true, dismissed: await closed(page, direct.found, byIntent(choice), true, 3000, deadline), steps, location, sawBanner: true };
  }

  // Is there a banner at all? An accept or manage control in a consent context says yes.
  const other = (await find(page, byIntent("accept"), true, deadline)) ?? (await find(page, byIntent("manage"), true, deadline));
  if (!other) return { ran: false, dismissed: false, steps: [], location: null, sawBanner: false };
  if (choice === "accept") return { ran: false, dismissed: false, steps: [], location: null, sawBanner: true };

  // Two steps: open the options, then reject there.
  const manage = await find(page, byIntent("manage"), true, deadline);
  if (!manage) return { ran: false, dismissed: false, steps: [], location: null, sawBanner: true };
  let location = await describeLocation(manage.found, page);
  if (!(await click(manage.found))) return { ran: true, dismissed: false, steps: ['could not click a control labelled as "manage"'], location, sawBanner: true };
  steps.push(`clicked a control labelled as "manage" (${location})`);

  const second = await waitFor(page, byIntent("reject"), false, STEP_TIMEOUT, deadline);
  if (second) {
    location = await describeLocation(second.found, page);
    if (!(await click(second.found))) return { ran: true, dismissed: false, steps: [...steps, 'could not click a control labelled as "reject"'], location, sawBanner: true };
    steps.push(`clicked a control labelled as "reject" (${location})`);
    await pause(400);
    if (await closed(page, second.found, byIntent("reject"), false, 1500, deadline)) return { ran: true, dismissed: true, steps, location, sawBanner: true };
  }
  // Either there was no reject-all, or it only cleared the toggles. Save what is shown.
  const save = await waitFor(page, byIntent("save"), false, second ? 1000 : STEP_TIMEOUT, deadline);
  if (!save) {
    if (!second) steps.push("the options panel had no control labelled as reject or save");
    return { ran: true, dismissed: false, steps, location, sawBanner: true };
  }
  location = await describeLocation(save.found, page);
  if (!(await click(save.found))) return { ran: true, dismissed: false, steps: [...steps, 'could not click a control labelled as "save"'], location, sawBanner: true };
  steps.push(
    second
      ? `clicked a control labelled as "save" (${location})`
      : `clicked a control labelled as "save" without changing any toggle (${location}); whatever was switched on by default stayed on`,
  );
  await pause(400);
  return { ran: true, dismissed: await closed(page, save.found, byIntent("save"), false, 3000, deadline), steps, location, sawBanner: true };
}

/** Which platforms have left marks on the page. */
export async function detectCmps(page: Page, deadline: Deadline = new Deadline(30_000)): Promise<CmpId[]> {
  const detected: CmpId[] = [];
  const globals = await within(page
    .mainFrame()
    .evaluate((names: string[]) => {
      const w = window as unknown as Record<string, unknown>;
      return names.filter((name) => {
        try {
          return w[name] !== undefined && w[name] !== null;
        } catch {
          return false;
        }
      });
    }, [...ADAPTERS.flatMap((adapter) => adapter.globals), "__tcfapi"])
    .catch(() => [] as string[]), 5000, [] as string[]);
  for (const adapter of ADAPTERS) {
    let present = adapter.globals.some((name) => globals.includes(name));
    if (!present) {
      for (const frame of page.frames().slice(0, MAX_FRAMES)) {
        if (deadline.over) break;
        const count = await within(frame.locator(adapter.markers).count(), deadline.cap(2000), 0);
        if (count > 0) {
          present = true;
          break;
        }
      }
    }
    if (present) detected.push(adapter.id);
  }
  if (globals.includes("__tcfapi")) detected.push("tcf-generic");
  return detected;
}

export interface ChoiceOptions {
  /** How long to wait for a banner to appear before deciding there is none. */
  bannerTimeoutMs: number;
  keepRaw: boolean;
}

/**
 * Try to make a choice on whatever banner the page shows, then read back
 * what the page recorded. Never throws for anything the page does.
 */
export async function makeChoice(page: Page, context: BrowserContext, choice: Choice, options: ChoiceOptions): Promise<ConsentOutcome> {
  // A page that keeps its main thread busy answers nothing. Asking it everything below, one timeout
  // at a time, would take minutes and learn nothing, so ask it one thing first.
  if (!(await within(page.mainFrame().evaluate(() => true), 3000, false))) {
    return { status: "skipped", cmp: null, detected: [], steps: [], location: null, evidence: [UNRESPONSIVE], tc: null };
  }
  const deadline = new Deadline(CHOICE_BUDGET_MS);
  const detected = await detectCmps(page, deadline);
  const outcome: ConsentOutcome = { status: "no-banner", cmp: null, detected, steps: [], location: null, evidence: [], tc: null };

  // What the page says about consent before anything is clicked. Some platforms' defaults read exactly like a rejection.
  const stateBefore = signature(await readConsentState(page, context));

  let attempt: Attempt | null = null;
  let waited = false;
  for (const adapter of ADAPTERS) {
    if (!detected.includes(adapter.id)) continue;
    for (const plan of adapter[choice]) {
      // Only the first plan waits for the banner to appear. After that it is there or it is not.
      const result = await runPlan(page, plan, waited ? 0 : options.bannerTimeoutMs, deadline);
      waited = true;
      if (!result.ran) continue;
      outcome.cmp = adapter.id;
      outcome.steps.push(`${adapter.id}: ${plan.name}`, ...result.steps);
      attempt = result;
      if (result.dismissed) break;
    }
    if (attempt?.dismissed) break;
  }

  let sawBanner = attempt !== null;
  if (!attempt?.dismissed) {
    // No adapter got anywhere. A banner an adapter half-operated is still on screen, so the fallback may finish it.
    const fallback = await runHeuristic(page, choice, waited ? 0 : options.bannerTimeoutMs, deadline);
    sawBanner ||= fallback.sawBanner;
    if (fallback.ran) {
      outcome.cmp ??= detected.includes("tcf-generic") ? "tcf-generic" : "heuristic";
      outcome.steps.push("fallback: controls found by their labels", ...fallback.steps);
      attempt = fallback;
    }
  }

  if (!attempt) {
    if (deadline.over) {
      // Not "no notice": the search did not finish, so it cannot say there is none.
      outcome.status = "skipped";
      outcome.evidence.push(OUT_OF_TIME);
    } else if (sawBanner || detected.some((id) => id !== "tcf-generic")) {
      outcome.status = "not-found";
      outcome.evidence.push(
        `A consent notice appears to be present, but no control for "${choice}" was found. It may be in a closed shadow root, drawn on a canvas, or labelled in words this tool does not know.`,
      );
    } else if (detected.includes("tcf-generic")) {
      outcome.status = "not-found";
      outcome.evidence.push("__tcfapi is defined, so a consent platform is loaded, but no notice with a recognisable control was visible.");
    }
    return outcome;
  }
  outcome.location = attempt.location;
  if (deadline.over) outcome.evidence.push(OUT_OF_TIME);

  // Give the platform a moment to write its cookie and fire its callbacks, then read.
  await pause(600);
  let stateAfter = await readConsentState(page, context);
  let verification = judge(choice, stateAfter, outcome.cmp, options.keepRaw);
  if (verification.judgement === "unknown" || signature(stateAfter) === stateBefore) {
    await pause(1200);
    stateAfter = await readConsentState(page, context);
    verification = judge(choice, stateAfter, outcome.cmp, options.keepRaw);
  }
  outcome.evidence.push(...verification.evidence);
  outcome.tc = verification.tc;
  const changed = signature(stateAfter) !== stateBefore;

  // "Verified" needs all three: the flow finished and the notice closed, the state read back
  // matches, and that state is not simply what was there before the click.
  if (verification.judgement === "match" && attempt.dismissed && changed) {
    outcome.status = "verified";
  } else if (verification.judgement === "mismatch" && attempt.dismissed) {
    outcome.status = "contradicted";
  } else if (verification.judgement !== "unknown") {
    outcome.status = attempt.dismissed ? "unverified" : "failed";
    if (!changed) outcome.evidence.push("The consent state read after the click is the same as before it, so it is not evidence that the click did anything.");
    outcome.evidence.push(
      attempt.dismissed
        ? "The notice closed, but the choice is not confirmed."
        : "The flow did not finish or the notice did not close, so nothing is taken as the result of a choice.",
    );
  } else if (attempt.dismissed) {
    outcome.status = "unverified";
    outcome.evidence.push("The control was clicked and the notice closed. No consent state this tool can read was found, so the choice is not confirmed.");
  } else {
    outcome.status = "failed";
    outcome.evidence.push("A control was clicked but the notice did not close, and no consent state was recorded.");
  }
  return outcome;
}
