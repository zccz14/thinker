import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Compass,
  Download,
  Keyboard,
  KeyRound,
  Languages,
  Moon,
  PanelLeft,
  Redo2,
  Scale,
  Sparkles,
  Sun,
  Undo2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  ApiError,
  createDocumentApi,
  deleteDocumentApi,
  deleteStyleSampleApi,
  getDocumentApi,
  listDocumentsApi,
  listStyleSamplesApi,
  runAuditApi,
  runDeduceApi,
  runDialogueApi,
  runInduceApi,
  runResearchApi,
  saveDocumentApi,
  toggleStyleSamplePinApi,
  type DocumentSummary,
  type WorkbenchEntryRecord,
} from '../lib/api';
import { useI18n } from '../lib/i18n';
import {
  computeClientStats,
  createAdoptedAiBlock,
  createHumanBlock,
  createStarterEssay,
  updateBlockTextWithProvenance,
  type BlockDepth,
  type BlockKind,
  type Citation,
  type ThinkerBlock,
  type ThinkerMarkup,
  type WorkbenchKind,
} from '../lib/markup';
import {
  computeBeforeCaret,
  DocumentHistory,
  isCanvasUndoShortcut,
  isExternalEditableElement,
  readLiveCanvasFocus,
  reorderBlocks,
  snapshotsContentEqual,
  type DocumentHistorySnapshot,
  type FocusRestoreRequest,
  type HistoryCounts,
  type HistoryFocusState,
} from '../lib/history';
import {
  createEditorSession,
  DocumentSaveCoordinator,
  isSameSessionTarget,
  type EditorSession,
} from '../lib/session';
import { loadLocalConfig, saveLocalConfig, type ThinkerLocalConfig } from '../lib/workspace';
import { EssayCanvas, type TextEditMeta } from '../components/EssayCanvas';
import { ExportDialog } from '../components/ExportDialog';
import { NavDrawer } from '../components/NavDrawer';
import { SettingsDialog } from '../components/SettingsDialog';
import { StyleDialog } from '../components/StyleDrawer';
import { ThinkerLogo } from '../components/ThinkerLogo';
import type { AdoptBatchItem } from '../components/WorkbenchCards';
import { WorkbenchDrawer, type WorkbenchTab } from '../components/WorkbenchDrawer';
import { Button, Dialog, IconDropdown, cn } from '../components/ui/primitives';

function defaultTabForBlock(block: ThinkerBlock | null): 'deduction' | 'research' {
  if (block && block.kind === 'claim') return 'research';
  return 'deduction';
}

function resolveAdoptedDepth(
  parent: ThinkerBlock | null,
  targetKind: BlockKind,
  workbenchKind: WorkbenchKind,
): BlockDepth {
  const parentDepth = parent?.depth ?? 0;
  if (workbenchKind === 'induction') {
    return parentDepth;
  }
  if (parent && parent.kind === 'question' && targetKind === 'claim') {
    return Math.min(parentDepth + 1, 2) as BlockDepth;
  }
  if (parent && parent.kind === 'claim' && targetKind === 'fact') {
    return Math.min(parentDepth + 1, 2) as BlockDepth;
  }
  return parentDepth;
}

const FALLBACK_MARKUP: ThinkerMarkup = {
  schema: 'thinker-markup/v3',
  blocks: [createHumanBlock('fact', '', 0)],
};

export function StudioPage({
  dark,
  onToggleTheme,
}: {
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const { lang, setLang, t } = useI18n();
  const queryClient = useQueryClient();

  const initialBoot = useMemo(() => loadLocalConfig(), []);
  const [config, setConfig] = useState<ThinkerLocalConfig>(initialBoot.config);
  const [storageWarning, setStorageWarning] = useState<boolean>(initialBoot.storageWarning);

  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [session, setSession] = useState<EditorSession | null>(null);
  const [offlineDraft, setOfflineDraft] = useState<{
    title: string;
    subtitle: string;
    markup: ThinkerMarkup;
  }>({ title: '', subtitle: '', markup: FALLBACK_MARKUP });

  const [extraDocuments, setExtraDocuments] = useState<DocumentSummary[]>([]);
  const [extraNextCursor, setExtraNextCursor] = useState<string | null>(null);
  const [hasLoadedExtra, setHasLoadedExtra] = useState(false);
  const [loadingMoreDocs, setLoadingMoreDocs] = useState(false);

  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
  const [selectedFactIds, setSelectedFactIds] = useState<Set<string>>(() => new Set());
  const [highlightedBlockIds, setHighlightedBlockIds] = useState<Set<string>>(() => new Set());
  const [scrollTargetBlockId, setScrollTargetBlockId] = useState<string | null>(null);

  const [navOpen, setNavOpen] = useState(false);
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>('deduction');
  const [workbenchEntries, setWorkbenchEntries] = useState<WorkbenchEntryRecord[]>([]);
  const [busyKind, setBusyKind] = useState<WorkbenchTab | null>(null);

  const [styleOpen, setStyleOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [resolvingConflict, setResolvingConflict] = useState(false);

  const [historyCounts, setHistoryCounts] = useState<HistoryCounts>({
    canUndo: false,
    canRedo: false,
    pastLength: 0,
    futureLength: 0,
  });
  const [focusRequest, setFocusRequest] = useState<FocusRestoreRequest | null>(null);

  const bootstrappedWorkspaceRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const aiBusyRef = useRef<WorkbenchTab | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const focusSeqRef = useRef(0);
  const offlineDraftRef = useRef(offlineDraft);
  offlineDraftRef.current = offlineDraft;
  const focusedBlockIdRef = useRef(focusedBlockId);
  focusedBlockIdRef.current = focusedBlockId;
  const untitledRef = useRef(t('untitledEssay'));
  untitledRef.current = t('untitledEssay');

  const historyRef = useRef<DocumentHistory | null>(null);
  if (!historyRef.current) {
    historyRef.current = new DocumentHistory({
      onChange: setHistoryCounts,
    });
  }
  const history = historyRef.current;

  const requestFocusRestore = useCallback((focus: HistoryFocusState) => {
    focusSeqRef.current += 1;
    setFocusRequest({ ...focus, seq: focusSeqRef.current });
  }, []);

  useEffect(() => {
    if (initialBoot.legacyKeyScrubbed) {
      toast.info(t('legacyKeyScrubbed'));
    }
    if (initialBoot.storageWarning) {
      toast.warning(t('storageUnavailableWarning'));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const coordinatorRef = useRef<DocumentSaveCoordinator | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = new DocumentSaveCoordinator({
      debounceMs: 850,
      saveFn: (req) =>
        saveDocumentApi(req.workspaceToken, req.documentId, {
          title: req.title.trim() || untitledRef.current,
          subtitle: req.subtitle,
          markup: req.markup,
          expectedRevision: req.expectedRevision,
        }),
      onSessionChange: (next) => {
        setSession(next);
        if (next?.saveStatus === 'conflict') {
          setConflictOpen(true);
        }
      },
      onPersisted: (_res, persistedSession) => {
        void queryClient.invalidateQueries({
          queryKey: ['documents', persistedSession.workspaceToken],
        });
        void queryClient.invalidateQueries({
          queryKey: ['style-samples', persistedSession.workspaceToken],
        });
      },
    });
  }
  const coordinator = coordinatorRef.current;

  useEffect(() => {
    return () => {
      coordinator.clearDebounce();
      loadAbortRef.current?.abort();
    };
  }, [coordinator]);

  const docsQuery = useQuery({
    queryKey: ['documents', config.workspaceToken],
    queryFn: ({ signal }) => listDocumentsApi(config.workspaceToken, { limit: 50, signal }),
  });

  const styleQuery = useQuery({
    queryKey: ['style-samples', config.workspaceToken],
    queryFn: () => listStyleSamplesApi(config.workspaceToken),
  });

  useEffect(() => {
    setExtraDocuments([]);
    setExtraNextCursor(null);
    setHasLoadedExtra(false);
  }, [config.workspaceToken, docsQuery.dataUpdatedAt]);

  const documents = useMemo(() => {
    const base = docsQuery.data?.items ?? [];
    if (extraDocuments.length === 0) return base;
    const seen = new Set(base.map((d) => d.id));
    const merged = [...base];
    for (const d of extraDocuments) {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        merged.push(d);
      }
    }
    return merged;
  }, [docsQuery.data?.items, extraDocuments]);

  const activeNextCursor = hasLoadedExtra ? extraNextCursor : (docsQuery.data?.nextCursor ?? null);

  const handleLoadMoreDocuments = useCallback(async () => {
    if (!activeNextCursor || loadingMoreDocs) return;
    setLoadingMoreDocs(true);
    try {
      const page = await listDocumentsApi(config.workspaceToken, {
        limit: 50,
        cursor: activeNextCursor,
      });
      setExtraDocuments((prev) => [...prev, ...page.items]);
      setExtraNextCursor(page.nextCursor);
      setHasLoadedExtra(true);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setLoadingMoreDocs(false);
    }
  }, [activeNextCursor, config.workspaceToken, loadingMoreDocs]);

  const loadDocumentIntoSession = useCallback(
    async (workspaceToken: string, docId: string) => {
      loadAbortRef.current?.abort();
      const ctrl = new AbortController();
      loadAbortRef.current = ctrl;
      const seq = ++loadSeqRef.current;

      try {
        const data = await getDocumentApi(workspaceToken, docId, ctrl.signal);
        if (seq !== loadSeqRef.current) return;

        const normalizedDoc = {
          ...data.document,
          markup:
            data.document.markup.blocks.length > 0
              ? data.document.markup
              : {
                  schema: 'thinker-markup/v3' as const,
                  blocks: [createHumanBlock('fact', '', 0)],
                },
        };

        const nextFocusId =
          focusedBlockIdRef.current &&
          normalizedDoc.markup.blocks.some((b) => b.id === focusedBlockIdRef.current)
            ? focusedBlockIdRef.current
            : (normalizedDoc.markup.blocks[0]?.id ?? null);
        coordinator.setSession(createEditorSession(workspaceToken, normalizedDoc));
        history.reset({
          title: normalizedDoc.title,
          subtitle: normalizedDoc.subtitle,
          markup: normalizedDoc.markup,
          focus: { target: 'block', blockId: nextFocusId },
        });
        setWorkbenchEntries(data.workbench);
        setSelectedFactIds(new Set());
        setConflictOpen(false);
        setFocusedBlockId(nextFocusId);
      } catch (err) {
        if ((err as Error).name === 'AbortError' || seq !== loadSeqRef.current) return;
        toast.error(err instanceof ApiError ? err.message : (err as Error).message);
      }
    },
    [coordinator, history],
  );

  useEffect(() => {
    if (!docsQuery.data) return;
    if (bootstrappedWorkspaceRef.current === config.workspaceToken) return;
    const items = docsQuery.data.items;
    if (items.length > 0) {
      bootstrappedWorkspaceRef.current = config.workspaceToken;
      setActiveDocId(items[0].id);
      return;
    }
    bootstrappedWorkspaceRef.current = config.workspaceToken;
    const starter = createStarterEssay(lang);
    createDocumentApi(config.workspaceToken, { ...starter, isSample: true })
      .then(async (res) => {
        await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
        setActiveDocId(res.document.id);
      })
      .catch(() => {
        const firstId = starter.markup.blocks[0]?.id ?? null;
        offlineDraftRef.current = starter;
        setOfflineDraft(starter);
        history.reset({
          title: starter.title,
          subtitle: starter.subtitle,
          markup: starter.markup,
          focus: { target: 'block', blockId: firstId },
        });
        setFocusedBlockId(firstId);
      });
  }, [docsQuery.data, config.workspaceToken, lang, queryClient]);

  useEffect(() => {
    if (!activeDocId) {
      coordinator.setSession(null);
      history.reset(null);
      setWorkbenchEntries([]);
      setSelectedFactIds(new Set());
      return;
    }
    const current = coordinator.getSession();
    if (isSameSessionTarget(current, config.workspaceToken, activeDocId)) {
      return;
    }
    void loadDocumentIntoSession(config.workspaceToken, activeDocId);
  }, [activeDocId, config.workspaceToken, coordinator, loadDocumentIntoSession]);

  const title = session ? session.title : offlineDraft.title;
  const subtitle = session ? session.subtitle : offlineDraft.subtitle;
  const markup = session ? session.markup : offlineDraft.markup;

  const readCurrentDoc = useCallback(() => {
    const current = coordinator.getSession();
    if (current) {
      return { title: current.title, subtitle: current.subtitle, markup: current.markup };
    }
    return offlineDraftRef.current;
  }, [coordinator]);

  const applyDocumentEdit = useCallback(
    (
      updater: (curr: { title: string; subtitle: string; markup: ThinkerMarkup }) => {
        title?: string;
        subtitle?: string;
        markup?: ThinkerMarkup;
      },
      options?: {
        mode?: 'discrete' | 'coalesce';
        coalesceKey?: string;
        prevText?: string;
        nextText?: string;
        isComposing?: boolean;
        beforeFocus?: HistoryFocusState;
        afterFocus?: HistoryFocusState;
      },
    ) => {
      const curr = readCurrentDoc();
      const patch = updater(curr);
      const nextDoc = {
        title: patch.title ?? curr.title,
        subtitle: patch.subtitle ?? curr.subtitle,
        markup: patch.markup ?? curr.markup,
      };

      if (snapshotsContentEqual(curr, nextDoc)) {
        return;
      }

      const beforeFocus = options?.beforeFocus ?? readLiveCanvasFocus(focusedBlockIdRef.current);
      const afterFocus = options?.afterFocus ?? beforeFocus;

      if (!history.getPresent()) {
        history.reset({ ...curr, focus: beforeFocus });
      }

      history.commit(
        { ...nextDoc, focus: afterFocus },
        {
          mode: options?.mode ?? 'discrete',
          coalesceKey: options?.coalesceKey,
          prevText: options?.prevText,
          nextText: options?.nextText,
          isComposing: options?.isComposing,
          beforeFocus,
        },
      );

      const current = coordinator.getSession();
      if (current) {
        coordinator.applyEdit(patch);
      } else {
        offlineDraftRef.current = nextDoc;
        setOfflineDraft(nextDoc);
      }
    },
    [coordinator, history, readCurrentDoc],
  );

  const applyHistorySnapshot = useCallback(
    (snap: DocumentHistorySnapshot) => {
      const current = coordinator.getSession();
      if (current) {
        coordinator.applyEdit({
          title: snap.title,
          subtitle: snap.subtitle,
          markup: snap.markup,
        });
      } else {
        const nextDraft = {
          title: snap.title,
          subtitle: snap.subtitle,
          markup: snap.markup,
        };
        offlineDraftRef.current = nextDraft;
        setOfflineDraft(nextDraft);
      }

      const validFactIds = new Set(
        snap.markup.blocks.filter((b) => b.kind === 'fact').map((b) => b.id),
      );
      setSelectedFactIds((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        for (const id of prev) {
          if (validFactIds.has(id)) next.add(id);
          else changed = true;
        }
        return changed ? next : prev;
      });

      const resolvedBlockId =
        snap.focus.blockId && snap.markup.blocks.some((b) => b.id === snap.focus.blockId)
          ? snap.focus.blockId
          : (snap.markup.blocks[0]?.id ?? null);
      setFocusedBlockId(resolvedBlockId);
      requestFocusRestore({
        ...snap.focus,
        blockId: resolvedBlockId,
      });
    },
    [coordinator, requestFocusRestore],
  );

  const handleUndo = useCallback(() => {
    const liveFocus = readLiveCanvasFocus(focusedBlockIdRef.current);
    const prev = history.undo(liveFocus);
    if (!prev) return;
    applyHistorySnapshot(prev);
  }, [applyHistorySnapshot, history]);

  const handleRedo = useCallback(() => {
    const liveFocus = readLiveCanvasFocus(focusedBlockIdRef.current);
    const next = history.redo(liveFocus);
    if (!next) return;
    applyHistorySnapshot(next);
  }, [applyHistorySnapshot, history]);

  const handleSealHistory = useCallback(() => {
    history.sealCoalesce();
  }, [history]);

  const flashHighlight = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    setHighlightedBlockIds(new Set(ids));
    setScrollTargetBlockId(ids[0]);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedBlockIds(new Set());
      setScrollTargetBlockId(null);
    }, 1800);
  }, []);

  const stats = useMemo(() => computeClientStats(markup), [markup]);

  const anchoredBlock = useMemo(
    () => markup.blocks.find((b) => b.id === focusedBlockId) ?? null,
    [markup.blocks, focusedBlockId],
  );

  const selectedFacts = useMemo(
    () => markup.blocks.filter((b) => b.kind === 'fact' && selectedFactIds.has(b.id)),
    [markup.blocks, selectedFactIds],
  );

  const workbenchCountByBlock = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of workbenchEntries) {
      if (e.blockId === '__document__') continue;
      map.set(e.blockId, (map.get(e.blockId) ?? 0) + 1);
    }
    return map;
  }, [workbenchEntries]);

  const requireNormReady = useCallback((): boolean => {
    if (!config.normApiKey.trim() || !config.chatModel.trim()) {
      toast.info(t('configureNormFirst'));
      setSettingsOpen(true);
      return false;
    }
    return true;
  }, [config.chatModel, config.normApiKey, t]);

  const ensureFlushedBeforeNavigation = useCallback(async (): Promise<boolean> => {
    const res = await coordinator.flush();
    if (!res.ok) {
      if (res.reason === 'conflict') {
        setConflictOpen(true);
      } else if (res.errorMessage) {
        toast.error(res.errorMessage);
      }
      return false;
    }
    return true;
  }, [coordinator]);

  const handleSelectDocument = useCallback(
    async (id: string) => {
      if (id === activeDocId) return;
      const ok = await ensureFlushedBeforeNavigation();
      if (!ok) return;
      setActiveDocId(id);
    },
    [activeDocId, ensureFlushedBeforeNavigation],
  );

  const handleResolveConflictLoadServer = useCallback(async () => {
    const current = coordinator.getSession();
    if (!current) return;
    setResolvingConflict(true);
    try {
      await loadDocumentIntoSession(current.workspaceToken, current.documentId);
      setConflictOpen(false);
      toast.success(t('conflictResolvedLoaded'));
    } finally {
      setResolvingConflict(false);
    }
  }, [coordinator, loadDocumentIntoSession, t]);

  const handleResolveConflictSaveCopy = useCallback(async () => {
    const current = coordinator.getSession();
    if (!current) return;
    setResolvingConflict(true);
    try {
      const copySuffix = lang === 'zh' ? '（冲突副本）' : ' (Conflict Copy)';
      const copyTitle = `${(current.title.trim() || t('untitledEssay')).slice(0, 180)}${copySuffix}`;
      const res = await createDocumentApi(current.workspaceToken, {
        title: copyTitle,
        subtitle: current.subtitle,
        markup: current.markup,
      });
      coordinator.setSession(createEditorSession(current.workspaceToken, res.document));
      history.reset({
        title: res.document.title,
        subtitle: res.document.subtitle,
        markup: res.document.markup,
        focus: { target: 'block', blockId: res.document.markup.blocks[0]?.id ?? null },
      });
      setWorkbenchEntries([]);
      setSelectedFactIds(new Set());
      setActiveDocId(res.document.id);
      setConflictOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['documents', current.workspaceToken] });
      toast.success(t('conflictResolvedCopy'));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setResolvingConflict(false);
    }
  }, [coordinator, lang, queryClient, t]);

  const runAiTask = useCallback(
    async <T,>(
      tab: WorkbenchTab,
      fn: (snap: EditorSession) => Promise<T>,
      onSuccess: (result: T, snap: EditorSession) => void,
    ): Promise<boolean> => {
      if (aiBusyRef.current !== null) return false;
      if (!requireNormReady()) return false;
      const current = coordinator.getSession();
      if (!current) return false;

      aiBusyRef.current = tab;
      setBusyKind(tab);
      try {
        const flushed = await coordinator.flush();
        if (!flushed.ok) {
          toast.error(t('saveBeforeAiFailed'));
          return false;
        }
        const snap = coordinator.getSession();
        if (!snap) return false;

        const result = await fn(snap);
        if (!isSameSessionTarget(coordinator.getSession(), snap.workspaceToken, snap.documentId)) {
          return false;
        }
        onSuccess(result, snap);
        return true;
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : (err as Error).message);
        return false;
      } finally {
        aiBusyRef.current = null;
        setBusyKind(null);
      }
    },
    [coordinator, requireNormReady, t],
  );

  const runResearchForBlock = useCallback(
    async (targetBlock: ThinkerBlock, userFocus: string) => {
      if (!targetBlock.text.trim()) return;
      await runAiTask(
        'research',
        (snap) =>
          runResearchApi(snap.workspaceToken, config.normApiKey, {
            documentId: snap.documentId,
            blockId: targetBlock.id,
            model: config.chatModel,
            searchModel: config.searchModel || undefined,
            userFocus,
            lang,
            title: snap.title || t('untitledEssay'),
            subtitle: snap.subtitle,
            markup: snap.markup,
          }),
        (res) => setWorkbenchEntries((prev) => [res.entry, ...prev]),
      );
    },
    [config.chatModel, config.normApiKey, config.searchModel, lang, runAiTask, t],
  );

  const runDeduceForBlock = useCallback(
    async (targetBlock: ThinkerBlock, userPrompt: string) => {
      if (!targetBlock.text.trim()) return;
      await runAiTask(
        'deduction',
        (snap) =>
          runDeduceApi(snap.workspaceToken, config.normApiKey, {
            documentId: snap.documentId,
            blockId: targetBlock.id,
            model: config.chatModel,
            userPrompt,
            lang,
            title: snap.title || t('untitledEssay'),
            subtitle: snap.subtitle,
            markup: snap.markup,
          }),
        (res) => setWorkbenchEntries((prev) => [res.entry, ...prev]),
      );
    },
    [config.chatModel, config.normApiKey, lang, runAiTask, t],
  );

  const runInduceForFacts = useCallback(
    async (targetFacts: ThinkerBlock[], userPrompt: string) => {
      const validIds = targetFacts.filter((b) => b.text.trim().length > 0).map((b) => b.id);
      if (validIds.length < 2) {
        toast.info(t('inductionNeedMoreFacts'));
        return;
      }
      await runAiTask(
        'deduction',
        (snap) =>
          runInduceApi(snap.workspaceToken, config.normApiKey, {
            documentId: snap.documentId,
            blockIds: validIds,
            model: config.chatModel,
            userPrompt,
            lang,
            title: snap.title || t('untitledEssay'),
            subtitle: snap.subtitle,
            markup: snap.markup,
          }),
        (res) => setWorkbenchEntries((prev) => [res.entry, ...prev]),
      );
    },
    [config.chatModel, config.normApiKey, lang, runAiTask, t],
  );

  const handleRunResearch = useCallback(
    (userFocus: string) => {
      if (anchoredBlock) void runResearchForBlock(anchoredBlock, userFocus);
    },
    [anchoredBlock, runResearchForBlock],
  );

  const handleRunDeduce = useCallback(
    (userPrompt: string) => {
      if (anchoredBlock) void runDeduceForBlock(anchoredBlock, userPrompt);
    },
    [anchoredBlock, runDeduceForBlock],
  );

  const handleRunInduce = useCallback(
    (userPrompt: string) => {
      void runInduceForFacts(selectedFacts, userPrompt);
    },
    [runInduceForFacts, selectedFacts],
  );

  const handleRunDialogue = useCallback(
    async (
      message: string,
      history: Array<{ role: 'user' | 'assistant'; content: string }>,
    ): Promise<boolean> => {
      if (!anchoredBlock) return false;
      return runAiTask(
        'dialogue',
        (snap) =>
          runDialogueApi(snap.workspaceToken, config.normApiKey, {
            documentId: snap.documentId,
            blockId: anchoredBlock.id,
            model: config.chatModel,
            message,
            history,
            lang,
            title: snap.title || t('untitledEssay'),
            subtitle: snap.subtitle,
            markup: snap.markup,
          }),
        (res) => setWorkbenchEntries((prev) => [res.entry, ...prev]),
      );
    },
    [anchoredBlock, config.chatModel, config.normApiKey, lang, runAiTask, t],
  );

  const handleRunAudit = useCallback(async () => {
    await runAiTask(
      'audit',
      (snap) =>
        runAuditApi(snap.workspaceToken, config.normApiKey, {
          documentId: snap.documentId,
          model: config.chatModel,
          lang,
          title: snap.title || t('untitledEssay'),
          subtitle: snap.subtitle,
          markup: snap.markup,
        }),
      (res) => setWorkbenchEntries((prev) => [res.entry, ...prev]),
    );
  }, [config.chatModel, config.normApiKey, lang, runAiTask, t]);

  const handleToggleSelectFact = useCallback((blockId: string) => {
    setSelectedFactIds((prev) => {
      const next = new Set(prev);
      if (next.has(blockId)) next.delete(blockId);
      else next.add(blockId);
      return next;
    });
  }, []);

  const handleClearSelectedFacts = useCallback(() => {
    setSelectedFactIds(new Set());
  }, []);

  const handleSummonInduction = useCallback(
    (autoRun: boolean) => {
      setWorkbenchOpen(true);
      setWorkbenchTab('deduction');
      if (autoRun && selectedFacts.length >= 2 && aiBusyRef.current === null) {
        void runInduceForFacts(selectedFacts, '');
      }
    },
    [runInduceForFacts, selectedFacts],
  );

  const handleSummonWorkbench = useCallback(
    (blockId: string, preferredTab?: 'deduction' | 'research', autoRunIfEmpty = false) => {
      const target = markup.blocks.find((b) => b.id === blockId) ?? null;
      const nextTab = preferredTab ?? defaultTabForBlock(target);
      setFocusedBlockId(blockId);
      setWorkbenchOpen(true);
      setWorkbenchTab(nextTab);

      if (!autoRunIfEmpty || !target || !target.text.trim() || aiBusyRef.current !== null) return;
      const hasExisting = workbenchEntries.some(
        (e) => e.blockId === blockId && e.kind === nextTab,
      );
      if (hasExisting) return;
      if (nextTab === 'deduction') {
        void runDeduceForBlock(target, '');
      } else {
        void runResearchForBlock(target, '');
      }
    },
    [markup.blocks, runDeduceForBlock, runResearchForBlock, workbenchEntries],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const anyModalOpen =
        settingsOpen || styleOpen || exportOpen || shortcutsOpen || conflictOpen;
      if (e.key === 'Escape') {
        if (anyModalOpen) return;
        if (navOpen) {
          setNavOpen(false);
          return;
        }
        if (workbenchOpen) {
          setWorkbenchOpen(false);
        }
        return;
      }
      if (anyModalOpen) return;

      const undoAction = isCanvasUndoShortcut(e);
      if (undoAction) {
        if (document.querySelector('[role="dialog"]')) return;
        if (isExternalEditableElement(document.activeElement)) return;
        e.preventDefault();
        if (undoAction === 'undo') handleUndo();
        else handleRedo();
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (lower === 'k' && !e.shiftKey) {
        e.preventDefault();
        setWorkbenchOpen(true);
        if (workbenchTab === 'audit') setWorkbenchTab(defaultTabForBlock(anchoredBlock));
      } else if (lower === 'r' && e.shiftKey) {
        e.preventDefault();
        setWorkbenchOpen(true);
        setWorkbenchTab('research');
      } else if (lower === 'd' && e.shiftKey) {
        e.preventDefault();
        setWorkbenchOpen(true);
        setWorkbenchTab('deduction');
      } else if (lower === 's' && e.shiftKey) {
        e.preventDefault();
        setWorkbenchOpen(true);
        setWorkbenchTab('audit');
      } else if (lower === 'e' && !e.shiftKey) {
        e.preventDefault();
        setExportOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    anchoredBlock,
    conflictOpen,
    exportOpen,
    handleRedo,
    handleUndo,
    navOpen,
    settingsOpen,
    shortcutsOpen,
    styleOpen,
    workbenchOpen,
    workbenchTab,
  ]);

  const handleChangeTitle = (nextTitle: string, meta: TextEditMeta) => {
    const curr = readCurrentDoc();
    const beforePos = computeBeforeCaret(curr.title, nextTitle, meta.selectionStart);
    applyDocumentEdit(() => ({ title: nextTitle }), {
      mode: 'coalesce',
      coalesceKey: 'title',
      prevText: curr.title,
      nextText: nextTitle,
      isComposing: meta.isComposing,
      beforeFocus: {
        target: 'title',
        blockId: focusedBlockIdRef.current,
        selectionStart: beforePos,
        selectionEnd: beforePos,
      },
      afterFocus: {
        target: 'title',
        blockId: focusedBlockIdRef.current,
        selectionStart: meta.selectionStart,
        selectionEnd: meta.selectionEnd,
      },
    });
  };

  const handleChangeSubtitle = (nextSubtitle: string, meta: TextEditMeta) => {
    const curr = readCurrentDoc();
    const beforePos = computeBeforeCaret(curr.subtitle, nextSubtitle, meta.selectionStart);
    applyDocumentEdit(() => ({ subtitle: nextSubtitle }), {
      mode: 'coalesce',
      coalesceKey: 'subtitle',
      prevText: curr.subtitle,
      nextText: nextSubtitle,
      isComposing: meta.isComposing,
      beforeFocus: {
        target: 'subtitle',
        blockId: focusedBlockIdRef.current,
        selectionStart: beforePos,
        selectionEnd: beforePos,
      },
      afterFocus: {
        target: 'subtitle',
        blockId: focusedBlockIdRef.current,
        selectionStart: meta.selectionStart,
        selectionEnd: meta.selectionEnd,
      },
    });
  };

  const handleUpdateBlockText = (blockId: string, nextText: string, meta: TextEditMeta) => {
    const curr = readCurrentDoc();
    const existing = curr.markup.blocks.find((b) => b.id === blockId);
    const prevText = existing?.text ?? '';
    const beforePos = computeBeforeCaret(prevText, nextText, meta.selectionStart);
    applyDocumentEdit(
      (doc) => ({
        markup: {
          ...doc.markup,
          blocks: doc.markup.blocks.map((b) =>
            b.id === blockId ? updateBlockTextWithProvenance(b, nextText) : b,
          ),
        },
      }),
      {
        mode: 'coalesce',
        coalesceKey: `block:${blockId}`,
        prevText,
        nextText,
        isComposing: meta.isComposing,
        beforeFocus: {
          target: 'block',
          blockId,
          selectionStart: beforePos,
          selectionEnd: beforePos,
        },
        afterFocus: {
          target: 'block',
          blockId,
          selectionStart: meta.selectionStart,
          selectionEnd: meta.selectionEnd,
        },
      },
    );
  };

  const handleConvertBlockKindAndText = (
    blockId: string,
    kind: BlockKind,
    nextText: string,
    meta: TextEditMeta,
  ) => {
    if (kind !== 'fact') {
      setSelectedFactIds((prev) => {
        if (!prev.has(blockId)) return prev;
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });
    }
    const curr = readCurrentDoc();
    const prevText = curr.markup.blocks.find((b) => b.id === blockId)?.text ?? '';
    applyDocumentEdit(
      (doc) => ({
        markup: {
          ...doc.markup,
          blocks: doc.markup.blocks.map((b) =>
            b.id === blockId
              ? { ...updateBlockTextWithProvenance(b, nextText), kind }
              : b,
          ),
        },
      }),
      {
        mode: 'discrete',
        beforeFocus: {
          target: 'block',
          blockId,
          selectionStart: prevText.length,
          selectionEnd: prevText.length,
        },
        afterFocus: {
          target: 'block',
          blockId,
          selectionStart: meta.selectionStart,
          selectionEnd: meta.selectionEnd,
        },
      },
    );
  };

  const handleUpdateBlockKind = (blockId: string, kind: BlockKind) => {
    if (kind !== 'fact') {
      setSelectedFactIds((prev) => {
        if (!prev.has(blockId)) return prev;
        const next = new Set(prev);
        next.delete(blockId);
        return next;
      });
    }
    applyDocumentEdit(
      (curr) => ({
        markup: {
          ...curr.markup,
          blocks: curr.markup.blocks.map((b) =>
            b.id === blockId ? { ...b, kind, updatedAt: new Date().toISOString() } : b,
          ),
        },
      }),
      { mode: 'discrete' },
    );
  };

  const handleUpdateBlockDepth = (blockId: string, depth: BlockDepth) => {
    applyDocumentEdit(
      (curr) => ({
        markup: {
          ...curr.markup,
          blocks: curr.markup.blocks.map((b) =>
            b.id === blockId ? { ...b, depth, updatedAt: new Date().toISOString() } : b,
          ),
        },
      }),
      { mode: 'discrete' },
    );
  };

  const handleMoveBlock = (blockId: string, direction: 'up' | 'down') => {
    applyDocumentEdit(
      (curr) => {
        const idx = curr.markup.blocks.findIndex((b) => b.id === blockId);
        if (idx === -1) return {};
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        const nextBlocks = reorderBlocks(curr.markup.blocks, idx, targetIdx);
        if (nextBlocks === curr.markup.blocks) return {};
        return { markup: { ...curr.markup, blocks: nextBlocks } };
      },
      { mode: 'discrete' },
    );
  };

  const handleReorderBlock = (fromIndex: number, toIndex: number) => {
    const currDoc = readCurrentDoc();
    const moved = currDoc.markup.blocks[fromIndex];
    if (!moved) return;
    applyDocumentEdit(
      (curr) => {
        const nextBlocks = reorderBlocks(curr.markup.blocks, fromIndex, toIndex);
        if (nextBlocks === curr.markup.blocks) return {};
        return { markup: { ...curr.markup, blocks: nextBlocks } };
      },
      {
        mode: 'discrete',
        beforeFocus: {
          target: 'block',
          blockId: moved.id,
          selectionStart: moved.text.length,
          selectionEnd: moved.text.length,
        },
        afterFocus: {
          target: 'block',
          blockId: moved.id,
          selectionStart: moved.text.length,
          selectionEnd: moved.text.length,
        },
      },
    );
    setFocusedBlockId(moved.id);
  };

  const handleInsertBlockBelow = (
    afterBlockId: string,
    kind: BlockKind = 'claim',
    depth: BlockDepth = 0,
  ): string => {
    const fresh = createHumanBlock(kind, '', depth);
    applyDocumentEdit(
      (curr) => {
        const idx = curr.markup.blocks.findIndex((b) => b.id === afterBlockId);
        const nextBlocks = [...curr.markup.blocks];
        nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, fresh);
        return { markup: { ...curr.markup, blocks: nextBlocks } };
      },
      {
        mode: 'discrete',
        afterFocus: {
          target: 'block',
          blockId: fresh.id,
          selectionStart: 0,
          selectionEnd: 0,
        },
      },
    );
    setFocusedBlockId(fresh.id);
    return fresh.id;
  };

  const handleDeleteBlock = (blockId: string) => {
    const currSession = coordinator.getSession();
    const currBlocks = currSession ? currSession.markup.blocks : offlineDraftRef.current.markup.blocks;
    if (currBlocks.length <= 1) return;
    const idx = currBlocks.findIndex((b) => b.id === blockId);
    if (idx === -1) return;
    const removed = currBlocks[idx];
    const neighbor = currBlocks[idx - 1] ?? currBlocks[idx + 1];
    const originDocId = currSession?.documentId ?? null;
    const originWorkspace = currSession?.workspaceToken ?? null;

    setSelectedFactIds((prev) => {
      if (!prev.has(blockId)) return prev;
      const next = new Set(prev);
      next.delete(blockId);
      return next;
    });

    applyDocumentEdit(
      (curr) => {
        if (curr.markup.blocks.length <= 1) return {};
        return {
          markup: {
            ...curr.markup,
            blocks: curr.markup.blocks.filter((b) => b.id !== blockId),
          },
        };
      },
      {
        mode: 'discrete',
        beforeFocus: {
          target: 'block',
          blockId: removed.id,
          selectionStart: removed.text.length,
          selectionEnd: removed.text.length,
        },
        afterFocus: neighbor
          ? {
              target: 'block',
              blockId: neighbor.id,
              selectionStart: neighbor.text.length,
              selectionEnd: neighbor.text.length,
            }
          : undefined,
      },
    );
    if (neighbor) setFocusedBlockId(neighbor.id);

    if (removed.text.trim()) {
      toast(t('blockDeletedUndo'), {
        action: {
          label: t('undoAction'),
          onClick: () => {
            const live = coordinator.getSession();
            if (
              originDocId &&
              originWorkspace &&
              !isSameSessionTarget(live, originWorkspace, originDocId)
            ) {
              return;
            }
            const topPast = history.peekPast();
            const liveDoc = readCurrentDoc();
            if (
              topPast &&
              topPast.markup.blocks.some((b) => b.id === removed.id) &&
              !liveDoc.markup.blocks.some((b) => b.id === removed.id)
            ) {
              handleUndo();
              flashHighlight([removed.id]);
              return;
            }
            applyDocumentEdit(
              (curr) => {
                if (curr.markup.blocks.some((b) => b.id === removed.id)) return {};
                const nextBlocks = [...curr.markup.blocks];
                nextBlocks.splice(Math.min(idx, nextBlocks.length), 0, removed);
                return { markup: { ...curr.markup, blocks: nextBlocks } };
              },
              {
                mode: 'discrete',
                afterFocus: {
                  target: 'block',
                  blockId: removed.id,
                  selectionStart: removed.text.length,
                  selectionEnd: removed.text.length,
                },
              },
            );
            setFocusedBlockId(removed.id);
            flashHighlight([removed.id]);
          },
        },
      });
    }
  };

  const handleAdoptBatch = (
    items: AdoptBatchItem[],
    workbenchKind: WorkbenchKind,
    targetKind: BlockKind,
    insertAfterBlockId?: string,
  ) => {
    const cleanItems = items.filter((it) => it.text.trim().length > 0);
    if (cleanItems.length === 0) return;

    const anchorId = insertAfterBlockId ?? focusedBlockId;
    const anchorBlock =
      (anchorId ? markup.blocks.find((b) => b.id === anchorId) : null) ?? anchoredBlock;
    const targetDepth = resolveAdoptedDepth(anchorBlock, targetKind, workbenchKind);
    const adoptedBlocks = cleanItems.map((it) =>
      createAdoptedAiBlock(it.text.trim(), workbenchKind, targetKind, targetDepth, it.sources),
    );

    applyDocumentEdit(
      (curr) => {
        const idx = anchorId ? curr.markup.blocks.findIndex((b) => b.id === anchorId) : -1;
        const nextBlocks = [...curr.markup.blocks];
        nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, ...adoptedBlocks);
        return { markup: { ...curr.markup, blocks: nextBlocks } };
      },
      {
        mode: 'discrete',
        afterFocus: {
          target: 'block',
          blockId: adoptedBlocks[0].id,
          selectionStart: 0,
          selectionEnd: 0,
        },
      },
    );

    if (workbenchKind === 'induction') {
      setSelectedFactIds(new Set());
    }
    setFocusedBlockId(adoptedBlocks[0].id);
    flashHighlight(adoptedBlocks.map((b) => b.id));

    if (targetKind === 'claim') {
      setWorkbenchTab('research');
      toast.success(`${adoptedBlocks.length} ${t('adoptedClaimsBatchToast')}`);
    } else if (targetKind === 'fact') {
      toast.success(`${adoptedBlocks.length} ${t('adoptedFactsBatchToast')}`);
    } else {
      toast.success(t('adoptedToast'));
    }
  };

  const handleAdoptSnippet = (
    text: string,
    workbenchKind: WorkbenchKind,
    targetKind: BlockKind,
    sources?: Citation[],
    insertAfterBlockId?: string,
  ) => {
    handleAdoptBatch([{ text, sources }], workbenchKind, targetKind, insertAfterBlockId);
  };

  const handleSaveAsQuestion = (text: string, workbenchKind: WorkbenchKind) => {
    const questionNode = createAdoptedAiBlock(
      text.trim(),
      workbenchKind,
      'question',
      anchoredBlock?.depth ?? 0,
    );
    applyDocumentEdit(
      (curr) => {
        const idx = focusedBlockId
          ? curr.markup.blocks.findIndex((b) => b.id === focusedBlockId)
          : -1;
        const nextBlocks = [...curr.markup.blocks];
        nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, questionNode);
        return { markup: { ...curr.markup, blocks: nextBlocks } };
      },
      {
        mode: 'discrete',
        afterFocus: {
          target: 'block',
          blockId: questionNode.id,
          selectionStart: 0,
          selectionEnd: 0,
        },
      },
    );
    setFocusedBlockId(questionNode.id);
    flashHighlight([questionNode.id]);
    toast.success(t('savedAsQuestionToast'));
  };

  const handleJumpToBlock = (blockId: string) => {
    if (!markup.blocks.some((b) => b.id === blockId)) return;
    setFocusedBlockId(blockId);
    flashHighlight([blockId]);
  };

  const handleNewEssay = async () => {
    const ok = await ensureFlushedBeforeNavigation();
    if (!ok) return;
    const fresh: ThinkerMarkup = {
      schema: 'thinker-markup/v3',
      blocks: [
        createHumanBlock('fact', '', 0),
        createHumanBlock('claim', '', 0),
      ],
    };
    try {
      const res = await createDocumentApi(config.workspaceToken, {
        title: t('untitledEssay'),
        subtitle: '',
        markup: fresh,
      });
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      setActiveDocId(res.document.id);
      setNavOpen(false);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleLoadSample = async () => {
    const ok = await ensureFlushedBeforeNavigation();
    if (!ok) return;
    const sample = createStarterEssay(lang);
    try {
      const res = await createDocumentApi(config.workspaceToken, { ...sample, isSample: true });
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      setActiveDocId(res.document.id);
      setNavOpen(false);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleDeleteDoc = async (id: string) => {
    if (!window.confirm(t('confirmDelete'))) return;
    if (id !== activeDocId) {
      const ok = await ensureFlushedBeforeNavigation();
      if (!ok) return;
    } else {
      coordinator.clearDebounce();
    }
    try {
      await deleteDocumentApi(config.workspaceToken, id);
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
      if (id === activeDocId) {
        coordinator.setSession(null);
        history.reset(null);
        setWorkbenchEntries([]);
        setSelectedFactIds(new Set());
        const remaining = documents.filter((d) => d.id !== id);
        setActiveDocId(remaining[0]?.id ?? null);
      }
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSaveConfig = (next: ThinkerLocalConfig) => {
    setConfig(next);
    const saved = saveLocalConfig(next);
    setStorageWarning(!saved.ok);
    if (!saved.ok) {
      toast.warning(t('storageUnavailableWarning'));
    }
  };

  const handleSwitchWorkspaceToken = async (nextToken: string): Promise<boolean> => {
    const ok = await ensureFlushedBeforeNavigation();
    if (!ok) return false;
    try {
      await listDocumentsApi(nextToken, { limit: 1 });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : (err as Error).message);
      return false;
    }

    const next = { ...config, workspaceToken: nextToken };
    const saved = saveLocalConfig(next);
    setStorageWarning(!saved.ok);
    if (!saved.ok) {
      toast.warning(t('storageUnavailableWarning'));
    }

    bootstrappedWorkspaceRef.current = null;
    coordinator.setSession(null);
    history.reset(null);
    setWorkbenchEntries([]);
    setSelectedFactIds(new Set());
    setActiveDocId(null);
    setConfig(next);
    void queryClient.invalidateQueries();
    toast.success(t('settingsSaved'));
    return true;
  };

  const handleTogglePinStyle = async (id: string, pinned: boolean) => {
    await toggleStyleSamplePinApi(config.workspaceToken, id, pinned);
    await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
  };

  const handleDeleteStyle = async (id: string) => {
    await deleteStyleSampleApi(config.workspaceToken, id);
    await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
  };

  const normConnected = Boolean(config.normApiKey.trim() && config.chatModel.trim());
  const saveStatus = session?.saveStatus ?? 'saved';

  return (
    <div className="flex h-full flex-col bg-[var(--background)] text-[var(--foreground)]">
      {/* Minimal Monochrome Top Bar */}
      <header className="sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--background)]/95 px-3 backdrop-blur-sm sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setNavOpen(true)}
            title={t('essays')}
            aria-label={t('essays')}
          >
            <PanelLeft className="h-4 w-4" />
          </Button>
          <div className="flex items-center gap-2">
            <ThinkerLogo className="h-6 w-6 shrink-0" />
            <span className="hidden text-sm font-semibold tracking-tight sm:inline">{t('appName')}</span>
          </div>
          <span className="hidden text-xs text-[var(--muted-foreground)] md:inline">·</span>
          <span className="hidden max-w-[260px] truncate text-xs text-[var(--muted-foreground)] md:inline">
            {title || t('untitledEssay')}
          </span>
          {saveStatus === 'conflict' ? (
            <button
              type="button"
              onClick={() => setConflictOpen(true)}
              className="ml-1 inline-flex items-center gap-1 rounded border border-red-400/70 bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700 hover:bg-red-100 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300 cursor-pointer"
            >
              <AlertTriangle className="h-3 w-3" />
              {t('saveStateConflict')}
            </button>
          ) : saveStatus === 'error' ? (
            <button
              type="button"
              onClick={() => void coordinator.flush()}
              className="ml-1 inline-flex items-center gap-1 rounded border border-amber-400/70 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300 cursor-pointer"
            >
              {t('saveStateError')} · {t('retrySave')}
            </button>
          ) : (
            <span className="ml-1 hidden text-[11px] text-[var(--muted-foreground)]/80 sm:inline">
              {saveStatus === 'saving' || saveStatus === 'dirty'
                ? t('saving')
                : activeDocId
                  ? t('saved')
                  : t('offlineMode')}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <div className="mr-0.5 flex items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon"
              disabled={!historyCounts.canUndo}
              onClick={handleUndo}
              title={t('undoTooltip')}
              aria-label={t('undoTooltip')}
            >
              <Undo2 className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              disabled={!historyCounts.canRedo}
              onClick={handleRedo}
              title={t('redoTooltip')}
              aria-label={t('redoTooltip')}
            >
              <Redo2 className="h-4 w-4" />
            </Button>
          </div>

          <Button
            variant={workbenchOpen && workbenchTab !== 'audit' ? 'default' : 'outline'}
            size="xs"
            onClick={() => {
              if (workbenchOpen && workbenchTab !== 'audit') setWorkbenchOpen(false);
              else {
                setWorkbenchOpen(true);
                setWorkbenchTab(
                  selectedFacts.length >= 2 ? 'deduction' : defaultTabForBlock(anchoredBlock),
                );
              }
            }}
            title={`${t('openWorkbench')} (⌘K)`}
          >
            <Compass className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t('openWorkbench')}</span>
            <kbd className="hidden rounded border border-current/25 px-1 font-mono text-[10px] opacity-75 lg:inline">
              ⌘K
            </kbd>
          </Button>

          <Button
            variant={workbenchOpen && workbenchTab === 'audit' ? 'default' : 'ghost'}
            size="xs"
            onClick={() => {
              setWorkbenchOpen(true);
              setWorkbenchTab('audit');
            }}
            title={`${t('structureAudit')} (⌘⇧S)`}
          >
            <Scale className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{t('structureAudit')}</span>
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setStyleOpen(true)}
            title={t('styleMemory')}
            aria-label={t('styleMemory')}
          >
            <Sparkles className="h-4 w-4" />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setExportOpen(true)}
            title={`${t('exportMarkdown')} (⌘E)`}
            aria-label={t('exportMarkdown')}
          >
            <Download className="h-4 w-4" />
          </Button>

          <Button
            variant="ghost"
            size="xs"
            onClick={() => setSettingsOpen(true)}
            title={t('settings')}
            className="gap-1.5"
          >
            <span
              className={cn(
                'h-1.5 w-1.5 rounded-full',
                normConnected ? 'bg-emerald-500' : 'bg-zinc-400',
              )}
            />
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden xl:inline text-[11px]">
              {normConnected ? config.chatModel : t('normNotConfigured')}
            </span>
          </Button>

          <IconDropdown
            title={t('language')}
            trigger={<Languages className="h-4 w-4" />}
            items={[
              { key: 'zh', label: '中文', active: lang === 'zh', onSelect: () => setLang('zh') },
              { key: 'en', label: 'English', active: lang === 'en', onSelect: () => setLang('en') },
            ]}
          />

          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleTheme}
            title={t('themeToggle')}
            aria-label={t('themeToggle')}
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>
      </header>

      {/* Main Split: Quiet Three-Atom Canvas + On-Demand Isolated Workbench */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main className="flex-1 overflow-y-auto">
          <EssayCanvas
            title={title}
            subtitle={subtitle}
            blocks={markup.blocks}
            focusedBlockId={focusedBlockId}
            focusRequest={focusRequest}
            selectedFactIds={selectedFactIds}
            highlightedBlockIds={highlightedBlockIds}
            scrollTargetBlockId={scrollTargetBlockId}
            workbenchCountByBlock={workbenchCountByBlock}
            onChangeTitle={handleChangeTitle}
            onChangeSubtitle={handleChangeSubtitle}
            onFocusBlock={setFocusedBlockId}
            onToggleSelectFact={handleToggleSelectFact}
            onClearSelectedFacts={handleClearSelectedFacts}
            onSummonInduction={handleSummonInduction}
            onUpdateBlockText={handleUpdateBlockText}
            onConvertBlockKindAndText={handleConvertBlockKindAndText}
            onUpdateBlockKind={handleUpdateBlockKind}
            onUpdateBlockDepth={handleUpdateBlockDepth}
            onMoveBlock={handleMoveBlock}
            onReorderBlock={handleReorderBlock}
            onInsertBlockBelow={handleInsertBlockBelow}
            onDeleteBlock={handleDeleteBlock}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onSealHistory={handleSealHistory}
            onSummonWorkbench={handleSummonWorkbench}
          />
        </main>

        <WorkbenchDrawer
          open={workbenchOpen}
          activeTab={workbenchTab}
          onChangeTab={setWorkbenchTab}
          onClose={() => setWorkbenchOpen(false)}
          anchoredBlock={anchoredBlock}
          selectedFacts={selectedFacts}
          allBlocks={markup.blocks}
          stats={stats}
          entries={workbenchEntries}
          busyKind={busyKind}
          activeModel={config.chatModel}
          onClearSelectedFacts={handleClearSelectedFacts}
          onRunResearch={handleRunResearch}
          onRunDeduce={handleRunDeduce}
          onRunInduce={handleRunInduce}
          onRunDialogue={handleRunDialogue}
          onRunAudit={handleRunAudit}
          onAdoptSnippet={handleAdoptSnippet}
          onAdoptBatch={handleAdoptBatch}
          onSaveAsQuestion={handleSaveAsQuestion}
          onJumpToBlock={handleJumpToBlock}
        />
      </div>

      {/* Quiet Three-Atom Metrics & Provenance Footer */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--background)] px-4 text-[11px] text-[var(--muted-foreground)]">
        <div className="flex items-center gap-3 overflow-x-auto whitespace-nowrap">
          <span className="font-mono">
            {stats.countsByKind.fact} {t('kind_fact')} · {stats.countsByKind.claim}{' '}
            {t('kind_claim')} · {stats.countsByKind.question} {t('kind_question')}
          </span>
          <span className="hidden items-center gap-2 md:inline-flex">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--foreground)]" />
              {t('provenanceBarHuman')} {stats.humanPct}%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-zinc-400" />
              {t('provenanceBarRewritten')} {stats.editedAiPct}%
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full border border-dashed border-zinc-500" />
              {t('provenanceBarAi')} {stats.aiPct}%
            </span>
          </span>
        </div>

        <button
          type="button"
          onClick={() => setShortcutsOpen(true)}
          className="inline-flex items-center gap-1 hover:text-[var(--foreground)] cursor-pointer"
        >
          <Keyboard className="h-3 w-3" />
          <span className="hidden sm:inline">{t('soulAndShortcuts')}</span>
        </button>
      </footer>

      {/* Drawers & Modals */}
      <NavDrawer
        open={navOpen}
        onClose={() => setNavOpen(false)}
        documents={documents}
        hasMoreDocuments={Boolean(activeNextCursor)}
        loadingMoreDocuments={loadingMoreDocs}
        onLoadMoreDocuments={() => void handleLoadMoreDocuments()}
        activeDocumentId={activeDocId}
        styleSampleCount={styleQuery.data?.items.length ?? 0}
        normConnected={normConnected}
        onSelectDocument={(id) => void handleSelectDocument(id)}
        onNewEssay={() => void handleNewEssay()}
        onLoadSample={() => void handleLoadSample()}
        onDeleteDocument={(id) => void handleDeleteDoc(id)}
        onOpenStyle={() => setStyleOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <StyleDialog
        open={styleOpen}
        onClose={() => setStyleOpen(false)}
        samples={styleQuery.data?.items ?? []}
        onTogglePin={handleTogglePinStyle}
        onDelete={handleDeleteStyle}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        config={config}
        storageWarning={storageWarning}
        onSaveConfig={handleSaveConfig}
        onSwitchWorkspaceToken={handleSwitchWorkspaceToken}
      />

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        title={title}
        subtitle={subtitle}
        markup={markup}
      />

      {/* Explicit CAS 409 Conflict Resolution Modal */}
      <Dialog
        open={conflictOpen}
        onClose={() => setConflictOpen(false)}
        title={t('conflictTitle')}
        description={t('conflictDesc')}
        maxWidth="max-w-md"
      >
        <div className="space-y-3">
          {session?.conflictServerRevision !== undefined && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--muted)]/40 px-3 py-2 font-mono text-[11px] text-[var(--muted-foreground)]">
              Local base rev #{session.serverRevision} · Server rev #{session.conflictServerRevision}
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Button
              size="sm"
              disabled={resolvingConflict}
              onClick={() => void handleResolveConflictSaveCopy()}
            >
              {t('conflictSaveCopy')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={resolvingConflict}
              onClick={() => void handleResolveConflictLoadServer()}
            >
              {t('conflictLoadServer')}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title={t('shortcutsTitle')}
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2">
            {[
              ['Enter', t('shortcutNewline')],
              ['⌘ / Ctrl + Enter', t('shortcutNewBlock')],
              ['⌘ / Ctrl + Z', t('shortcutUndo')],
              ['⌘ / Ctrl + Shift + Z', t('shortcutRedo')],
              ['Tab / Shift + Tab', t('shortcutIndent')],
              ['⌘ / Ctrl + K', t('shortcutWorkbench')],
              ['⌘ / Ctrl + Shift + R', t('shortcutResearch')],
              ['⌘ / Ctrl + Shift + D', t('shortcutDeduce')],
              ['⌘ / Ctrl + Shift + S', t('shortcutAudit')],
              ['⌘ / Ctrl + E', t('shortcutExport')],
              ['Esc', t('shortcutEsc')],
            ].map(([keys, label]) => (
              <div key={keys} className="flex items-center justify-between gap-2">
                <span className="text-[var(--muted-foreground)]">{label}</span>
                <kbd className="rounded border border-[var(--border)] bg-[var(--secondary)] px-1.5 py-0.5 font-mono text-[11px]">
                  {keys}
                </kbd>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 border-t border-[var(--border)] pt-3 text-[var(--muted-foreground)] leading-relaxed">
            <div className="font-semibold text-[var(--foreground)]">Thinker Soul</div>
            <p>1. {t('soulSummary1')}</p>
            <p>2. {t('soulSummary2')}</p>
            <p>3. {t('soulSummary3')}</p>
            <p>4. {t('soulSummary4')}</p>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
