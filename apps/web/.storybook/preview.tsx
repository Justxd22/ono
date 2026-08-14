import { useEffect, type PropsWithChildren } from 'react';
import type { Preview } from '@storybook/react-vite';
import '../src/styles.css';
import i18n, { type AppLocale } from '../src/i18n';

function LocaleFrame({ locale, children }: PropsWithChildren<{ locale: AppLocale }>) {
  useEffect(() => {
    void i18n.changeLanguage(locale);
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
  }, [locale]);
  return <div style={{ padding: 24, minHeight: '100vh' }}>{children}</div>;
}

const preview: Preview = {
  globalTypes: {
    locale: {
      description: 'Document locale and writing direction',
      defaultValue: 'en',
      toolbar: {
        icon: 'globe',
        items: [
          { value: 'en', title: 'English' },
          { value: 'ar', title: 'العربية' },
        ],
      },
    },
  },
  decorators: [
    (Story, context) => (
      <LocaleFrame locale={context.globals.locale === 'ar' ? 'ar' : 'en'}>
        <Story />
      </LocaleFrame>
    ),
  ],
  parameters: {
    layout: 'fullscreen',
    backgrounds: { default: 'ono', values: [{ name: 'ono', value: '#07080b' }] },
    a11y: { test: 'error' },
  },
};

export default preview;
