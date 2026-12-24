import React from 'react';
import {
  BookOpen,
  FilePlus2,
  FileText,
  Keyboard,
  KeyRound,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { DocumentSummary } from '../lib/api';
import { formatShortTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { ThinkerLogo } from './ThinkerLogo';
import { Button, cn } from './ui/primitives';

export function NavDrawer({
  open,
  onClose,
  documents,
  hasMoreDocuments,
  loadingMoreDocuments,
  onLoadMoreDocuments,
  activeDocumentId,
  styleSampleCount,
  normConnected,
  onSelectDocument,
  onNewEssay,
  onLoadSample,
  onDeleteDocument,
  onOpenStyle,
  onOpenSettings,
  onOpenShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  documents: DocumentSummary[];
  hasMoreDocuments: boolean;
  loadingMoreDocuments: boolean;
  onLoadMoreDocuments: () => void;
  activeDocumentId: string | null;
  styleSampleCount: number;
  normConnected: boolean;
  onSelectDocument: (id: string) => void;
  onNewEssay: () => void;
  onLoadSample: () => void;
  onDeleteDocument: (id: string) => void;
  onOpenStyle: () => void;
  onOpenSettings: () => void;
  onOpenShortcuts: () => void;
}) {
  const { lang, t } = useI18n();
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex bg-black/35 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="flex h-full w-[280px] flex-col border-r border-[var(--border)] bg-[var(--sidebar)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3.5">
          <div className="flex items-center gap-2.5">
            <ThinkerLogo className="h-7 w-7" />
            <div>
              <div className="text-sm font-semibold leading-none tracking-tight">{t('appName')}</div>
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)] leading-none">
                {t('appSubtitle')}
              </div>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
          {/* Group 1: Single-Essay Workspace */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
              <span>{t('essays')}</span>
              <span>{documents.length}</span>
            </div>
            <div className="flex gap-1.5 px-1">
              <Button size="xs" className="flex-1" onClick={onNewEssay}>
                <FilePlus2 className="h-3.5 w-3.5" />
                {t('newEssay')}
              </Button>
              <Button size="xs" variant="outline" onClick={onLoadSample}>
                <BookOpen className="h-3.5 w-3.5" />
                {t('loadSample')}
              </Button>
            </div>

            <div className="space-y-0.5 pt-1">
              {documents.length === 0 ? (
                <div className="px-2 py-3 text-xs text-[var(--muted-foreground)]">
                  {t('noEssays')}
                </div>
              ) : (
                documents.map((doc) => {
                  const active = doc.id === activeDocumentId;
                  return (
                    <div
                      key={doc.id}
                      className={cn(
                        'group flex items-center justify-between gap-1 rounded-md px-2 py-2 text-xs transition-colors',
                        active
                          ? 'bg-[var(--accent)] font-medium text-[var(--foreground)]'
                          : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]/60 hover:text-[var(--foreground)]',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectDocument(doc.id);
                          onClose();
                        }}
                        className="min-w-0 flex-1 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 shrink-0 opacity-70" />
                          <span className="truncate">{doc.title || t('untitledEssay')}</span>
                        </div>
                        <div className="mt-0.5 pl-5 text-[10px] opacity-70">
                          {doc.charCount} {t('charsCount')} · {formatShortTime(doc.updatedAt, lang)}
                        </div>
                      </button>
                      {documents.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteDocument(doc.id);
                          }}
                          title={t('deleteEssay')}
                          className="rounded p-1 opacity-0 transition-opacity hover:text-[var(--destructive)] group-hover:opacity-100 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
              {hasMoreDocuments && (
                <div className="pt-1.5 px-1">
                  <Button
                    size="xs"
                    variant="outline"
                    className="w-full"
                    disabled={loadingMoreDocuments}
                    onClick={onLoadMoreDocuments}
                  >
                    {loadingMoreDocuments && <Loader2 className="h-3 w-3 animate-spin" />}
                    {loadingMoreDocuments ? t('loadingMoreDocs') : t('loadMoreDocs')}
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Group 2: Cognition & Infrastructure */}
          <div className="space-y-1 border-t border-[var(--border)] pt-3">
            <button
              type="button"
              onClick={() => {
                onOpenStyle();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-xs text-[var(--foreground)] hover:bg-[var(--accent)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5" />
                {t('styleMemory')}
              </span>
              <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                {styleSampleCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenSettings();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-xs text-[var(--foreground)] hover:bg-[var(--accent)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <KeyRound className="h-3.5 w-3.5" />
                {t('settings')}
              </span>
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  normConnected ? 'bg-emerald-500' : 'bg-zinc-400',
                )}
              />
            </button>
            <button
              type="button"
              onClick={() => {
                onOpenShortcuts();
                onClose();
              }}
              className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-xs text-[var(--foreground)] hover:bg-[var(--accent)] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Keyboard className="h-3.5 w-3.5" />
                {t('soulAndShortcuts')}
              </span>
            </button>
          </div>
        </div>

        <div className="border-t border-[var(--border)] px-4 py-3 text-[10px] text-[var(--muted-foreground)] flex items-center justify-between">
          <span>Powered by Norm</span>
          <a
            href="https://github.com/zccz14/thinker"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-[var(--foreground)]"
          >
            Build in Public
          </a>
        </div>
      </aside>
    </div>
  );
}
