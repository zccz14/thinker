import React, { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, fetchNormModelsApi } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ThinkerLocalConfig } from '../lib/workspace';
import { Badge, Button, Dialog, Input, Select } from './ui/primitives';

export function SettingsDialog({
  open,
  onClose,
  config,
  onSaveConfig,
  onSwitchWorkspaceToken,
}: {
  open: boolean;
  onClose: () => void;
  config: ThinkerLocalConfig;
  onSaveConfig: (next: ThinkerLocalConfig) => void;
  onSwitchWorkspaceToken: (nextToken: string) => void;
}) {
  const { t } = useI18n();
  const [normKey, setNormKey] = useState(config.normApiKey);
  const [chatModel, setChatModel] = useState(config.chatModel);
  const [searchModel, setSearchModel] = useState<'' | 'deepseek-search' | 'openai-search'>(
    config.searchModel,
  );
  const [chatModels, setChatModels] = useState<string[]>(config.availableChatModels);
  const [searchModels, setSearchModels] = useState<Array<'deepseek-search' | 'openai-search'>>(
    config.availableSearchModels,
  );
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [importToken, setImportToken] = useState('');

  useEffect(() => {
    if (!open) return;
    setNormKey(config.normApiKey);
    setChatModel(config.chatModel);
    setSearchModel(config.searchModel);
    setChatModels(config.availableChatModels);
    setSearchModels(config.availableSearchModels);
    setVerifyError(null);
    setImportToken('');
  }, [open, config]);

  const handleVerify = async () => {
    const trimmed = normKey.trim();
    if (!trimmed) {
      setVerifyError(t('configureNormFirst'));
      return;
    }
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await fetchNormModelsApi(trimmed);
      setChatModels(res.chatModels);
      setSearchModels(res.searchModels);
      const nextChat =
        chatModel && res.chatModels.includes(chatModel)
          ? chatModel
          : (res.chatModels[0] ?? '');
      const nextSearch =
        searchModel && res.searchModels.includes(searchModel)
          ? searchModel
          : (res.searchModels[0] ?? '');
      setChatModel(nextChat);
      setSearchModel(nextSearch);
      onSaveConfig({
        ...config,
        normApiKey: trimmed,
        chatModel: nextChat,
        searchModel: nextSearch,
        availableChatModels: res.chatModels,
        availableSearchModels: res.searchModels,
      });
      toast.success(
        `${t('normConnected')} (${res.chatModels.length} chat / ${res.searchModels.length} search)`,
      );
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : (err as Error).message;
      setVerifyError(msg);
    } finally {
      setVerifying(false);
    }
  };

  const handleSave = () => {
    onSaveConfig({
      ...config,
      normApiKey: normKey.trim(),
      chatModel: chatModel.trim(),
      searchModel,
      availableChatModels: chatModels,
      availableSearchModels: searchModels,
    });
    toast.success(t('settingsSaved'));
    onClose();
  };

  const copyWorkspaceToken = async () => {
    try {
      await navigator.clipboard.writeText(config.workspaceToken);
      setCopiedToken(true);
      setTimeout(() => setCopiedToken(false), 1600);
    } catch {
      // ignore
    }
  };

  const handleImportToken = () => {
    const cleaned = importToken.trim();
    if (cleaned.length < 24) {
      toast.error('Token must be at least 24 characters');
      return;
    }
    onSwitchWorkspaceToken(cleaned);
    setImportToken('');
    onClose();
  };

  const searchOptions = [
    { value: '', label: t('searchModelAuto') },
    ...searchModels.map((m) => ({ value: m, label: m })),
  ];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('settingsTitle')}
      maxWidth="max-w-lg"
    >
      <div className="space-y-5">
        {/* Norm BYOK section */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-semibold flex items-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5" />
              {t('normKeyLabel')}
            </label>
            <a
              href="https://norm.ntnl.io"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-[var(--muted-foreground)] underline underline-offset-2 hover:text-[var(--foreground)]"
            >
              norm.ntnl.io
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <div className="flex gap-2">
            <Input
              type="password"
              value={normKey}
              onChange={(e) => setNormKey(e.target.value)}
              placeholder={t('normKeyPlaceholder')}
              className="font-mono text-xs"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={verifying || !normKey.trim()}
              onClick={handleVerify}
              className="shrink-0"
            >
              {verifying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              {verifying ? t('verifyingModels') : t('verifyAndFetchModels')}
            </Button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
            {t('normKeyHint')}
          </p>
          {verifyError && (
            <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              {verifyError}
            </div>
          )}
        </div>

        {/* Model Selection */}
        <div className="space-y-3 border-t border-[var(--border)] pt-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t('chatModelLabel')}</label>
            {chatModels.length > 0 ? (
              <Select
                value={chatModel}
                onValueChange={setChatModel}
                options={chatModels.map((m) => ({ value: m, label: m }))}
                placeholder={t('chatModelLabel')}
              />
            ) : (
              <Input
                value={chatModel}
                onChange={(e) => setChatModel(e.target.value)}
                placeholder={t('noModelsYet')}
                className="font-mono text-xs"
              />
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium">{t('searchModelLabel')}</label>
              {searchModels.length > 0 && (
                <Badge variant="secondary">{searchModels.join(' · ')}</Badge>
              )}
            </div>
            <Select
              value={searchModel}
              onValueChange={(v) =>
                setSearchModel(v as '' | 'deepseek-search' | 'openai-search')
              }
              options={searchOptions}
              placeholder={t('searchModelAuto')}
            />
          </div>
        </div>

        {/* Workspace Recovery Token */}
        <div className="space-y-2.5 border-t border-[var(--border)] pt-4">
          <label className="text-xs font-semibold">{t('workspaceTokenLabel')}</label>
          <div className="flex items-center gap-2">
            <Input
              readOnly
              value={config.workspaceToken}
              className="font-mono text-xs text-[var(--muted-foreground)]"
            />
            <Button variant="outline" size="sm" onClick={copyWorkspaceToken}>
              {copiedToken ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedToken ? t('copied') : t('copySnippet')}
            </Button>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--muted-foreground)]">
            {t('workspaceTokenHint')}
          </p>
          <div className="flex items-center gap-2 pt-1">
            <Input
              value={importToken}
              onChange={(e) => setImportToken(e.target.value)}
              placeholder={t('importWorkspaceToken')}
              className="font-mono text-xs"
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={importToken.trim().length < 24}
              onClick={handleImportToken}
              className="shrink-0"
            >
              {t('applyToken')}
            </Button>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button size="sm" onClick={handleSave}>
            {t('saveSettings')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
