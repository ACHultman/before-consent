import type { BrowserContext, ElementHandle, Frame, Page } from "playwright";

import { judge, readConsentState, signature } from "./consent-state.js";
import { CONSENT_CONTEXT, lexiconFor, type Intent } from "./lexicon.js";
import type { CmpId, ConsentOutcome } from "./types.js";
import { within } from "./within.js";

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
  const harmless = (el: Element): boolean => {
    // A link is only a button if it goes nowhere. That holds for a link the control sits inside, too.
    const link = el.closest("a[href], area[href]");
    if (link) {
      const href = (link.getAttribute("href") ?? "").trim();
      if (!(href === "" || href.startsWith("#") || href.toLowerCase().startsWith("javascript:"))) return false;
    }
    // Clicking a submit control submits its form. The only form this tool will submit is one that
    // goes nowhere (no action, not a POST) and has nothing in it but checkboxes, radios and buttons,
    // which is how some notices build their panel of toggles.
    const owner = (el as HTMLButtonElement).form ?? el.closest("form");
    if (owner) {
      const type = (el.getAttribute("type") ?? "").toLowerCase();
      const submits =
        (el.tagName === "BUTTON" && type !== "button" && type !== "reset") || (el.tagName === "INPUT" && (type === "submit" || type === "image"));
      if (submits) {
        if ((owner.getAttribute("action") ?? "").trim() !== "" || owner.method.toLowerCase() === "post") return false;
        const passive = new Set(["checkbox", "radio", "hidden", "button", "submit", "reset", "image"]);
        for (const field of Array.from(owner.elements)) {
          if (field.tagName === "BUTTON" || field.tagName === "FIELDSET" || field.tagName === "OUTPUT" || field.tagName === "OBJECT") continue;
          if (field.tagName === "INPUT" && passive.has((field.getAttribute("type") ?? "text").toLowerCase())) continue;
          return false;
        }
      }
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

async function findIn(frame: Frame, target: Target, needContext: boolean): Promise<Found | null> {
  try {
    // A frame that never gets a script context would hold this forever.
    const handle = await within(
      frame.evaluateHandle(pick, {
        css: target.css,
        labels: target.intent ? lexiconFor(target.intent) : null,
        needContext,
        context: CONSENT_CONTEXT.source,
      }),
      4000,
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

/** Search every frame, main document first. */
async function find(page: Page, step: Step, needContext = false): Promise<{ found: Found; target: Target } | null> {
  for (const entry of step) {
    const target = typeof entry === "string" ? { css: entry } : entry;
    for (const frame of page.frames()) {
      const found = await findIn(frame, target, needContext);
      if (found) return { found, target };
    }
  }
  return null;
}

async function waitFor(page: Page, step: Step, needContext: boolean, timeout: number): Promise<{ found: Found; target: Target } | null> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const hit = await find(page, step, needContext);
    if (hit || Date.now() >= deadline) return hit;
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

/** True once the element is gone or hidden. That is all "the banner closed" means here. */
async function gone(found: Found, timeout: number): Promise<boolean> {
  const deadline = Date.now() + timeout;
  for (;;) {
    // An element that cannot be asked is taken as still there: "gone" has to be seen, not assumed.
    const visible = await within(
      found.handle.evaluate((el) => {
        if (!el.isConnected) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return false;
        // Walk up through shadow hosts: a hidden ancestor hides the control.
        for (let node: Element | null = el; node; ) {
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
          const root: Node = node.getRootNode();
          node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        }
        return true;
      }).catch(() => false),
      2000,
      true,
    );
    if (!visible) return true;
    if (Date.now() >= deadline) return false;
    await pause(200);
  }
}

const describeTarget = (target: Target): string => (target.intent ? `${target.css} labelled as "${target.intent}"` : target.css);

interface Attempt {
  ran: boolean;
  dismissed: boolean;
  steps: string[];
  location: string | null;
}

async function runPlan(page: Page, plan: Plan, firstTimeout: number): Promise<Attempt> {
  const steps: string[] = [];
  let location: string | null = null;
  let last: Found | null = null;
  for (const [index, step] of plan.steps.entries()) {
    const hit = await waitFor(page, step, false, index === 0 ? firstTimeout : STEP_TIMEOUT);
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
    last = hit.found;
    await pause(400);
  }
  return { ran: true, dismissed: last ? await gone(last, 3000) : false, steps, location };
}

/** The fallback: find a control by its label, inside something that looks like a consent notice. */
async function runHeuristic(page: Page, choice: Choice, firstTimeout: number): Promise<Attempt & { sawBanner: boolean }> {
  const any = "button, [role='button'], a, input[type='button'], input[type='submit'], span[onclick], div[onclick]";
  const byIntent = (intent: Intent): Step => [{ css: any, intent }];
  const steps: string[] = [];

  const direct = await waitFor(page, byIntent(choice), true, firstTimeout);
  if (direct) {
    const location = await describeLocation(direct.found, page);
    if (!(await click(direct.found))) return { ran: true, dismissed: false, steps: [`could not click a control labelled as "${choice}"`], location, sawBanner: true };
    steps.push(`clicked a control labelled as "${choice}" (${location})`);
    await pause(400);
    return { ran: true, dismissed: await gone(direct.found, 3000), steps, location, sawBanner: true };
  }

  // Is there a banner at all? An accept or manage control in a consent context says yes.
  const other = (await find(page, byIntent("accept"), true)) ?? (await find(page, byIntent("manage"), true));
  if (!other) return { ran: false, dismissed: false, steps: [], location: null, sawBanner: false };
  if (choice === "accept") return { ran: false, dismissed: false, steps: [], location: null, sawBanner: true };

  // Two steps: open the options, then reject there.
  const manage = await find(page, byIntent("manage"), true);
  if (!manage) return { ran: false, dismissed: false, steps: [], location: null, sawBanner: true };
  let location = await describeLocation(manage.found, page);
  if (!(await click(manage.found))) return { ran: true, dismissed: false, steps: ['could not click a control labelled as "manage"'], location, sawBanner: true };
  steps.push(`clicked a control labelled as "manage" (${location})`);

  const second = await waitFor(page, byIntent("reject"), false, STEP_TIMEOUT);
  if (second) {
    location = await describeLocation(second.found, page);
    if (!(await click(second.found))) return { ran: true, dismissed: false, steps: [...steps, 'could not click a control labelled as "reject"'], location, sawBanner: true };
    steps.push(`clicked a control labelled as "reject" (${location})`);
    await pause(400);
    if (await gone(second.found, 1500)) return { ran: true, dismissed: true, steps, location, sawBanner: true };
  }
  // Either there was no reject-all, or it only cleared the toggles. Save what is shown.
  const save = await waitFor(page, byIntent("save"), false, second ? 1000 : STEP_TIMEOUT);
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
  return { ran: true, dismissed: await gone(save.found, 3000), steps, location, sawBanner: true };
}

/** Which platforms have left marks on the page. */
export async function detectCmps(page: Page): Promise<CmpId[]> {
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
      for (const frame of page.frames()) {
        const count = await within(frame.locator(adapter.markers).count(), 2000, 0);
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
  const detected = await detectCmps(page);
  const outcome: ConsentOutcome = { status: "no-banner", cmp: null, detected, steps: [], location: null, evidence: [], tc: null };

  // What the page says about consent before anything is clicked. Some platforms' defaults read exactly like a rejection.
  const stateBefore = signature(await readConsentState(page, context));

  let attempt: Attempt | null = null;
  let waited = false;
  for (const adapter of ADAPTERS) {
    if (!detected.includes(adapter.id)) continue;
    for (const plan of adapter[choice]) {
      // Only the first plan waits for the banner to appear. After that it is there or it is not.
      const result = await runPlan(page, plan, waited ? 0 : options.bannerTimeoutMs);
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
    const fallback = await runHeuristic(page, choice, waited ? 0 : options.bannerTimeoutMs);
    sawBanner ||= fallback.sawBanner;
    if (fallback.ran) {
      outcome.cmp ??= detected.includes("tcf-generic") ? "tcf-generic" : "heuristic";
      outcome.steps.push("fallback: controls found by their labels", ...fallback.steps);
      attempt = fallback;
    }
  }

  if (!attempt) {
    if (sawBanner || detected.some((id) => id !== "tcf-generic")) {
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
