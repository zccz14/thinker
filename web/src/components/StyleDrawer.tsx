import React from 'react';
import { Pin, PinOff, Trash2 } from 'lucide-react';
import type { StyleSampleRecord } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { Badge, Button, Dialog } from './ui/primitives';

export function StyleDialog({
  open,
  onClose,
  samples,
  onTogglePin,
  onDelete,
}: {
  open: boolean;
  onClose: () => void;
  samples: StyleSampleRecord[];
  onTogglePin: (id: string, pinned: boolean) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useI18n();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('styleMemoryTitle')}
      description={t('styleMemoryDesc')}
      maxWidth="max-w-2xl"
    >
      {samples.length === 0 ? (
        <div className="rounded-lg border border-dashed border-[var(--border)] p-6 text-center text-xs leading-relaxed text-[var(--muted-foreground)]">
          {t('styleEmpty')}
        </div>
      ) : (
        <div className="space-y-3">
          {samples.map((s) => (
            <div
              key={s.id}
              className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-3.5 space-y-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {s.pinned && <Badge variant="default">Pinned</Badge>}
                  <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                    {s.blockId}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onTogglePin(s.id, !s.pinned)}
                    title={s.pinned ? t('unpinSample') : t('pinSample')}
                  >
                    {s.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                    {s.pinned ? t('unpinSample') : t('pinSample')}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => onDelete(s.id)}
                    title={t('deleteSample')}
                    className="hover:text-[var(--destructive)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                    {t('aiDraftLabel')}
                  </div>
                  <div className="rounded-md border border-dashed border-[var(--border)] bg-[var(--muted)]/40 p-2.5 leading-relaxed text-[var(--muted-foreground)]">
                    {s.aiText}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10px] font-medium uppercase tracking-wider text-[var(--foreground)]">
                    {t('humanRewriteLabel')}
                  </div>
                  <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-2.5 leading-relaxed">
                    {s.humanText}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Dialog>
  );
}
