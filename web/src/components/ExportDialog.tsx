import React, { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { exportClientMarkdown, type ThinkerMarkupV1 } from '../lib/markup';
import { Button, Dialog, cn } from './ui/primitives';

export function ExportDialog({
  open,
  onClose,
  title,
  subtitle,
  markup,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  markup: ThinkerMarkupV1;
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'markdown' | 'markup'>('markdown');
  const [copied, setCopied] = useState(false);

  const markdown = useMemo(
    () => exportClientMarkdown(title, subtitle, markup),
    [title, subtitle, markup],
  );
  const markupJson = useMemo(
    () => JSON.stringify({ title, subtitle, markup }, null, 2),
    [title, subtitle, markup],
  );

  const activeText = tab === 'markdown' ? markdown : markupJson;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleDownload = () => {
    const safeSlug =
      (title || 'thinker-essay')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5]+/gi, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48) || 'thinker-essay';
    const ext = tab === 'markdown' ? 'md' : 'thinker.json';
    const blob = new Blob([activeText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeSlug}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('exportTitle')}
      description={t('exportDesc')}
      maxWidth="max-w-2xl"
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-md border border-[var(--border)] p-0.5">
            <button
              type="button"
              onClick={() => setTab('markdown')}
              className={cn(
                'rounded px-2.5 py-1 text-xs font-medium cursor-pointer',
                tab === 'markdown'
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              )}
            >
              {t('tabCleanMarkdown')}
            </button>
            <button
              type="button"
              onClick={() => setTab('markup')}
              className={cn(
                'rounded px-2.5 py-1 text-xs font-medium cursor-pointer',
                tab === 'markup'
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              )}
            >
              {t('tabStructuredMarkup')}
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="xs" variant="outline" onClick={handleCopy}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? t('copied') : t('copyAll')}
            </Button>
            <Button size="xs" onClick={handleDownload}>
              <Download className="h-3.5 w-3.5" />
              {t('downloadFile')}
            </Button>
          </div>
        </div>

        <pre className="max-h-[52vh] overflow-auto rounded-lg border border-[var(--border)] bg-[var(--muted)]/50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
          {activeText}
        </pre>
      </div>
    </Dialog>
  );
}
