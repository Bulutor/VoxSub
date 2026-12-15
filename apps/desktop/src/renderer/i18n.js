import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import zh from './locales/zh.json';
import en from './locales/en.json';
import th from './locales/th.json';

const SUPPORTED = ['zh', 'en', 'th'];
const STORAGE_KEY = 'voxsub.ui-language';

function detectLocale() {
  const query = new URLSearchParams(window.location.search).get('lng');
  if (query && SUPPORTED.includes(query)) return query;
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved && SUPPORTED.includes(saved)) return saved;
  const system = (navigator.language || 'en').toLowerCase();
  if (system.startsWith('zh')) return 'zh';
  if (system.startsWith('th')) return 'th';
  return 'en';
}

i18n.use(initReactI18next).init({
  resources: {
    zh: { translation: zh },
    en: { translation: en },
    th: { translation: th },
  },
  lng: detectLocale(),
  fallbackLng: 'en',
  supportedLngs: SUPPORTED,
  interpolation: { escapeValue: false },
  returnNull: false,
});

i18n.on('languageChanged', (lng) => {
  document.documentElement.lang = lng;
  localStorage.setItem(STORAGE_KEY, lng);
});

document.documentElement.lang = i18n.language;

export default i18n;
