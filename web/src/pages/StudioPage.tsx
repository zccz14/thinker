import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Compass,
  Download,
  Keyboard,
  KeyRound,
  Languages,
  Moon,
  PanelLeft,
  Scale,
  Sparkles,
  Sun,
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
  runResearchApi,
  saveDocumentApi,
  toggleStyleSamplePinApi,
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
  type ThinkerMarkupV2,
  type WorkbenchKind,
} from '../lib/markup';
import { loadLocalConfig, saveLocalConfig, type ThinkerLocalConfig } from '../lib/workspace';
import { EssayCanvas } from '../components/EssayCanvas';
import { ExportDialog } from '../components/ExportDialog';
import { NavDrawer } from '../components/NavDrawer';
import { SettingsDialog } from '../components/SettingsDialog';
import { StyleDialog } from '../components/StyleDrawer';
import { ThinkerLogo } from '../components/ThinkerLogo';
import type { AdoptBatchItem } from '../components/WorkbenchCards';
import { WorkbenchDrawer, type WorkbenchTab } from '../components/WorkbenchDrawer';
import { Button, Dialog, IconDropdown, cn } from '../components/ui/primitives';

function defaultTabForBlock(block: ThinkerBlock | null): 'deduction' | 'research' {
  if (block && (block.kind === 'question' || block.kind === 'open')) return 'deduction';
  return 'research';
}

function resolveAdoptedDepth(parent: ThinkerBlock | null, targetKind: BlockKind): BlockDepth {
  const parentDepth = parent?.depth ?? 0;
  if (
    parent &&
    (parent.kind === 'question' || parent.kind === 'open') &&
    (targetKind === 'hypothesis' || targetKind === 'breakdown' || targetKind === 'explanation')
  ) {
    return Math.min(parentDepth + 1, 2) as BlockDepth;
  }
  if (targetKind === 'evidence' || targetKind === 'breakdown' || targetKind === 'explanation') {
    return Math.min(parentDepth + 1, 2) as BlockDepth;
  }
  return parentDepth;
}

export function StudioPage({
  dark,
  onToggleTheme,
}: {
  dark: boolean;
  onToggleTheme: () => void;
}) {
  const { lang, setLang, t } = useI18n();
  const queryClient = useQueryClient();

  const [config, setConfig] = useState<ThinkerLocalConfig>(() => loadLocalConfig());
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [markup, setMarkup] = useState<ThinkerMarkupV2>({
    schema: 'thinker-markup/v2',
    blocks: [createHumanBlock('question', '', 0)],
  });
  const [revision, setRevision] = useState<number>(1);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const [focusedBlockId, setFocusedBlockId] = useState<string | null>(null);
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

  const bootstrappedRef = useRef(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const docsQuery = useQuery({
    queryKey: ['documents', config.workspaceToken],
    queryFn: () => listDocumentsApi(config.workspaceToken),
  });

  const styleQuery = useQuery({
    queryKey: ['style-samples', config.workspaceToken],
    queryFn: () => listStyleSamplesApi(config.workspaceToken),
  });

  const docQuery = useQuery({
    queryKey: ['document', config.workspaceToken, activeDocId],
    queryFn: () => getDocumentApi(config.workspaceToken, activeDocId!),
    enabled: Boolean(activeDocId),
  });

  useEffect(() => {
    if (!docsQuery.data || bootstrappedRef.current) return;
    const items = docsQuery.data.items;
    if (items.length > 0) {
      bootstrappedRef.current = true;
      setActiveDocId((curr) => curr ?? items[0].id);
      return;
    }
    bootstrappedRef.current = true;
    const starter = createStarterEssay(lang);
    createDocumentApi(config.workspaceToken, starter)
      .then(async (res) => {
        await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
        await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
        setActiveDocId(res.document.id);
      })
      .catch(() => {
        setTitle(starter.title);
        setSubtitle(starter.subtitle);
        setMarkup(starter.markup);
        setFocusedBlockId(starter.markup.blocks[0]?.id ?? null);
      });
  }, [docsQuery.data, config.workspaceToken, lang, queryClient]);

  useEffect(() => {
    if (!docQuery.data) return;
    const { document: doc, workbench } = docQuery.data;
    setTitle(doc.title);
    setSubtitle(doc.subtitle);
    setMarkup(
      doc.markup.blocks.length > 0
        ? doc.markup
        : { schema: 'thinker-markup/v2', blocks: [createHumanBlock('question', '', 0)] },
    );
    setRevision(doc.revision);
    setWorkbenchEntries(workbench);
    setDirty(false);
    setSaveState('saved');
    setFocusedBlockId((prev) =>
      prev && doc.markup.blocks.some((b) => b.id === prev)
        ? prev
        : (doc.markup.blocks[0]?.id ?? null),
    );
  }, [docQuery.data]);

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

  const flushSave = useCallback(async (): Promise<string | null> => {
    if (!activeDocId) return null;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSaveState('saving');
    try {
      const res = await saveDocumentApi(config.workspaceToken, activeDocId, {
        title: title.trim() || t('untitledEssay'),
        subtitle,
        markup,
        expectedRevision: revision,
      });
      setRevision(res.document.revision);
      setDirty(false);
      setSaveState('saved');
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
      return res.document.id;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const res = await saveDocumentApi(config.workspaceToken, activeDocId, {
          title: title.trim() || t('untitledEssay'),
          subtitle,
          markup,
        });
        setRevision(res.document.revision);
        setDirty(false);
        setSaveState('saved');
        return res.document.id;
      }
      setSaveState('error');
      return null;
    }
  }, [activeDocId, config.workspaceToken, markup, queryClient, revision, subtitle, t, title]);

  useEffect(() => {
    if (!dirty || !activeDocId) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      void flushSave();
    }, 900);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [dirty, activeDocId, flushSave]);

  const stats = useMemo(() => computeClientStats(markup), [markup]);

  const anchoredBlock = useMemo(
    () => markup.blocks.find((b) => b.id === focusedBlockId) ?? null,
    [markup.blocks, focusedBlockId],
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

  const runResearchForBlock = useCallback(
    async (targetBlock: ThinkerBlock, userFocus: string) => {
      if (!activeDocId || !targetBlock.text.trim() || !requireNormReady()) return;
      if (dirty) await flushSave();
      setBusyKind('research');
      try {
        const res = await runResearchApi(config.workspaceToken, config.normApiKey, {
          documentId: activeDocId,
          blockId: targetBlock.id,
          model: config.chatModel,
          searchModel: config.searchModel || undefined,
          userFocus,
          lang,
          title: title || t('untitledEssay'),
          markup,
        });
        setWorkbenchEntries((prev) => [res.entry, ...prev]);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : (err as Error).message);
      } finally {
        setBusyKind(null);
      }
    },
    [activeDocId, config, dirty, flushSave, lang, markup, requireNormReady, t, title],
  );

  const runDeduceForBlock = useCallback(
    async (targetBlock: ThinkerBlock, userPrompt: string) => {
      if (!activeDocId || !targetBlock.text.trim() || !requireNormReady()) return;
      if (dirty) await flushSave();
      setBusyKind('deduction');
      try {
        const res = await runDeduceApi(config.workspaceToken, config.normApiKey, {
          documentId: activeDocId,
          blockId: targetBlock.id,
          model: config.chatModel,
          userPrompt,
          lang,
          title: title || t('untitledEssay'),
          markup,
        });
        setWorkbenchEntries((prev) => [res.entry, ...prev]);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : (err as Error).message);
      } finally {
        setBusyKind(null);
      }
    },
    [activeDocId, config, dirty, flushSave, lang, markup, requireNormReady, t, title],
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

  const handleRunDialogue = useCallback(
    async (
      message: string,
      history: Array<{ role: 'user' | 'assistant'; content: string }>,
    ) => {
      if (!activeDocId || !anchoredBlock || !requireNormReady()) return;
      if (dirty) await flushSave();
      setBusyKind('dialogue');
      try {
        const res = await runDialogueApi(config.workspaceToken, config.normApiKey, {
          documentId: activeDocId,
          blockId: anchoredBlock.id,
          model: config.chatModel,
          message,
          history,
          lang,
          title: title || t('untitledEssay'),
          markup,
        });
        setWorkbenchEntries((prev) => [res.entry, ...prev]);
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : (err as Error).message);
      } finally {
        setBusyKind(null);
      }
    },
    [activeDocId, anchoredBlock, config, dirty, flushSave, lang, markup, requireNormReady, t, title],
  );

  const handleRunAudit = useCallback(async () => {
    if (!activeDocId || !requireNormReady()) return;
    if (dirty) await flushSave();
    setBusyKind('audit');
    try {
      const res = await runAuditApi(config.workspaceToken, config.normApiKey, {
        documentId: activeDocId,
        model: config.chatModel,
        lang,
        title: title || t('untitledEssay'),
        markup,
      });
      setWorkbenchEntries((prev) => [res.entry, ...prev]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : (err as Error).message);
    } finally {
      setBusyKind(null);
    }
  }, [activeDocId, config, dirty, flushSave, lang, markup, requireNormReady, t, title]);

  const handleSummonWorkbench = useCallback(
    (blockId: string, preferredTab?: 'deduction' | 'research', autoRunIfEmpty = false) => {
      const target = markup.blocks.find((b) => b.id === blockId) ?? null;
      const nextTab = preferredTab ?? defaultTabForBlock(target);
      setFocusedBlockId(blockId);
      setWorkbenchOpen(true);
      setWorkbenchTab(nextTab);

      if (!autoRunIfEmpty || !target || !target.text.trim() || busyKind !== null) return;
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
    [busyKind, markup.blocks, runDeduceForBlock, runResearchForBlock, workbenchEntries],
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') {
        if (workbenchOpen) setWorkbenchOpen(false);
        return;
      }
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
  }, [anchoredBlock, workbenchOpen, workbenchTab]);

  const handleUpdateBlockText = (blockId: string, nextText: string) => {
    setMarkup((prev) => ({
      ...prev,
      blocks: prev.blocks.map((b) =>
        b.id === blockId ? updateBlockTextWithProvenance(b, nextText) : b,
      ),
    }));
    setDirty(true);
  };

  const handleUpdateBlockKind = (blockId: string, kind: BlockKind) => {
    setMarkup((prev) => ({
      ...prev,
      blocks: prev.blocks.map((b) =>
        b.id === blockId ? { ...b, kind, updatedAt: new Date().toISOString() } : b,
      ),
    }));
    setDirty(true);
  };

  const handleUpdateBlockDepth = (blockId: string, depth: BlockDepth) => {
    setMarkup((prev) => ({
      ...prev,
      blocks: prev.blocks.map((b) =>
        b.id === blockId ? { ...b, depth, updatedAt: new Date().toISOString() } : b,
      ),
    }));
    setDirty(true);
  };

  const handleMoveBlock = (blockId: string, direction: 'up' | 'down') => {
    setMarkup((prev) => {
      const idx = prev.blocks.findIndex((b) => b.id === blockId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.blocks.length) return prev;
      const nextBlocks = [...prev.blocks];
      const [moved] = nextBlocks.splice(idx, 1);
      nextBlocks.splice(targetIdx, 0, moved);
      return { ...prev, blocks: nextBlocks };
    });
    setDirty(true);
  };

  const handleInsertBlockBelow = (
    afterBlockId: string,
    kind: BlockKind = 'explanation',
    depth: BlockDepth = 0,
  ): string => {
    const fresh = createHumanBlock(kind, '', depth);
    setMarkup((prev) => {
      const idx = prev.blocks.findIndex((b) => b.id === afterBlockId);
      const nextBlocks = [...prev.blocks];
      nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, fresh);
      return { ...prev, blocks: nextBlocks };
    });
    setFocusedBlockId(fresh.id);
    setDirty(true);
    return fresh.id;
  };

  const handleDeleteBlock = (blockId: string) => {
    setMarkup((prev) => {
      if (prev.blocks.length <= 1) return prev;
      return { ...prev, blocks: prev.blocks.filter((b) => b.id !== blockId) };
    });
    setDirty(true);
  };

  const handleAdoptBatch = (
    items: AdoptBatchItem[],
    workbenchKind: WorkbenchKind,
    targetKind: BlockKind,
  ) => {
    const cleanItems = items.filter((it) => it.text.trim().length > 0);
    if (cleanItems.length === 0) return;

    const targetDepth = resolveAdoptedDepth(anchoredBlock, targetKind);
    const adoptedBlocks = cleanItems.map((it) =>
      createAdoptedAiBlock(it.text.trim(), workbenchKind, targetKind, targetDepth, it.sources),
    );

    setMarkup((prev) => {
      const idx = focusedBlockId ? prev.blocks.findIndex((b) => b.id === focusedBlockId) : -1;
      const nextBlocks = [...prev.blocks];
      nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, ...adoptedBlocks);
      return { ...prev, blocks: nextBlocks };
    });

    const firstId = adoptedBlocks[0].id;
    setFocusedBlockId(firstId);
    flashHighlight(adoptedBlocks.map((b) => b.id));
    setDirty(true);

    if (targetKind === 'hypothesis') {
      setWorkbenchTab('research');
      toast.success(`${adoptedBlocks.length} ${t('adoptedHypothesesBatchToast')}`);
    } else if (targetKind === 'evidence') {
      toast.success(`${adoptedBlocks.length} ${t('adoptedEvidenceBatchToast')}`);
    } else {
      toast.success(t('adoptedToast'));
    }
  };

  const handleAdoptSnippet = (
    text: string,
    workbenchKind: WorkbenchKind,
    targetKind: BlockKind,
    sources?: Citation[],
  ) => {
    handleAdoptBatch([{ text, sources }], workbenchKind, targetKind);
  };

  const handleSaveAsOpen = (text: string) => {
    const openNode = createHumanBlock('open', text.trim(), anchoredBlock?.depth ?? 0);
    setMarkup((prev) => {
      const idx = focusedBlockId ? prev.blocks.findIndex((b) => b.id === focusedBlockId) : -1;
      const nextBlocks = [...prev.blocks];
      nextBlocks.splice(idx === -1 ? nextBlocks.length : idx + 1, 0, openNode);
      return { ...prev, blocks: nextBlocks };
    });
    setFocusedBlockId(openNode.id);
    flashHighlight([openNode.id]);
    setDirty(true);
    toast.success(t('savedAsOpenToast'));
  };

  const handleJumpToBlock = (blockId: string) => {
    if (!markup.blocks.some((b) => b.id === blockId)) return;
    setFocusedBlockId(blockId);
    flashHighlight([blockId]);
  };

  const handleNewEssay = async () => {
    const fresh: ThinkerMarkupV2 = {
      schema: 'thinker-markup/v2',
      blocks: [
        createHumanBlock('question', '', 0),
        createHumanBlock('hypothesis', '', 0),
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
    const sample = createStarterEssay(lang);
    try {
      const res = await createDocumentApi(config.workspaceToken, sample);
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      await queryClient.invalidateQueries({ queryKey: ['style-samples', config.workspaceToken] });
      setActiveDocId(res.document.id);
      setNavOpen(false);
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleDeleteDoc = async (id: string) => {
    if (!window.confirm(t('confirmDelete'))) return;
    try {
      await deleteDocumentApi(config.workspaceToken, id);
      await queryClient.invalidateQueries({ queryKey: ['documents', config.workspaceToken] });
      if (id === activeDocId) {
        const remaining = (docsQuery.data?.items ?? []).filter((d) => d.id !== id);
        setActiveDocId(remaining[0]?.id ?? null);
      }
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const handleSaveConfig = (next: ThinkerLocalConfig) => {
    setConfig(next);
    saveLocalConfig(next);
  };

  const handleSwitchWorkspaceToken = (nextToken: string) => {
    const next = { ...config, workspaceToken: nextToken };
    bootstrappedRef.current = false;
    setActiveDocId(null);
    setConfig(next);
    saveLocalConfig(next);
    void queryClient.invalidateQueries();
    toast.success(t('settingsSaved'));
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
            <span className="text-sm font-semibold tracking-tight">{t('appName')}</span>
          </div>
          <span className="hidden text-xs text-[var(--muted-foreground)] md:inline">·</span>
          <span className="hidden max-w-[260px] truncate text-xs text-[var(--muted-foreground)] md:inline">
            {title || t('untitledEssay')}
          </span>
          <span className="ml-1 hidden text-[11px] text-[var(--muted-foreground)]/80 sm:inline">
            {saveState === 'saving'
              ? t('saving')
              : saveState === 'error'
                ? t('saveFailed')
                : activeDocId
                  ? t('saved')
                  : t('offlineMode')}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant={workbenchOpen && workbenchTab !== 'audit' ? 'default' : 'outline'}
            size="xs"
            onClick={() => {
              if (workbenchOpen && workbenchTab !== 'audit') setWorkbenchOpen(false);
              else {
                setWorkbenchOpen(true);
                setWorkbenchTab(defaultTabForBlock(anchoredBlock));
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

      {/* Main Split: Quiet Proof Canvas + On-Demand Isolated Workbench */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <main className="flex-1 overflow-y-auto">
          <EssayCanvas
            title={title}
            subtitle={subtitle}
            blocks={markup.blocks}
            focusedBlockId={focusedBlockId}
            highlightedBlockIds={highlightedBlockIds}
            scrollTargetBlockId={scrollTargetBlockId}
            workbenchCountByBlock={workbenchCountByBlock}
            onChangeTitle={(v) => {
              setTitle(v);
              setDirty(true);
            }}
            onChangeSubtitle={(v) => {
              setSubtitle(v);
              setDirty(true);
            }}
            onFocusBlock={setFocusedBlockId}
            onUpdateBlockText={handleUpdateBlockText}
            onUpdateBlockKind={handleUpdateBlockKind}
            onUpdateBlockDepth={handleUpdateBlockDepth}
            onMoveBlock={handleMoveBlock}
            onInsertBlockBelow={handleInsertBlockBelow}
            onDeleteBlock={handleDeleteBlock}
            onSummonWorkbench={handleSummonWorkbench}
          />
        </main>

        <WorkbenchDrawer
          open={workbenchOpen}
          activeTab={workbenchTab}
          onChangeTab={setWorkbenchTab}
          onClose={() => setWorkbenchOpen(false)}
          anchoredBlock={anchoredBlock}
          stats={stats}
          entries={workbenchEntries}
          busyKind={busyKind}
          activeModel={config.chatModel}
          onRunResearch={handleRunResearch}
          onRunDeduce={handleRunDeduce}
          onRunDialogue={handleRunDialogue}
          onRunAudit={handleRunAudit}
          onAdoptSnippet={handleAdoptSnippet}
          onAdoptBatch={handleAdoptBatch}
          onSaveAsOpen={handleSaveAsOpen}
          onJumpToBlock={handleJumpToBlock}
        />
      </div>

      {/* Quiet Proof Metrics & Provenance Footer */}
      <footer className="flex h-8 shrink-0 items-center justify-between border-t border-[var(--border)] bg-[var(--background)] px-4 text-[11px] text-[var(--muted-foreground)]">
        <div className="flex items-center gap-3 overflow-x-auto whitespace-nowrap">
          <span className="font-mono">
            {stats.countsByKind.question} {t('kind_question')} · {stats.countsByKind.hypothesis}{' '}
            {t('kind_hypothesis')} · {stats.countsByKind.evidence} {t('kind_evidence')} ·{' '}
            {stats.countsByKind.open} {t('kind_open')}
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
        documents={docsQuery.data?.items ?? []}
        activeDocumentId={activeDocId}
        styleSampleCount={styleQuery.data?.items.length ?? 0}
        normConnected={normConnected}
        onSelectDocument={(id) => setActiveDocId(id)}
        onNewEssay={handleNewEssay}
        onLoadSample={handleLoadSample}
        onDeleteDocument={handleDeleteDoc}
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

      <Dialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        title={t('shortcutsTitle')}
      >
        <div className="space-y-4 text-xs">
          <div className="space-y-2">
            {[
              ['⌘ / Ctrl + K', t('shortcutWorkbench')],
              ['⌘ / Ctrl + Shift + R', t('shortcutResearch')],
              ['⌘ / Ctrl + Shift + D', t('shortcutDeduce')],
              ['⌘ / Ctrl + Shift + S', t('shortcutAudit')],
              ['⌘ / Ctrl + E', t('shortcutExport')],
              ['Tab / Shift + Tab', t('shortcutIndent')],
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
