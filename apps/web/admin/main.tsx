import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { ConfirmDialogProvider } from '@/components/ui/confirm-dialog.js';
import {
  FeatureFlagsProvider,
  I18nProvider,
  SellerSessionProvider,
  ThemeProvider,
} from '@/design-system.js';
import '@/design-system.css';
import { registerServiceWorker } from '@/pwa.js';
import { App } from './App.js';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Root element not found');
}

document.documentElement.dataset.albumPlatform = 'browser';

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <ThemeProvider>
        <FeatureFlagsProvider>
          <SellerSessionProvider>
            <ConfirmDialogProvider>
              <App />
            </ConfirmDialogProvider>
          </SellerSessionProvider>
        </FeatureFlagsProvider>
      </ThemeProvider>
    </I18nProvider>
  </StrictMode>,
);

registerServiceWorker();
