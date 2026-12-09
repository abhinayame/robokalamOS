import { LANG_NAMES, type Lang } from '../i18n';

/** Phase 48: English / తెలుగు / हिन्दी, for the pages families see. */
export function LangSwitch({ lang, onChange, className }: { lang: Lang; onChange: (l: Lang) => void; className?: string }) {
  return <div className={`rk-lang ${className ?? ''}`} role="group" aria-label="Language / భాష / भाषा">
    {LANG_NAMES.map(([code, name]) => <button key={code} type="button" lang={code} aria-pressed={lang === code} className={lang === code ? 'on' : ''} onClick={() => onChange(code)}>{name}</button>)}
  </div>;
}
