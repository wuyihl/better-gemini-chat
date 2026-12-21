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
    minimapScrollbar: true,
    minimapHoverNav: true,
    minimapDragOpacity: 0,
  };

  const inputs = Array.from(document.querySelectorAll('input[data-key]'));
  const rangeInputs = Array.from(document.querySelectorAll('input[data-range-key]'));
  const dragOpacityVal = document.getElementById('drag-opacity-val');
  const modeBtns = Array.from(document.querySelectorAll('.seg-btn[data-mode]'));
  const modeDesc = document.getElementById('mode-desc');

  function renderMode(useMinimap) {
    for (const btn of modeBtns) {
      const isSelected = (btn.dataset.mode === 'minimap') === Boolean(useMinimap);
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-checked', String(isSelected));
    }
    if (modeDesc) {
      modeDesc.textContent = useMinimap
        ? '缩略图替换细滚动条，悬停缩略图唤起问题导航'
        : '右侧常态显示极简刻度条，悬停刻度展开问题导航';
    }
  }

  function render(settings) {
    for (const input of inputs) {
      const key = input.dataset.key;
      if (key in settings) {
        input.checked = Boolean(settings[key]);
      }
    }
    if ('minimapScrollbar' in settings) {
      renderMode(settings.minimapScrollbar);
    }
    for (const range of rangeInputs) {
      const key = range.dataset.rangeKey;
      if (key in settings) {
        const val = Math.max(0, Math.min(100, Number(settings[key]) || 0));
        range.value = String(val);
        if (key === 'minimapDragOpacity' && dragOpacityVal) {
          dragOpacityVal.textContent = `${val}%`;
        }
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

  for (const btn of modeBtns) {
    btn.addEventListener('click', () => {
      const useMinimap = btn.dataset.mode === 'minimap';
      renderMode(useMinimap);
      chrome.storage.sync.set({ minimapScrollbar: useMinimap });
    });
  }

  for (const range of rangeInputs) {
    const key = range.dataset.rangeKey;
    let saveTimer = null;
    const commit = () => {
      clearTimeout(saveTimer);
      const val = Math.max(0, Math.min(100, Number(range.value) || 0));
      chrome.storage.sync.set({ [key]: val });
    };
    range.addEventListener('input', () => {
      const val = Math.max(0, Math.min(100, Number(range.value) || 0));
      if (key === 'minimapDragOpacity' && dragOpacityVal) {
        dragOpacityVal.textContent = `${val}%`;
      }
      clearTimeout(saveTimer);
      saveTimer = setTimeout(commit, 120);
    });
    range.addEventListener('change', commit);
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
