import React, { useEffect, useMemo, useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { EN, I18nContext, ZH, type DictKey, type Lang } from './lib/i18n';
import { StudioPage } from './pages/StudioPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

const LANG_KEY = 'thinker.lang.v1';
const THEME_KEY = 'thinker.theme.v1';

export function App() {
  const [lang, setLangState] = useState<Lang>(() => {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'en' || saved === 'zh') return saved;
    } catch {
      // ignore
    }
    return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  });

  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  const setLang = (next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // ignore
    }
  };

  const i18n = useMemo(
    () => ({
      lang,
      setLang,
      t: (key: DictKey) => (lang === 'zh' ? ZH[key] : EN[key]),
    }),
    [lang],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <I18nContext.Provider value={i18n}>
        <HashRouter>
          <Routes>
            <Route
              path="/"
              element={<StudioPage dark={dark} onToggleTheme={() => setDark((d) => !d)} />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </HashRouter>
        <Toaster position="bottom-right" richColors={false} />
      </I18nContext.Provider>
    </QueryClientProvider>
  );
}

export default App;
