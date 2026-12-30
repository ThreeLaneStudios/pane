<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import QuickSwitcher from '$lib/components/QuickSwitcher.svelte';
  import Templates from '$lib/components/Templates.svelte';
  import Sidebar from '$lib/components/Sidebar.svelte';
  import ChatSidebar from '$lib/components/ChatSidebar.svelte';
  import { chatNoRoom, NO_ROOM_MESSAGE } from '$lib/stores/jobs';
  import CanvasRenderer from '$lib/components/CanvasRenderer.svelte';
  import Onboarding from '$lib/components/Onboarding.svelte';
  import * as noteService from '$lib/services/noteService';
  import { deskProjectId } from '$lib/stores/deskProject';
  import {
    notebooks,
    activeNotebook,
    notes,
    activeNote,
    darkMode,
    sidebarCollapsed,
    activeProject,
    activeFolder,
    activeTag,
    activeTaskId,
    projects,
    chatSidebarOpen,
    chatSide,
    sidebarMenuOpen,
  } from '$lib/stores/app';
  import { canvasState } from '$lib/stores/canvas';
  import { navigateTo } from '$lib/services/navigation';
  import { openNoteFromSwitcher } from '$lib/utils/quickSwitcherOpen';
  import { pressBackKey, startDeskHistory } from '$lib/stores/deskHistory';
  import { openLaunchPlace, openPlace, startPlaceRule } from '$lib/services/openPlace';
  import { HOME_PROJECT_ID } from '$lib/stores/sessionGroups';
  import { deriveResponsiveState } from '$lib/utils/responsiveLayout';
  import { nextDeskPhase, initialDeskPhase, type DeskPhase } from '$lib/utils/deskMotion';
  import { resolveChatLayout, dragChatWidth, dragIntent, keyIntent, readChatTokens, type ChatTokens } from '$lib/utils/chatLayout';
  import * as api from '$lib/api';
  import { refreshHelpTour } from '$lib/stores/helpTour';
  import { openHelpTour } from '$lib/services/openHelpTour';
  import type { NoteMeta } from '$lib/types';
  import { get } from 'svelte/store';
  import { invoke } from '@tauri-apps/api/core';
  import { listen } from '@tauri-apps/api/event';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { editorPreEditText } from '$lib/stores/editor';
  import {
    ENTITY_NOTE,
    ENTITY_PROJECT,
    REASON_CREATED,
    REASON_DELETED,
    REASON_EDITED,
    subscribeDataChanged,
    dispatchDataChanged,
    makeOriginTag,
    registerOwnOriginTag,
    isOwnOriginTag,
    type DataChangedPayload,
  } from '$lib/refreshEvent';

  let showOnboarding = $state(false);
  /** #1305: why a cut-off setup could not be finished. The user picks what happens next. */
  let setupError: string | null = $state(null);
  let retryingSetup = $state(false);
  let authReady = $state(false);
  let windowWidth = $state(window.innerWidth);
  import { autoSync } from '$lib/sync';
  import { initAuth } from '$lib/stores/authStore';

  // probe: instrument all $activeNote write sites — investigating #2214 delete-close latch
  const DEBUG = typeof localStorage !== 'undefined' && localStorage.getItem('pane-debug') === '1';
  function logAnSet(caller: string, newVal: unknown): void {
    if (!DEBUG) return;
    const oldId = get(activeNote)?.meta?.id ?? 'null';
    const newId = (newVal as any)?.meta?.id ?? 'null';
    console.log(`[PANE-DEBUG] $activeNote SET in ${caller} | old="${oldId}" new="${newId}"`);
    console.log('[PANE-DEBUG] stack:', new Error().stack?.split('\n').slice(1, 5).join('\n'));
  }

  let saveTimeout: ReturnType<typeof setTimeout>;
  let showQuickSwitcher = $state(false);
  let showTemplates = $state(false);
  let autoCollapsed = false;  // Track if sidebar was auto-collapsed by responsive breakpoint

  // #925 chat layout: start
  // Spec home-views §42.11. One rule, `resolveChatLayout`, gives the chat's width and fold for the
  // load, every resize of `.app`, every drag step, every divider key, and the strip. Every number is
  // a CSS token (`readChatTokens`); none is written here. `chatWidth` is the width the user asked
  // for (`pane-chat-width`): a clamp never rewrites it, so a window made small and then large again
  // gives the chat its width back (#1108). `$chatSidebarOpen` is the user's intent; "no room" is
  // derived each pass, never stored.
  const CHAT_WIDTH_KEY = 'pane-chat-width';
  let appEl: HTMLElement | undefined = $state();
  let appWidth = $state(0);
  let chatTokens: ChatTokens | null = $state(null);
  let chatWidth = $state(Number(localStorage.getItem(CHAT_WIDTH_KEY)));
  /** The raw width while the divider is dragged; null when no drag is in progress. */
  let dragWidth: number | null = $state(null);
  let isResizing = $state(false);

  // The app's own width, observed (not a window listener), and the tokens it resolves.
  $effect(() => {
    if (!appEl) return;
    const el = appEl;
    const measure = () => {
      appWidth = el.clientWidth;
      try {
        chatTokens = readChatTokens(el);
      } catch (err) {
        chatTokens = null;
        console.error('[CHAT-LAYOUT] Cannot read the layout tokens; the chat is not clamped:', err);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      console.error('[CHAT-LAYOUT] ResizeObserver is not available; the chat is measured once');
      return;
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // The pinned menu changes the rail's target width (a CSS variable on `.app`): read it again after the class lands.
  $effect(() => {
    void $sidebarMenuOpen;
    if (!appEl) return;
    try {
      chatTokens = readChatTokens(appEl);
    } catch (err) {
      console.error('[CHAT-LAYOUT] Cannot read the layout tokens after the menu changed:', err);
    }
  });

  let chatLayout = $derived.by(() => {
    if (!chatTokens) {
      // No tokens (reported above): the chat is shown as asked, unclamped.
      return { width: chatWidth, folded: !$chatSidebarOpen, noRoom: false, room: chatWidth };
    }
    return resolveChatLayout({
      appWidth,
      available: appWidth - chatTokens.rail,
      desired: dragWidth ?? chatWidth,
      open: $chatSidebarOpen,
      chatMin: chatTokens.chatMin,
      deskMin: chatTokens.deskMin,
      divider: chatTokens.divider,
      maxShare: chatTokens.maxShare,
      defaultWidth: chatTokens.defaultWidth,
    });
  });
  // #927: the Jobs page says why opening a job shows no chat.
  $effect(() => { chatNoRoom.set(chatLayout.noRoom); });
  let isHome = $derived($canvasState.view === 'home');
  let chatFolded = $derived(!isHome && chatLayout.folded);

  /** Saves the width the user chose. Only a drag or a divider key that left the chat open calls this. */
  function saveChatWidth(width: number) {
    chatWidth = Math.round(width);
    localStorage.setItem(CHAT_WIDTH_KEY, String(chatWidth));
    console.log('[CHAT-LAYOUT] Saved chat width:', chatWidth);
  }

  function startResize(e: MouseEvent) {
    if (!chatTokens) return;
    e.preventDefault();
    endGlide();
    // With no room for the chat the drag refuses, like the strip and the keys: it must not close the intent (#1155).
    if (chatLayout.noRoom) {
      console.log('[CHAT-LAYOUT] Drag refused: not enough room for the chat beside the Desk');
      return;
    }
    const tokens = chatTokens;
    isResizing = true;
    const side = $chatSide;
    const startX = e.clientX;
    // From folded, the strip's edge is where the drag starts.
    const startWidth = chatFolded ? tokens.strip : chatLayout.width;
    const saved = chatLayout.width;

    function onMouseMove(ev: MouseEvent) {
      const raw = dragChatWidth({ startWidth, startX, x: ev.clientX, side });
      const next = dragIntent(raw, tokens.chatMin, chatWidth);
      $chatSidebarOpen = next.open;
      dragWidth = next.open ? next.desired : null;
    }
    function onMouseUp() {
      isResizing = false;
      if (dragWidth !== null && !chatLayout.folded) saveChatWidth(chatLayout.width);
      else console.log('[CHAT-LAYOUT] Drag ended folded; kept the saved width:', chatWidth, 'from', saved);
      dragWidth = null;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  function resetChatWidth() {
    if (!chatTokens) return;
    endGlide();
    // The same refusal as the drag (#1155): a double-click with no room changes neither the intent nor the saved width.
    if (chatLayout.noRoom) {
      console.log('[CHAT-LAYOUT] Double-click refused: not enough room for the chat beside the Desk');
      return;
    }
    $chatSidebarOpen = true;
    saveChatWidth(chatTokens.defaultWidth);
  }

  /**
   * The divider as a keyboard window splitter: arrows move it by the step token, Enter folds and unfolds.
   * With no room for the chat the keys do what the strip does: nothing, and the divider's title says why.
   * The intent stays as it was, so the chat comes back by itself when there is room again.
   */
  function onDividerKey(e: KeyboardEvent) {
    if (!chatTokens) return;
    const next = keyIntent({
      key: e.key, side: $chatSide, width: chatLayout.width, folded: chatFolded,
      step: chatTokens.keyStep, chatMin: chatTokens.chatMin, saved: chatWidth,
    });
    if (!next) return;
    e.preventDefault();
    endGlide();
    if (chatLayout.noRoom) {
      console.log('[CHAT-LAYOUT] Divider key refused: not enough room for the chat beside the Desk');
      return;
    }
    $chatSidebarOpen = next.open;
    if (!next.open) return;
    const r = resolveChatLayout({
      appWidth, available: appWidth - chatTokens.rail, desired: next.desired, open: true, chatMin: chatTokens.chatMin,
      deskMin: chatTokens.deskMin, divider: chatTokens.divider, maxShare: chatTokens.maxShare, defaultWidth: chatTokens.defaultWidth,
    });
    // Save only a real change: a key that the clamp turns back into the same width never rewrites the saved width (#1108).
    if (!r.folded && !chatFolded && r.width !== chatLayout.width) saveChatWidth(r.width);
  }

  function expandChat() {
    if (chatLayout.noRoom) {
      console.log('[CHAT-LAYOUT] Expand refused: not enough room for the chat beside the Desk');
      return;
    }
    $chatSidebarOpen = true;
  }
  // #925 chat layout: end

  // #925 desk motion: start
  // Spec home-views §42.3. The Desk's opening and closing is one phase machine (`deskMotion.ts`) run here,
  // so the Desk is hidden by the phase and never by Home itself: it stays shown until the frame's own
  // animation has ended. Event based: no timer and no frame wait. Every duration, distance, and delay is a
  // CSS token in `src/app.css`; none is written here.
  let deskPhase: DeskPhase = $state(initialDeskPhase(get(canvasState).view === 'home'));
  /** `in` while the chat glides to its place beside the Desk, `out` while it glides back to the middle of Home. */
  let deskGlide: 'in' | 'out' | null = $state(null);
  let mainEl: HTMLElement | undefined = $state();
  let chatEl: HTMLElement | undefined = $state();
  // The Desk is its final box from the first frame of the opening and stays it through the closing (so a
  // page that measures once, on mount, never sees a half-grown column; #919). While the glide runs app.css
  // takes the Desk out of the flow and insets it by the chat's final outer width: the chat, or its strip,
  // and the divider. Written as one custom property on `.app`; none of its numbers is typed here.
  let deskInset = $derived.by((): number | null => {
    if ($canvasState.view === 'settings' || !chatTokens) return null;
    return (chatLayout.folded ? chatTokens.strip : chatLayout.width) + chatTokens.divider;
  });
  /** The inset the Desk had while a page was open: the leaving Desk keeps it. */
  let lastInset: number | null = $state(null);
  /** The one place the unit is added; a null removes the property and app.css's default applies. */
  const px = (n: number | null) => (n === null ? undefined : n + 'px');
  $effect.pre(() => {
    if (!isHome) lastInset = deskInset;
  });

  /** Which side of Home the page was last on. Plain: read only by the effect below. */
  let homeSeen = get(canvasState).view === 'home';

  // Before the DOM updates, so the phase, the glide, and the width change land in one style recalculation:
  // the frame's classes start the animations and the chat's width starts its transition.
  $effect.pre(() => {
    const home = isHome;
    if (home === homeSeen) return;
    homeSeen = home;
    deskPhase = nextDeskPhase(untrack(() => deskPhase), home ? 'home' : 'show');
    deskGlide = home ? 'out' : 'in';
    void afterDeskFlush();
  });

  /** Once the DOM has the new phase: a motion that was skipped (reduced motion, nothing to move) settles at once. */
  async function afterDeskFlush() {
    await tick();
    deskSettled();
    glideSettled();
  }

  /** The frame has no animation left running (a finished one holding its last frame does not count). */
  function deskSettled() {
    if (deskPhase !== 'opening' && deskPhase !== 'leaving') return;
    const frame = mainEl?.querySelector<HTMLElement>('.desk-frame');
    const running = frame && typeof frame.getAnimations === 'function'
      ? frame.getAnimations().filter((a) => a.playState !== 'finished')
      : [];
    if (running.length === 0) deskPhase = nextDeskPhase(deskPhase, 'settled');
    glideSettled();
  }

  /** The Desk's animation events bubble from the frame's body and band too: only the frame's own end counts. */
  function onDeskAnimationDone(event: AnimationEvent) {
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('desk-frame')) return;
    deskSettled();
  }

  function endGlide() {
    if (deskGlide === null) return;
    deskGlide = null;
    // Removing the rule drops the chat's transition in most engines, but WebKit keeps one a script has paused: end it here, the same way everywhere.
    // Only the chat's own width transition; its `transitioncancel` reaches glideSettled(), which returns at once with the glide already null.
    if (typeof CSSTransition === 'undefined' || !chatEl || typeof chatEl.getAnimations !== 'function') return;
    for (const a of chatEl.getAnimations()) {
      if (a instanceof CSSTransition && a.transitionProperty === 'width') a.cancel();
    }
  }

  /** The glide ends when the chat has no transition left (none to run: Settings, a folded chat, equal widths, reduced motion). */
  function glideSettled() {
    if (deskGlide === null) return;
    // A closing keeps the Desk's box until it is hidden: the glide back ends with the leaving, not before.
    if (deskGlide === 'out' && deskPhase === 'leaving') return;
    const running = chatEl && typeof chatEl.getAnimations === 'function' ? chatEl.getAnimations() : [];
    if (running.length === 0) endGlide();
  }

  function onChatTransitionDone(event: TransitionEvent) {
    if (event.target === chatEl && event.propertyName === 'width') glideSettled();
  }

  /** Svelte has no attribute for `animationcancel` (it bubbles from the frame like `animationend`): listen on the node. */
  function onAnimationCancel(node: HTMLElement, handler: (event: AnimationEvent) => void) {
    node.addEventListener('animationcancel', handler);
    return { destroy: () => node.removeEventListener('animationcancel', handler) };
  }

  /** Sets or removes the `inert` attribute itself, so every engine (and jsdom) sees the attribute, not only a property. */
  function inertWhen(node: HTMLElement, on: boolean) {
    const apply = (value: boolean) => (value ? node.setAttribute('inert', '') : node.removeAttribute('inert'));
    apply(on);
    return { update: apply };
  }
  // #925 desk motion: end


  async function checkOnboarding() {
    console.log('[ONBOARD] Checking onboarding status...');
    try {
      const shouldShow: boolean = await invoke('should_show_onboarding');
      if (shouldShow) {
        console.log('[ONBOARD] should_show_onboarding returned true — showing onboarding');
        showOnboarding = true;
      } else {
        console.log('[ONBOARD] should_show_onboarding returned false — skipping');
        showOnboarding = false;
      }
      setupError = null;
    } catch (err) {
      console.error('[ONBOARD] Error checking onboarding:', err);
      showOnboarding = false; // An error should NOT trigger onboarding: it is shown instead (§6.3A)
      setupError = err instanceof Error ? err.message : String(err);
    }
  }

  /** The check finishes a cut-off setup, so a retry that works lands in the tour like setup does. */
  async function retrySetup() {
    retryingSetup = true;
    try {
      await checkOnboarding();
      if (setupError !== null || showOnboarding) return;
      const tour = await api.helpTourState();
      if (tour?.status === 'active') await openHelpTour(tour);
    } catch (err) {
      console.error('[ONBOARD] Could not open Pane Help after the retry:', err);
      setupError = err instanceof Error ? err.message : String(err);
    } finally {
      retryingSetup = false;
    }
  }

  let watcherToast = $state('');
  let watcherToastTimeout: any = $state(null);

  // #3044 (revisited): noteService.createNewNote() dispatches this when
  // Cmd+N or the New Note button is pressed outside a project ($activeProject
  // is null — Home, All Tasks, Trash, the project list). This is
  // the ONLY place that message is shown, for either call site — the shared
  // function itself doesn't know about any toast UI, it just signals "blocked"
  // on window, same shape as the existing pane-show-templates event below.
  let newNoteBlockedToast = $state('');
  let newNoteBlockedToastTimeout: any = $state(null);

  // App-wide zoom (Cmd+/- or Settings)
  let zoomLevel = $state(parseFloat(localStorage.getItem('pane_zoom_level') || '1'));

  $effect(() => {
    getCurrentWebview().setZoom(zoomLevel).catch(err => {
      console.error('[ZOOM] setZoom failed, rolling back:', err);
      zoomLevel = 1.0;
      localStorage.setItem('pane_zoom_level', '1');
    });
  });

  function handleZoom(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey) {
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        zoomLevel = Math.min(2, +(zoomLevel + 0.1).toFixed(1));
        localStorage.setItem('pane_zoom_level', String(zoomLevel));
      } else if (e.key === '-') {
        e.preventDefault();
        zoomLevel = Math.max(0.5, +(zoomLevel - 0.1).toFixed(1));
        localStorage.setItem('pane_zoom_level', String(zoomLevel));
      } else if (e.key === '0') {
        e.preventDefault();
        zoomLevel = 1;
        localStorage.setItem('pane_zoom_level', '1');
      }
    }
  }

  $effect(() => {
    window.addEventListener('keydown', handleZoom);
    const handleZoomChanged = () => {
      zoomLevel = parseFloat(localStorage.getItem('pane_zoom_level') || '1');
    };
    window.addEventListener('pane-zoom-changed', handleZoomChanged);
    return () => {
      window.removeEventListener('keydown', handleZoom);
      window.removeEventListener('pane-zoom-changed', handleZoomChanged);
    };
  });

  // Due-date check debounce (60s — §19.5.1). The entitlement-check cadence
  // this effect used to also drive (ADR-0025, auth_check_entitlement, the
  // grace-period toast) is removed per ADR-0070 Decision 1 (#3195 PR B) —
  // no entitlement check at launch or on focus. The visibilitychange
  // listener that existed solely to trigger that check is removed with it;
  // the tauri://focus listener stays because the due-date watcher below
  // still needs it.
  let lastDueDateCheck = 0;
  const DUE_DATE_CHECK_DEBOUNCE_MS = 60_000;

  let unlistenTauriFocus: (() => void) | null = null;

  // Set up the due-date watcher once auth init has settled.
  $effect(() => {
    if (!authReady) return;

    listen('tauri://focus', () => {
      // PR3b: due-date watcher — independent 60s debounce (§19.5.1)
      const now = Date.now();
      if (now - lastDueDateCheck >= DUE_DATE_CHECK_DEBOUNCE_MS) {
        lastDueDateCheck = now;
        invoke('check_due_dates_cmd').catch(console.error);
      }
    }).then(fn => { unlistenTauriFocus = fn; });

    return () => {
      if (unlistenTauriFocus) unlistenTauriFocus();
    };
  });

  onMount(() => {
    checkOnboarding();
    // #1215 (§42.2): a project's session only ever sits beside its own project's things.
    const stopPlaceRule = startPlaceRule();
    // #1222 (§42.4): what the Desk showed before, for Back.
    const stopDeskHistory = startDeskHistory();
    // #1303: the lesson list's title, for its history chips and Back.
    void refreshHelpTour();

    // Listen for template shortcut from Editor (TipTap intercepts Cmd+Shift+T)
    const templateHandler = () => { showTemplates = true; };
    window.addEventListener('pane-show-templates', templateHandler);

    // ⌘⇧T fix (#2130): capture-phase listener fires before ProseMirror, ensuring the
    // picker always opens regardless of TipTap extension state or editor focus.
    const captureTemplateShortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'T') {
        e.preventDefault();
        showTemplates = true;
      }
    };
    window.addEventListener('keydown', captureTemplateShortcut, { capture: true });

    // #3044 (revisited): Cmd+N calls noteService.createNewNote() directly
    // (see handleKeydown below) — the exact same shared function the New
    // Note button in the board calls, with no window global in
    // between. That function shows this toast itself (via the
    // 'pane-new-note-blocked' event) when pressed outside a project.
    const newNoteBlockedHandler = () => {
      newNoteBlockedToast = 'Open a project to make a note.';
      if (newNoteBlockedToastTimeout) clearTimeout(newNoteBlockedToastTimeout);
      newNoteBlockedToastTimeout = setTimeout(() => { newNoteBlockedToast = ''; }, 3000);
    };
    window.addEventListener('pane-new-note-blocked', newNoteBlockedHandler);

    // Async initialization — runs after sync setup so cleanup return is not async
    (async () => {
      // File watcher toast
      await listen('pane-file-imported', (event: any) => {
        const { title, project } = event.payload;
        watcherToast = `New file detected: ${title} -- added to ${project}`;
        if (watcherToastTimeout) clearTimeout(watcherToastTimeout);
        watcherToastTimeout = setTimeout(() => { watcherToast = ''; }, 5000);
      });

      // Repair orphaned note mappings (fixes project_id/folder_id)
      api.repairNoteMappings().then(n => {
        if (n > 0) console.log(`[REPAIR] Fixed ${n} orphaned notes`);
      }).catch(() => {});

      // Load dark mode preference
      const savedDarkMode = localStorage.getItem('pane-dark-mode');
      if (savedDarkMode !== null) {
        $darkMode = savedDarkMode === 'true';
      } else {
        // Pane is dark-only for now; don't follow OS pref into an unbuilt light theme.
        $darkMode = true;
      }

      // Initialize auth session (ADR-0070: flag check only when
      // account_enabled is off — no network call in the launch path)
      await initAuth();
      authReady = true;

      // Ensure chat sidebar is always open in the new layout
      $chatSidebarOpen = true;

      // Home at once (no filesystem reads), then the board of the project the user was in (#1215).
      openLaunchPlace().catch((e) => console.error('Failed to initialize:', e));

      // All filesystem reads happen in background after app is visible
      setTimeout(async () => {
        try {
          $notebooks = await api.listNotebooks();
          await api.syncProjectsWithNotebooks();
        } catch (e) {
          console.warn('Background sync:', e);
        }
      }, 500);
    })();

    return () => {
      stopPlaceRule();
      stopDeskHistory();
      window.removeEventListener('pane-show-templates', templateHandler);
      window.removeEventListener('keydown', captureTemplateShortcut, { capture: true });
      window.removeEventListener('pane-new-note-blocked', newNoteBlockedHandler);
    };
  });

  // Apply dark mode
  $effect(() => {
    document.documentElement.setAttribute('data-theme', $darkMode ? 'dark' : 'light');
    localStorage.setItem('pane-dark-mode', String($darkMode));
  });

  // Responsive breakpoints
  $effect(() => {
    function handleResize() {
      windowWidth = window.innerWidth;
      // #3182 C64: branching extracted to a pure function
      // (`deriveResponsiveState`) specifically so it's jsdom-testable
      // without a DOM/stores/window — see that file's own tests for
      // the narrow→medium→wide restore sequence and the
      // "manual close while wide is never force-reopened" guarantee.
      // #925: the left menu only. The chat's fold is derived from the room by the layout rule.
      const next = deriveResponsiveState(windowWidth, {
        sidebarCollapsed: $sidebarCollapsed,
        autoCollapsed,
      });
      $sidebarCollapsed = next.sidebarCollapsed;
      autoCollapsed = next.autoCollapsed;
    }
    window.addEventListener('resize', handleResize);
    handleResize();
    return () => window.removeEventListener('resize', handleResize);
  });

  async function loadNotes() {
    try {
      // If no specific project/folder context, show all notes
      if (!$activeProject && !$activeFolder) {
        await noteService.loadNotes('');
      } else {
        await noteService.loadNotes($activeNotebook);
      }
    } catch (e) {
      console.error('Failed to load notes:', e);
    }
  }

  // #3044 item 5: handleNewTask — along with TaskEditModal.svelte,
  // showTaskEditModal/selectedTask, and handleTaskSaved/handleTaskDeleted
  // below — deleted outright. Proven unreachable: handleNewTask had ZERO
  // callers anywhere in src/ (confirmed by grep across the whole tree,
  // not just this file) — no button, no keyboard shortcut, no dynamically
  // built navigation ever called it, so showTaskEditModal could never
  // become true and TaskEditModal could never render.

  // #918: one direct navigation to the note on the Desk. No project lookup, no
  // timer, no event: see openNoteFromSwitcher.
  async function handleQuickSwitcherSelect(note: NoteMeta) {
    await openNoteFromSwitcher(note);
  }

  async function handleTemplateSelect(templateId: string) {
    const currentNoteId = $activeNote?.meta?.id;
    if (!currentNoteId) {
      console.error('handleTemplateSelect: no active note to apply template to');
      return;
    }
    try {
      await api.applyTemplate(currentNoteId, templateId);
      // #2972 stage 3 (§34.1.3): migrated from the bare, payload-less
      // `pane-data-changed` CustomEvent to the single entity-identified
      // event, `reason: "edited"`. Registered as this page's own tag
      // (§34.4) so the new bridge listener below (which also reacts to
      // "edited" events for the open note) recognizes this as its OWN
      // content change and does not ALSO fire a second, redundant
      // `pane-reload-editor` dispatch — the explicit one immediately below
      // already covers it.
      const originTag = makeOriginTag();
      registerOwnOriginTag(originTag);
      dispatchDataChanged(currentNoteId, ENTITY_NOTE, REASON_EDITED, originTag);
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('pane-reload-editor', { detail: { oldText: '' } }));
      }, 200);
    } catch (e) {
      console.error('Failed to apply template:', e);
    }
  }

  // handleNoteNavigation removed — logic lives in KanbanBoard.svelte (handleKanbanWikiLinkNavigation). Fix: #2419.

  // handleEditorUpdate deleted per A4 spec - Editor self-saves

  // handleTitleUpdate deleted per A4 spec - Editor handles title updates

  // Global keyboard shortcuts
  // #2972 stage 3 (§34.2's "Replaced" verdict + §34 item 3): the old
  // `listen('pane-note-changed', ...)` bridge above (this comment's
  // predecessor) listened for a Tauri event whose every backend emitter
  // was migrated off that name back in #2972 stage 1 — it had been
  // literal dead code ever since, confirmed at this PR's base by the
  // absence of ANY `pane-note-changed` backend emitter anywhere in
  // `src-tauri/`. Its three jobs (close the editor on an agent delete of
  // the open note, reload the open note's content on an agent edit to
  // it, auto-favorite agent-created projects) had consequently all been
  // silently broken since Stage 1 landed. Replaced with one handler on
  // the real, live event, each of its three branches on `entity_type`/
  // `reason` directly instead of tool-name-array sniffing:
  $effect(() => {
    let unlisten: (() => void) | null = null;
    subscribeDataChanged(async (payload: DataChangedPayload) => {
      const { entity_id: entityId, entity_type: entityType, reason, origin_tag: originTag } = payload;

      // Behavior 1 of 3: an agent (or any foreign-origin) delete of the
      // currently open note closes it — direct `entity_id ===
      // $activeNote.meta.id && reason === "deleted"` check (§34.2),
      // replacing the old `payload.tools.includes('delete_note')` sniff.
      if (entityType === ENTITY_NOTE && reason === REASON_DELETED) {
        if ($activeNote?.meta?.id === entityId) {
          logAnSet('+page.dataChanged[note-deleted]', null);
          $activeNote = null;
        }
        return;
      }

      // Behavior 3 of 3: auto-favorite an agent-created project (#241).
      // Untangled onto its own `entity_type: "project", reason: "created"`
      // branch (§34.2) instead of riding the old note-changed handler's
      // `payload.tools.includes('create_project')` sniff — and, since this
      // event already names the exact project that changed, no more
      // before/after `$projects` ID-set diffing is needed to figure out
      // which one is new.
      if (entityType === ENTITY_PROJECT && reason === REASON_CREATED) {
        try {
          const created = await api.getProjectOrFolder(entityId);
          if (!created.parent_id && created.name !== 'Pane System' && !created.is_favorite) {
            await invoke('update_project_settings', { projectId: entityId, isFavorite: true });
            $projects = await api.syncProjectsWithNotebooks();
            console.log('[AUTO-FAVORITE] DB-favorited new project:', entityId);
          }
        } catch (err) {
          console.error('[AUTO-FAVORITE] Failed to auto-favorite project:', entityId, err);
        }
        return;
      }

      // Behavior 2 of 3: an agent (or any foreign-origin) edit to the
      // CONTENT of the currently open note reloads it. §34.4's echo
      // suppression applies here too — `isOwnOriginTag` skips this
      // page's OWN `handleTemplateSelect` dispatch (which already fires
      // its own explicit `pane-reload-editor` immediately below it) and
      // skips the open Editor's own saves (Editor.svelte registers its
      // own tags for its own saves) — only a GENUINELY foreign edit to
      // the open note reaches this branch.
      if (entityType === ENTITY_NOTE && reason === REASON_EDITED && entityId === $activeNote?.meta?.id) {
        if (isOwnOriginTag(originTag)) return;
        // Capture editor text BEFORE the reload for diff highlighting.
        const oldText = $editorPreEditText || '';
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('pane-reload-editor', { detail: { oldText } }));
        }, 200);
      }
    }).then(fn => { unlisten = fn; });
    return () => { if (unlisten) unlisten(); };
  });

  async function handleKeydown(e: KeyboardEvent) {
    const meta = e.metaKey || e.ctrlKey;

    if (meta && e.key === 'n' && !e.shiftKey) {
      // Let KanbanBoard handle Cmd+N when on kanban view (creates a task
      // card, a different entity/flow entirely — out of scope here, and
      // unaffected by #3044 — KanbanBoard.svelte's own window keydown
      // listener, pre-existing since #424, continues to own this case).
      if ($canvasState.view === 'kanban') return;
      e.preventDefault();
      // #3044 (revisited): Cmd+N calls noteService.createNewNote() directly
      // — the exact same shared function the New Note button
      // on the board calls. No window global, no "is the right
      // component mounted" precondition: this works from every screen,
      // including ones the board never renders for (e.g. project_config).
      // #1139: the project the Desk shows (a note opened from another project
      // does not set $activeProject), else $activeProject.
      noteService.createNewNote(deskProjectId($canvasState, $activeNote) ?? $activeProject?.id);
    }

    // #3044 ruling: Cmd+T removed — only Cmd+N creates a note.

    if (meta && e.shiftKey && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      showQuickSwitcher = true;
    }

    if (meta && e.shiftKey && e.key === 'T') {
      e.preventDefault();
      showTemplates = true;
    }

    if (meta && e.key === '\\') {
      e.preventDefault();
      // The user's intent. Whether there is room is the layout rule's (#925).
      $chatSidebarOpen = !$chatSidebarOpen;
    }


    // Cmd+[: undo the newest move, a job visit or the Desk's (#3151, #1222). Nothing to go back to, nothing happens.
    if (meta && e.key === '[') {
      e.preventDefault();
      void pressBackKey();
    }

    if (e.key === 'Escape') {
      showQuickSwitcher = false;
      showTemplates = false;
    }

    // Cmd+1: Home
    if (meta && e.key === '1') {
      e.preventDefault();
      void openPlace(HOME_PROJECT_ID);
    }

    // Cmd+2: All Projects
    if (meta && e.key === '2') {
      e.preventDefault();
      navigateTo({ view: 'project_list' });
    }

    // Cmd+3: All Tasks
    if (meta && e.key === '3') {
      e.preventDefault();
      navigateTo({ view: 'all_tasks' });
    }

    // Cmd+/: Focus chat input
    if (meta && e.key === '/') {
      e.preventDefault();
      const chatInput = document.querySelector('.chat-input-box textarea, .chat-input textarea, .chat-input-area textarea') as HTMLTextAreaElement;
      if (chatInput) chatInput.focus();
    }

  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if !authReady}
  <div class="auth-loading"><div class="auth-loading-mark">Pane</div></div>
{:else}

{#if showOnboarding}
  <Onboarding onComplete={async () => {
    showOnboarding = false;
    // Force sidebar to reload projects after onboarding
    // is_favorite is a DB column — reloading $projects is sufficient
    try {
      const refreshed = await api.syncProjectsWithNotebooks();
      $projects = refreshed;
    } catch {}
  }} />
{:else if setupError !== null}
  <div class="setup-error" role="alertdialog" aria-modal="true" aria-labelledby="setup-error-title" data-testid="setup-error">
    <div class="setup-error-box">
      <h2 id="setup-error-title">Pane could not finish setting up</h2>
      <p>{setupError}</p>
      <div class="setup-error-actions">
        <button class="setup-error-retry" onclick={retrySetup} disabled={retryingSetup}>{retryingSetup ? 'Trying...' : 'Try again'}</button>
        <button onclick={() => (setupError = null)} disabled={retryingSetup}>Continue</button>
      </div>
    </div>
  </div>
{/if}
<div class="app" class:menu-pinned={$sidebarMenuOpen} data-chat-side={$chatSide} data-desk={deskPhase} data-desk-glide={deskGlide} style:--desk-glide-inset={px(deskGlide === 'out' ? lastInset : deskInset)} bind:this={appEl} data-theme={$darkMode ? 'dark' : 'light'} data-testid="app-loaded">
  <!-- Navigation sidebar: always the far left (#925, Matt's ruling of Dec 19). -->
  <Sidebar />

  <!--
    Chat/session hosting is intentionally absent on the Settings view (#2536, ADR-0063 D8).
    Settings is a configuration surface, not a conversation surface — no ChatSidebar, no
    resize handle, no collapsed-chat expand affordance render while $canvasState.view is
    'settings'. This also removes the trigger surface for the 8/14 stale-projectId leak,
    where navigating to Settings from within a project context carried a stale projectId
    into a Settings-hosted chat session.

    #925 (spec home-views §42.11): the DOM order is chat, strip, divider, Desk, so the Tab
    order matches the default screen (menu, chat, Desk). The side is one property,
    `data-chat-side` on `.app` (the chatSide store); CSS `order` places the items for it.
  -->
  {#if $canvasState.view !== 'settings'}
    <!-- The chat (always mounted except on Settings; folding hides it, #925). Home centers it. -->
    <div class="chat-panel" class:home-view={isHome} class:collapsed={chatFolded} style:width="{isHome || chatFolded ? '' : chatLayout.width + 'px'}" bind:this={chatEl} ontransitionend={onChatTransitionDone} ontransitioncancel={onChatTransitionDone}>
      <ChatSidebar
        layoutMode={isHome ? 'centered' : 'sidebar'}
        alwaysOpen={isHome}
        folded={chatFolded}
      />
    </div>
    {#if chatFolded}
      <!-- The folded chat's strip, on the chat's side. It says why when there is no room (#925). -->
      <div class="chat-panel-collapsed" role="group" aria-label="Chat, collapsed">
        <button
          class="chat-expand-btn"
          aria-label="Expand chat"
          aria-disabled={chatLayout.noRoom ? 'true' : undefined}
          title={chatLayout.noRoom ? NO_ROOM_MESSAGE : 'Expand chat'}
          onclick={expandChat}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="9,18 15,12 9,6"></polyline>
          </svg>
        </button>
      </div>
    {/if}
    {#if !isHome}
      <!-- The one divider between the chat and the Desk, shown open or folded; a window splitter (#925).
           A focusable separator is interactive in WAI-ARIA (the window splitter pattern); Svelte's
           a11y check treats every separator as static, so its two warnings are silenced here. -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_noninteractive_element_interactions -->
      <div class="resize-handle chat-resize-handle"
        class:dragging={isResizing}
        onmousedown={startResize}
        ondblclick={resetChatWidth}
        onkeydown={onDividerKey}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chat"
        title={chatLayout.noRoom ? NO_ROOM_MESSAGE : undefined}
        aria-valuemin={0}
        aria-valuemax={chatLayout.room}
        aria-valuenow={chatFolded ? 0 : chatLayout.width}
        tabindex="0"
      ></div>
    {/if}
  {/if}

  <!-- The Desk -->
  <div class="main-content" class:hidden={deskPhase === 'closed'} bind:this={mainEl} use:inertWhen={deskPhase === 'leaving'} onanimationend={onDeskAnimationDone} use:onAnimationCancel={onDeskAnimationDone}>
    <CanvasRenderer motion={deskPhase} />
  </div>
</div>

{#if showQuickSwitcher}
  <QuickSwitcher
    onClose={() => showQuickSwitcher = false}
    onSelect={handleQuickSwitcherSelect}
  />
{/if}

{#if showTemplates}
  <Templates
    onClose={() => showTemplates = false}
    onSelectTemplate={handleTemplateSelect}
  />
{/if}

{/if}

{#if watcherToast}
  <div class="watcher-toast">{watcherToast}</div>
{/if}

{#if newNoteBlockedToast}
  <div class="watcher-toast" data-testid="new-note-blocked-toast">{newNoteBlockedToast}</div>
{/if}

<style>
  .setup-error { position: fixed; inset: 0; z-index: 9999; display: flex; padding: 24px; background: #0a0a0f; color: #e0e0e0; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif; }
  .setup-error-box { width: 100%; max-width: 480px; margin: auto; }
  .setup-error-box h2 { margin: 0 0 10px; font-size: 20px; }
  .setup-error-box p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #a1a1aa; overflow-wrap: anywhere; }
  .setup-error-actions { display: flex; gap: 12px; }
  .setup-error-actions button { height: 40px; padding: 0 18px; border: 1px solid #3a3a42; border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: 14px; cursor: pointer; }
  .setup-error-actions button:disabled { opacity: 0.5; cursor: not-allowed; }
  .setup-error-actions .setup-error-retry { border: none; background: #00e4e4; color: #0a0a0f; font-weight: 600; }

  .app {
    display: flex;
    /* C27 (#3144), second attempt: the prior fix (`ad0c074a`, #3139)
       changed this from 100 vw / 100 vh to a percent-of-ancestor pair
       on the theory that viewport units diverge from percent under a
       zoomed WKWebView — that theory was never confirmed, and the
       percent value it shipped broke the app completely on 1.0.72 (no
       session scrolled at all; see #3144). A later theory (percentage
       height not passing through `app.html`'s `display: contents`
       wrapper) was tested and also NOT confirmed (6/6 structural
       variants passed in both WebKit and Chromium — see
       docs/audits/2026-11-02-scope-3144-c27-scroll.md).
       This sizing is deliberately neither percentage-of-ancestor nor
       viewport-unit, because the real mechanism that drops `.app`'s
       height is still unconfirmed: `position: fixed` resolves its
       containing block against the viewport's own geometry (the
       initial containing block, since no ancestor sets `transform` /
       `filter` / `perspective` / `contain` / `backdrop-filter` /
       `will-change` naming one of those), a third resolution path that
       depends on neither of the two already-discredited mechanisms.
       Proven empirically: forcing an ancestor box to collapse to zero
       height reproduces the exact 1.0.72 break under the percent pair,
       and recovers completely under `position: fixed; inset: 0`. Do
       not "simplify" this back to a percent pair or to any viewport
       unit (vw/vh/dvh/dvw) — see #3144. */
    position: fixed;
    inset: 0;
    overflow: hidden;
    /* #3188: single source of truth for the sidebar rail's resting width,
       previously a `40px` literal duplicated here (via `.chat-panel.
       home-view`'s `left` bound below) and in Sidebar.svelte's own
       `.sidebar` width rule. Declared on `.app` so it inherits down to
       both consumers through the DOM — no behavior change, no
       positioning math reintroduced (per #3188's own guardrail). */
    --sidebar-rail-width: 40px;
    background: #0a0a0f;
    color: #e0e0e0;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
    -webkit-font-smoothing: antialiased;
    font-weight: 400;
  }

  /* #771 (Matt's ruling, option B): a menu pinned open with the toggle
     moves the page over to make room instead of covering it. The rail
     spacer reads this variable and everything else is in flow after it
     (#925 removed the narrow slide-over and its `left`), so widening it
     pushes the chat and every other screen by the
     menu's own width; the chat layout rule reads it as the rail's width. Deliberately not inside a media
     query: it pushes at narrow widths too. Hover-open never sets
     `menu-pinned`, so it still overlays (#3190). `.sidebar.expanded` is
     220px either way, so nothing is counted twice. */
  .app.menu-pinned {
    --sidebar-rail-width: 220px;
  }

  .main-content {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-width: 0;
    max-width: 100%;
  }

  .main-content.hidden {
    display: none;
  }

  .chat-panel {
    overflow: hidden;
    display: flex;
    flex-direction: column;
    position: relative;
    /* C10 (#3120 PR 3): was z-index: 1. `.main-content` (this div's own
       sibling) has no `position`/`z-index` of its own, so it never forms
       a stacking context — every z-index inside it (e.g. the old folder view's
       `.grid-folder-toolbar`, position: sticky, z-index: 5) is compared
       DIRECTLY against this element's z-index, not contained by it. 5 > 1,
       so that sticky project toolbar painted on top of this entire
       stacking context, including NewSessionSheet's fixed-position
       `.ns-sheet` nested deep inside it at its own z-index: 200 —
       z-index:200 only matters WITHIN this stacking context, so it could
       never out-rank an external z-index:5 sibling once this element lost
       that comparison. Raised well above every in-project toolbar/dropdown
       z-index found in `KanbanBoard.svelte` (max
       1000), while staying well below the app's own top-level overlays
       (QuickSwitcher/Templates/auth-loading, all siblings of `.app`
       itself at z-index 9999, unaffected by this value either way). */
    z-index: 1001;
  }

  /* #925 (spec home-views §42.11): the rules below key off the one side property and the tokens.
     They sit after the `.chat-panel` rule above on purpose: two contract tests read the first
     `.chat-panel {` rule in this file for its z-index (amendment 1 on #925, item F). */
  .chat-panel:not(.home-view) {
    flex-shrink: 0;
  }

  /* #925 Piece B: Home's chat is a width (the window less the rail), not `flex: 1`, so the glide has a
     width to start from. It shrinks to fit while the menu pins, as `flex: 1` followed the rail spacer. */
  .chat-panel.home-view {
    flex: 0 1 auto;
    width: calc(100% - var(--sidebar-rail-width));
    min-width: 0;
    display: flex;
    flex-direction: row; /* ChatSidebar, flex:1 and centered */
  }

  .chat-panel.collapsed {
    width: 0 !important;
    overflow: hidden;
    pointer-events: none;
    opacity: 0;
  }

  /* The shell's order: the menu rail (order 0, from Sidebar) stays first; then the chat, its strip,
     the divider, and the Desk on the left side, and the mirror of that on the right. */
  .app > .chat-panel { order: 1; }
  .app > .chat-panel-collapsed { order: 2; }
  .app > .chat-resize-handle { order: 3; }
  .app > .main-content { order: 4; }
  .app[data-chat-side='right'] > .main-content { order: 1; }
  .app[data-chat-side='right'] > .chat-resize-handle { order: 2; }
  .app[data-chat-side='right'] > .chat-panel-collapsed { order: 3; }
  .app[data-chat-side='right'] > .chat-panel { order: 4; }

  /* The one divider: a hit area of `--divider-width` with a hairline in it, teal on hover (design B and D). */
  .resize-handle {
    width: var(--divider-width);
    /* #1224: it starts and ends where the Desk frame does. */
    margin-block: var(--desk-frame-gap);
    cursor: col-resize;
    background: transparent;
    transition: background 0.15s ease;
    flex-shrink: 0;
    position: relative;
  }
  .resize-handle::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 1px;
    transform: translateX(-50%);
    background: rgba(255, 255, 255, 0.06);
  }
  .resize-handle:hover {
    background: rgba(0, 228, 228, 0.3);
  }
  .resize-handle:active,
  .resize-handle.dragging {
    background: rgba(0, 228, 228, 0.5);
  }
  .resize-handle:focus-visible {
    outline: none;
    background: rgba(0, 228, 228, 0.5);
  }

  .chat-panel-collapsed {
    flex-shrink: 0;
    width: var(--chat-strip-width);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 16px;
    background: #0a0a0f;
  }

  .chat-expand-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: none;
    background: transparent;
    color: #666666;
    cursor: pointer;
    transition: color 0.15s ease;
  }

  .chat-expand-btn:hover {
    color: #00E4E4;
  }
  .chat-expand-btn[aria-disabled='true'] {
    cursor: not-allowed;
  }
  .chat-expand-btn[aria-disabled='true']:hover {
    color: #666666;
  }
  /* The chevron points toward where the chat opens: toward the Desk. */
  .app[data-chat-side='right'] .chat-expand-btn svg {
    transform: scaleX(-1);
  }
  .auth-loading {
    position: fixed;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0a0a0f;
    z-index: 9999;
  }

  .auth-loading-mark {
    color: white;
    font-size: 24px;
    font-weight: 700;
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
    opacity: 0.6;
  }
  .watcher-toast { position: fixed; bottom: 24px; right: 24px; background: rgba(0,228,228,0.1); border: 1px solid rgba(0,228,228,0.3); color: #e0e0e0; padding: 10px 16px; border-radius: 6px; font-size: 13px; z-index: 9999; animation: watcherToastIn 0.3s ease; }
  @keyframes watcherToastIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
</style>