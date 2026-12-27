<!--
  AgentCreateOverlay.svelte — Full-window agent create flow (#2030 PR B)
  Spec: §24.10, §24.10.1, ADR-0059 D4
  Pattern: Reuses onboarding-overlay / onboarding-center structure (Onboarding.svelte)

  Steps (#1288):
    setup    — one screen: template, Name, Provider, Model, then Create
    seeding  — seeding chooser (after name-commit, from scratch)
    template — Soul write, then the ready screen (after name-commit, from a template)

  Entry point: Settings → "+ New agent".

  ADR-0059 D4: Name-commit = transaction boundary.
    Pressing Create on the setup screen calls create_local_agent (Rust).
    Cancellation before name-commit = clean no-op (nothing written).
    Cancellation after name-commit = seeding is optional; agent already live.

  CSS: All tokens from app.css; no hardcoded colors or raw px radii.
-->
<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { createLocalAgent, checkNameCollision, listRuntimeConnections, switchSession, type RuntimeConnectionInfo } from '$lib/api';
  import { openExternalUrl } from '$lib/utils/externalLink';
  import type { Agent } from '$lib/types';
  import { WORKSHOP_SCOPE_ID } from '$lib/constants';
  import { createWorkshopSession } from '$lib/onboarding/workshopSession';
  import {
    streamAndCollect,
    parseSoulAndMemory,
    buildUploadExtractionPrompt,
    buildInterviewExtractionPrompt,
  } from '$lib/onboarding/seedGeneration';
  import WorkshopReview from './WorkshopReview.svelte';
  import SearchableModelSelect from './SearchableModelSelect.svelte';
  import SearchableSelect from './SearchableSelect.svelte';
  import { agentTemplates, type AgentTemplate } from '$lib/agentTemplates';
  import { sessionStore } from '$lib/stores/sessionStore';
  import { openSessionInChat } from '$lib/services/openInChat';

  // ── Props ────────────────────────────────────────────────────────────────
  let {
    onClose,               // () => void  — dismiss overlay
    onAgentCreated,        // (agent: Agent) => void — called after name-commit
  }: {
    onClose: () => void;
    onAgentCreated?: (agent: Agent) => void;
  } = $props();

  // ── Step state ───────────────────────────────────────────────────────────
  let step = $state<'setup' | 'seeding' | 'template'>('setup');

  // ── Setup: Provider and Model (#1288, agents.md §24.10.1) ────────────────
  // Design ruling (README-group-b.md "The model these surfaces express" #2):
  // "Every agent permanently belongs to one provider. No change-provider control
  // anywhere, by design." — the Provider field is the ONE place that choice gets
  // made; there is no equivalent control anywhere else in the app.
  const RUNTIME_LABELS: Record<string, string> = {
    openrouter: 'OpenRouter',
    anthropic: 'Anthropic',
    ollama: 'Ollama',
    venice: 'Venice',
    openclaw: 'OpenClaw',
  };
  const runtimeLabel = (runtimeType: string) => RUNTIME_LABELS[runtimeType] ?? runtimeType;

  type ModelOption = { id: string; name: string; provider: string };

  let runtimeOptions = $state<RuntimeConnectionInfo[]>([]);
  let loadingRuntimes = $state(true);
  let runtimeLoadError = $state('');
  let onlyOpenClawConnected = $state(false);
  // What the default agent uses; the starting values of the two fields.
  let defaultChoice: { runtimeType: string; model: string | null } | null = null;
  let selectedRuntimeType = $state('');

  let allModels = $state<ModelOption[]>([]);
  let loadingModels = $state(false);
  let modelFetchError = $state('');
  let selectedModel = $state('');
  // #1295: sent with Create; the backend decides who holds the default seat.
  let makeDefault = $state(false);

  const modelOptions = $derived(allModels.filter((m) => m.provider === selectedRuntimeType));
  const modelError = $derived(
    modelFetchError ||
      (selectedRuntimeType && modelOptions.length === 0
        ? `No models available for ${runtimeLabel(selectedRuntimeType)}.`
        : '')
  );

  /** An error message fit for this screen, which never shows an endpoint. */
  function screenError(e: any): string {
    const message: string = e?.message || String(e);
    return message
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)"']+/gi, '(address hidden)')
      // A bare host:port. The port needs two digits, so a model tag like "gemma:27b" stays.
      .replace(
        /(\[[0-9a-f:]+\]|\b(?:(?:\d{1,3}\.){3}\d{1,3}|(?=[\w.-]*[a-z])[\w-]+(?:\.[\w-]+)*)):\d{2,5}(?!\w)/gi,
        '(address hidden)'
      );
  }

  /** The default agent's model, if it belongs to `runtimeType` and was fetched. */
  function defaultModelFor(runtimeType: string): string {
    const model = defaultChoice?.runtimeType === runtimeType ? defaultChoice.model : null;
    return model && allModels.some((m) => m.provider === runtimeType && m.id === model) ? model : '';
  }

  /** Load the connected, non-openclaw runtimes and pick the starting provider. */
  async function loadRuntimeOptions() {
    try {
      const connections = await listRuntimeConnections();
      const connected = connections.filter((c) => c.connected);
      // Design ruling: exclude openclaw — it has no local-agent creation UI of its own.
      runtimeOptions = connected.filter((c) => c.runtime_type !== 'openclaw');
      onlyOpenClawConnected = runtimeOptions.length === 0 && connected.length > 0;

      for (const c of connections) {
        const agent = c.agents.find((a) => a.is_default);
        if (agent) defaultChoice = { runtimeType: c.runtime_type, model: agent.model };
      }
      const usable = runtimeOptions.map((c) => c.runtime_type as string);
      if (defaultChoice && usable.includes(defaultChoice.runtimeType)) {
        selectedRuntimeType = defaultChoice.runtimeType;
      } else if (usable.length === 1) {
        selectedRuntimeType = usable[0];
      }
      if (usable.length > 0) await loadModels();
    } catch (e: any) {
      console.error('[AGENT-CREATE] Failed to load runtime connections:', e);
      runtimeLoadError = screenError(e);
    } finally {
      loadingRuntimes = false;
    }
  }

  /** `fetch_available_models` returns every connected runtime's models merged
   *  together, so one fetch serves every provider the user can pick. */
  async function loadModels() {
    loadingModels = true;
    modelFetchError = '';
    try {
      allModels = await invoke<ModelOption[]>('fetch_available_models');
      if (!selectedModel) selectedModel = defaultModelFor(selectedRuntimeType);
    } catch (e: any) {
      console.error('[AGENT-CREATE] Failed to load models:', e);
      modelFetchError = screenError(e);
      allModels = [];
    } finally {
      loadingModels = false;
    }
  }

  function handlePickProvider(runtimeType: string) {
    if (runtimeType === selectedRuntimeType) return;
    selectedRuntimeType = runtimeType;
    selectedModel = defaultModelFor(runtimeType);
  }

  // Kick off the fetch on mount — mirrors the top-level-init pattern other overlays
  // use instead of onMount for a single fire-once async load (Svelte 5 <script> body
  // runs once).
  loadRuntimeOptions();

  // ── Setup: Template (#1288) ──────────────────────────────────────────────
  const SCRATCH_LABEL = 'Start from scratch';
  const templateItems = [{ id: '' }, ...agentTemplates.map((t) => ({ id: t.name }))];
  let selectedTemplate = $state<AgentTemplate | null>(null);
  // The name a template put in the field; '' once the user has typed there.
  let prefill = '';

  function handlePickTemplate(id: string) {
    selectedTemplate = agentTemplates.find((t) => t.name === id) ?? null;
    if (agentName.trim() && agentName !== prefill) return;
    prefill = selectedTemplate?.name ?? '';
    agentName = prefill;
    checkName();
  }

  // ── Setup: Name ──────────────────────────────────────────────────────────
  let agentName = $state('');
  let nameError = $state('');       // '' | 'collision' | 'empty'
  let collisionDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let creating = $state(false);
  let createError = $state('');

  // ── Step 2: Seeding ──────────────────────────────────────────────────────
  let createdAgent = $state<Agent | null>(null);
  // Shared across seedingPath 'none' | 'upload' | 'interview' — all three
  // reach handleJustChat (skip) and need the failure surfaced wherever the
  // user happens to be, not inside a single sub-step branch.
  let seedingError = $state('');

  // Seeding sub-step: which card the user picked
  let seedingPath = $state<'none' | 'upload' | 'interview' | 'review'>('none');

  // Upload path
  let isDragging = $state(false);
  let uploadedFiles = $state<Array<{ name: string; content: string }>>([]);
  let uploading = $state(false);
  let uploadError = $state('');

  // Interview path — 5 questions covering specialization, tone, topics, audience, use-case
  const INTERVIEW_QUESTIONS = [
    { id: 'specialization', label: 'What should this agent specialize in?', placeholder: 'e.g. research, writing, coding, customer support…' },
    { id: 'tone',           label: 'What tone should it use?',              placeholder: 'e.g. concise and direct, warm and encouraging, professional…' },
    { id: 'topics',         label: 'What topics or domains should it know about?', placeholder: 'e.g. machine learning, tax law, cooking, SaaS sales…' },
    { id: 'audience',       label: 'Who will mainly be using it?',          placeholder: 'e.g. just me, a small team, customers, students…' },
    { id: 'usecase',        label: 'Describe a typical task for this agent.', placeholder: 'e.g. draft blog posts, summarize meetings, answer support tickets…' },
  ];
  let interviewIdx = $state(0);          // current question index
  let interviewAnswers = $state<string[]>(INTERVIEW_QUESTIONS.map(() => ''));
  let interviewSubmitting = $state(false);
  let interviewError = $state('');

  // ── Step 2 (generation): shared seed pipeline state (#2288 PR 3, §24.10.1c) ─
  // Replaces the broken seed_agent_uploads/seed_agent_interview Rust commands
  // (raw file-list/Q&A dumps, no model call) with the same generate-never-
  // transcribe pipeline onboarding uses (seedGeneration.ts). After generation,
  // seedingPath transitions to 'review' to mount WorkshopReview (PR 1) for the
  // same Memory→Soul review step onboarding gets.
  let soulContent = $state('');
  let memoryContent = $state('');
  let memoryNoteId = $state('');
  let soulNoteId = $state('');
  let workshopInitialMessage = $state('');
  // #2618: real chat_sessions row id for WorkshopReview's ai_chat_stream call,
  // resolved via createWorkshopSession() right before seedingPath = 'review'.
  // See src/lib/onboarding/workshopSession.ts for the full rationale.
  let workshopSessionId = $state('');

  // ── Derived ──────────────────────────────────────────────────────────────
  // Same rule as generate_slug in src-tauri/src/agents.rs, so the preview is what gets saved.
  const slugPreview = $derived(
    agentName.trim().toLowerCase().replace(/ /g, '-').replace(/[^\p{Alphabetic}\p{N}-]/gu, '')
  );
  const hasCollision = $derived(nameError === 'collision');
  const ctaLabel = $derived((): string => {
    if (hasCollision) return 'Enter a different name';
    if (!agentName.trim()) return 'Name your agent to continue';
    return `Create ${agentName.trim()}`;
  });
  const ctaDisabled = $derived(
    hasCollision || !agentName.trim() || !selectedRuntimeType || !selectedModel || creating
  );

  // ── Setup: Name collision ────────────────────────────────────────────────
  function handleNameInput() {
    prefill = '';
    checkName();
  }

  /** Debounced collision check of whatever the Name field now holds. */
  function checkName() {
    nameError = '';
    if (collisionDebounceTimer) clearTimeout(collisionDebounceTimer);
    if (!agentName.trim()) return;
    collisionDebounceTimer = setTimeout(async () => {
      // An in-flight check never disables Create: a click would be silently lost,
      // and create_local_agent rejects a taken name itself.
      const checked = agentName.trim();
      try {
        const taken = await checkNameCollision(checked);
        // A late answer for a name since changed says nothing about this one.
        if (taken && agentName.trim() === checked) nameError = 'collision';
      } catch {
        // Swallow — create_local_agent will also check via UNIQUE constraint
      }
    }, 300);
  }

  // ── Setup: Create agent (name-commit = D4 transaction boundary) ───────────
  async function handleCreate() {
    if (ctaDisabled) return;

    creating = true;
    createError = '';
    const template = selectedTemplate;
    try {
      const agent = await createLocalAgent({
        name: agentName.trim(),
        model: selectedModel,
        description: undefined,
        runtime_type: selectedRuntimeType,
        make_default: makeDefault,
      });

      createdAgent = agent;
      onAgentCreated?.(agent);
      // §24.7B: dispatch agent-switched so chat panel refreshes
      window.dispatchEvent(new CustomEvent('pane-agent-switched'));
      window.dispatchEvent(new CustomEvent('pane-agent-created', { detail: { agent } }));
      if (template) {
        step = 'template';
        templateSoul = template.soul;
        void saveTemplateSoul();
      } else {
        step = 'seeding';
      }
    } catch (e: any) {
      const msg = e?.message || String(e);
      if (msg.includes('already exists')) {
        nameError = 'collision';
      } else {
        console.error('[AGENT-CREATE] Failed to create agent:', e);
        createError = screenError(e);
      }
    } finally {
      creating = false;
    }
  }

  // ── Template: write the Soul, then the ready screen ──────────────────────
  // The agent already exists here, so a retry writes the Soul and nothing else.
  let templateSoul = '';
  let soulStatus = $state<'saving' | 'saved' | 'failed'>('saving');
  let soulError = $state('');

  async function saveTemplateSoul() {
    soulStatus = 'saving';
    try {
      await writeAgentFile('SOUL.md', templateSoul);
      soulStatus = 'saved';
    } catch (e: any) {
      console.error('[AGENT-CREATE] Failed to write the template Soul:', e);
      soulError = screenError(e);
      soulStatus = 'failed';
    }
  }

  // ── Step 2: Seeding paths ─────────────────────────────────────────────────
  async function handleJustChat() {
    // ADR-0059 D4: seeding after name-commit is optional; agent is live.
    // #475: closing the overlay alone left the user on Settings' Agents
    // list (a settings screen) under a button labelled "Just Start
    // Chatting." Create a fresh session bound to the agent just created
    // and land on Home with it open. #904: `switchSession` then
    // `openSessionInChat`, the one way a given session is put in the chat;
    // this overlay lives in Settings, so it closes Settings and shows Home.
    // 'workspace' is the existing no-project sentinel (see ChatPanel.svelte's
    // own default-agent auto-create call).
    seedingError = '';
    try {
      if (createdAgent) {
        const created = await sessionStore.createSession('workspace', createdAgent.id);
        const session = await switchSession(created.id);
        await openSessionInChat(session);
      }
      onClose();
    } catch (e: any) {
      // Leave the overlay open on failure — closing unconditionally here
      // is exactly the #475 regression this PR fixes, just silent: the
      // user would land back on the Agents list with no error to read.
      seedingError = e?.message || String(e);
    }
  }

  function handlePickUpload() {
    seedingPath = 'upload';
  }

  function handlePickInterview() {
    seedingPath = 'interview';
    interviewIdx = 0;
    interviewAnswers = INTERVIEW_QUESTIONS.map(() => '');
    interviewError = '';
  }

  // Upload path — drag/drop + file picker
  function handleDrop(e: DragEvent) {
    e.preventDefault();
    isDragging = false;
    const files = e.dataTransfer?.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      if (file.name.endsWith('.txt') || file.name.endsWith('.md')) {
        file.text().then(text => {
          if (text.trim()) uploadedFiles = [...uploadedFiles, { name: file.name, content: text }];
        });
      }
    }
  }

  function handleFileInput(e: Event) {
    const input = e.target as HTMLInputElement;
    if (!input.files) return;
    for (const file of Array.from(input.files)) {
      if (file.name.endsWith('.txt') || file.name.endsWith('.md')) {
        file.text().then(text => {
          if (text.trim()) uploadedFiles = [...uploadedFiles, { name: file.name, content: text }];
        });
      }
    }
    // Reset input so same file can be re-added after removal
    input.value = '';
  }

  // #2311: "What should I upload?" help link — opens in system browser, not in-app WebView.
  async function handleUploadHelpClick() {
    await openExternalUrl('https://paneapp.ai/system-files-creation', 'AGENT-CREATE');
  }

  // §24.10.1c: fetch the same authoritative default-soul fallback text
  // onboarding uses (ai_get_default_soul / DEFAULT_SOUL_FALLBACK) rather than
  // hardcoding a second copy here.
  async function fetchDefaultSoulPreset(): Promise<string> {
    try {
      return await invoke('ai_get_default_soul') as string;
    } catch (e) {
      console.error('[AGENT-CREATE] Failed to fetch default soul preset:', e);
      return "Be helpful and conversational. Match the user's energy and length.";
    }
  }

  // Writes to .pane/system/{agent}/ — same mechanism onboarding's ensureAgentFile
  // uses (write_system_file), so both callers share the same file-write path.
  async function writeAgentFile(filename: string, content: string): Promise<void> {
    if (!createdAgent) return;
    await invoke('write_system_file', {
      filename,
      content,
      agentId: createdAgent.id,
    });
    console.log(`[AGENT-CREATE] Wrote ${filename} for agent ${createdAgent.id}`);
  }

  // Creates/updates a workshop-scoped note (WORKSHOP_SCOPE_ID, #2288 PR 2) so
  // WorkshopReview's chat rail can live-edit it via edit_note during review.
  // Mirrors Onboarding.svelte's ensureNote().
  async function ensureWorkshopNote(title: string, content: string): Promise<string> {
    const notes: any[] = await invoke('get_notes', { projectId: WORKSHOP_SCOPE_ID, folderId: null, includeDeleted: false });
    const existing = notes.find((n: any) => n.title === title);
    if (existing) {
      await invoke('update_note', { request: { note_id: existing.id, content } });
      return existing.id;
    }
    const created: any = await invoke('create_note', {
      request: { title, project_id: WORKSHOP_SCOPE_ID, content, status: 'cabinet' }
    });
    return created.id;
  }

  async function handleUploadConfirm() {
    if (!createdAgent || uploadedFiles.length === 0) { onClose(); return; }
    uploading = true;
    uploadError = '';
    try {
      const rawCombined = uploadedFiles.map(f => `--- ${f.name} ---\n${f.content}`).join('\n\n');
      // Truncate to ~20K chars to stay within context limits (matches
      // processUpload's truncation in Onboarding.svelte).
      const combined = rawCombined.length > 20000
        ? rawCombined.substring(0, 20000) + '\n\n[Documents truncated for processing — full versions saved separately]'
        : rawCombined;
      const preset = await fetchDefaultSoulPreset();
      const extractionPrompt = buildUploadExtractionPrompt(combined, 'balanced', preset);

      soulContent = preset;
      memoryContent = '(Processing took too long. Ask me to create your memory in the chat below.)';
      // D26/PR-B (#2673): createWorkshopSession MUST run before streamAndCollect,
      // not after — streamAndCollect now requires a real, agent-bound sessionId
      // to dispatch synthesis through the correct runtime (previously fell back
      // to whatever session happened to be active, dispatching through the WRONG
      // agent's runtime per live-log repro in #2673). The session is created
      // fresh here since createdAgent was just created in handleCreate() — no
      // chat_sessions row bound to it exists yet.
      workshopSessionId = await createWorkshopSession(createdAgent.id);
      try {
        const response = await streamAndCollect(extractionPrompt, workshopSessionId);
        const parsed = parseSoulAndMemory(response, preset);
        soulContent = parsed.soul;
        memoryContent = parsed.memory;
      } catch (e) {
        console.error('[AGENT-CREATE] Extraction FAILED:', e);
      }

      await writeAgentFile('SOUL.md', soulContent);
      await writeAgentFile('MEMORY.md', memoryContent);

      workshopInitialMessage = "This is your **Memory** -- the facts, context, and details I'll keep in mind whenever we talk. Take a look and let me know if anything needs adjusting.";
      memoryNoteId = await ensureWorkshopNote('Memory', memoryContent || '');
      soulNoteId = await ensureWorkshopNote('Soul', soulContent || '');

      seedingPath = 'review';
    } catch (e: any) {
      uploadError = e?.message || String(e);
    } finally {
      uploading = false;
    }
  }

  // Interview path
  function interviewNext() {
    if (interviewIdx < INTERVIEW_QUESTIONS.length - 1) {
      interviewIdx += 1;
    }
  }

  function interviewBack() {
    if (interviewIdx > 0) interviewIdx -= 1;
  }

  async function handleInterviewFinish() {
    if (!createdAgent) { onClose(); return; }
    interviewSubmitting = true;
    interviewError = '';
    try {
      const answers = INTERVIEW_QUESTIONS
        .map((q, i) => (interviewAnswers[i]?.trim() ? `${q.label} ${interviewAnswers[i].trim()}\n` : ''))
        .join('');

      const preset = await fetchDefaultSoulPreset();

      if (!answers.trim()) {
        // All questions skipped — ADR-0059 D4: seeding is optional, agent already live.
        onClose();
        return;
      }

      // 'balanced' communication style: the create-agent interview has no
      // qComm-equivalent selector (unlike onboarding's questions screen), so
      // this always uses the balanced default.
      const extractionPrompt = buildInterviewExtractionPrompt(answers, 'balanced', preset);

      soulContent = preset;
      memoryContent = answers;
      // D26/PR-B (#2673): createWorkshopSession MUST run before streamAndCollect —
      // see comment in handleUploadConfirm() above for the full rationale.
      workshopSessionId = await createWorkshopSession(createdAgent.id);
      try {
        const response = await streamAndCollect(extractionPrompt, workshopSessionId);
        const parsed = parseSoulAndMemory(response, preset);
        soulContent = parsed.soul;
        memoryContent = parsed.memory;
      } catch (e) {
        console.error('[AGENT-CREATE] Extraction FAILED:', e);
      }

      await writeAgentFile('SOUL.md', soulContent);
      await writeAgentFile('MEMORY.md', memoryContent);

      workshopInitialMessage = "I've created your profile from your answers. This is your **Memory** -- take a look and let me know if anything needs adjusting.";
      memoryNoteId = await ensureWorkshopNote('Memory', memoryContent || '');
      soulNoteId = await ensureWorkshopNote('Soul', soulContent || '');

      seedingPath = 'review';
    } catch (e: any) {
      interviewError = e?.message || String(e);
    } finally {
      interviewSubmitting = false;
    }
  }

  // ── Step 2 (review): WorkshopReview finish ───────────────────────────
  // After the Memory→Soul review, purge the workshop-scope DB-only notes
  // (content is already durable in .pane/system/{UUID}/*.md) and dismiss.
  // Mirrors Onboarding.svelte's saveAndComplete() purge step.
  async function handleReviewFinish() {
    // Persist any live edits made during review (WorkshopReview's edit_note
    // calls already wrote these via the backend; this writes the final
    // in-memory soulContent/memoryContent state back to disk in case the
    // component's bound state diverged from the last backend write).
    await writeAgentFile('SOUL.md', soulContent);
    await writeAgentFile('MEMORY.md', memoryContent);

    const workshopNoteIds = [memoryNoteId, soulNoteId].filter(Boolean);
    for (const noteId of workshopNoteIds) {
      // #2302: purge failures must surface, not vanish silently. A failed
      // purge leaves a stale workshop-scope row behind (visible as a
      // duplicate note later), so log at error level rather than warn.
      try {
        await invoke('purge_note', { noteId });
      } catch (e) {
        console.error('[AGENT-CREATE] Failed to purge workshop note:', noteId, e);
      }
    }
    onClose();
  }

  // Dismiss with Escape key
  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      // Before name-commit this is a clean no-op; after it, the agent already exists.
      onClose();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if step === 'seeding' && seedingPath === 'review'}
  <!-- §24.10.1c / PR 1: same Memory→Soul review step onboarding uses, full-window
       (not constrained to .agent-create-center's 540px — matches Onboarding.svelte's
       WorkshopReview mount, which is a sibling of .onboarding-center, not nested in it).

       #470 Part 2 round 2 (§25.13's new dialog-marking convention): `role="dialog"
       aria-modal="true"` STAYS on this outer div, deliberately, unlike the sibling
       branch below. The convention is "mark the visible container, not a backdrop
       around it" -- there's no backdrop/card split here to fix: `justify-content:
       stretch; align-items: stretch` (see this file's <style>, `.agent-create-
       overlay--workshop`) means WorkshopReview's own `.workshop-frame` fills this
       div exactly, so this div already IS the dialog's entire visible surface, not
       a transparent backdrop around a smaller one. Moving the marking onto
       `.workshop-frame` (WorkshopReview.svelte) would report an identical
       `getBoundingClientRect()` and touch a component this PR doesn't otherwise
       need to change -- "handle both consistently" means applying the SAME rule to
       both branches, and this branch's visible container already is its outer div. -->
  <div class="agent-create-overlay agent-create-overlay--workshop" role="dialog" aria-modal="true" aria-label="Review agent seed">
    <WorkshopReview
      bind:soulContent
      bind:memoryContent
      bind:memoryNoteId
      bind:soulNoteId
      scopeProjectId={WORKSHOP_SCOPE_ID}
      sessionId={workshopSessionId}
      initialAssistantMessage={workshopInitialMessage}
      onFinish={() => handleReviewFinish()}
    />
  </div>
{:else}
<!-- #470 Part 2 round 2 (Matt's ruling 1, §25.13's new dialog-marking convention):
     `role="dialog" aria-modal="true"` moved OFF this full-bleed backdrop (it used to
     sit here) and onto `.agent-create-center` below -- the ~540px card a reader
     actually sees as "the dialog". This div is genuinely a backdrop: `display: flex;
     align-items/justify-content: center` (see <style> below) centers a narrower child
     inside a full-window div, unlike the workshop branch above. The runner's frame
     derivation (`e2e/journeys/_frame.ts`) climbs to the nearest `[role="dialog"]
     [aria-modal="true"]` ancestor that contains a step's touched elements; with the
     marking here (on the backdrop), that climb landed on the whole window instead of
     the card. No runtime behavior depended on this attribute pair being on this div --
     no focus trap, no click-outside-to-dismiss, no other selector in src/ or e2e/
     reads `[role="dialog"]` scoped to this component (confirmed by grep) -- so this is
     a pure accessibility-marking move, not a behavior change. -->
<div class="agent-create-overlay">
  <div
    class="agent-create-center"
    class:agent-create-center--setup={step === 'setup'}
    role="dialog"
    aria-modal="true"
    aria-label="Create agent"
  >

    <!-- ── Setup: Name, Provider, Model (#1288) ── -->
    {#if step === 'setup'}
      <h1 class="agent-setup-heading">New agent</h1>
      <p class="agent-create-subtitle">Start from a template, or from scratch.</p>

      {#if loadingRuntimes}
        <p class="agent-create-subtitle agent-create-subtitle--faint">Loading connected providers…</p>
      {:else if runtimeLoadError}
        <div class="agent-error">{runtimeLoadError}</div>
      {:else if onlyOpenClawConnected}
        <div class="agent-error">Connect a provider in Settings, AI</div>
      {:else if runtimeOptions.length === 0}
        <div class="agent-error">
          No connected providers found. Connect a provider in Settings › AI before creating an agent.
        </div>
      {:else}
        <div class="agent-field" role="group" aria-label="Start from a template">
          <div class="agent-field-label">Start from a template</div>
          <SearchableSelect
            items={templateItems}
            selectedId={selectedTemplate?.name ?? ''}
            onSelect={handlePickTemplate}
            getDisplayText={(id) => id || SCRATCH_LABEL}
            filterItem={(item, search) => (item.id || SCRATCH_LABEL).toLowerCase().includes(search)}
            sortItems={(items) => items}
            testId="agent-create-template-input"
            testIdForItem={(item) => `template-option-${item.id || 'scratch'}`}
          >
            {#snippet renderItem(item)}
              {item.id || SCRATCH_LABEL}
            {/snippet}
          </SearchableSelect>
          <div class="agent-template-help">
            {selectedTemplate
              ? selectedTemplate.description
              : 'Next you add context: upload documents, answer questions, or just start chatting. Then you review its Memory and its Soul.'}
          </div>
        </div>

        <div class="agent-field">
          <div class="agent-field-label">Name</div>
          <input
            type="text"
            class="agent-name-input"
            class:agent-name-input--error={hasCollision}
            data-testid="agent-create-name-input"
            aria-label="Name"
            placeholder="e.g. Research Agent"
            bind:value={agentName}
            oninput={handleNameInput}
            onkeydown={(e) => { if (e.key === 'Enter' && !ctaDisabled) handleCreate(); }}
            autofocus
          />
          {#if slugPreview}
            <div class="agent-slug-preview">slug: {slugPreview}</div>
          {/if}
          <!-- §10.6 / Collision CTA copy design ruling: show "Enter a different name" (disabled) -->
          {#if hasCollision}
            <div class="agent-error">
              An agent named <strong>{agentName.trim()}</strong> already exists — pick a different name.
            </div>
          {/if}
        </div>

        <div class="agent-field" role="group" aria-label="Provider">
          <div class="agent-field-label">Provider</div>
          <SearchableSelect
            items={runtimeOptions.map((c) => ({ id: c.runtime_type }))}
            selectedId={selectedRuntimeType}
            placeholder="Choose a provider"
            onSelect={handlePickProvider}
            getDisplayText={(id) => (id ? runtimeLabel(id) : '')}
            filterItem={(item, search) => runtimeLabel(item.id).toLowerCase().includes(search)}
            sortItems={(items) => items}
            testId="agent-create-provider-input"
            testIdForItem={(item) => `provider-option-${item.id}`}
          >
            {#snippet renderItem(item)}
              {runtimeLabel(item.id)}
            {/snippet}
          </SearchableSelect>
          <div class="agent-field-hint">This can't be changed later.</div>
        </div>

        <div class="agent-field" role="group" aria-label="Model" data-testid="agent-create-model-picker">
          <div class="agent-field-label">Model</div>
          {#if loadingModels}
            <p class="agent-create-subtitle agent-create-subtitle--faint">Loading available models…</p>
          {:else if modelError}
            <div class="agent-error">{modelError}</div>
            <button type="button" class="ag-btn ag-btn--ghost agent-retry" onclick={loadModels}>Try again</button>
          {:else}
            <SearchableModelSelect
              models={modelOptions}
              provider={selectedRuntimeType}
              {selectedModel}
              placeholder="Search models..."
              onSelect={(modelId) => (selectedModel = modelId)}
              testId="agent-create-model-search-input"
            />
          {/if}
        </div>

        <label class="agent-default-choice">
          <input type="checkbox" bind:checked={makeDefault} />
          Make this my default agent
        </label>

        {#if createError}
          <div class="agent-error">{createError}</div>
        {/if}
      {/if}

      <div class="agent-create-actions agent-setup-actions">
        <button class="ag-btn ag-btn--ghost" onclick={onClose}>Never mind</button>
        {#if !loadingRuntimes && runtimeOptions.length > 0}
          <!-- §10.6: while collision error shows, CTA reads "Enter a different name" (disabled) -->
          <button
            class="ag-btn ag-btn--primary"
            data-testid="agent-create-cta"
            onclick={handleCreate}
            disabled={ctaDisabled}
          >
            {creating ? 'Creating…' : ctaLabel()}
          </button>
        {/if}
      </div>
    {/if}

    <!-- ── Template: the ready screen, or the failed Soul write (#1288) ── -->
    {#if step === 'template' && createdAgent}
      {#if soulStatus === 'saved'}
        <h1>{createdAgent.name} is ready</h1>
        <p class="agent-create-subtitle">Your new agent has its Soul. Its Memory starts empty.</p>
        <div class="agent-ready-box">
          <strong>To use it, start a new session.</strong>
          Press + at the top of the chat and pick {createdAgent.name} as the captain.
        </div>
        <div class="agent-create-actions">
          <button class="ag-btn ag-btn--primary" data-testid="agent-create-done" onclick={onClose}>Done</button>
        </div>
      {:else if soulStatus === 'failed'}
        <h1>{createdAgent.name}'s Soul was not saved</h1>
        <p class="agent-create-subtitle">{createdAgent.name} was created, but its Soul was not saved.</p>
        <div class="agent-error">{soulError}</div>
        <div class="agent-create-actions">
          <button class="ag-btn ag-btn--ghost" onclick={onClose}>Close</button>
          <button class="ag-btn ag-btn--primary" onclick={saveTemplateSoul}>Try again</button>
        </div>
      {:else}
        <p class="agent-create-subtitle agent-create-subtitle--faint">Saving its Soul…</p>
      {/if}
    {/if}

    <!-- ── STEP 2: Seeding chooser ── -->
    {#if step === 'seeding' && createdAgent}

      {#if seedingPath === 'none'}
        <!-- Card chooser -->
        <div class="agent-create-eyebrow">New agent · Get started</div>
        <h1>{createdAgent.name} is created and ready.</h1>
        <p class="agent-create-subtitle">
          Seed your agent with context, or dive straight in.
        </p>

        <div class="path-options">
          <button class="path-card" onclick={handlePickUpload}>
            <div class="path-title">Upload Documents</div>
            <div class="path-desc">Drop in .txt or .md files that describe your agent — docs, notes, anything relevant.</div>
          </button>
          <button class="path-card" onclick={handlePickInterview}>
            <div class="path-title">Answer a Few Questions</div>
            <div class="path-desc">Quick 5-question interview to build your agent’s personality and context.</div>
          </button>
          <button class="path-card" data-testid="agent-create-seed-skip" onclick={handleJustChat}>
            <div class="path-title">Just Start Chatting</div>
            <div class="path-desc">Start fresh. Refine your agent over time.</div>
          </button>
        </div>

      {:else if seedingPath === 'upload'}
        <!-- Upload documents sub-step -->
        <div class="agent-create-eyebrow">New agent · Upload documents</div>
        <h1>Add context files</h1>
        <p class="agent-create-subtitle">
          Drop .txt or .md files into the zone below. They’ll be saved to your agent’s workspace.
        </p>

        <button type="button" class="upload-help-link" onclick={handleUploadHelpClick}>
          What should I upload?
          <span class="upload-help-icon">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M7 17 17 7"/><path d="M7 7h10v10"/>
            </svg>
          </span>
        </button>

        <div
          class="agent-drop-zone"
          class:agent-drop-zone--dragging={isDragging}
          ondragover={(e) => { e.preventDefault(); isDragging = true; }}
          ondragleave={() => isDragging = false}
          ondrop={handleDrop}
          onclick={() => document.getElementById('agent-file-input')?.click()}
          role="button"
          tabindex="0"
          onkeydown={(e) => { if (e.key === 'Enter' || e.key === ' ') document.getElementById('agent-file-input')?.click(); }}
        >
          <div class="agent-drop-text">Drop files here or click to browse</div>
          <div class="agent-drop-formats">.txt · .md</div>
          <input id="agent-file-input" type="file" accept=".txt,.md" multiple hidden onchange={handleFileInput} />
        </div>

        {#if uploadedFiles.length > 0}
          <div class="agent-file-list">
            {#each uploadedFiles as file, i}
              <div class="file-chip">
                <span>{file.name}</span>
                <button class="file-x" onclick={() => uploadedFiles = uploadedFiles.filter((_, j) => j !== i)}>✕</button>
              </div>
            {/each}
          </div>
        {/if}

        {#if uploadError}
          <div class="agent-error">{uploadError}</div>
        {/if}

        <div class="agent-create-actions">
          <button class="ag-btn ag-btn--ghost" onclick={() => { seedingPath = 'none'; uploadedFiles = []; uploadError = ''; }}>← Back</button>
          <button class="ag-btn ag-btn--ghost" onclick={handleJustChat}>Skip</button>
          <button
            class="ag-btn ag-btn--primary"
            onclick={handleUploadConfirm}
            disabled={uploading || uploadedFiles.length === 0}
          >
            {uploading ? 'Saving…' : `Save ${uploadedFiles.length} file${uploadedFiles.length === 1 ? '' : 's'} & continue`}
          </button>
        </div>

      {:else if seedingPath === 'interview'}
        <!-- Interview sub-step — one question at a time -->
        {@const q = INTERVIEW_QUESTIONS[interviewIdx]}
        <div class="agent-create-eyebrow">New agent · Interview · {interviewIdx + 1} of {INTERVIEW_QUESTIONS.length}</div>
        <h1>{q.label}</h1>
        <p class="agent-create-subtitle agent-create-subtitle--faint">Press Enter or click Next to continue. You can skip any question.</p>

        <div class="agent-interview-block">
          <textarea
            class="agent-interview-answer"
            placeholder={q.placeholder}
            bind:value={interviewAnswers[interviewIdx]}
            rows="3"
            onkeydown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (interviewIdx < INTERVIEW_QUESTIONS.length - 1) interviewNext();
                else handleInterviewFinish();
              }
            }}
            autofocus
          ></textarea>
        </div>

        <!-- Progress dots -->
        <div class="agent-interview-dots">
          {#each INTERVIEW_QUESTIONS as _, i}
            <span class="agent-interview-dot" class:agent-interview-dot--active={i === interviewIdx} class:agent-interview-dot--done={i < interviewIdx}></span>
          {/each}
        </div>

        {#if interviewError}
          <div class="agent-error">{interviewError}</div>
        {/if}

        <div class="agent-create-actions">
          {#if interviewIdx === 0}
            <button class="ag-btn ag-btn--ghost" onclick={() => { seedingPath = 'none'; interviewError = ''; }}>← Back</button>
          {:else}
            <button class="ag-btn ag-btn--ghost" onclick={interviewBack}>← Prev</button>
          {/if}
          <!-- ADR-0059 D4: skippable at any point -->
          <button class="ag-btn ag-btn--ghost" onclick={handleJustChat}>Skip all</button>
          {#if interviewIdx < INTERVIEW_QUESTIONS.length - 1}
            <button class="ag-btn ag-btn--primary" onclick={interviewNext}>Next →</button>
          {:else}
            <button
              class="ag-btn ag-btn--primary"
              onclick={handleInterviewFinish}
              disabled={interviewSubmitting}
            >
              {interviewSubmitting ? 'Saving…' : 'Done — create agent'}
            </button>
          {/if}
        </div>
      {/if}

      {#if seedingError}
        <!-- Shared across 'none' | 'upload' | 'interview' — handleJustChat
             ("Just Start Chatting" / "Skip" / "Skip all") is reachable from
             all three; render once here instead of once per branch. -->
        <div class="agent-error">{seedingError}</div>
      {/if}

    {/if}

  </div><!-- .agent-create-center -->
</div><!-- .agent-create-overlay -->
{/if}

<style>
  /* ── Overlay shell — reuses onboarding-overlay pattern ── */
  .agent-create-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999;
    background: var(--bg);          /* §12 token: no hardcoded #0a0a0f */
    display: flex;
    align-items: center;
    justify-content: center;
    overflow-y: auto;
  }

  /* WorkshopReview renders its own full-frame layout (.workshop-frame is
     width:100%/height:100%, flex column) — don't center-constrain it like the
     540px step content above. */
  .agent-create-overlay--workshop {
    align-items: stretch;
    justify-content: stretch;
  }

  .agent-create-center {
    max-width: 540px;
    width: 100%;
    padding: 40px 24px;
    /* Centred while it fits. In a short window the auto margins drop to 0 and
       the overlay scrolls, so neither the heading nor Create is cut off. */
    margin: auto 0;
  }

  /* ── Setup screen: a 514px column (562 less the 24px side padding) ── */
  .agent-create-center--setup {
    max-width: 562px;
  }

  .agent-setup-heading {
    margin-bottom: 8px;
  }

  .agent-template-help {
    margin-top: 8px;
    font-size: 13px;
    line-height: 1.45;
    color: var(--fg-2);
  }

  .agent-ready-box {
    margin-bottom: 20px;
    padding: 18px;
    background: var(--accent-soft);
    border: 1px solid var(--accent);
    border-radius: var(--radius-md);
    font-size: 14px;
    line-height: 1.5;
    color: var(--fg-1);
  }

  .agent-ready-box strong {
    color: var(--accent);
  }

  .agent-field {
    margin-bottom: 20px;
  }

  .agent-field-label {
    margin-bottom: 8px;
    font-size: 13px;
    font-weight: 600;
    color: var(--fg-1);
  }

  .agent-field-hint {
    margin-top: 8px;
    font-size: 12px;
    color: var(--fg-3);
  }

  .agent-default-choice {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 20px;
    font-size: 14px;
    color: var(--fg-1);
    cursor: pointer;
  }

  .agent-default-choice input {
    width: 18px;
    height: 18px;
    margin: 0;
    accent-color: var(--accent);
  }

  /* An unticked native box is white unless told the theme is dark. */
  :global([data-theme='dark']) .agent-default-choice input {
    color-scheme: dark;
  }

  .agent-retry {
    margin-top: 10px;
  }

  .agent-setup-actions {
    margin-top: 28px;
  }

  /* ── Typography ── */
  h1 {
    font-size: 28px;
    font-weight: 700;
    color: var(--fg-1);
    margin: 0 0 8px;
  }

  .agent-create-subtitle {
    color: var(--fg-2);
    margin: 0 0 28px;
    font-size: 15px;
    line-height: 1.5;
  }

  .agent-create-eyebrow {
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--fg-3);
    margin-bottom: 8px;
  }

  /* ── Button system (§Bug3 fix: ag-btn classes so overlay isn't relying on Settings.svelte scoped .btn) ── */
  .ag-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    font-family: var(--font-sans);
    font-size: 13.5px;
    font-weight: 500;
    padding: 10px 17px;
    border-radius: var(--radius-md);
    border: 1px solid transparent;
    cursor: pointer;
    transition: background 0.15s, color 0.15s, border-color 0.15s;
    white-space: nowrap;
  }

  .ag-btn:disabled {
    cursor: not-allowed;
  }

  .ag-btn--primary {
    background: var(--accent);
    color: var(--fg-on-accent);
    font-weight: 600;
  }

  .ag-btn--primary:disabled {
    background: var(--surface-2);
    color: var(--fg-4);
    border-color: var(--border-faint);
  }

  .ag-btn--primary:hover:not(:disabled) {
    background: var(--accent-hover);
  }

  .ag-btn--ghost {
    background: transparent;
    color: var(--fg-2);
    border-color: var(--border);
  }

  .ag-btn--ghost:hover:not(:disabled) {
    background: var(--overlay-hover);
    color: var(--fg-1);
    border-color: var(--border-strong);
  }

  /* ── Setup: Name input ── */
  .agent-name-input {
    width: 100%;
    padding: 12px 16px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-1);
    color: var(--fg-1);
    font-size: 18px;
    box-sizing: border-box;
    transition: border-color 0.15s;
  }

  .agent-name-input:focus {
    outline: none;
    border-color: var(--accent);
  }

  .agent-name-input--error {
    border-color: var(--status-error, #ef4444);
  }

  .agent-slug-preview {
    margin-top: 6px;
    font-size: 12px;
    color: var(--fg-3);
    font-family: monospace;
  }

  .agent-error {
    margin-top: 10px;
    padding: 10px 14px;
    background: var(--status-error-soft, rgba(239, 68, 68, 0.08));
    border: 1px solid var(--status-error-border, rgba(239, 68, 68, 0.25));
    border-radius: var(--radius-md);
    font-size: 13px;
    color: var(--fg-2);
  }

  /* ── Actions row ── */
  .agent-create-actions {
    display: flex;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 8px;
  }

  /* ── Step 2: seeding — self-contained card styles (Svelte CSS is scoped; cannot inherit from Onboarding.svelte) ── */
  .path-options {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin-bottom: 28px;
  }

  .path-card {
    display: block;
    width: 100%;
    text-align: left;
    padding: 18px 22px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
    color: var(--fg-1);
    font-family: var(--font-sans);
  }

  .path-card:hover {
    background: var(--surface-2);
    border-color: var(--border-strong);
  }

  .path-card:disabled {
    opacity: 0.35;
    cursor: not-allowed;
  }

  .path-title {
    font-size: 15px;
    font-weight: 600;
    color: var(--fg-1);
    margin-bottom: 2px;
  }

  .path-desc {
    font-size: 13px;
    color: var(--fg-3);
  }

  /* ── Upload help link (#2311) ── */
  .upload-help-link {
    display: flex; align-items: center; justify-content: center; gap: 4px;
    margin: 0 auto 20px; background: transparent; border: 0; padding: 0; cursor: pointer;
    font-family: inherit; font-size: 13px; font-weight: 500; color: var(--accent); transition: color 0.15s ease;
  }
  .upload-help-link:hover { color: var(--accent-hover); }
  .upload-help-icon { display: inline-flex; transition: transform 0.15s ease; }
  .upload-help-link:hover .upload-help-icon { transform: translate(1px, -1px); }

  /* ── Upload drop zone (seeding upload path) ── */
  .agent-drop-zone {
    border: 2px dashed var(--border-strong);
    border-radius: var(--radius-lg);
    padding: 32px;
    text-align: center;
    cursor: pointer;
    margin-bottom: 16px;
    transition: border-color 0.15s, background 0.15s;
  }

  .agent-drop-zone--dragging {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .agent-drop-text {
    font-size: 14px;
    color: var(--fg-2);
    margin-bottom: 4px;
  }

  .agent-drop-formats {
    font-size: 12px;
    color: var(--fg-3);
  }

  .agent-file-list {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .file-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    font-size: 13px;
    color: var(--fg-2);
  }

  .file-x {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    color: var(--fg-3);
    font-size: 12px;
    line-height: 1;
  }

  .file-x:hover {
    color: var(--fg-1);
  }

  /* ── Interview sub-step ── */
  .agent-create-subtitle--faint {
    color: var(--fg-4);
    font-size: 13px;
    margin-bottom: 20px;
  }

  .agent-interview-block {
    margin-bottom: 16px;
  }

  .agent-interview-answer {
    width: 100%;
    padding: 12px 16px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border);
    background: var(--surface-1);
    color: var(--fg-1);
    font-size: 15px;
    font-family: var(--font-sans);
    line-height: 1.5;
    resize: vertical;
    box-sizing: border-box;
    transition: border-color 0.15s;
  }

  .agent-interview-answer:focus {
    outline: none;
    border-color: var(--accent);
  }

  .agent-interview-dots {
    display: flex;
    gap: 6px;
    justify-content: center;
    margin-bottom: 20px;
  }

  .agent-interview-dot {
    width: 6px;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--border-strong);
    transition: background 0.2s;
  }

  .agent-interview-dot--active {
    background: var(--accent);
    width: 16px; /* elongated for current */
  }

  .agent-interview-dot--done {
    background: var(--accent-soft);
  }
</style>
