/**
 * CoverFlip-QR Main Frontend Entrypoint
 *
 * Responsibilities:
 * - file:// protocol hint banner controls
 * - Archival Print Studio (Light) <-> Optical Darkroom (Dark) theme toggle + instant Hamming canvas redraw
 * - IntersectionObserver scroll-spy navigation highlighting
 * - Fault-isolated initialization of Stage, Hamming Lab, Workshop & A4 Print Studio
 * - Sets window.__bootReady = true and exposes read-only window.__coverflipDebug snapshot
 */

import { initHammingViz } from './hamming-viz.js';
import { initPrintView } from './print-view.js';
import { initStageView } from './stage-view.js';
import {
  FALLBACK_ONLINE_PREFIX_A,
  FALLBACK_ONLINE_PREFIX_B,
  buildOnlinePresetConfig,
  copyTextToClipboard,
  showToast,
  store,
} from './state.js';
import { initWorkshopView } from './workshop-view.js';

/**
 * Wire up the `file://` local server warning banner.
 */
function initFileProtocolBanner() {
  const banner = document.getElementById('file-protocol-banner');
  const cmdEl = document.getElementById('file-banner-cmd');
  const copyBtn = document.getElementById('btn-copy-server-cmd');
  const dismissBtn = document.getElementById('btn-dismiss-file-banner');

  if (!banner) return;

  if (window.location.protocol === 'file:') {
    banner.hidden = false;
  }

  // Skip duplicate event bindings if classic inline bootstrap script in index.html already wired controls
  if (banner.dataset.bound === 'true') return;
  banner.dataset.bound = 'true';

  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      copyTextToClipboard(
        cmdEl?.textContent || 'python -m http.server 8080 --bind 0.0.0.0',
        '已复制本地起服命令'
      );
    });
  }

  if (dismissBtn) {
    dismissBtn.addEventListener('click', () => {
      banner.hidden = true;
    });
  }
}

/**
 * Wire up Light / Dark theme switching with aria-pressed sync and live Hamming canvas redraw.
 */
function initThemeToggle() {
  const btn = document.getElementById('btn-theme-toggle');
  const currentTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  store.setTheme(currentTheme, { persist: false });

  const syncButton = (theme) => {
    if (btn) {
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
    }
  };

  syncButton(currentTheme);

  if (btn) {
    btn.addEventListener('click', () => {
      const active = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
      const next = active === 'dark' ? 'light' : 'dark';
      store.setTheme(next, { persist: true });
      syncButton(next);
    });
  }

  // Follow OS scheme change only when user has not saved an explicit override
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onSchemeChange = (e) => {
      try {
        if (localStorage.getItem('coverflip-theme')) return;
      } catch {
        // Ignore storage read failure
      }
      const next = e.matches ? 'dark' : 'light';
      store.setTheme(next, { persist: false });
      syncButton(next);
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onSchemeChange);
    }
  }
}

/**
 * Highlight active top-level section in `#nav-links` during scroll.
 */
function initScrollSpy() {
  const navLinks = Array.from(
    document.querySelectorAll('#nav-links a.nav-link[data-nav-target]')
  );
  if (navLinks.length === 0) return;

  const sections = navLinks
    .map((link) => {
      const id = link.dataset.navTarget;
      const el = id ? document.getElementById(id) : null;
      return el ? { id, el, link } : null;
    })
    .filter(Boolean);

  if (sections.length === 0) return;

  const setActiveNav = (activeId) => {
    for (const item of sections) {
      item.link.classList.toggle('is-active', item.id === activeId);
    }
  };

  setActiveNav(sections[0].id);

  for (const item of sections) {
    item.link.addEventListener('click', () => {
      setActiveNav(item.id);
    });
  }

  if (typeof IntersectionObserver !== 'undefined') {
    const visibleMap = new Map();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          visibleMap.set(entry.target.id, {
            isIntersecting: entry.isIntersecting,
            ratio: entry.intersectionRatio,
            top: entry.boundingClientRect.top,
          });
        }
        let bestId = null;
        let bestScore = -Infinity;
        for (const item of sections) {
          const info = visibleMap.get(item.id);
          if (!info || !info.isIntersecting) continue;
          const score = info.ratio - Math.abs(info.top) * 0.0005;
          if (score > bestScore) {
            bestScore = score;
            bestId = item.id;
          }
        }
        if (bestId) {
          setActiveNav(bestId);
        }
      },
      {
        rootMargin: '-18% 0px -55% 0px',
        threshold: [0, 0.15, 0.35, 0.6],
      }
    );

    for (const item of sections) {
      observer.observe(item.el);
    }
  } else {
    window.addEventListener(
      'scroll',
      () => {
        const y = window.scrollY + 120;
        let activeId = sections[0].id;
        for (const item of sections) {
          if (item.el.offsetTop <= y) {
            activeId = item.id;
          }
        }
        setActiveNav(activeId);
      },
      { passive: true }
    );
  }
}

/**
 * Run a view initializer with isolated error catching so one module never breaks the whole page.
 */
function mountSafe(name, initFn, errors) {
  try {
    return initFn();
  } catch (err) {
    console.error(`[CoverFlip-QR] Module "${name}" failed to initialize:`, err);
    errors.push({ module: name, message: err?.message || String(err) });
    return null;
  }
}

/**
 * Bootstrap CoverFlip-QR application.
 */
function bootApp() {
  window.__bootReady = false;
  const bootErrors = [];

  // 1. Global chrome & theme controls
  mountSafe('fileBanner', initFileProtocolBanner, bootErrors);
  mountSafe('themeToggle', initThemeToggle, bootErrors);
  mountSafe('scrollSpy', initScrollSpy, bootErrors);

  // 2. Solve initial stage preset (online with automatic localhost/file fallback)
  try {
    const onlineCfg = buildOnlinePresetConfig();
    store.solveAndLoadStage({
      prefixA: onlineCfg.prefixA,
      prefixB: onlineCfg.prefixB,
      profileId: onlineCfg.profileId,
      rotation: 0,
      activePreset: 'online',
      localhostFallback: onlineCfg.localhostFallback,
      coverCols: 0,
    });
  } catch (err) {
    console.error('[CoverFlip-QR] Initial preset solve failed, retrying fallback:', err);
    try {
      store.solveAndLoadStage({
        prefixA: FALLBACK_ONLINE_PREFIX_A,
        prefixB: FALLBACK_ONLINE_PREFIX_B,
        profileId: 'v4-l-4col',
        rotation: 0,
        activePreset: 'online',
        localhostFallback: true,
        coverCols: 0,
      });
    } catch (fallbackErr) {
      console.error('[CoverFlip-QR] Fallback solve failed:', fallbackErr);
      bootErrors.push({
        module: 'initialSolve',
        message: fallbackErr?.message || String(fallbackErr),
      });
    }
  }

  // 3. Fault-isolated view initialization
  mountSafe('stageView', initStageView, bootErrors);
  mountSafe('hammingViz', initHammingViz, bootErrors);
  mountSafe('workshopView', initWorkshopView, bootErrors);
  mountSafe('printView', initPrintView, bootErrors);

  // 4. Expose read-only diagnostic snapshot & mark boot ready
  Object.defineProperty(window, '__coverflipDebug', {
    configurable: true,
    enumerable: true,
    get() {
      return store.buildDebugSnapshot();
    },
  });

  if (bootErrors.length === 0 && store.getState().solution) {
    window.__bootReady = true;
  } else {
    showToast('部分模块初始化异常，请检查控制台日志。', 'error', 5000);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootApp, { once: true });
} else {
  bootApp();
}
