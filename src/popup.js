(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    showIndex: true,
    pinned: false,
    compact: false,
    showToolbar: true,
    autoLoadHistory: true,
    instantJump: false,
    hideNativeScrollPill: false,
    responsiveNarrow: true,
  };

  const inputs = Array.from(document.querySelectorAll('input[data-key]'));

  function render(settings) {
    for (const input of inputs) {
      const key = input.dataset.key;
      if (key in settings) {
        input.checked = Boolean(settings[key]);
      }
    }
  }

  chrome.storage.sync.get(DEFAULT_SETTINGS, (result) => {
    render({ ...DEFAULT_SETTINGS, ...(result || {}) });
  });

  for (const input of inputs) {
    input.addEventListener('change', () => {
      const key = input.dataset.key;
      chrome.storage.sync.set({ [key]: input.checked });
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    const partial = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (changes[key]) {
        partial[key] = changes[key].newValue;
      }
    }
    if (Object.keys(partial).length > 0) {
      render(partial);
    }
  });
})();
