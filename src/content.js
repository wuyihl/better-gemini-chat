(() => {
  'use strict';

  // Prevent duplicate injection
  if (window.__BGC_GEMINI_NAV_LOADED__) return;
  window.__BGC_GEMINI_NAV_LOADED__ = true;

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

  const HOST_ID = 'bgc-gemini-nav-host';
  const PAGE_STYLE_ID = 'bgc-gemini-nav-page-style';
  const JUMP_TOP_PADDING = 44;
  const PAGINATION_THRESHOLD = 10; // Gemini lazy-loads 10 turns initially

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    items: [], // [{ el, turnId, text, fullText }]
    activeIndex: -1,
    scroller: null,
    scrollerBound: null,
    expanded: false,
    isHoveringNav: false,
    isHoveringMinimap: false,
    collapseTimer: null,
    scrollSpyLockUntil: 0,
    lockedIndex: -1,
    scrollRafId: 0,
    rescanTimer: null,
    positionRafId: 0,
    lastUrl: location.href,
    resizeObserver: null,
    observedScroller: null,
    mutationObserver: null,
    themeObserver: null,
    pillObserver: null,
    observedPills: new Set(),
    pillRecheckTimer: null,
    pulseTimer: null,
    lastPulsedEl: null,

    // Closed-loop target-locked jump state
    jumpJob: null,

    // History pagination loader state
    historyLoad: {
      active: false,
      manual: false,
      cancelled: false,
      loadedCount: 0,
      token: 0,
    },
    isBootingHistory: false,
    hiddenByNarrow: false,
    minimapHiddenByNarrow: false,
    bootRevealTimer: null,
    autoLoadCheckedUrl: '',
    historyFullyLoadedUrl: '',

    // VS Code-style minimap scrollbar state
    minimapSegments: [], // [{ y, h, index, text }]
    minimapDrawTimer: null,
    minimapLastScrollH: 0,
    minimapLastGeomKey: '',
    lastScrollerBoxW: 0,
    lastScrollerBoxH: 0,
    minimapDrag: null, // { pointerId, grabOffsetY }
  };

  // DOM references inside Shadow DOM
  let hostEl = null;
  let shadowRoot = null;
  let navEl = null;
  let scrollEl = null;
  let listEl = null;
  let toolbarEl = null;
  let counterEl = null;
  let loadBtnEl = null;
  let pinBtnEl = null;
  let minimapEl = null;
  let minimapCanvasEl = null;
  let minimapSliderEl = null;
  let minimapTipEl = null;
  let rowElements = [];

  // ---------------------------------------------------------------------------
  // Page-level minimal style (only for brief pulse highlight on jumped bubble)
  // ---------------------------------------------------------------------------
  function ensurePageStyle() {
    if (document.getElementById(PAGE_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = PAGE_STYLE_ID;
    style.textContent = `
      @keyframes bgc-query-pulse-dark {
        28% {
          background-color: color-mix(
            in srgb,
            var(--gem-sys-color--primary, #a8c7fa) 24%,
            var(--gem-sys-color--surface-container-high, #282a2c)
          );
          filter: brightness(1.06);
        }
      }
      @keyframes bgc-query-pulse-light {
        28% {
          background-color: color-mix(
            in srgb,
            var(--gem-sys-color--primary, #0b57d0) 18%,
            var(--gem-sys-color--surface-container, #e9eef6)
          );
          filter: brightness(0.97);
        }
      }
      .bgc-target-pulse-dark {
        animation: bgc-query-pulse-dark 0.95s cubic-bezier(0.2, 0, 0, 1);
      }
      .bgc-target-pulse-light {
        animation: bgc-query-pulse-light 0.95s cubic-bezier(0.2, 0, 0, 1);
      }

      /* Hide only Gemini's .turn-navigation-pill popup (never touch scrollbar host/track) */
      html[data-bgc-hide-native-pill="true"] .turn-navigation-pill {
        display: none !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }

      /* Mutual exclusion: our right-side nav has higher priority over .turn-navigation-pill */
      html[data-bgc-nav-priority="true"] .turn-navigation-pill {
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }

      /* Replace Gemini's original thin scrollbar when VS Code-style minimap scrollbar is enabled */
      html[data-bgc-minimap="true"] infinite-scroller.chat-history {
        scrollbar-width: none !important;
      }
      html[data-bgc-minimap="true"] infinite-scroller.chat-history::-webkit-scrollbar {
        display: none !important;
        width: 0 !important;
        height: 0 !important;
      }
      html[data-bgc-minimap="true"] .turn-navigation-pill {
        display: none !important;
        opacity: 0 !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      /* When user disables narrow auto-hide, reserve right padding so minimap never covers questions */
      html[data-bgc-minimap="true"][data-bgc-minimap-pad="true"] infinite-scroller.chat-history {
        padding-inline-end: var(--bgc-minimap-pad-w, 48px) !important;
        box-sizing: border-box !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM CSS (Gemini Native Material 3 / Luminous UI + DeepSeek UX)
  // ---------------------------------------------------------------------------
  const SHADOW_STYLES = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      z-index: 950;
      pointer-events: none;
      font-family: 'Google Sans', 'Google Sans Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', Roboto, -apple-system, BlinkMacSystemFont, sans-serif;
      -webkit-font-smoothing: antialiased;
      --bgc-font-family: 'Google Sans', 'Google Sans Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', Roboto, -apple-system, BlinkMacSystemFont, sans-serif;
      --bgc-ease: cubic-bezier(0.2, 0, 0, 1);
      --bgc-row-h: 32px;
      --bgc-panel-w: 272px;
      --bgc-max-h: 56vh;
      --bgc-tick-w-idle: 12px;
      --bgc-tick-w-hover: 18px;
      --bgc-tick-w-active: 22px;
      --bgc-tick-col-w: 32px;
      --bgc-hit-rail-w: 38px;
    }

    /* Dark theme (Gemini Luminous Dark) */
    :host([data-theme="dark"]) {
      --bgc-surface: var(--gem-sys-color--surface-container, var(--bard-color-surface-container, #1e1f20));
      --bgc-surface-elevated: var(--gem-sys-color--surface-container-high, #282a2c);
      --bgc-border: var(--gem-sys-color--outline-variant, rgba(255, 255, 255, 0.1));
      --bgc-shadow: 0 6px 24px rgba(0, 0, 0, 0.45), 0 1px 4px rgba(0, 0, 0, 0.28);
      --bgc-text: var(--gem-sys-color--on-surface, #e3e3e3);
      --bgc-text-muted: var(--gem-sys-color--on-surface-variant, #9aa0a6);
      --bgc-hover-bg: rgba(255, 255, 255, 0.07);
      --bgc-active-bg: rgba(168, 199, 250, 0.14);
      --bgc-accent: var(--gem-sys-color--primary, #a8c7fa);
      --bgc-tick-idle: rgba(227, 227, 227, 0.28);
      --bgc-tick-hover: rgba(227, 227, 227, 0.68);
      --bgc-tick-active: var(--gem-sys-color--primary, #a8c7fa);
      --bgc-scrollbar: rgba(255, 255, 255, 0.18);
      --bgc-scrollbar-hover: rgba(255, 255, 255, 0.34);
    }

    /* Light theme (Gemini Luminous Light) */
    :host([data-theme="light"]) {
      --bgc-surface: var(--gem-sys-color--surface-container-lowest, #ffffff);
      --bgc-surface-elevated: var(--gem-sys-color--surface-container, #f0f4f9);
      --bgc-border: var(--gem-sys-color--outline-variant, rgba(31, 31, 31, 0.1));
      --bgc-shadow: 0 6px 24px rgba(0, 0, 0, 0.1), 0 1px 4px rgba(0, 0, 0, 0.06);
      --bgc-text: var(--gem-sys-color--on-surface, #1f1f1f);
      --bgc-text-muted: var(--gem-sys-color--on-surface-variant, #5f6368);
      --bgc-hover-bg: rgba(31, 31, 31, 0.05);
      --bgc-active-bg: rgba(11, 87, 208, 0.1);
      --bgc-accent: var(--gem-sys-color--primary, #0b57d0);
      --bgc-tick-idle: rgba(31, 31, 31, 0.22);
      --bgc-tick-hover: rgba(31, 31, 31, 0.56);
      --bgc-tick-active: var(--gem-sys-color--primary, #0b57d0);
      --bgc-scrollbar: rgba(31, 31, 31, 0.16);
      --bgc-scrollbar-hover: rgba(31, 31, 31, 0.32);
    }

    :host([data-compact="true"]) {
      --bgc-row-h: 26px;
    }

    :host([data-viewport-tier="medium"]) {
      --bgc-tick-w-idle: 10px;
      --bgc-tick-w-hover: 15px;
      --bgc-tick-w-active: 18px;
      --bgc-tick-col-w: 26px;
      --bgc-hit-rail-w: 32px;
    }

    :host([data-viewport-tier="narrow"]) {
      --bgc-row-h: 26px;
      --bgc-tick-w-idle: 8px;
      --bgc-tick-w-hover: 12px;
      --bgc-tick-w-active: 15px;
      --bgc-tick-col-w: 22px;
      --bgc-hit-rail-w: 26px;
    }

    * {
      box-sizing: border-box;
    }

    @keyframes bgc-spin {
      from { transform: rotate(0deg); }
      to   { transform: rotate(360deg); }
    }

    .bgc-nav {
      position: fixed;
      top: 50%;
      right: 16px;
      transform: translateY(-50%);
      width: var(--bgc-panel-w);
      pointer-events: none;
      opacity: 1;
      transition:
        opacity 220ms var(--bgc-ease),
        transform 220ms var(--bgc-ease),
        width 180ms var(--bgc-ease),
        right 160ms var(--bgc-ease);
      user-select: none;
      font-family: var(--bgc-font-family);
    }

    .bgc-nav.is-hidden {
      opacity: 0;
      visibility: hidden;
      pointer-events: none !important;
    }

    /* Exclusive minimap mode: hide tick rail at rest; open floating card beside minimap on hover */
    :host([data-minimap-active="true"]) .bgc-nav {
      padding-right: 10px;
      width: calc(var(--bgc-panel-w) + 10px);
    }

    :host([data-minimap-active="true"]) .bgc-nav:not(.is-expanded) {
      opacity: 0;
      visibility: hidden;
      pointer-events: none !important;
      transform: translateY(-50%) translateX(8px);
    }

    :host([data-minimap-active="true"]) .bgc-nav.is-expanded {
      opacity: 1;
      visibility: visible;
      pointer-events: auto;
      transform: translateY(-50%) translateX(0);
    }

    :host([data-minimap-active="true"]:not([data-pinned="true"])) .bgc-nav.is-expanded.is-minimap-dragging {
      opacity: var(--bgc-drag-opacity, 0);
      pointer-events: none;
    }

    :host([data-minimap-active="true"]) .bgc-hit-rail,
    :host([data-minimap-active="true"]) .bgc-tick-col {
      display: none;
    }

    :host([data-minimap-active="true"]) .bgc-toolbar-wrap {
      right: 10px;
    }

    :host([data-minimap-active="true"]) .bgc-label-wrap {
      padding-right: 4px;
    }

    /* Yield ticks visually when collapsed and Gemini's .turn-navigation-pill is active,
       while keeping .bgc-hit-rail ready so hovering our nav immediately takes priority */
    .bgc-nav.is-pill-yielding:not(.is-expanded) .bgc-scroll {
      opacity: 0;
    }

    .bgc-nav.is-expanded {
      pointer-events: auto;
    }

    /* Floating mini toolbar above the card (zero vertical shift to rows!) */
    .bgc-toolbar-wrap {
      position: absolute;
      bottom: 100%;
      right: 0;
      padding-bottom: 6px;
      opacity: 0;
      transform: translateY(4px);
      pointer-events: none;
      transition: opacity 220ms var(--bgc-ease), transform 220ms var(--bgc-ease);
    }

    .bgc-nav.is-expanded .bgc-toolbar-wrap,
    .bgc-nav.is-manual-loading .bgc-toolbar-wrap {
      opacity: 1;
      transform: translateY(0);
      pointer-events: auto;
    }

    .bgc-nav[data-show-toolbar="false"]:not(.is-manual-loading) .bgc-toolbar-wrap {
      display: none;
    }

    .bgc-toolbar {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 3px 6px 3px 10px;
      border-radius: 999px;
      background: var(--bgc-surface);
      border: 1px solid var(--bgc-border);
      box-shadow: var(--bgc-shadow);
      color: var(--bgc-text-muted);
      font-size: 11px;
      line-height: 1;
      white-space: nowrap;
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
    }

    .bgc-counter {
      font-variant-numeric: tabular-nums;
      margin-right: 4px;
      color: var(--bgc-text-muted);
      font-weight: 500;
    }

    .bgc-nav.is-loading .bgc-counter {
      color: var(--bgc-accent);
    }

    .bgc-tool-btn {
      appearance: none;
      border: none;
      background: transparent;
      color: var(--bgc-text-muted);
      width: 24px;
      height: 24px;
      border-radius: 999px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      padding: 0;
      transition: background-color 140ms ease, color 140ms ease;
    }

    .bgc-tool-btn:hover {
      background: var(--bgc-hover-bg);
      color: var(--bgc-text);
    }

    .bgc-tool-btn.is-active {
      background: var(--bgc-active-bg);
      color: var(--bgc-accent);
    }

    .bgc-tool-btn.is-spinning svg {
      animation: bgc-spin 0.9s linear infinite;
    }

    .bgc-tool-btn svg {
      width: 14px;
      height: 14px;
      display: block;
    }

    /* Continuous invisible hit rail along the right tick edge (no dead gaps!) */
    .bgc-hit-rail {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      width: var(--bgc-hit-rail-w);
      pointer-events: auto;
      z-index: 0;
    }

    .bgc-nav.is-expanded .bgc-hit-rail {
      pointer-events: none;
    }

    /* Card shell & backdrop (DeepSeek _6ffc3c9 pattern, Gemini surface style) */
    .bgc-card {
      position: relative;
      width: 100%;
    }

    .bgc-backdrop {
      position: absolute;
      inset: 0;
      border-radius: 16px;
      background: var(--bgc-surface);
      border: 1px solid var(--bgc-border);
      box-shadow: var(--bgc-shadow);
      opacity: 0;
      transform: scaleX(0.92);
      transform-origin: right center;
      pointer-events: none;
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      transition:
        opacity 220ms var(--bgc-ease),
        transform 220ms var(--bgc-ease);
    }

    .bgc-nav.is-expanded .bgc-backdrop {
      opacity: 1;
      transform: scaleX(1);
    }

    /* Native scrollbar with constant width so ticks NEVER jump horizontally */
    .bgc-scroll {
      position: relative;
      z-index: 1;
      max-height: var(--bgc-max-h);
      overflow-y: auto;
      overflow-x: hidden;
      padding: 8px 6px 8px 8px;
      overscroll-behavior: contain;
      scrollbar-width: thin;
      scrollbar-color: transparent transparent;
      transition: opacity 150ms var(--bgc-ease);
    }

    .bgc-nav.is-expanded .bgc-scroll {
      scrollbar-color: var(--bgc-scrollbar) transparent;
    }

    .bgc-scroll::-webkit-scrollbar {
      width: 6px;
    }

    .bgc-scroll::-webkit-scrollbar-track {
      background: transparent;
      margin: 10px 0;
    }

    .bgc-scroll::-webkit-scrollbar-thumb {
      background: transparent;
      border-radius: 999px;
    }

    .bgc-nav.is-expanded .bgc-scroll::-webkit-scrollbar-thumb {
      background: var(--bgc-scrollbar);
    }

    .bgc-nav.is-expanded .bgc-scroll::-webkit-scrollbar-thumb:hover {
      background: var(--bgc-scrollbar-hover);
    }

    .bgc-list {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }

    /* Each question row (DeepSeek _81e7b5e: label left + tick right in same row) */
    .bgc-item {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      height: var(--bgc-row-h);
      padding: 0 4px 0 8px;
      border-radius: 10px;
      cursor: pointer;
      pointer-events: none;
      transition: background-color 140ms ease;
    }

    .bgc-nav.is-expanded .bgc-item {
      pointer-events: auto;
    }

    .bgc-nav.is-expanded .bgc-item:hover {
      background: var(--bgc-hover-bg);
    }

    .bgc-nav.is-expanded .bgc-item.is-active {
      background: var(--bgc-active-bg);
    }

    /* Left question text label */
    .bgc-label-wrap {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      padding-right: 10px;
      opacity: 0;
      transform: translateX(6px);
      transition:
        opacity 220ms var(--bgc-ease),
        transform 220ms var(--bgc-ease);
    }

    .bgc-nav.is-expanded .bgc-label-wrap {
      opacity: 1;
      transform: translateX(0);
    }

    .bgc-index {
      flex: 0 0 auto;
      min-width: 18px;
      font-size: 11px;
      font-variant-numeric: tabular-nums;
      color: var(--bgc-text-muted);
      text-align: right;
      opacity: 0.78;
      transition: color 140ms ease, opacity 140ms ease;
    }

    :host([data-show-index="false"]) .bgc-index {
      display: none;
    }

    .bgc-text {
      flex: 1 1 auto;
      min-width: 0;
      font-size: 13px;
      line-height: 1.35;
      font-weight: 400;
      color: var(--bgc-text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      transition: color 140ms ease;
    }

    :host([data-compact="true"]) .bgc-text,
    :host([data-viewport-tier="narrow"]) .bgc-text {
      font-size: 12px;
    }

    .bgc-item.is-active .bgc-text {
      color: var(--bgc-accent);
      font-weight: 500;
    }

    .bgc-item.is-active .bgc-index {
      color: var(--bgc-accent);
      opacity: 1;
      font-weight: 500;
    }

    /* Right tick rail hit-zone (ALWAYS interactive even when collapsed!) */
    .bgc-tick-col {
      flex: 0 0 var(--bgc-tick-col-w);
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: flex-end;
      padding-right: 4px;
      pointer-events: auto;
      cursor: pointer;
    }

    .bgc-tick {
      width: var(--bgc-tick-w-idle);
      height: 2.5px;
      border-radius: 999px;
      background: var(--bgc-tick-idle);
      transition:
        width 180ms var(--bgc-ease),
        height 180ms var(--bgc-ease),
        background-color 160ms ease;
    }

    .bgc-item:hover .bgc-tick {
      width: var(--bgc-tick-w-hover);
      background: var(--bgc-tick-hover);
    }

    .bgc-item.is-active .bgc-tick {
      width: var(--bgc-tick-w-active);
      height: 3px;
      background: var(--bgc-tick-active);
    }

    /* Keyboard focus ring (Material 3 accessible focus) */
    .bgc-item:focus-visible,
    .bgc-tool-btn:focus-visible {
      outline: 2px solid var(--bgc-accent);
      outline-offset: -2px;
    }

    /* -----------------------------------------------------------------------
     * VS Code-style Minimap Scrollbar
     * ----------------------------------------------------------------------- */
    .bgc-minimap {
      position: fixed;
      top: 8px;
      right: 2px;
      width: 56px;
      height: calc(100vh - 16px);
      border-radius: 10px;
      overflow: hidden;
      pointer-events: auto;
      user-select: none;
      touch-action: none;
      cursor: pointer;
      opacity: 0.88;
      background: rgba(30, 31, 32, 0.34);
      border: 1px solid rgba(255, 255, 255, 0.06);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      transition:
        opacity 200ms var(--bgc-ease),
        background-color 180ms ease,
        width 180ms var(--bgc-ease);
    }

    :host([data-theme="light"]) .bgc-minimap {
      background: rgba(240, 244, 249, 0.62);
      border: 1px solid rgba(31, 31, 31, 0.08);
    }

    .bgc-minimap:hover,
    .bgc-minimap.is-dragging {
      opacity: 1;
      background: rgba(30, 31, 32, 0.68);
    }

    :host([data-theme="light"]) .bgc-minimap:hover,
    :host([data-theme="light"]) .bgc-minimap.is-dragging {
      background: rgba(248, 250, 253, 0.92);
    }

    .bgc-minimap.is-hidden {
      opacity: 0;
      visibility: hidden;
      pointer-events: none !important;
    }

    .bgc-minimap-canvas {
      display: block;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }

    .bgc-minimap-slider {
      position: absolute;
      top: 0;
      left: 2px;
      right: 2px;
      height: 48px;
      border-radius: 6px;
      background: rgba(255, 255, 255, 0.12);
      border: 1px solid rgba(255, 255, 255, 0.22);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25);
      pointer-events: none;
      will-change: transform, height;
      transition: background-color 140ms ease, border-color 140ms ease;
    }

    :host([data-theme="light"]) .bgc-minimap-slider {
      background: rgba(11, 87, 208, 0.1);
      border: 1px solid rgba(11, 87, 208, 0.24);
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
    }

    .bgc-minimap:hover .bgc-minimap-slider {
      background: rgba(255, 255, 255, 0.18);
      border-color: rgba(168, 199, 250, 0.45);
    }

    :host([data-theme="light"]) .bgc-minimap:hover .bgc-minimap-slider {
      background: rgba(11, 87, 208, 0.15);
      border-color: rgba(11, 87, 208, 0.36);
    }

    .bgc-minimap.is-dragging .bgc-minimap-slider {
      background: rgba(168, 199, 250, 0.24);
      border-color: rgba(168, 199, 250, 0.65);
    }

    :host([data-theme="light"]) .bgc-minimap.is-dragging .bgc-minimap-slider {
      background: rgba(11, 87, 208, 0.2);
      border-color: rgba(11, 87, 208, 0.52);
    }

    .bgc-minimap-tip {
      position: fixed;
      top: 0;
      right: 72px;
      max-width: 240px;
      padding: 5px 10px;
      border-radius: 10px;
      background: var(--bgc-surface);
      border: 1px solid var(--bgc-border);
      box-shadow: var(--bgc-shadow);
      color: var(--bgc-text);
      font-size: 12px;
      line-height: 1.35;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      opacity: 0;
      transform: translateY(-50%) translateX(4px);
      transition: opacity 130ms var(--bgc-ease), transform 130ms var(--bgc-ease);
      z-index: 960;
    }

    .bgc-minimap-tip.is-visible {
      opacity: 1;
      transform: translateY(-50%) translateX(0);
    }

    :host([data-hide-scroll-tip="true"]) .bgc-minimap-tip {
      display: none !important;
    }
  `;

  // ---------------------------------------------------------------------------
  // Theme Detection (Gemini dark-theme / light-theme)
  // ---------------------------------------------------------------------------
  function detectDarkTheme() {
    const body = document.body;
    const root = document.documentElement;
    if (body) {
      if (body.classList.contains('dark-theme') || body.classList.contains('dark')) {
        return true;
      }
      if (body.classList.contains('light-theme') || body.classList.contains('light')) {
        return false;
      }
    }
    if (root) {
      if (root.classList.contains('dark-theme') || root.getAttribute('data-theme') === 'dark') {
        return true;
      }
      if (root.classList.contains('light-theme') || root.getAttribute('data-theme') === 'light') {
        return false;
      }
    }

    const probe = document.querySelector('chat-window') || body;
    if (probe) {
      const bg = getComputedStyle(probe).backgroundColor;
      const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
      if (m && (m[4] === undefined || parseFloat(m[4]) > 0.1)) {
        const lum = 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3];
        return lum < 128;
      }
    }

    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function applyTheme() {
    if (!hostEl) return;
    const isDark = detectDarkTheme();
    hostEl.setAttribute('data-theme', isDark ? 'dark' : 'light');
    scheduleMinimapDraw(40);
  }

  // ---------------------------------------------------------------------------
  // DOM Discovery: User Queries & Scroll Container
  // ---------------------------------------------------------------------------
  function getQueryElements() {
    let nodes = Array.from(document.querySelectorAll('user-query'));
    if (nodes.length === 0) {
      nodes = Array.from(
        document.querySelectorAll('[data-test-id="user-query"], user-query-content')
      );
    }
    return nodes.filter((el) => {
      if (!el.isConnected) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 || rect.height > 0 || el.offsetParent !== null;
    });
  }

  function getTurnId(userQueryEl) {
    const container = userQueryEl.closest('.conversation-container');
    return (container && (container.id || container.getAttribute('data-turn-nav-id'))) || '';
  }

  function resolveQueryElement(el, turnId) {
    if (el && el.isConnected) return el;
    if (turnId) {
      let container = document.getElementById(turnId);
      if (!container && typeof CSS !== 'undefined' && CSS.escape) {
        container = document.querySelector(`[data-turn-nav-id="${CSS.escape(turnId)}"]`);
      }
      if (container) {
        const q = container.querySelector('user-query, [data-test-id="user-query"], user-query-content');
        if (q && q.isConnected) return q;
      }
    }
    return null;
  }

  function findItemIndexByTarget(el, turnId) {
    for (let i = 0; i < state.items.length; i++) {
      if (el && state.items[i].el === el) return i;
      if (turnId && state.items[i].turnId === turnId) return i;
    }
    return -1;
  }

  function extractTextNodes(rootEl, { ignoreAriaHidden = false } = {}) {
    if (!rootEl) return '';
    const baseSkip = [
      '.cdk-visually-hidden',
      '.screen-reader-user-query-label',
      '.sr-only',
      '.submitted-quote-in-query',
      '.luminous-actions-container',
      'button',
      'mat-icon',
      'gem-icon',
      'svg',
      'textarea',
      'input',
      'script',
      'style',
    ];
    if (ignoreAriaHidden) {
      baseSkip.push('[aria-hidden="true"]');
    }
    const skipSelector = baseSkip.join(', ');

    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        const parent = node.parentElement;
        if (!parent || parent.closest(skipSelector)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const parts = [];
    let current;
    while ((current = walker.nextNode())) {
      parts.push(current.nodeValue.trim());
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function extractQueryText(userQueryEl, index) {
    // 1. Primary: Gemini Luminous puts aria-hidden="true" on .query-text-line
    // while keeping a screen-reader copy in .cdk-visually-hidden. Read the real
    // visible lines without skipping [aria-hidden="true"].
    const textLines = userQueryEl.querySelectorAll('.query-text .query-text-line, .query-text-line');
    if (textLines.length > 0) {
      const joined = Array.from(textLines)
        .map((line) => extractTextNodes(line, { ignoreAriaHidden: false }))
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (joined) return joined;
    }

    // 2. Fallback: .query-text / .user-query-bubble-with-background / .query-content
    // (always excluding .submitted-quote-in-query and screen-reader labels)
    const preferredTargets = [
      '.query-text',
      '.user-query-bubble-with-background',
      '.query-content',
    ];
    for (const sel of preferredTargets) {
      const target = userQueryEl.querySelector(sel);
      if (target) {
        const txt = extractTextNodes(target, { ignoreAriaHidden: false });
        if (txt) return txt;
      }
    }

    // 3. Fallback: screen-reader label ("你说 xxx" / "You said xxx") stripped of prefix
    const srLabel = userQueryEl.querySelector('.screen-reader-user-query-label');
    if (srLabel && srLabel.textContent) {
      const cleaned = srLabel.textContent
        .replace(/^\s*(你说|You said)\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned) return cleaned;
    }

    // 4. General fallback excluding quotes and UI buttons
    const fallback = extractTextNodes(userQueryEl, { ignoreAriaHidden: false });
    if (fallback) return fallback;

    // 5. Attachment / quote-only prompt fallback
    const fileContainer = userQueryEl.querySelector('.file-preview-container');
    if (fileContainer && fileContainer.children.length > 0) {
      const quoteText = fileContainer.querySelector('.submitted-quote-text');
      if (quoteText && quoteText.textContent && quoteText.textContent.trim()) {
        return `[引用] ${quoteText.textContent.replace(/\s+/g, ' ').trim()}`;
      }
      const img = fileContainer.querySelector('img[alt]');
      if (img && img.alt && img.alt.trim()) {
        return `[图片] ${img.alt.trim()}`;
      }
      const fileLabel = extractTextNodes(fileContainer, { ignoreAriaHidden: true });
      if (fileLabel) return `[附件] ${fileLabel}`;
      return '[图片 / 附件]';
    }

    return `问题 ${index + 1}`;
  }

  function findScrollContainer(sampleEl) {
    if (sampleEl && sampleEl.isConnected) {
      // First pass: prefer Gemini's infinite-scroller / chat-history
      let el = sampleEl.parentElement;
      while (el && el !== document.body && el !== document.documentElement) {
        if (
          el.tagName === 'INFINITE-SCROLLER' ||
          el.classList.contains('chat-history')
        ) {
          const oy = getComputedStyle(el).overflowY;
          if (oy === 'scroll' || oy === 'auto' || oy === 'overlay') {
            return el;
          }
        }
        el = el.parentElement;
      }

      // Second pass: any genuinely scrollable ancestor
      el = sampleEl.parentElement;
      while (el && el !== document.body && el !== document.documentElement) {
        const oy = getComputedStyle(el).overflowY;
        if (
          (oy === 'scroll' || oy === 'auto' || oy === 'overlay') &&
          el.scrollHeight > el.clientHeight + 10
        ) {
          return el;
        }
        el = el.parentElement;
      }
    }

    return (
      document.querySelector('infinite-scroller.chat-history') ||
      document.querySelector('#chat-history infinite-scroller') ||
      document.querySelector('infinite-scroller') ||
      null
    );
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Mounting & UI Construction
  // ---------------------------------------------------------------------------
  function createSvgIcon(pathD, viewBox = '0 0 24 24') {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('fill', 'none');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathD);
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  function ensureUI() {
    if (hostEl && hostEl.isConnected) return;

    ensurePageStyle();

    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      document.body.appendChild(hostEl);
    }

    shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: 'open' });
    shadowRoot.textContent = '';

    const styleEl = document.createElement('style');
    styleEl.textContent = SHADOW_STYLES;
    shadowRoot.appendChild(styleEl);

    navEl = document.createElement('aside');
    navEl.className = 'bgc-nav is-hidden';
    navEl.setAttribute('role', 'navigation');
    navEl.setAttribute('aria-label', '问题快速定位导航');

    // Floating mini toolbar (visible when expanded or syncing history)
    const toolbarWrap = document.createElement('div');
    toolbarWrap.className = 'bgc-toolbar-wrap';

    toolbarEl = document.createElement('div');
    toolbarEl.className = 'bgc-toolbar';

    counterEl = document.createElement('span');
    counterEl.className = 'bgc-counter';
    counterEl.textContent = '0 / 0';

    loadBtnEl = document.createElement('button');
    loadBtnEl.type = 'button';
    loadBtnEl.className = 'bgc-tool-btn';
    loadBtnEl.title = '加载全部历史问题';
    loadBtnEl.setAttribute('aria-label', '加载全部历史问题');
    loadBtnEl.appendChild(
      createSvgIcon(
        'M17.65 6.35A7.958 7.958 0 0 0 12 4C7.58 4 4.01 7.58 4.01 12S7.58 20 12 20c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z'
      )
    );
    loadBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.historyLoad.active) {
        cancelHistoryLoad();
      } else {
        loadAllHistory({ manual: true });
      }
    });

    const topBtn = document.createElement('button');
    topBtn.type = 'button';
    topBtn.className = 'bgc-tool-btn';
    topBtn.title = '跳转到第一个问题';
    topBtn.setAttribute('aria-label', '跳转到第一个问题');
    topBtn.appendChild(createSvgIcon('M12 6.41L6.7 11.71L5.29 10.3L12 3.59L18.71 10.3L17.3 11.71L12 6.41ZM5 17H19V19H5V17Z'));
    topBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.items.length > 0) jumpToIndex(0);
    });

    const bottomBtn = document.createElement('button');
    bottomBtn.type = 'button';
    bottomBtn.className = 'bgc-tool-btn';
    bottomBtn.title = '跳转到最新问题';
    bottomBtn.setAttribute('aria-label', '跳转到最新问题');
    bottomBtn.appendChild(createSvgIcon('M12 17.59L17.3 12.29L18.71 13.7L12 20.41L5.29 13.7L6.7 12.29L12 17.59ZM5 5H19V7H5V5Z'));
    bottomBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.items.length > 0) jumpToIndex(state.items.length - 1);
    });

    pinBtnEl = document.createElement('button');
    pinBtnEl.type = 'button';
    pinBtnEl.className = 'bgc-tool-btn';
    pinBtnEl.title = '固定展开 / 取消固定';
    pinBtnEl.setAttribute('aria-label', '固定展开');
    pinBtnEl.appendChild(createSvgIcon('M16 12V4H17V2H7V4H8V12L6 14V16H11.2V22H12.8V16H18V14L16 12ZM8.8 14L10 12.8V4H14V12.8L15.2 14H8.8Z'));
    pinBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePinned();
    });

    toolbarEl.append(counterEl, loadBtnEl, topBtn, bottomBtn, pinBtnEl);
    toolbarWrap.appendChild(toolbarEl);

    // Card + backdrop + continuous hit rail + scrollable list
    const cardEl = document.createElement('div');
    cardEl.className = 'bgc-card';

    const backdropEl = document.createElement('div');
    backdropEl.className = 'bgc-backdrop';

    const hitRailEl = document.createElement('div');
    hitRailEl.className = 'bgc-hit-rail';
    hitRailEl.addEventListener('mouseenter', handleNavEnter);

    scrollEl = document.createElement('div');
    scrollEl.className = 'bgc-scroll';

    listEl = document.createElement('div');
    listEl.className = 'bgc-list';
    listEl.setAttribute('role', 'list');

    scrollEl.appendChild(listEl);
    cardEl.append(backdropEl, hitRailEl, scrollEl);
    navEl.append(toolbarWrap, cardEl);
    shadowRoot.appendChild(navEl);

    // VS Code-style minimap scrollbar
    minimapEl = document.createElement('div');
    minimapEl.className = 'bgc-minimap is-hidden';
    minimapEl.setAttribute('role', 'scrollbar');
    minimapEl.setAttribute('aria-orientation', 'vertical');
    minimapEl.setAttribute('aria-label', '对话缩略图滚动条');

    minimapCanvasEl = document.createElement('canvas');
    minimapCanvasEl.className = 'bgc-minimap-canvas';

    minimapSliderEl = document.createElement('div');
    minimapSliderEl.className = 'bgc-minimap-slider';

    minimapEl.append(minimapCanvasEl, minimapSliderEl);

    minimapTipEl = document.createElement('div');
    minimapTipEl.className = 'bgc-minimap-tip';

    shadowRoot.append(minimapEl, minimapTipEl);

    minimapEl.addEventListener('mouseenter', handleMinimapEnter);
    minimapEl.addEventListener('mouseleave', handleMinimapLeave);
    minimapEl.addEventListener('pointerdown', handleMinimapPointerDown);
    minimapEl.addEventListener('pointermove', handleMinimapPointerMove);
    minimapEl.addEventListener('pointerup', handleMinimapPointerUp);
    minimapEl.addEventListener('pointercancel', handleMinimapPointerUp);
    minimapEl.addEventListener('pointerleave', handleMinimapPointerLeave);
    minimapEl.addEventListener('wheel', handleMinimapWheel, { passive: false });

    navEl.addEventListener('mouseenter', handleNavEnter);
    navEl.addEventListener('mouseleave', handleNavLeave);
    navEl.addEventListener('wheel', handleNavWheel, { passive: false });

    applyTheme();
    applySettingsToUI();
  }

  function normalizeWheelDeltaY(e, scroller) {
    if (e.deltaMode === 1) return e.deltaY * 32;
    if (e.deltaMode === 2) return e.deltaY * (scroller ? scroller.clientHeight : window.innerHeight);
    return e.deltaY;
  }

  function handleNavWheel(e) {
    if (!e.deltaY) return;
    const scroller = state.scroller;
    if (!scroller || !scroller.isConnected) return;

    const deltaY = normalizeWheelDeltaY(e, scroller);

    // Let the nav list scroll itself only when pointer is inside .bgc-scroll
    // and the list still has room to scroll in that direction; otherwise pass
    // the wheel straight through to Gemini's main conversation scroller.
    const inScrollList =
      scrollEl &&
      ((e.composedPath && e.composedPath().includes(scrollEl)) ||
        (e.target && scrollEl.contains(e.target)));

    if (inScrollList && state.expanded) {
      const maxNavScroll = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (maxNavScroll > 2) {
        const canScrollUp = deltaY < 0 && scrollEl.scrollTop > 0;
        const canScrollDown = deltaY > 0 && scrollEl.scrollTop < maxNavScroll - 1;
        if (canScrollUp || canScrollDown) {
          return; // Native scroll on .bgc-scroll handles it
        }
      }
    }

    e.preventDefault();
    if (state.jumpJob) cancelJumpJob();
    if (state.historyLoad.active) cancelHistoryLoad();
    scroller.scrollTop += deltaY;
    updateMinimapSlider();
  }

  function scheduleCollapseCheck() {
    if (state.settings.pinned || state.minimapDrag) return;
    clearTimeout(state.collapseTimer);
    state.collapseTimer = setTimeout(() => {
      if (
        !state.isHoveringNav &&
        !state.isHoveringMinimap &&
        !state.settings.pinned &&
        !state.minimapDrag
      ) {
        setExpanded(false);
      }
    }, 160);
  }

  function handleNavEnter() {
    state.isHoveringNav = true;
    clearTimeout(state.collapseTimer);
    setExpanded(true);
  }

  function handleNavLeave() {
    state.isHoveringNav = false;
    scheduleCollapseCheck();
  }

  function handleMinimapEnter() {
    state.isHoveringMinimap = true;
    clearTimeout(state.collapseTimer);
    if (!state.minimapDrag && isMinimapActive() && state.settings.minimapHoverNav) {
      setExpanded(true);
    }
  }

  function handleMinimapLeave() {
    state.isHoveringMinimap = false;
    scheduleCollapseCheck();
  }

  function isNativePillPopupOpen(pill) {
    if (!pill || !pill.isConnected) return false;
    if (pill.getAttribute('aria-hidden') === 'true') return false;

    const cs = getComputedStyle(pill);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const pillOp = parseFloat(cs.opacity);
    if (Number.isNaN(pillOp) || pillOp <= 0.05) return false;

    // Only treat as popped out when wider than the 6px thumb OR its label content is visible
    const rect = pill.getBoundingClientRect();
    const content = pill.querySelector('.turn-navigation-pill-content');
    const contentVisible = content
      ? parseFloat(getComputedStyle(content).opacity) > 0.05 &&
        getComputedStyle(content).visibility !== 'hidden'
      : false;

    return rect.width > 24 || contentVisible;
  }

  function observeNativePills() {
    if (!state.pillObserver) return;
    const pills = document.querySelectorAll('.turn-navigation-pill');
    // Prune disconnected pills
    for (const oldPill of state.observedPills) {
      if (!oldPill.isConnected) {
        state.observedPills.delete(oldPill);
      }
    }
    for (const pill of pills) {
      if (!state.observedPills.has(pill)) {
        state.observedPills.add(pill);
        state.pillObserver.observe(pill, {
          attributes: true,
          subtree: true,
          attributeFilter: ['style', 'class', 'aria-hidden'],
        });
        pill.addEventListener('transitionend', syncPillMutualExclusion, { passive: true });
      }
    }
  }

  function syncPillMutualExclusion() {
    clearTimeout(state.pillRecheckTimer);
    state.pillRecheckTimer = null;

    const enabled =
      Boolean(state.settings.enabled) && state.items.length > 0 && !state.hiddenByNarrow;
    const hasPriority =
      enabled && (state.expanded || Boolean(state.jumpJob) || state.historyLoad.active);

    if (document.documentElement) {
      if (hasPriority) {
        document.documentElement.setAttribute('data-bgc-nav-priority', 'true');
      } else {
        document.documentElement.removeAttribute('data-bgc-nav-priority');
      }
    }

    if (!navEl) return;

    // Higher priority: when our nav is expanded/active or native pill is permanently hidden, never yield
    if (!enabled || hasPriority || state.settings.hideNativeScrollPill) {
      navEl.classList.remove('is-pill-yielding');
      return;
    }

    const pills = document.querySelectorAll('.turn-navigation-pill');
    let anyPillOpen = false;
    for (const pill of pills) {
      if (isNativePillPopupOpen(pill)) {
        anyPillOpen = true;
        break;
      }
    }
    navEl.classList.toggle('is-pill-yielding', anyPillOpen);

    // Safety re-check while yielding so CSS transitions can never leave nav stuck hidden
    if (anyPillOpen) {
      state.pillRecheckTimer = setTimeout(syncPillMutualExclusion, 350);
    }
  }

  function setExpanded(expanded) {
    state.expanded = Boolean(expanded);
    if (!navEl) return;
    navEl.classList.toggle('is-expanded', state.expanded);
    syncPillMutualExclusion();
  }

  function togglePinned() {
    const nextPinned = !state.settings.pinned;
    state.settings.pinned = nextPinned;
    applySettingsToUI();
    saveSettings({ pinned: nextPinned });
  }

  function updateToolbarStatus() {
    if (!navEl || !counterEl || !loadBtnEl) return;
    const total = state.items.length;
    const loading = state.historyLoad.active;
    const manualLoading = loading && state.historyLoad.manual;

    navEl.classList.toggle('is-loading', loading);
    navEl.classList.toggle('is-manual-loading', manualLoading);
    loadBtnEl.classList.toggle('is-spinning', loading);
    loadBtnEl.classList.toggle('is-active', loading);
    loadBtnEl.title = loading ? '正在加载历史（点击停止）' : '加载全部历史问题';

    if (loading) {
      counterEl.textContent = `加载历史 ${total}`;
    } else {
      const idx = state.activeIndex >= 0 ? state.activeIndex + 1 : 0;
      counterEl.textContent = total > 0 ? `${idx} / ${total}` : '0 / 0';
    }
  }

  function applySettingsToUI() {
    if (!hostEl || !navEl) return;
    const hideScrollTip = Boolean(state.settings.hideNativeScrollPill);
    const rawDragOp = Number(state.settings.minimapDragOpacity);
    const dragOp = Number.isFinite(rawDragOp) ? Math.max(0, Math.min(100, rawDragOp)) : 0;
    hostEl.setAttribute('data-show-index', String(Boolean(state.settings.showIndex)));
    hostEl.setAttribute('data-compact', String(Boolean(state.settings.compact)));
    hostEl.setAttribute('data-pinned', String(Boolean(state.settings.pinned)));
    hostEl.setAttribute('data-hide-scroll-tip', String(hideScrollTip));
    hostEl.style.setProperty('--bgc-drag-opacity', (dragOp / 100).toFixed(2));
    navEl.setAttribute('data-show-toolbar', String(Boolean(state.settings.showToolbar)));
    if (hideScrollTip && minimapTipEl) {
      minimapTipEl.classList.remove('is-visible');
    }
    if (document.documentElement) {
      const shouldHideNativePill = Boolean(state.settings.enabled) && hideScrollTip;
      if (shouldHideNativePill) {
        document.documentElement.setAttribute('data-bgc-hide-native-pill', 'true');
      } else {
        document.documentElement.removeAttribute('data-bgc-hide-native-pill');
      }
    }
    if (pinBtnEl) {
      pinBtnEl.classList.toggle('is-active', Boolean(state.settings.pinned));
      pinBtnEl.title = state.settings.pinned ? '取消固定（改为悬停展开）' : '固定展开面板';
    }
    if (state.settings.pinned) {
      navEl.classList.remove('is-minimap-dragging');
      setExpanded(true);
    } else if (!state.isHoveringNav && (!state.isHoveringMinimap || !state.settings.minimapHoverNav)) {
      setExpanded(false);
    }
    updateVisibility();
    updatePosition();
    syncPillMutualExclusion();
  }

  // ---------------------------------------------------------------------------
  // VS Code-style Minimap Scrollbar (proportional turns + alternating answer colors)
  // ---------------------------------------------------------------------------
  function isMinimapActive() {
    return (
      Boolean(state.settings.enabled) &&
      Boolean(state.settings.minimapScrollbar) &&
      !state.hiddenByNarrow &&
      !state.minimapHiddenByNarrow &&
      !state.isBootingHistory &&
      state.items.length > 0 &&
      Boolean(state.scroller && state.scroller.isConnected)
    );
  }

  function syncMinimapPageAttr(active, reservePadW = 0) {
    const root = document.documentElement;
    if (!root) return;
    if (active) {
      if (root.getAttribute('data-bgc-minimap') !== 'true') {
        root.setAttribute('data-bgc-minimap', 'true');
      }
      if (reservePadW > 0) {
        const px = `${Math.round(reservePadW)}px`;
        if (root.getAttribute('data-bgc-minimap-pad') !== 'true') {
          root.setAttribute('data-bgc-minimap-pad', 'true');
        }
        if (root.style.getPropertyValue('--bgc-minimap-pad-w') !== px) {
          root.style.setProperty('--bgc-minimap-pad-w', px);
        }
      } else {
        if (root.hasAttribute('data-bgc-minimap-pad')) {
          root.removeAttribute('data-bgc-minimap-pad');
        }
        if (root.style.getPropertyValue('--bgc-minimap-pad-w')) {
          root.style.removeProperty('--bgc-minimap-pad-w');
        }
      }
    } else {
      if (root.hasAttribute('data-bgc-minimap')) {
        root.removeAttribute('data-bgc-minimap');
      }
      if (root.hasAttribute('data-bgc-minimap-pad')) {
        root.removeAttribute('data-bgc-minimap-pad');
      }
      if (root.style.getPropertyValue('--bgc-minimap-pad-w')) {
        root.style.removeProperty('--bgc-minimap-pad-w');
      }
    }
  }

  function updateMinimapSlider() {
    if (!minimapEl || !minimapSliderEl) return;
    const scroller = state.scroller;
    if (!scroller || !scroller.isConnected || minimapEl.classList.contains('is-hidden')) return;

    const trackH = minimapEl.clientHeight;
    if (trackH <= 0) return;

    const scrollH = Math.max(1, scroller.scrollHeight);
    const clientH = Math.max(1, scroller.clientHeight);
    const maxScroll = Math.max(0, scrollH - clientH);

    const sliderH =
      maxScroll <= 1
        ? trackH
        : Math.max(24, Math.min(trackH, Math.round((clientH / scrollH) * trackH)));
    const maxSliderTop = Math.max(0, trackH - sliderH);
    const ratio = maxScroll > 0 ? scroller.scrollTop / maxScroll : 0;
    const sliderTop = Math.round(Math.max(0, Math.min(1, ratio)) * maxSliderTop);

    minimapSliderEl.style.height = `${sliderH}px`;
    minimapSliderEl.style.transform = `translateY(${sliderTop}px)`;
  }

  function scheduleMinimapDraw(delay = 140) {
    if (!isMinimapActive()) return;
    clearTimeout(state.minimapDrawTimer);
    state.minimapDrawTimer = setTimeout(renderMinimapCanvas, delay);
  }

  function renderMinimapCanvas() {
    state.minimapDrawTimer = null;
    if (!minimapEl || !minimapCanvasEl) return;
    const scroller = state.scroller;
    if (!isMinimapActive() || !scroller || !scroller.isConnected) {
      state.minimapSegments = [];
      return;
    }

    const cssW = minimapEl.clientWidth;
    const cssH = minimapEl.clientHeight;
    if (cssW <= 0 || cssH <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (minimapCanvasEl.width !== targetW || minimapCanvasEl.height !== targetH) {
      minimapCanvasEl.width = targetW;
      minimapCanvasEl.height = targetH;
    }

    const ctx = minimapCanvasEl.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    const scrollerRect = scroller.getBoundingClientRect();
    const scrollTop = scroller.scrollTop;
    const totalH = Math.max(scroller.scrollHeight, scroller.clientHeight, 1);
    state.minimapLastScrollH = totalH;

    const isDark = detectDarkTheme();
    const palette = isDark
      ? {
          queryFill: 'rgba(232, 234, 237, 0.72)',
          querySoft: 'rgba(232, 234, 237, 0.36)',
          skeleton: 'rgba(255, 255, 255, 0.11)',
          answers: [
            {
              // Even turns: Gemini Blue
              band: 'rgba(138, 180, 248, 0.13)',
              rail: 'rgba(138, 180, 248, 0.88)',
              line: 'rgba(138, 180, 248, 0.58)',
              code: 'rgba(138, 180, 248, 0.26)',
            },
            {
              // Odd turns: Material Emerald / Teal
              band: 'rgba(129, 201, 149, 0.13)',
              rail: 'rgba(129, 201, 149, 0.88)',
              line: 'rgba(129, 201, 149, 0.58)',
              code: 'rgba(129, 201, 149, 0.26)',
            },
          ],
        }
      : {
          queryFill: 'rgba(31, 31, 31, 0.52)',
          querySoft: 'rgba(31, 31, 31, 0.24)',
          skeleton: 'rgba(31, 31, 31, 0.08)',
          answers: [
            {
              // Even turns: Google Blue
              band: 'rgba(26, 115, 232, 0.1)',
              rail: 'rgba(26, 115, 232, 0.82)',
              line: 'rgba(26, 115, 232, 0.5)',
              code: 'rgba(26, 115, 232, 0.22)',
            },
            {
              // Odd turns: Google Teal / Emerald
              band: 'rgba(13, 148, 136, 0.1)',
              rail: 'rgba(13, 148, 136, 0.82)',
              line: 'rgba(13, 148, 136, 0.5)',
              code: 'rgba(13, 148, 136, 0.22)',
            },
          ],
        };

    const padX = 5;
    const innerW = Math.max(8, cssW - padX * 2);
    const toY = (docY) => (docY / totalH) * cssH;

    // 1. Draw unloaded skeleton placeholders if any exist
    const skeletons = getSkeletonTurns(scroller);
    ctx.fillStyle = palette.skeleton;
    for (const sk of skeletons) {
      const r = sk.getBoundingClientRect();
      if (r.height <= 0) continue;
      const y = toY(scrollTop + (r.top - scrollerRect.top));
      const h = Math.max(2, (r.height / totalH) * cssH);
      ctx.fillRect(padX, y + 0.5, innerW, Math.max(1.5, h - 1));
    }

    // 2. Draw each Q&A turn proportionally with alternating answer colors
    const segments = [];
    const widthPattern = [0.88, 0.94, 0.76, 0.91, 0.62, 0.85, 0.92, 0.54];

    for (let i = 0; i < state.items.length; i++) {
      const item = state.items[i];
      const qEl = item.el;
      if (!qEl || !qEl.isConnected) continue;

      const turnContainer = qEl.closest('.conversation-container');
      const rEl = turnContainer ? turnContainer.querySelector('model-response') : null;

      const qRect = qEl.getBoundingClientRect();
      const qDocTop = scrollTop + (qRect.top - scrollerRect.top);
      const qY = toY(qDocTop);
      const qH = Math.max(2.5, (qRect.height / totalH) * cssH);

      let turnTopY = qY;
      let turnBottomY = qY + qH;

      // Draw miniature right-aligned user prompt pill (matches Gemini's right-aligned prompt bubble)
      const qPillW = Math.max(10, Math.min(innerW * 0.68, innerW * (0.34 + Math.min(item.text.length, 60) / 140)));
      const qPillX = cssW - padX - qPillW;
      const qPillH = Math.min(Math.max(2.5, qH), 8);
      ctx.fillStyle = palette.queryFill;
      ctx.fillRect(qPillX, qY + 0.5, qPillW, Math.min(2.5, qPillH));
      if (qPillH > 4.5) {
        ctx.fillStyle = palette.querySoft;
        ctx.fillRect(qPillX + qPillW * 0.2, qY + 4, qPillW * 0.8, 1.5);
      }

      // Draw model-response with alternating turn colors
      if (rEl && rEl.isConnected) {
        const rRect = rEl.getBoundingClientRect();
        if (rRect.height > 0) {
          const rDocTop = scrollTop + (rRect.top - scrollerRect.top);
          const rY = toY(rDocTop);
          const rH = Math.max(3, (rRect.height / totalH) * cssH);
          const color = palette.answers[i % 2];

          turnTopY = Math.min(turnTopY, rY);
          turnBottomY = Math.max(turnBottomY, rY + rH);

          // Tinted turn band + crisp left color accent rail (makes adjacent answers unmistakably distinct)
          ctx.fillStyle = color.band;
          ctx.fillRect(2, rY, cssW - 4, Math.max(2, rH - 1));

          ctx.fillStyle = color.rail;
          ctx.fillRect(2, rY, 2.5, Math.max(2, rH - 1));

          // Draw miniature schematic code blocks & content lines inside response
          const contentX = padX + 2;
          const contentW = Math.max(6, innerW - 2);
          const codeBlocks = rEl.querySelectorAll('pre, code-block');
          const codeRanges = [];
          for (let c = 0; c < Math.min(codeBlocks.length, 10); c++) {
            const cbRect = codeBlocks[c].getBoundingClientRect();
            if (cbRect.height > 12) {
              const cy = toY(scrollTop + (cbRect.top - scrollerRect.top));
              const ch = Math.max(2.5, (cbRect.height / totalH) * cssH);
              codeRanges.push([cy, cy + ch]);
              ctx.fillStyle = color.code;
              ctx.fillRect(contentX, cy, contentW * 0.94, Math.max(2, ch - 0.5));
            }
          }

          if (rH >= 5) {
            ctx.fillStyle = color.line;
            const step = 3.2;
            const endY = rY + rH - 2;
            let lineIdx = i * 3;
            for (let ly = rY + 1.5; ly < endY; ly += step) {
              const inCode = codeRanges.some(([s, e]) => ly >= s && ly <= e);
              const wRatio = inCode
                ? 0.45 + ((lineIdx * 17) % 42) / 100
                : widthPattern[lineIdx % widthPattern.length];
              ctx.fillRect(contentX, ly, Math.max(4, contentW * wRatio), 1.4);
              lineIdx += 1;
            }
          }
        }
      } else if (turnContainer) {
        const tRect = turnContainer.getBoundingClientRect();
        if (tRect.height > qRect.height + 10) {
          const rY = qY + qH + 1;
          const rH = Math.max(3, ((tRect.height - qRect.height) / totalH) * cssH);
          const color = palette.answers[i % 2];
          turnBottomY = Math.max(turnBottomY, rY + rH);
          ctx.fillStyle = color.band;
          ctx.fillRect(2, rY, cssW - 4, Math.max(2, rH - 1));
          ctx.fillStyle = color.rail;
          ctx.fillRect(2, rY, 2.5, Math.max(2, rH - 1));
        }
      }

      segments.push({
        y: turnTopY,
        h: Math.max(6, turnBottomY - turnTopY),
        index: i,
        text: item.text,
      });
    }

    ctx.restore();
    state.minimapSegments = segments;
    updateMinimapSlider();
  }

  function scrubScrollerToMinimapY(clientY, grabOffsetY = null) {
    const scroller = state.scroller;
    if (!scroller || !scroller.isConnected || !minimapEl || !minimapSliderEl) return;

    const mapRect = minimapEl.getBoundingClientRect();
    const trackH = mapRect.height;
    const sliderH = minimapSliderEl.offsetHeight || 24;
    const maxSliderTop = Math.max(1, trackH - sliderH);
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (maxScroll <= 0) return;

    const localY = clientY - mapRect.top;
    const desiredSliderTop =
      grabOffsetY !== null ? localY - grabOffsetY : localY - sliderH / 2;
    const ratio = Math.max(0, Math.min(1, desiredSliderTop / maxSliderTop));

    scroller.scrollTop = Math.round(ratio * maxScroll);
    updateMinimapSlider();
  }

  function updateMinimapHoverTip(clientY) {
    if (!minimapTipEl || !minimapEl) return;
    if (state.settings.hideNativeScrollPill || state.minimapSegments.length === 0) {
      minimapTipEl.classList.remove('is-visible');
      return;
    }
    const mapRect = minimapEl.getBoundingClientRect();
    const localY = clientY - mapRect.top;

    // Find the turn segment containing localY (or nearest)
    let matched = null;
    for (const seg of state.minimapSegments) {
      if (localY >= seg.y - 2 && localY <= seg.y + seg.h + 2) {
        matched = seg;
        break;
      }
    }
    if (!matched) {
      let bestDist = Infinity;
      for (const seg of state.minimapSegments) {
        const mid = seg.y + seg.h / 2;
        const d = Math.abs(localY - mid);
        if (d < bestDist) {
          bestDist = d;
          matched = seg;
        }
      }
    }

    if (!matched) {
      minimapTipEl.classList.remove('is-visible');
      return;
    }

    minimapTipEl.textContent = `#${matched.index + 1} · ${matched.text}`;
    const clampedY = Math.max(mapRect.top + 18, Math.min(mapRect.bottom - 18, clientY));
    minimapTipEl.style.top = `${Math.round(clampedY)}px`;
    minimapTipEl.style.right = `${Math.round(window.innerWidth - mapRect.left + 8)}px`;
    minimapTipEl.classList.add('is-visible');
  }

  function handleMinimapPointerDown(e) {
    if (e.button !== 0 || !minimapEl || !minimapSliderEl) return;
    e.preventDefault();
    e.stopPropagation();

    if (state.jumpJob) cancelJumpJob();
    if (state.historyLoad.active) cancelHistoryLoad();

    const sliderRect = minimapSliderEl.getBoundingClientRect();
    const hitSlider = e.clientY >= sliderRect.top && e.clientY <= sliderRect.bottom;
    const grabOffsetY = hitSlider ? e.clientY - sliderRect.top : sliderRect.height / 2;

    state.minimapDrag = { pointerId: e.pointerId, grabOffsetY };
    minimapEl.classList.add('is-dragging');
    // Keep nav open; only apply drag opacity when panel is not pinned
    clearTimeout(state.collapseTimer);
    if (navEl && !state.settings.pinned) {
      navEl.classList.add('is-minimap-dragging');
    }
    try {
      minimapEl.setPointerCapture(e.pointerId);
    } catch (_) {}

    if (!hitSlider) {
      scrubScrollerToMinimapY(e.clientY, null);
    }
    updateMinimapHoverTip(e.clientY);
  }

  function handleMinimapPointerMove(e) {
    if (state.minimapDrag && state.minimapDrag.pointerId === e.pointerId) {
      scrubScrollerToMinimapY(e.clientY, state.minimapDrag.grabOffsetY);
      updateMinimapHoverTip(e.clientY);
    } else if (!state.expanded && !state.settings.minimapHoverNav) {
      // When hover-to-open nav is disabled, show the lightweight scroll tip on hover (unless tips are hidden)
      updateMinimapHoverTip(e.clientY);
    }
  }

  function handleMinimapPointerUp(e) {
    if (state.minimapDrag && state.minimapDrag.pointerId === e.pointerId) {
      state.minimapDrag = null;
      if (minimapEl) {
        minimapEl.classList.remove('is-dragging');
        try {
          minimapEl.releasePointerCapture(e.pointerId);
        } catch (_) {}
      }
      if (navEl) {
        navEl.classList.remove('is-minimap-dragging');
      }
      if (minimapTipEl) {
        minimapTipEl.classList.remove('is-visible');
      }
      if (!state.isHoveringMinimap && !state.isHoveringNav) {
        scheduleCollapseCheck();
      }
    }
  }

  function handleMinimapPointerLeave() {
    if (!state.minimapDrag && minimapTipEl) {
      minimapTipEl.classList.remove('is-visible');
    }
  }

  function handleMinimapWheel(e) {
    const scroller = state.scroller;
    if (!scroller || !scroller.isConnected) return;
    e.preventDefault();
    if (state.jumpJob) cancelJumpJob();
    if (state.historyLoad.active) cancelHistoryLoad();
    scroller.scrollTop += normalizeWheelDeltaY(e, scroller);
    updateMinimapSlider();
  }

  // ---------------------------------------------------------------------------
  // Positioning (tracks Gemini chat scroller so Canvas / sidebars never overlap)
  // ---------------------------------------------------------------------------
  function schedulePositionUpdate() {
    if (state.positionRafId) return;
    state.positionRafId = requestAnimationFrame(() => {
      state.positionRafId = 0;
      updatePosition();
    });
  }

  function getRightFreeMargin(scroller, scrollerRect) {
    if (!scroller || !scroller.isConnected) {
      return Math.max(0, (scrollerRect.width - 780) / 2);
    }

    // Measure the actual rendered user question bubbles (.user-query-bubble-with-background)
    // rather than .conversation-container (which can span full scroller width in Gemini Luminous).
    // Prefer bubbles near/inside the viewport so content-visibility: auto off-screen turns don't skew.
    const bubbles = Array.from(
      scroller.querySelectorAll('.user-query-bubble-with-background, .query-content')
    );

    let maxVisibleRight = 0;
    let maxAnyRight = 0;

    for (let i = bubbles.length - 1; i >= 0; i--) {
      const el = bubbles[i];
      const r = el.getBoundingClientRect();
      if (r.width <= 10 || r.height <= 10 || r.right <= 0 || r.right > scrollerRect.right + 2) {
        continue;
      }
      // Prefer .user-query-bubble-with-background over wider .query-content wrapper
      if (
        el.classList.contains('query-content') &&
        el.querySelector('.user-query-bubble-with-background')
      ) {
        continue;
      }

      if (r.right > maxAnyRight) {
        maxAnyRight = r.right;
      }
      if (r.bottom >= scrollerRect.top - 240 && r.top <= scrollerRect.bottom + 240) {
        if (r.right > maxVisibleRight) {
          maxVisibleRight = r.right;
        }
      }
    }

    const chosenRight = maxVisibleRight > 0 ? maxVisibleRight : maxAnyRight;
    if (chosenRight > 0) {
      return Math.max(0, scrollerRect.right - chosenRight);
    }

    return Math.max(0, (scrollerRect.width - 780) / 2);
  }

  function updatePosition() {
    if (!navEl || !hostEl) return;
    const viewportW = document.documentElement.clientWidth || window.innerWidth;
    const scroller = state.scroller;
    const hasScroller = Boolean(scroller && scroller.isConnected);
    const rect = hasScroller
      ? scroller.getBoundingClientRect()
      : { top: 0, right: viewportW, width: viewportW, height: window.innerHeight };

    const paneW = rect.width;
    const paneH = rect.height;
    const responsive = Boolean(state.settings.responsiveNarrow);
    const prevHiddenByNarrow = state.hiddenByNarrow;

    let tier = 'normal';
    let panelW = 272;
    let marginGap = 14;

    if (responsive) {
      if (paneW < 560 || paneH < 220) {
        state.hiddenByNarrow = true;
        state.minimapHiddenByNarrow = true;
        hostEl.setAttribute('data-viewport-tier', 'hidden');
        navEl.classList.add('is-hidden');
        if (minimapEl) minimapEl.classList.add('is-hidden');
        if (minimapTipEl) minimapTipEl.classList.remove('is-visible');
        syncMinimapPageAttr(false, 0);
        if (!prevHiddenByNarrow) {
          syncPillMutualExclusion();
        }
        return;
      }

      state.hiddenByNarrow = false;
      if (paneW < 760) {
        tier = 'narrow';
        panelW = Math.round(Math.max(176, Math.min(212, paneW * 0.30)));
        marginGap = 6;
      } else if (paneW < 980) {
        tier = 'medium';
        panelW = Math.round(Math.max(216, Math.min(256, paneW * 0.27)));
        marginGap = 10;
      } else {
        tier = 'normal';
        panelW = 272;
        marginGap = 14;
      }
    } else {
      state.hiddenByNarrow = false;
      tier = 'normal';
      panelW = Math.round(Math.max(160, Math.min(272, window.innerWidth - 28)));
      marginGap = paneW < 760 ? 8 : 14;
    }

    hostEl.setAttribute('data-viewport-tier', tier);
    hostEl.style.setProperty('--bgc-panel-w', `${panelW}px`);

    const shouldShow =
      state.settings.enabled && state.items.length > 0 && !state.isBootingHistory;
    navEl.classList.toggle('is-hidden', !shouldShow);

    // Measure actual free right space outside Gemini's chat column so minimap NEVER covers user questions
    const freeRight = hasScroller ? getRightFreeMargin(scroller, rect) : 0;
    const wantsMinimap = shouldShow && Boolean(state.settings.minimapScrollbar) && hasScroller;

    let showMinimap = false;
    let minimapW = 56;
    let reservePadW = 0;

    if (wantsMinimap) {
      if (responsive) {
        // Hysteresis deadband [42px, 66px] (no tick rail beside minimap in exclusive mode!)
        const currentlyShown = Boolean(minimapEl && !minimapEl.classList.contains('is-hidden'));
        const shouldHideMap = currentlyShown ? freeRight < 42 : freeRight < 66;

        if (shouldHideMap) {
          state.minimapHiddenByNarrow = true;
          showMinimap = false;
        } else {
          state.minimapHiddenByNarrow = false;
          showMinimap = true;
          // Use discrete widths derived from invariant paneW so width never jitters
          if (paneW < 920 || freeRight < 96) {
            minimapW = 38;
          } else {
            minimapW = 56;
          }
        }
      } else {
        state.minimapHiddenByNarrow = false;
        showMinimap = true;
        minimapW = paneW < 760 ? 38 : paneW < 980 ? 46 : 56;
        // Derive padding strictly from invariant border-box paneW (never from freeRight!)
        // so adding padding-inline-end can NEVER feed back into its own condition.
        if (paneW < 920) {
          reservePadW = minimapW + 20;
        }
      }
    } else {
      state.minimapHiddenByNarrow = false;
    }

    syncMinimapPageAttr(showMinimap, reservePadW);
    if (showMinimap) {
      hostEl.setAttribute('data-minimap-active', 'true');
    } else {
      hostEl.removeAttribute('data-minimap-active');
    }

    let minimapRightEdge = 0;
    if (minimapEl) {
      minimapEl.classList.toggle('is-hidden', !showMinimap);
      if (showMinimap) {
        const mapRight = Math.round(Math.max(2, viewportW - rect.right + 2));
        const mapTop = Math.round(Math.max(6, rect.top + 8));
        const mapH = Math.round(Math.max(120, rect.height - 16));

        const geomKey = `${minimapW}|${mapRight}|${mapTop}|${mapH}`;
        if (state.minimapLastGeomKey !== geomKey) {
          state.minimapLastGeomKey = geomKey;
          minimapEl.style.width = `${minimapW}px`;
          minimapEl.style.right = `${mapRight}px`;
          minimapEl.style.top = `${mapTop}px`;
          minimapEl.style.height = `${mapH}px`;
          scheduleMinimapDraw(40);
        }

        // Flush with minimap's left edge; .bgc-nav has 10px padding-right as seamless hover bridge
        minimapRightEdge = mapRight + minimapW;
      } else {
        state.minimapLastGeomKey = '';
        if (minimapTipEl) {
          minimapTipEl.classList.remove('is-visible');
        }
      }
    }

    if (prevHiddenByNarrow !== state.hiddenByNarrow) {
      syncPillMutualExclusion();
    }

    const scrollbarW =
      !showMinimap && hasScroller ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
    const rightOffset = showMinimap
      ? minimapRightEdge
      : Math.max(marginGap, viewportW - rect.right + scrollbarW + marginGap);
    const centerY = rect.top + rect.height / 2;
    const maxH = Math.max(120, Math.min(rect.height - 116, window.innerHeight * 0.62));

    navEl.style.right = `${Math.round(rightOffset)}px`;
    navEl.style.top = `${Math.round(centerY)}px`;
    hostEl.style.setProperty('--bgc-max-h', `${Math.round(maxH)}px`);
  }

  function updateVisibility() {
    if (!navEl) return;
    const shouldShow =
      state.settings.enabled &&
      state.items.length > 0 &&
      !state.isBootingHistory &&
      !state.hiddenByNarrow;
    navEl.classList.toggle('is-hidden', !shouldShow);
    if (!shouldShow && minimapEl) {
      minimapEl.classList.add('is-hidden');
      syncMinimapPageAttr(false);
    }
    if (state.settings.enabled && state.items.length > 0 && !state.isBootingHistory) {
      schedulePositionUpdate();
    }
  }

  // ---------------------------------------------------------------------------
  // Rendering & Active Sync
  // ---------------------------------------------------------------------------
  function renderItems() {
    if (!listEl) return;
    listEl.textContent = '';
    rowElements = [];

    const frag = document.createDocumentFragment();
    state.items.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'bgc-item';
      row.setAttribute('role', 'listitem');
      row.setAttribute('tabindex', '0');
      row.dataset.index = String(index);
      row.title = item.fullText;

      const labelWrap = document.createElement('div');
      labelWrap.className = 'bgc-label-wrap';

      const idxSpan = document.createElement('span');
      idxSpan.className = 'bgc-index';
      idxSpan.textContent = String(index + 1);

      const textSpan = document.createElement('span');
      textSpan.className = 'bgc-text';
      textSpan.textContent = item.text;

      labelWrap.append(idxSpan, textSpan);

      const tickCol = document.createElement('div');
      tickCol.className = 'bgc-tick-col';
      tickCol.addEventListener('mouseenter', handleNavEnter);

      const tick = document.createElement('div');
      tick.className = 'bgc-tick';
      tickCol.appendChild(tick);

      row.append(labelWrap, tickCol);

      row.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        jumpToIndex(index);
      });

      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          jumpToIndex(index);
        }
      });

      frag.appendChild(row);
      rowElements.push(row);
    });

    listEl.appendChild(frag);
    updateVisibility();
    applyActiveVisual(state.activeIndex, false);
  }

  function applyActiveVisual(index, shouldScrollNav = true) {
    const total = state.items.length;
    const clamped = total > 0 ? Math.max(0, Math.min(index, total - 1)) : -1;
    state.activeIndex = clamped;

    for (let i = 0; i < rowElements.length; i++) {
      const isAct = i === clamped;
      rowElements[i].classList.toggle('is-active', isAct);
      if (isAct) {
        rowElements[i].setAttribute('aria-current', 'true');
      } else {
        rowElements[i].removeAttribute('aria-current');
      }
    }

    updateToolbarStatus();

    if (shouldScrollNav && !state.isHoveringNav && scrollEl && clamped >= 0 && rowElements[clamped]) {
      keepRowInNavView(rowElements[clamped]);
    }
  }

  function keepRowInNavView(rowEl) {
    if (!scrollEl || scrollEl.scrollHeight <= scrollEl.clientHeight + 4) return;
    const rowTop = rowEl.offsetTop;
    const rowBottom = rowTop + rowEl.offsetHeight;
    const viewTop = scrollEl.scrollTop;
    const viewBottom = viewTop + scrollEl.clientHeight;
    const margin = 36;

    if (rowTop < viewTop + margin) {
      scrollEl.scrollTop = Math.max(0, rowTop - margin);
    } else if (rowBottom > viewBottom - margin) {
      scrollEl.scrollTop = Math.min(
        scrollEl.scrollHeight - scrollEl.clientHeight,
        rowBottom - scrollEl.clientHeight + margin
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Closed-Loop Target-Locked Jump (resilient to lazy prepend & height shifts!)
  // ---------------------------------------------------------------------------
  function pulseTarget(userQueryEl) {
    if (!userQueryEl || !userQueryEl.isConnected) return;
    const bubble =
      userQueryEl.querySelector('.user-query-bubble-with-background') ||
      userQueryEl.querySelector('.query-content') ||
      userQueryEl;

    if (state.lastPulsedEl) {
      state.lastPulsedEl.classList.remove('bgc-target-pulse-dark', 'bgc-target-pulse-light');
    }
    clearTimeout(state.pulseTimer);

    const cls = detectDarkTheme() ? 'bgc-target-pulse-dark' : 'bgc-target-pulse-light';
    void bubble.offsetWidth;
    bubble.classList.add(cls);
    state.lastPulsedEl = bubble;

    state.pulseTimer = setTimeout(() => {
      bubble.classList.remove('bgc-target-pulse-dark', 'bgc-target-pulse-light');
      if (state.lastPulsedEl === bubble) state.lastPulsedEl = null;
    }, 1100);
  }

  function cancelJumpJob() {
    if (!state.jumpJob) return;
    clearTimeout(state.jumpJob.settleTimer);
    clearTimeout(state.jumpJob.deadlineTimer);
    if (state.jumpJob.watchRafId) {
      cancelAnimationFrame(state.jumpJob.watchRafId);
    }
    state.jumpJob = null;
    state.scrollSpyLockUntil = 0;
    state.lockedIndex = -1;
    syncPillMutualExclusion();
  }

  function getJumpTopPadding(scroller) {
    if (scroller && scroller.clientHeight > 0) {
      return Math.round(Math.max(36, Math.min(46, scroller.clientHeight * 0.048)));
    }
    return JUMP_TOP_PADDING;
  }

  function computeTargetScrollTop(scroller, targetEl) {
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const topPad = getJumpTopPadding(scroller);
    const raw = scroller.scrollTop + (targetRect.top - scrollerRect.top) - topPad;
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    return Math.max(0, Math.min(maxScroll, raw));
  }

  function alignJumpTarget(behavior) {
    const job = state.jumpJob;
    if (!job) return false;

    const targetEl = resolveQueryElement(job.el, job.turnId);
    if (!targetEl) {
      cancelJumpJob();
      return false;
    }
    job.el = targetEl;

    // Keep active highlight locked to the element's current index (even after skeleton hydration!)
    const currentIdx = findItemIndexByTarget(targetEl, job.turnId);
    if (currentIdx >= 0) {
      state.lockedIndex = currentIdx;
      if (state.activeIndex !== currentIdx) {
        applyActiveVisual(currentIdx, false);
      }
    }

    const scroller = findScrollContainer(targetEl) || state.scroller;
    if (scroller && scroller.isConnected) {
      bindScroller(scroller);
      job.lastScrollHeight = scroller.scrollHeight;
      const scrollerRect = scroller.getBoundingClientRect();
      const targetRect = targetEl.getBoundingClientRect();
      const desiredTop = scrollerRect.top + getJumpTopPadding(scroller);
      const err = targetRect.top - desiredTop;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

      const clampedBottom = err > 0 && scroller.scrollTop >= maxScroll - 4;
      const clampedTop = err < 0 && scroller.scrollTop <= 2;
      if (Math.abs(err) <= 22 || clampedBottom || clampedTop) {
        return true;
      }

      const nextTop = computeTargetScrollTop(scroller, targetEl);
      if (behavior === 'instant') {
        scroller.scrollTop = nextTop;
      } else {
        scroller.scrollTo({ top: nextTop, behavior: 'smooth' });
      }
      return false;
    }

    targetEl.scrollIntoView({
      behavior: behavior === 'instant' ? 'auto' : 'smooth',
      block: 'start',
    });
    return true;
  }

  function startJumpHeightWatcher(job) {
    // Compensates for Gemini's disable-browser-scroll-anchoring when skeletons
    // above the viewport hydrate and shift scrollHeight during/after a jump!
    function tick() {
      if (state.jumpJob !== job) return;
      const scroller = state.scroller;
      if (scroller && scroller.isConnected) {
        if (job.lastScrollHeight > 0 && scroller.scrollHeight !== job.lastScrollHeight) {
          job.lastScrollHeight = scroller.scrollHeight;
          const targetEl = resolveQueryElement(job.el, job.turnId);
          if (targetEl) {
            const scrollerRect = scroller.getBoundingClientRect();
            const err = targetEl.getBoundingClientRect().top - (scrollerRect.top + getJumpTopPadding(scroller));
            if (Math.abs(err) > 28) {
              scroller.scrollTop = computeTargetScrollTop(scroller, targetEl);
              state.scrollSpyLockUntil = Date.now() + 900;
              scheduleJumpVerify(200);
            }
          }
        }
      }
      job.watchRafId = requestAnimationFrame(tick);
    }
    job.watchRafId = requestAnimationFrame(tick);
  }

  function scheduleJumpVerify(delay = 180) {
    const job = state.jumpJob;
    if (!job) return;
    clearTimeout(job.settleTimer);
    job.settleTimer = setTimeout(() => {
      if (!state.jumpJob || state.jumpJob !== job) return;
      if (job.retries >= job.maxRetries) {
        const el = resolveQueryElement(job.el, job.turnId);
        if (el) pulseTarget(el);
        cancelJumpJob();
        return;
      }

      const retryBehavior = state.settings.instantJump || job.retries >= 2 ? 'instant' : 'smooth';
      const landed = alignJumpTarget(retryBehavior);
      if (landed) {
        if (!job.landedOnce) {
          // Hold brief stabilization window in case skeleton hydration fires right on arrival
          job.landedOnce = true;
          const el = resolveQueryElement(job.el, job.turnId);
          if (el) pulseTarget(el);
          scheduleJumpVerify(state.settings.instantJump ? 180 : 320);
        } else {
          cancelJumpJob();
        }
      } else {
        job.landedOnce = false;
        job.retries += 1;
        state.scrollSpyLockUntil = Date.now() + 900;
        scheduleJumpVerify(state.settings.instantJump ? 120 : 220);
      }
    }, delay);
  }

  function jumpToIndex(index) {
    const item = state.items[index];
    if (!item) return;

    const targetEl = resolveQueryElement(item.el, item.turnId);
    if (!targetEl) return;

    if (state.historyLoad.active) {
      cancelHistoryLoad();
    }
    cancelJumpJob();

    state.lockedIndex = index;
    state.scrollSpyLockUntil = Date.now() + 1400;
    applyActiveVisual(index, false);

    const job = {
      el: targetEl,
      turnId: item.turnId,
      retries: 0,
      maxRetries: 8,
      landedOnce: false,
      lastScrollHeight: 0,
      watchRafId: 0,
      settleTimer: null,
      deadlineTimer: null,
    };
    state.jumpJob = job;
    syncPillMutualExclusion();

    job.deadlineTimer = setTimeout(() => {
      if (state.jumpJob === job) {
        const el = resolveQueryElement(job.el, job.turnId);
        if (el) pulseTarget(el);
        cancelJumpJob();
      }
    }, 3600);

    startJumpHeightWatcher(job);

    const initialBehavior = state.settings.instantJump ? 'instant' : 'smooth';
    const alreadyLanded = alignJumpTarget(initialBehavior);
    if (alreadyLanded || state.settings.instantJump) {
      pulseTarget(targetEl);
      job.landedOnce = true;
      scheduleJumpVerify(state.settings.instantJump ? 140 : 260);
    } else {
      scheduleJumpVerify(260);
    }
  }

  // ---------------------------------------------------------------------------
  // Automatic / One-Click History Loader (skeleton-aware for Gemini long threads)
  // ---------------------------------------------------------------------------
  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getSkeletonTurns(scroller) {
    if (!scroller || !scroller.isConnected) return [];
    return Array.from(scroller.querySelectorAll('.turn-navigation-skeleton-turn'));
  }

  function hasTopLoadingSpinner(scroller) {
    if (!scroller || !scroller.isConnected) return false;
    const scrollerRect = scroller.getBoundingClientRect();
    const spinners = scroller.querySelectorAll(
      'mat-progress-spinner, [role="progressbar"], .loading-history-spinner, [class*="loading-spinner"], .turn-navigation-skeleton-turn[aria-busy="true"]'
    );
    for (const sp of spinners) {
      const r = sp.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > scrollerRect.top - 100 && r.top < scrollerRect.bottom + 100) {
        return true;
      }
    }
    return false;
  }

  function triggerHistoryBatch(scroller, forceTop = false) {
    if (!scroller || !scroller.isConnected) return;
    const skeletons = getSkeletonTurns(scroller);

    // When Gemini renders .turn-navigation-skeleton-turn placeholders above loaded turns,
    // scroll the bottom-most skeleton (closest to loaded turns) into view so Gemini's
    // intersection/scroll loader hydrates the next batch cleanly — just like manual drag-up!
    if (skeletons.length > 0 && !forceTop) {
      const targetSkeleton = skeletons[skeletons.length - 1];
      const scrollerRect = scroller.getBoundingClientRect();
      const skRect = targetSkeleton.getBoundingClientRect();
      const desiredTop =
        scroller.scrollTop + (skRect.top - scrollerRect.top) - Math.round(scroller.clientHeight * 0.25);
      const clampedTop = Math.max(0, desiredTop);

      // Slight approach nudge if already sitting on the exact same scrollTop
      if (Math.abs(scroller.scrollTop - clampedTop) < 30) {
        scroller.scrollTop = Math.min(scroller.scrollHeight - scroller.clientHeight, clampedTop + 160);
        scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      }
      setTimeout(() => {
        if (!scroller.isConnected || !state.historyLoad.active) return;
        scroller.scrollTop = clampedTop;
        scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
        try {
          scroller.dispatchEvent(
            new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true })
          );
        } catch (_) {}
      }, 32);
      return;
    }

    // Fallback (or forceTop): leave top zone and scroll to 0
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    if (scroller.scrollTop < 260 && maxScroll > 260) {
      scroller.scrollTop = Math.min(maxScroll, Math.max(320, Math.round(scroller.clientHeight * 0.45)));
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
    }
    setTimeout(() => {
      if (!scroller.isConnected || !state.historyLoad.active) return;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: false }));
      try {
        scroller.dispatchEvent(
          new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true })
        );
      } catch (_) {}
    }, 32);
  }

  function finishBootConceal() {
    clearTimeout(state.bootRevealTimer);
    state.bootRevealTimer = null;
    if (state.isBootingHistory) {
      state.isBootingHistory = false;
      updateVisibility();
    }
  }

  function cancelHistoryLoad() {
    finishBootConceal();
    if (!state.historyLoad.active) return;
    state.historyLoad.cancelled = true;
    state.historyLoad.active = false;
    state.historyLoad.manual = false;
    state.historyLoad.token += 1;
    syncPillMutualExclusion();
    applyActiveVisual(computeActiveIndex(), true);
  }

  async function loadAllHistory({ manual = false } = {}) {
    if (state.historyLoad.active) return;

    const queryEls = getQueryElements();
    const scroller = findScrollContainer(queryEls[0]) || state.scroller;
    if (!scroller || !scroller.isConnected) return;
    bindScroller(scroller);

    const initialSkeletons = getSkeletonTurns(scroller);
    if (!manual) {
      if (initialSkeletons.length === 0 && queryEls.length < PAGINATION_THRESHOLD) return;
      if (scroller.scrollHeight <= scroller.clientHeight + 60) return;
    }

    const startUrl = location.pathname;
    const token = ++state.historyLoad.token;
    state.historyLoad.active = true;
    state.historyLoad.manual = Boolean(manual);
    state.historyLoad.cancelled = false;
    state.historyLoad.loadedCount = queryEls.length;
    updateToolbarStatus();
    syncPillMutualExclusion();

    const maxScrollBefore = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const wasNearBottom = scroller.scrollTop >= maxScrollBefore - 60;
    const currentIdx = computeActiveIndex();
    const anchorItem = currentIdx >= 0 ? state.items[currentIdx] : null;
    const anchorEl = anchorItem ? anchorItem.el : null;
    const anchorTurnId = anchorItem ? anchorItem.turnId : '';
    const anchorOffset =
      anchorEl && anchorEl.isConnected
        ? anchorEl.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        : JUMP_TOP_PADDING;

    const MAX_BATCHES = 50;
    let batches = 0;

    try {
      while (batches < MAX_BATCHES) {
        if (
          state.historyLoad.cancelled ||
          state.historyLoad.token !== token ||
          location.pathname !== startUrl ||
          !scroller.isConnected
        ) {
          return;
        }

        const beforeEls = getQueryElements();
        const beforeCount = beforeEls.length;
        const beforeFirst = beforeEls[0] || null;
        const beforeSkelCount = getSkeletonTurns(scroller).length;

        triggerHistoryBatch(scroller, false);

        let loadedNewBatch = false;
        let nudgedTop = false;
        const waitStart = Date.now();

        while (true) {
          await sleep(120);
          if (
            state.historyLoad.cancelled ||
            state.historyLoad.token !== token ||
            location.pathname !== startUrl ||
            !scroller.isConnected
          ) {
            return;
          }

          const nowEls = getQueryElements();
          const nowSkelCount = getSkeletonTurns(scroller).length;

          if (
            nowEls.length > beforeCount ||
            (nowEls[0] && nowEls[0] !== beforeFirst) ||
            nowSkelCount < beforeSkelCount
          ) {
            loadedNewBatch = true;
            await sleep(180);
            rescan();
            updateToolbarStatus();
            break;
          }

          const elapsed = Date.now() - waitStart;
          if (!nudgedTop && elapsed >= 500) {
            nudgedTop = true;
            triggerHistoryBatch(scroller, true);
          }

          const busy = nowSkelCount > 0 || hasTopLoadingSpinner(scroller);
          const timeoutMs = busy ? 4200 : 950;
          if (elapsed >= timeoutMs) {
            break;
          }
        }

        const remainingSkels = getSkeletonTurns(scroller).length;
        if (beforeSkelCount > 0 && remainingSkels === 0) {
          state.historyFullyLoadedUrl = startUrl;
          break;
        }

        if (!loadedNewBatch) {
          state.historyFullyLoadedUrl = startUrl;
          break;
        }
        batches += 1;
      }

      // Restore user's original reading position cleanly in a single pass
      if (
        !state.historyLoad.cancelled &&
        state.historyLoad.token === token &&
        location.pathname === startUrl &&
        scroller.isConnected
      ) {
        if (wasNearBottom) {
          scroller.scrollTop = scroller.scrollHeight;
          await sleep(60);
          if (
            scroller.isConnected &&
            !state.historyLoad.cancelled &&
            state.historyLoad.token === token &&
            scroller.scrollTop < scroller.scrollHeight - scroller.clientHeight - 4
          ) {
            scroller.scrollTop = scroller.scrollHeight;
          }
        } else {
          const restoredEl = resolveQueryElement(anchorEl, anchorTurnId);
          if (restoredEl) {
            const diff =
              restoredEl.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top -
              anchorOffset;
            scroller.scrollTop = Math.max(0, scroller.scrollTop + diff);
          }
        }
      }
    } finally {
      if (state.historyLoad.token === token) {
        // Clear active flag BEFORE rescan so activeIndex recalculates to the real latest turn!
        state.historyLoad.active = false;
        state.historyLoad.manual = false;
        finishBootConceal();
        rescan();
        const syncedIdx = computeActiveIndex();
        applyActiveVisual(syncedIdx, true);
        syncPillMutualExclusion();
      }
    }
  }

  function maybeAutoLoadHistory() {
    if (!state.settings.enabled || !state.settings.autoLoadHistory) return;
    const path = location.pathname;
    if (state.autoLoadCheckedUrl === path || state.historyFullyLoadedUrl === path) return;
    if (state.items.length === 0) return;

    const scroller = state.scroller;
    const hasSkeletons = scroller ? getSkeletonTurns(scroller).length > 0 : false;

    if (hasSkeletons || state.items.length >= PAGINATION_THRESHOLD) {
      state.autoLoadCheckedUrl = path;
      // Conceal nav briefly during initial silent sync so it fades in ONCE with full history
      state.isBootingHistory = true;
      updateVisibility();
      clearTimeout(state.bootRevealTimer);
      state.bootRevealTimer = setTimeout(finishBootConceal, 1200);

      setTimeout(() => {
        if (location.pathname === path && !state.historyLoad.active && !state.jumpJob) {
          loadAllHistory({ manual: false });
        } else {
          finishBootConceal();
        }
      }, 60);
    } else {
      setTimeout(() => {
        if (
          location.pathname === path &&
          state.items.length < PAGINATION_THRESHOLD &&
          (!state.scroller || getSkeletonTurns(state.scroller).length === 0)
        ) {
          state.autoLoadCheckedUrl = path;
        }
      }, 2200);
    }
  }

  // ---------------------------------------------------------------------------
  // Scroll-Spy Calculation
  // ---------------------------------------------------------------------------
  function computeActiveIndex() {
    const total = state.items.length;
    if (total === 0) return -1;
    if (total === 1) return 0;

    const scroller = state.scroller;
    if (scroller && scroller.isConnected) {
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (maxScroll <= 10) {
        return total - 1;
      }
      if (scroller.scrollTop <= 12) {
        return 0;
      }
      if (scroller.scrollTop >= maxScroll - 20) {
        return total - 1;
      }

      const scrollerRect = scroller.getBoundingClientRect();
      const topPad = getJumpTopPadding(scroller);
      const anchorY = scrollerRect.top + Math.max(topPad + 56, Math.min(200, scrollerRect.height * 0.28));

      let active = 0;
      for (let i = 0; i < total; i++) {
        const el = state.items[i].el;
        if (!el.isConnected) continue;
        const top = el.getBoundingClientRect().top;
        if (top <= anchorY) {
          active = i;
        } else {
          break;
        }
      }
      return active;
    }

    const anchorY = Math.min(180, window.innerHeight * 0.28);
    let active = 0;
    for (let i = 0; i < total; i++) {
      const top = state.items[i].el.getBoundingClientRect().top;
      if (top <= anchorY) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }

  function onScrollerScroll() {
    updateMinimapSlider();
    if (
      state.scroller &&
      Math.abs(state.scroller.scrollHeight - state.minimapLastScrollH) > 40
    ) {
      scheduleMinimapDraw(180);
    }

    // While closed-loop jump is in progress, postpone settle verification until scrolling pauses
    if (state.jumpJob) {
      scheduleJumpVerify(150);
      return;
    }

    if (state.historyLoad.active) {
      return;
    }

    if (state.scrollRafId) return;
    state.scrollRafId = requestAnimationFrame(() => {
      state.scrollRafId = 0;
      if (Date.now() < state.scrollSpyLockUntil && state.lockedIndex >= 0) {
        return;
      }
      state.lockedIndex = -1;
      const idx = computeActiveIndex();
      if (idx !== state.activeIndex) {
        applyActiveVisual(idx, true);
      }
    });
  }

  function onUserManualScrollIntent(e) {
    // Ignore synthetic events dispatched by our own history loader
    if (e && e.isTrusted === false) return;
    // User manually scrolled/dragged/touched: immediately yield both jump lock & auto-load!
    if (state.jumpJob) {
      cancelJumpJob();
    }
    if (state.historyLoad.active) {
      cancelHistoryLoad();
    }
    if (state.scrollSpyLockUntil > 0) {
      state.scrollSpyLockUntil = 0;
      state.lockedIndex = -1;
    }
  }

  function bindScroller(scroller) {
    if (state.scrollerBound === scroller) return;

    if (state.scrollerBound) {
      state.scrollerBound.removeEventListener('scroll', onScrollerScroll);
      state.scrollerBound.removeEventListener('wheel', onUserManualScrollIntent);
      state.scrollerBound.removeEventListener('touchstart', onUserManualScrollIntent);
      state.scrollerBound.removeEventListener('pointerdown', onUserManualScrollIntent);
    }

    state.scroller = scroller;
    state.scrollerBound = scroller;

    if (scroller) {
      scroller.addEventListener('scroll', onScrollerScroll, { passive: true });
      scroller.addEventListener('wheel', onUserManualScrollIntent, { passive: true });
      scroller.addEventListener('touchstart', onUserManualScrollIntent, { passive: true });
      scroller.addEventListener('pointerdown', onUserManualScrollIntent, { passive: true });
    }

    if (state.resizeObserver) {
      if (state.observedScroller) {
        state.resizeObserver.unobserve(state.observedScroller);
      }
      if (scroller) {
        try {
          // Observe outer border-box so toggling scrollbar/padding NEVER re-triggers ResizeObserver!
          state.resizeObserver.observe(scroller, { box: 'border-box' });
        } catch (_) {
          state.resizeObserver.observe(scroller);
        }
        state.observedScroller = scroller;
      } else {
        state.observedScroller = null;
      }
    }

    schedulePositionUpdate();
  }

  // ---------------------------------------------------------------------------
  // Rescanning & Observers (SPA-safe & streaming-friendly)
  // ---------------------------------------------------------------------------
  function rescan() {
    if (!document.body) return;
    ensureUI();

    const urlChanged = location.href !== state.lastUrl;
    if (urlChanged) {
      state.lastUrl = location.href;
      cancelJumpJob();
      cancelHistoryLoad();
      state.autoLoadCheckedUrl = '';
    }

    const queryEls = getQueryElements();
    const scroller = findScrollContainer(queryEls[0]);
    bindScroller(scroller);

    const prevMap = new Map();
    for (const item of state.items) {
      prevMap.set(item.el, item);
    }

    const nextItems = queryEls.map((el, idx) => {
      const turnId = getTurnId(el);
      const editing = el.querySelector('textarea, input[type="text"]');
      let fullText = extractQueryText(el, idx);
      if (editing && prevMap.has(el) && (!fullText || fullText === `问题 ${idx + 1}`)) {
        fullText = prevMap.get(el).fullText;
      }
      const text = fullText.length > 140 ? `${fullText.slice(0, 140)}…` : fullText;
      return { el, turnId, text, fullText };
    });

    const changed =
      urlChanged ||
      nextItems.length !== state.items.length ||
      nextItems.some(
        (it, i) => it.el !== state.items[i].el || it.text !== state.items[i].text
      );

    if (changed) {
      state.items = nextItems;
      renderItems();
    }

    // If a closed-loop jump is active and Gemini just prepended older turns, re-lock & re-align!
    if (state.jumpJob) {
      const targetIdx = findItemIndexByTarget(state.jumpJob.el, state.jumpJob.turnId);
      if (targetIdx >= 0) {
        state.lockedIndex = targetIdx;
        applyActiveVisual(targetIdx, false);
      }
      if (changed) {
        // Older turns were prepended mid-scroll: immediately re-align to our exact target!
        alignJumpTarget('instant');
        scheduleJumpVerify(180);
      }
    } else if (!state.historyLoad.active) {
      const idx =
        Date.now() < state.scrollSpyLockUntil && state.lockedIndex >= 0
          ? state.lockedIndex
          : computeActiveIndex();
      if (idx !== state.activeIndex || changed) {
        applyActiveVisual(idx, !changed);
      }
    } else {
      updateToolbarStatus();
    }

    updateVisibility();
    schedulePositionUpdate();
    observeNativePills();
    syncPillMutualExclusion();
    scheduleMinimapDraw(120);
    maybeAutoLoadHistory();
  }

  function scheduleRescan(delay = 120) {
    clearTimeout(state.rescanTimer);
    state.rescanTimer = setTimeout(rescan, delay);
  }

  function isMutationRelevant(mutations) {
    if (location.href !== state.lastUrl) return true;
    for (const m of mutations) {
      const target = m.target;
      if (target && (target === hostEl || (target.closest && target.closest(`#${HOST_ID}`)))) {
        continue;
      }
      if (
        target &&
        target.nodeType === Node.ELEMENT_NODE &&
        target.closest &&
        target.closest('model-response, message-content, code-block')
      ) {
        if (!state.minimapDrawTimer && isMinimapActive()) {
          scheduleMinimapDraw(320);
        }
        continue;
      }
      if (
        target &&
        target.nodeType === Node.TEXT_NODE &&
        target.parentElement &&
        target.parentElement.closest &&
        target.parentElement.closest('model-response, message-content, code-block')
      ) {
        continue;
      }

      if (m.type === 'childList') {
        for (const node of m.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (
            node.classList?.contains('turn-navigation-pill') ||
            node.querySelector?.('.turn-navigation-pill')
          ) {
            observeNativePills();
            syncPillMutualExclusion();
          }
          if (
            node.tagName === 'USER-QUERY' ||
            node.tagName === 'INFINITE-SCROLLER' ||
            node.classList?.contains('conversation-container') ||
            node.querySelector?.('user-query')
          ) {
            return true;
          }
        }
        for (const node of m.removedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (
            node.tagName === 'USER-QUERY' ||
            node.tagName === 'INFINITE-SCROLLER' ||
            node.classList?.contains('conversation-container') ||
            node.querySelector?.('user-query')
          ) {
            return true;
          }
        }
      }

      if (target && target.closest && target.closest('user-query')) {
        return true;
      }
    }
    return false;
  }

  function setupObservers() {
    state.resizeObserver = new ResizeObserver(() => {
      const scroller = state.scroller;
      if (scroller && scroller.isConnected) {
        const r = scroller.getBoundingClientRect();
        const bw = Math.round(r.width);
        const bh = Math.round(r.height);
        if (
          Math.abs(bw - state.lastScrollerBoxW) < 2 &&
          Math.abs(bh - state.lastScrollerBoxH) < 2
        ) {
          return;
        }
        state.lastScrollerBoxW = bw;
        state.lastScrollerBoxH = bh;
      }
      schedulePositionUpdate();
    });

    state.mutationObserver = new MutationObserver((mutations) => {
      if (isMutationRelevant(mutations)) {
        scheduleRescan(state.jumpJob ? 30 : 100);
      }
    });

    state.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    state.themeObserver = new MutationObserver(() => {
      applyTheme();
    });

    state.pillObserver = new MutationObserver(() => {
      syncPillMutualExclusion();
    });

    state.themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    state.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    });

    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) {
        mq.addEventListener('change', applyTheme);
      }
    }

    window.addEventListener('resize', schedulePositionUpdate, { passive: true });
    window.addEventListener('popstate', () => scheduleRescan(150));

    // Yield auto-load if user starts typing in Gemini's prompt box
    document.addEventListener(
      'keydown',
      (e) => {
        if (state.historyLoad.active) {
          if (
            e.key === 'PageUp' ||
            e.key === 'PageDown' ||
            e.key === 'Home' ||
            e.key === 'End' ||
            e.key === 'Escape' ||
            (e.target && e.target.isContentEditable)
          ) {
            cancelHistoryLoad();
          }
        }
      },
      { passive: true }
    );

    // Lightweight SPA route watcher
    setInterval(() => {
      if (location.href !== state.lastUrl) {
        scheduleRescan(150);
      } else if (state.items.length === 0 && document.querySelector('user-query')) {
        scheduleRescan(50);
      }
    }, 900);
  }

  // ---------------------------------------------------------------------------
  // Chrome Storage Settings Sync
  // ---------------------------------------------------------------------------
  function saveSettings(partial) {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
      try {
        chrome.storage.sync.set(partial);
      } catch (_) {
        // Ignore storage errors if extension context is invalidated
      }
    }
  }

  function loadSettings(callback) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      callback();
    };

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
      try {
        // Safety fallback so UI always initializes promptly even if storage callback lags
        const fallbackTimer = setTimeout(finish, 300);
        chrome.storage.sync.get(DEFAULT_SETTINGS, (result) => {
          clearTimeout(fallbackTimer);
          state.settings = { ...DEFAULT_SETTINGS, ...(result || {}) };
          if (done) {
            applySettingsToUI();
          } else {
            finish();
          }
        });
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area !== 'sync') return;
          let updated = false;
          for (const key of Object.keys(DEFAULT_SETTINGS)) {
            if (changes[key]) {
              state.settings[key] = changes[key].newValue;
              updated = true;
            }
          }
          if (updated) {
            applySettingsToUI();
          }
        });
        return;
      } catch (_) {
        // Fallback to defaults
      }
    }
    finish();
  }

  // ---------------------------------------------------------------------------
  // Bootstrap
  // ---------------------------------------------------------------------------
  function init() {
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', init, { once: true });
      return;
    }
    loadSettings(() => {
      ensureUI();
      setupObservers();
      rescan();
      setTimeout(rescan, 600);
      setTimeout(rescan, 1800);
    });
  }

  init();
})();
