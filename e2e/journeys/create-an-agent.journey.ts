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

// PR 483 round 2: steps 'choose-provider' through 'agent-created' are a
// small ~540px-wide dialog (`.agent-create-center`, AgentCreateOverlay.
// svelte) centered in the full app window (`.agent-create-overlay`,
// `position: fixed; inset: 0`) -- the screenshot for each is otherwise
// mostly empty frame around a small card. One shared crop option (see
// `e2e/helpers/screenshot.ts`'s `ScreenshotCropOptions`), reused across
// all four of those steps since it's the same dialog on screen for each
// -- not hardcoded per step. ('open-agents-settings' and
// 'just-start-chatting' used to stay full-screen, unconditionally --
// #470 Part 2 below gives both of them their own real focus-area crop
// instead; see that comment block for why and with what trade-offs.)
// `.agent-create-center` is the real element already in the DOM (not a guessed rectangle) -- grepped
// against the rest of src/ (`grep -rn "agent-create-center" src/`) to
// confirm the class is unique to this one element. 24px padding matches
// the dialog's own horizontal padding (`.agent-create-center { padding:
// 40px 24px; }`) rather than cutting flush to its edges.
const DIALOG_CROP = { selector: '.agent-create-center', paddingPx: 24 };

// #470 Part 2 (§25.13 rule 11): every step now names a real focus area --
// `crop` is required, full-window is no longer the implicit default for
// a step that sets nothing. Reed's scope doc (comment 7240629036, §B.3)
// recommended trying a real selector for steps 1 and 6 before falling
// back to an explicit 'full-window' exemption, "carving a by-hand
// exception into a rule meant to eliminate by-hand judgment defeats it."
// Both were tried and measured against the real DOM before being chosen
// (see this PR's description for the full boundingBox() numbers).

// Step 1 ('open-agents-settings'): Settings' own content column
// (`.tab-content`, Settings.svelte:4706, `max-width: 860px`) is itself
// WIDER than paneapp-ai's 816px CSS docs column -- any selector that
// spans the Agents panel's full width (the `.section` block holding the
// "AGENTS (N)" header, the "+ New agent" button, and the agent list --
// `.section-header-row`'s `justify-content: space-between` genuinely
// needs that full width to place the button at the panel's right edge)
// measures 860px CSS / 1720px native, over the 1632px ceiling (§25.13
// rule 12) -- confirmed by reading Settings.svelte's own CSS, not
// guessed. No selector that includes BOTH the tab bar and the "+ New
// agent" button fits under the ceiling without narrowing Settings'
// content column itself, which is a product/layout change out of this
// PR's scope. `.segmented-control` (Settings.svelte:4639) -- the tab
// pill row itself -- is `display: inline-flex`, shrink-wrapped to its
// own button content, not stretched by its container, and comfortably
// narrower. It's the real, narrowest existing DOM element that still
// proves this step's actual point: the Agents tab (not General) is
// active. Trade-off, stated plainly: this crop no longer shows the "+
// New agent" button in frame -- flagged in the PR description as a
// product question, not decided unilaterally here.
const AGENTS_TAB_CROP = { selector: '.segmented-control', paddingPx: 24 };

// Step 6 ('just-start-chatting'): Home's chat surface
// (`.chat-sidebar.layout-centered`, ChatSidebar.svelte:1777-1782) is the
// real, already-existing bounded column for Home specifically --
// `max-width: 800px; margin: 0 auto; padding: 0 24px` (box-sizing:
// border-box globally, confirmed via src/app.css, so 800px is the
// rendered box's own full width, padding included) -- 800px CSS / 1600px
// native at 2x, under the 1632px ceiling with only 32px of margin. Extra
// `paddingPx` is kept small (not the usual 24, which would push 1600 to
// 1664 and fail the gate) specifically because this element is already
// near the ceiling by construction.
const HOME_SESSION_CROP = { selector: '.chat-sidebar.layout-centered', paddingPx: 4 };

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
    crop: AGENTS_TAB_CROP,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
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
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'choose-provider',
    title: `Choose a provider.`,
    caption: `Pick which connected provider this agent runs on. You can’t change it later, so choose the one you want this agent to live on.`,
    crop: DIALOG_CROP,
    action: async (tauriPage) => {
      // The only path to the voluntary create flow (forcedCreate=false),
      // which opens the overlay straight onto Step R, "Choose a provider".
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
    crop: DIALOG_CROP,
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
    crop: DIALOG_CROP,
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
    crop: DIALOG_CROP,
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
      // The confirmation heading names the just-created agent by the
      // name typed in the previous step -- proves this is a real
      // create_local_agent result, not a stale/default screen.
      expect(await tauriPage.getByText('Research Agent', { exact: false }).isVisible()).toBe(true);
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
    crop: HOME_SESSION_CROP,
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
      expect(await tauriPage.isVisible('[data-testid="agents-captain-crew-helper"]')).toBe(false);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(false);
      // Home's chat composer is open and writable, proving a real,
      // non-read-only session is active (not a missing/unresolved one).
      expect(await tauriPage.getByPlaceholder('Message your agents…').isVisible()).toBe(true);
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
  prerequisite: PREREQUISITE,
  steps,
};

test('create-an-agent', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
