// #470 PR 4 — the first journey: "Create an agent".
//
// A non-developer should be able to read this file top to bottom and see
// every caption that ships to paneapp.ai/docs without touching any of the
// `action`/`check` closures below. All screenshot/manifest mechanics live
// in ./_runner.ts; this file is the journey's content only.
//
// Captions are Matt's, originally copied character-for-character from the
// source he approved (issue #470, "the first journey, Create an agent").
// Round 2 (PR 474) rewrote the captions whose screenshots no longer
// matched them, and added one for the new opening step -- see this PR's
// own description for the old/new text of every caption that changed.
// Do not reword a caption without that same side-by-side review. Do not
// touch the `›` in the prerequisite line below. See docs/spec/testing.md
// §25.13 rule 3 -- this journey is the reference for voice for every
// journey after it.
//
// PR 483 round 2: every step gains a hand-written `title` (§25.13 rule 3,
// extended) -- the docs page's <h2> heading, which was previously
// mechanically derived from the step's kebab-case `name` and repeated the
// caption's own first sentence. Each `title` below is Matt's exact text,
// and is the FIRST SENTENCE of what used to be the whole caption; the
// REST of that sentence is the step's `caption`, unchanged except where
// noted inline (only 'choose-model' reworded, see that step's own
// comment). Curly quotes throughout, matching the captions' own existing
// convention.
//
// Entry point traced against src/lib/components/AgentCreateOverlay.svelte
// (module header comment, "voluntary" path) and Settings.svelte's
// `openCreateFlow()` (forcedCreate=false): Settings → Agents tab → "+ New
// agent" opens the overlay straight onto Step R ("Choose a provider").
// Neither Settings.svelte nor Onboarding.svelte is modified by this PR —
// both are reached and read through their existing, already-shipped
// surface only.
//
// Each step's `action` drives the app from the PREVIOUS step's screen to
// THIS step's screen; the runner asserts the step's `check`, THEN
// captures the screenshot, so the image always shows the screen the
// step's own caption is describing, proven rather than assumed.
//
// Round 3's fix for the same wrinkle round 2 worked around (steps
// 'choose-model' and 'name-your-agent'): selecting a model
// (AgentCreateOverlay.svelte's `handlePickModel`) advances Step M → Step 1
// synchronously -- there is no app state where a model is "selected" AND
// the model-picker screen is still on screen, short of an app-code change
// (out of scope, forbidden for this PR). Round 2's workaround was a real,
// existing-UI path (select → "← Back", which does not reset
// `selectedModel` → re-select) but Matt didn't want a reader walking a
// path no real user would take. Round 3 instead screenshots the moment
// BEFORE the click: 'choose-model' opens the picker and waits for the
// target option to be visible in the open list -- the check asserts
// exactly that -- then its screenshot captures the list with the option
// found but not yet selected. 'name-your-agent' clicks that same option
// first (the actual selection), then fills the name field, same as any
// other step whose action continues from where the previous one left the
// screen.
//
// Round 4 (PR 2 of #470's "journey hardening" group, §25.13 rule 8's
// amendment): #476 ("wrong progress dot lit") was closed not-a-bug --
// Reed proved `activeStepIdx` (AgentCreateOverlay.svelte:282-291) is
// correctly called as a function at its one call site
// (AgentCreateOverlay.svelte:665, `class:active={i === activeStepIdx()}`)
// and that `$derived.by` would crash every other call site that still
// calls it with `()`. The real defect was this journey, not the app:
// `.agent-create-step-dot` (AgentCreateOverlay.svelte:1065-1071) carries
// `transition: background 0.2s`, so the dot that just became active is
// still mid-fade from `--border-strong` to `--accent` in the same window
// a screenshot can land in. Round 4's fix was a bespoke
// `dotPaintedActiveExpr` poll on each overlay step, mirroring the
// opening step's own `activeTabContrastExpr` (alpha-of-target vs.
// alpha-of-a-known-inactive-sibling).
//
// Round 5 (PR 480 round 2): that per-step approach is gone. It fixed
// steps 'choose-provider', 'choose-model' and 'name-your-agent', but
// screenshot 05 ('agent-created') still showed the THIRD dot lit where
// the fourth belonged in a real CI run (46011622928) -- the fifth time a
// check passed while the image was wrong. Bespoke per-step timing was
// never going to converge; the fix moves into the one place that
// actually knows when a frame is safe to capture:
// e2e/helpers/screenshot.ts's `captureAndValidateScreenshot` now waits
// for the whole screen to be visually stable (all CSS
// animations/transitions finished, two consecutive captures
// byte-identical) before every screenshot in every journey. No step in
// this file polls paint, a dot, a tab, or a button's background color
// any more -- `dotPaintedActiveExpr`, `activeTabContrastExpr` and
// `ctaPaintedEnabledExpr` are all deleted. Each step keeps exactly its
// action, a plain `waitForSelector`/`isVisible` check that it landed on
// the right screen, and its caption -- see docs/spec/testing.md §25.13
// rule 8.
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';

// Page-level front matter — NOT a step: no action, no screenshot. Rendered
// above the step list by the eventual docs template (separate PR).
const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

// #470 Part 2 round 2 (§25.13 rule 11, rewritten): no step below names a
// crop any more. `DIALOG_CROP`, `AGENTS_TAB_CROP`, and `HOME_SESSION_CROP`
// -- the three hand-picked selectors round 1 added here -- are deleted.
// Round 1's own `AGENTS_TAB_CROP` and `HOME_SESSION_CROP` are the direct
// cause of the two bad images that round shipped: a human picked each
// selector for legibility (narrow enough to clear the old width ceiling)
// without checking it still covered what the step actually does --
// `AGENTS_TAB_CROP` excluded the "+ New agent" button step 1's own
// caption promises, `HOME_SESSION_CROP` excluded the sidebar step 6's
// caption implies is still there. The runner (`_runner.ts` + `_frame.ts`)
// now derives every step's frame from the real elements its own
// `action`/`check` touch, and hard-fails if the derived frame doesn't
// contain all of them -- see `_frame.ts`'s header comment for the method.

const steps: JourneyStep[] = [
  {
    // New in round 2 (§25.13 rule 7, PR 474): a journey starts from Home
    // and shows how to reach the feature — this journey previously
    // started with the create-agent overlay already open, skipping the
    // path a reader actually has to walk.
    name: 'open-agents-settings',
    // PR 483 round 2: first sentence is the step's hand-written `title`
    // (the docs page's <h2>); the rest is `caption`. Matt's exact text —
    // see this PR's own description for the full old/new wording diff.
    title: `Open Settings › Agents.`,
    caption: `In Settings, open the Agents tab and click “+ New agent.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      // Round 3 review (comment 7242458419): no overlay is open anywhere
      // in this app yet at this point in the journey -- this touch
      // cannot be matching behind anything. Left as-is.
      await tauriPage.getByText('Agents', { exact: true }).click();
    },
    check: async (tauriPage) => {
      // The Agents-tab-only helper line, not just any "+ New agent" text
      // match -- confirms we actually landed on the Agents tab, not some
      // other screen that happens to share wording. This used to be
      // followed by a bespoke `activeTabContrastExpr` poll on the tab
      // buttons' painted background -- that's gone (PR 480 round 2): the
      // shared screenshot helper now waits out every CSS
      // animation/transition before capturing, for every step, so no
      // step needs its own paint check.
      await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
      // Round 3 review: still no overlay open at this point (it's
      // 'choose-provider's action, below, that opens it) -- this check's
      // own "+ New agent" button is the real, uncovered, on-top thing on
      // screen. Left as-is.
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'choose-provider',
    title: `Choose a provider.`,
    caption: `Pick which connected provider this agent runs on. You can’t change it later, so choose the one you want this agent to live on.`,
    action: async (tauriPage) => {
      // The only path to the voluntary create flow (forcedCreate=false),
      // which opens the overlay straight onto Step R, "Choose a provider".
      // Round 3 review: this is the exact element the diagnosis names as
      // staying mounted (merely covered, not gone) once the click below
      // opens the dialog on top of it -- it is correctly recorded as an
      // ACTION touch, so `_frame.ts`'s Half 1 drops it from this step's
      // frame once it's covered, rather than stretching the union out to
      // it. No change to this selector itself; the fix lives in how the
      // runner treats a covered action-touched element, not in scoping
      // this one more tightly.
      await tauriPage.getByText('+ New agent', { exact: true }).click();
      // PR #473's seeded fixture is the only connected, non-openclaw
      // runtime, so its provider card is the one and only thing to wait
      // for here (loadRuntimeOptions() fires on mount for this path).
      await tauriPage.waitForSelector('[data-runtime="ollama"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-runtime="ollama"]')).toBe(true);
    },
  },
  {
    name: 'choose-model',
    title: `Choose a model.`,
    // PR 483 round 2: wording changed from "...click it in the list to
    // select it" -- the final clause was redundant with "click it", and
    // this step's own action (see below) deliberately does NOT select
    // the option yet, so "to select it" overclaimed what the screenshot
    // actually shows. Matt's exact replacement text.
    caption: `Search for a model, then click it in the list. You can change the model later in the agent’s settings.`,
    action: async (tauriPage) => {
      // Picking the provider card advances Step R → Step M and fires
      // fetch_available_models (→ GET /api/tags on the mock Ollama
      // endpoint, §3 of the PR 4 scope). The dropdown opens on the input's
      // `focus` event (SearchableSelect.svelte's handleFocus) -- using
      // `.focus()` rather than `.click()` here because the plugin's click
      // command is a bare DOM `el.click()`, which fires a `click` event
      // only and isn't guaranteed to also focus a text input the way a
      // real user's click does.
      await tauriPage.click('[data-runtime="ollama"]');
      await tauriPage.waitForSelector('[data-testid="agent-create-model-search-input"]', 10000);
      await tauriPage.focus('[data-testid="agent-create-model-search-input"]');
      await tauriPage.waitForSelector('[data-testid="model-option-llama3.2"]', 10000);

      // Round 3: deliberately does NOT click the option. Selecting it
      // (SearchableSelect.svelte's `selectItem()`) advances Step M → Step
      // 1 synchronously -- there is no app state where the model is
      // "selected" AND the picker is still on screen, short of an
      // app-code change (out of scope). Rather than walk a path no real
      // user would take to fake that state (round 2's select → Back →
      // re-select), this step stops here: the list is open and the
      // target option is visible, in the DOM, in the list the user is
      // actually searching -- the moment before the click, not a state
      // the app passes through after it. The click itself happens as the
      // next step's action (see 'name-your-agent' below).
    },
    check: async (tauriPage) => {
      // The target option is genuinely visible in the open list --
      // not merely attached to the DOM -- before the screenshot captures
      // it, same real-settled-state guarantee every other step's check
      // provides.
      expect(await tauriPage.isVisible('[data-testid="model-option-llama3.2"]')).toBe(true);
    },
  },
  {
    name: 'name-your-agent',
    title: `Name your agent.`,
    caption: `Type a name, such as “Research Agent,” then create it. You can rename it any time.`,
    action: async (tauriPage) => {
      // Click the option the previous step's screenshot showed open and
      // visible in the list -- the real selection, once, not a round
      // trip. Dispatched as `mousedown`, not clicked:
      // SearchableSelect.svelte's row button only listens for
      // `onmousedown` (so it can preventDefault() and dodge the input's
      // own blur-before-click race) -- it has no `onclick` handler at
      // all, so the plugin's bare `el.click()` would never reach
      // `selectItem()`. This advances Step M → Step 1 (Name).
      await tauriPage.dispatchEvent('[data-testid="model-option-llama3.2"]', 'mousedown');
      await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);
      await tauriPage.fill('[data-testid="agent-create-name-input"]', 'Research Agent');
    },
    check: async (tauriPage) => {
      // Plain check that we're on the right screen: the CTA is present
      // (not just the name input, which the action already waited for).
      // Round 4 added a bespoke `ctaPaintedEnabledExpr` poll here because
      // the CTA's disabled->enabled repaint could lag the `disabled`
      // attribute by up to 150ms; PR 480 round 2 removed it -- the shared
      // screenshot helper now waits out that same transition (and every
      // other one) before every capture, so this step no longer needs to
      // know the CTA has a transition at all.
      await tauriPage.waitForSelector('[data-testid="agent-create-cta"]', 10000);
      expect(await tauriPage.inputValue('[data-testid="agent-create-name-input"]')).toBe('Research Agent');
    },
  },
  {
    name: 'agent-created',
    title: `Your agent is ready.`,
    caption: `Pane confirms the agent is created. From here you can upload documents, answer a few questions to shape it, or start chatting right away.`,
    // #470 Coverage PR 1 (§25.13 rule 18): this step's first real fork --
    // `create-an-agent`'s six steps had none before PR 1. #470 Coverage
    // PR 2 adds the second entry below (`upload-documents`) -- the FIRST
    // real exercise of the widened `JourneyFork[]` array actually
    // carrying more than one sibling, which is exactly what rule 18 was
    // built for. No further type change was needed to add it.
    fork: [
      { journey: 'answer-a-few-questions', label: 'Answer a few questions' },
      { journey: 'upload-documents', label: 'Upload documents' },
    ],
    action: async (tauriPage) => {
      // ADR-0059 D4: this click is the transaction boundary — the real
      // create_local_agent command runs here. It advances Step 1 → Step 2
      // (the seeding chooser), which is the confirmation screen this
      // step's caption and screenshot are about.
      await tauriPage.click('[data-testid="agent-create-cta"]');
      await tauriPage.waitForSelector('[data-testid="agent-create-seed-skip"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="agent-create-seed-skip"]')).toBe(true);
      // Round 3 (PR 485, Matt's ruling on comment 7242458419): this used
      // to be `getByText('Research Agent', { exact: false })`, which
      // non-strict-matches the FIRST "Research Agent" text in document
      // order -- by this point Settings' own Agents-tab list (still
      // mounted behind the dialog) has already reactively re-rendered to
      // include a row for the just-created agent, and that row sits
      // earlier in the DOM than the dialog's own heading, so the old
      // selector matched the background row, not the confirmation this
      // step is actually about (docs/audits/2026-11-28-diagnosis-485-
      // steps-2-5.md §1). The dialog's own heading reads
      // "{name} is created and ready." (AgentCreateOverlay.svelte) --
      // matching that longer, more specific substring targets the
      // dialog's own confirmation text, which nothing in the background
      // list shares, while still proving the just-created agent's real
      // name appears in it (the property the original check cared
      // about).
      expect(await tauriPage.getByText('Research Agent is created and ready', { exact: false }).isVisible()).toBe(true);
      // This is the step that screenshot 05 ('agent-created') comes from
      // -- the known #476 case where the wrong progress dot appeared on
      // screen. Round 4 added a bespoke per-dot paint poll here that
      // still didn't catch it in practice (run 46011622928). PR 480 round
      // 2 removed it: whether the dots are correct now is a question for
      // the shared screenshot helper's stability wait to answer, not for
      // this step to poll a specific CSS property about.
    },
  },
  {
    name: 'just-start-chatting',
    // #475 fix: handleJustChat() (AgentCreateOverlay.svelte) now creates a
    // session bound to the agent just created and navigates Home onto it
    // (sessionStore.createSession + navigateTo's existing sessionId
    // override -- same shape ChatPanel.svelte's read-only "start new
    // session" path and NotificationPanel.svelte's click-to-open already
    // use). This fixture seeds zero sessions before this step, so the
    // session Home opens on here is necessarily the one just created for
    // the new agent.
    title: `Start chatting.`,
    caption: `Choose “Just Start Chatting.” Pane opens Home with a new chat for your agent, ready for your first message.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="agent-create-seed-skip"]');
      await tauriPage.getByPlaceholder('Message your agents…').waitFor(10000);
    },
    check: async (tauriPage) => {
      // Left Settings entirely -- not just "the overlay closed," which is
      // all the old code did (it left Settings' Agents tab on screen).
      // Round 3 review: both of these assert ABSENCE, which Matt's
      // ruling explicitly leaves unaffected -- Settings is unmounted
      // entirely once Home takes over, so both resolve to a null box
      // (nothing in the DOM at all, not merely covered), the same
      // "nothing to drop" shape the pre-existing null-box path already
      // handles. Confirmed no change needed, not left unreviewed.
      expect(await tauriPage.isVisible('[data-testid="agents-captain-crew-helper"]')).toBe(false);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(false);
      // Home's chat composer is open and writable, proving a real,
      // non-read-only session is active (not a missing/unresolved one).
      expect(await tauriPage.getByPlaceholder('Message your agents…').isVisible()).toBe(true);
      // #470 Part 2 round 2 (Matt's ruling 4): this is the check round 1
      // was missing. Before this line, nothing this step's check asserted
      // lived anywhere in `<Sidebar>` (the nav rail) -- the derived frame
      // was composer-only, same as the hand-picked `HOME_SESSION_CROP` it
      // replaced, which is exactly why round 1 shipped a Home screenshot
      // with the sidebar cropped out. `data-testid="sidebar"`
      // (`Sidebar.svelte`'s `<aside>` root) is a real test label, not the
      // styling class (`.chat-sidebar.layout-centered` is ChatSidebar's
      // own root, a different component, and a class -- not a stable
      // selector contract). With this in the union alongside the
      // composer, the two touched elements are siblings under `.app`
      // (`<Sidebar>` and `.chat-panel`'s `<ChatSidebar>`) with no smaller
      // panel containing both, so the derived frame climbs to `.app` --
      // the Home window -- proving the new agent's session really is open
      // on Home, sidebar included.
      expect(await tauriPage.isVisible('[data-testid="sidebar"]')).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'create-an-agent',
  // #470 docs-template PR: hand-authored page title, same pattern as the
  // captions above -- not derived from `name` (which is already doing
  // double duty as the output directory and screenshot-filename prefix)
  // and not derived from the slug this page eventually publishes at
  // (`docs/creating-an-agent`, Matt's ruling on #470 -- the generated page
  // takes over the existing hand-written one at that address once a later
  // PR publishes it). Matt's title for this journey: "Create an agent".
  title: 'Create an agent',
  // #470 Coverage PR 1: every journey now declares its docs-sidebar
  // section (§25.13's "every journey declares its title and docs
  // section" -- see `_runner.ts`'s `Journey.docsSection` field comment
  // and journeys.yml's generalized nav-sync step). This journey's page
  // already lives under 'AI & Memory' in paneapp-ai's nav.ts
  // (src/lib/docs/nav.ts) -- naming it here replaces the single
  // hardcoded `'Creating an agent'` rename that step used to apply only
  // to this one journey, which is where that one-page-only logic lived.
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('create-an-agent', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
