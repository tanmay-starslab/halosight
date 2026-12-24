/* HaloSight Documentation Portal — Zero-Dependency Search, TOC, Theme & Copy */
(function () {
  'use strict';

  const THEME_KEY = 'halosight_docs_theme_v1';

  // -------------------------------------------------------------------------
  // 1. Theme Initialization & Toggle (honors ?theme=dark|light, localStorage, OS)
  // -------------------------------------------------------------------------
  const root = document.documentElement;
  const themeBtn = document.getElementById('theme-toggle');
  const themeLabel = document.getElementById('theme-toggle-label');

  function resolveInitialTheme() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qTheme = params.get('theme');
      if (qTheme === 'light' || qTheme === 'dark') {
        return qTheme;
      }
    } catch (_) {
      // ignore URL parsing errors
    }
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch (_) {
      // ignore storage errors
    }
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function applyTheme(theme, persist) {
    root.setAttribute('data-theme', theme);
    if (themeBtn) {
      const next = theme === 'dark' ? 'light' : 'dark';
      themeBtn.setAttribute('aria-label', `Switch to ${next} theme`);
      themeBtn.setAttribute('data-theme-state', theme);
    }
    if (themeLabel) {
      themeLabel.textContent = theme === 'dark' ? 'Light' : 'Dark';
    }
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch (_) {
        // ignore
      }
    }
  }

  applyTheme(resolveInitialTheme(), false);

  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const current = root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
      applyTheme(current === 'dark' ? 'light' : 'dark', true);
    });
  }

  // Close floating docs portal cleanly when embedded inside HaloSight Workbench or Desktop,
  // avoid 404 "/" navigation in standalone UI-less desktop windows, and route external links safely.
  function resolveDocsQueryParams() {
    try {
      return new URLSearchParams(window.location.search);
    } catch (_) {
      return null;
    }
  }

  const docsQueryParams = resolveDocsQueryParams();
  const isEmbeddedDocs = Boolean(window.parent && window.parent !== window);
  const hasDesktopQuery = Boolean(
    docsQueryParams &&
      (docsQueryParams.get('desktop') === '1' || docsQueryParams.get('popout') === '1'),
  );
  const workbenchMeta =
    typeof document.querySelector === 'function'
      ? document.querySelector('meta[name="cgs-workbench-available"]')
      : null;
  const workbenchUnavailable = Boolean(
    workbenchMeta && workbenchMeta.getAttribute('content') === '0',
  );
  const hasTauriRuntime = Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
  const isDesktopHost = hasDesktopQuery || workbenchUnavailable || hasTauriRuntime;
  const isStandaloneDesktop = !isEmbeddedDocs && isDesktopHost;

  document.querySelectorAll('.topbar-actions a[href="/"]').forEach((backLink) => {
    if (isStandaloneDesktop) {
      backLink.hidden = true;
      backLink.setAttribute('aria-hidden', 'true');
      backLink.setAttribute('tabindex', '-1');
    }
    backLink.addEventListener('click', (e) => {
      if (window.parent && window.parent !== window) {
        e.preventDefault();
        window.parent.postMessage({ type: 'cgs-close-docs-portal' }, '*');
        return;
      }
      if (isStandaloneDesktop) {
        e.preventDefault();
        if (typeof window.close === 'function') {
          window.close();
        }
      }
    });
  });

  function externalHttpsHref(rawHref) {
    if (!rawHref || !/^https:/i.test(rawHref)) return null;
    try {
      const parsed = new URL(rawHref);
      const currentOrigin = window.location && window.location.origin;
      if (
        parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password &&
        (!currentOrigin || parsed.origin !== currentOrigin)
      ) {
        return parsed.href;
      }
    } catch (_) {
      // ignore malformed URLs
    }
    return null;
  }

  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || (typeof e.button === 'number' && e.button !== 0)) return;
    const target = e.target;
    const link =
      target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
    if (!link) return;
    const rawHref = link.getAttribute('href') || link.href || '';
    const safeHref = externalHttpsHref(rawHref);
    if (!safeHref) return;

    if (isEmbeddedDocs && isDesktopHost && window.parent && window.parent !== window) {
      e.preventDefault();
      window.parent.postMessage({ type: 'cgs-open-external-url', url: safeHref }, '*');
      return;
    }

    if (isStandaloneDesktop) {
      e.preventDefault();
      if (window.location && typeof window.location.assign === 'function') {
        window.location.assign(safeHref);
      } else if (window.location) {
        window.location.href = safeHref;
      }
    }
  });

  // -------------------------------------------------------------------------
  // 2. Mobile Sidebar Drawer
  // -------------------------------------------------------------------------
  const sidebar = document.getElementById('docs-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const menuBtn = document.getElementById('menu-toggle');
  const mobileSidebarMq = window.matchMedia ? window.matchMedia('(max-width: 900px)') : null;

  function isMobileSidebarViewport() {
    return mobileSidebarMq ? mobileSidebarMq.matches : window.innerWidth <= 900;
  }

  function syncSidebarAccessibility() {
    if (!sidebar) return;
    if (isMobileSidebarViewport()) {
      const isOpen = sidebar.classList.contains('is-open');
      sidebar.inert = !isOpen;
      if (isOpen) {
        sidebar.removeAttribute('aria-hidden');
      } else {
        sidebar.setAttribute('aria-hidden', 'true');
      }
      if (menuBtn) menuBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    } else {
      sidebar.classList.remove('is-open');
      if (backdrop) backdrop.classList.remove('is-open');
      sidebar.inert = false;
      sidebar.removeAttribute('aria-hidden');
      if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function setSidebarOpen(open) {
    if (!sidebar || !backdrop) return;
    const nextOpen = Boolean(open) && isMobileSidebarViewport();
    sidebar.classList.toggle('is-open', nextOpen);
    backdrop.classList.toggle('is-open', nextOpen);
    syncSidebarAccessibility();
  }

  syncSidebarAccessibility();
  if (mobileSidebarMq && mobileSidebarMq.addEventListener) {
    mobileSidebarMq.addEventListener('change', syncSidebarAccessibility);
  } else {
    window.addEventListener('resize', syncSidebarAccessibility);
  }

  if (menuBtn) {
    menuBtn.addEventListener('click', () => {
      const isOpen = sidebar ? sidebar.classList.contains('is-open') : false;
      setSidebarOpen(!isOpen);
    });
  }

  if (backdrop) {
    backdrop.addEventListener('click', () => setSidebarOpen(false));
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sidebar && sidebar.classList.contains('is-open')) {
      setSidebarOpen(false);
      if (menuBtn) menuBtn.focus();
    }
  });

  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      const href = link.getAttribute('href') || '';
      const id = href.slice(1);
      if (id && document.getElementById(id)) {
        e.preventDefault();
        setSidebarOpen(false);
        jumpToTarget(id, {
          skipTocSync: id === 'main-content' || link.classList.contains('skip-link'),
        });
      } else if (link.classList.contains('toc-link')) {
        setSidebarOpen(false);
      }
    });
  });

  // -------------------------------------------------------------------------
  // 3. Copy-Code Buttons for every .code-block
  // -------------------------------------------------------------------------
  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  document.querySelectorAll('.table-wrap').forEach((wrap) => {
    if (!wrap.hasAttribute('tabindex')) {
      wrap.setAttribute('tabindex', '0');
    }
    if (!wrap.hasAttribute('role')) {
      wrap.setAttribute('role', 'region');
    }
    if (!wrap.hasAttribute('aria-label')) {
      wrap.setAttribute('aria-label', 'Scrollable data table');
    }
  });

  document.querySelectorAll('.code-block').forEach((block) => {
    const pre = block.querySelector('pre');
    if (!pre) return;
    const lang = block.getAttribute('data-lang') || 'code';
    if (!pre.hasAttribute('tabindex')) {
      pre.setAttribute('tabindex', '0');
    }
    if (!pre.hasAttribute('role')) {
      pre.setAttribute('role', 'region');
    }
    if (!pre.hasAttribute('aria-label')) {
      pre.setAttribute('aria-label', `${lang} code example`);
    }
    const header = document.createElement('div');
    header.className = 'code-block-header';

    const label = document.createElement('span');
    label.textContent = lang;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'copy-btn';
    btn.textContent = 'Copy';
    btn.setAttribute('aria-label', `Copy ${lang} snippet`);

    btn.addEventListener('click', async () => {
      const codeText = (pre.textContent || '').trim();
      let copied = false;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        try {
          await navigator.clipboard.writeText(codeText);
          copied = true;
        } catch (_) {
          copied = fallbackCopy(codeText);
        }
      } else {
        copied = fallbackCopy(codeText);
      }
      if (copied) {
        btn.textContent = 'Copied';
        btn.classList.add('is-copied');
        window.setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('is-copied');
        }, 1600);
      }
    });

    header.appendChild(label);
    header.appendChild(btn);
    block.insertBefore(header, pre);
  });

  // -------------------------------------------------------------------------
  // 4. Scroll-Spy for Sidebar TOC
  // -------------------------------------------------------------------------
  const tocLinks = Array.from(document.querySelectorAll('.toc-link'));
  const observedTargets = tocLinks
    .map((a) => {
      const id = (a.getAttribute('href') || '').replace(/^#/, '');
      const el = id ? document.getElementById(id) : null;
      return el ? { id, el, link: a } : null;
    })
    .filter(Boolean);

  function setActiveToc(id) {
    tocLinks.forEach((a) => {
      const match = a.getAttribute('href') === `#${id}`;
      a.classList.toggle('is-active', match);
      if (match) {
        a.setAttribute('aria-current', 'location');
      } else {
        a.removeAttribute('aria-current');
      }
    });
  }

  if (window.location && window.location.hash) {
    const initialHashId = window.location.hash.slice(1);
    if (observedTargets.some((t) => t.id === initialHashId)) {
      setActiveToc(initialHashId);
    }
  }

  if (typeof window.IntersectionObserver === 'function' && observedTargets.length > 0) {
    const observer = new window.IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0].target.id) {
          setActiveToc(visible[0].target.id);
        }
      },
      { rootMargin: '-70px 0px -65% 0px', threshold: 0.01 },
    );
    observedTargets.forEach((t) => observer.observe(t.el));
  }

  // -------------------------------------------------------------------------
  // 5. Instant Client-Side Full-Text Search
  // -------------------------------------------------------------------------
  const searchInput = document.getElementById('docs-search');
  const resultsEl = document.getElementById('search-results');
  const searchStatus = document.getElementById('search-status');

  function normalizeSearchText(str) {
    return (str || '')
      .toLowerCase()
      .replace(/[-_./]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function buildSearchIndex() {
    const entries = [];
    const sections = document.querySelectorAll('section.doc-section[id]');
    sections.forEach((sec) => {
      const secHeading = sec.querySelector('h2, h1');
      const secTitle = secHeading ? secHeading.textContent.trim() : sec.id;
      const keywords = sec.getAttribute('data-keywords') || '';

      // Index top-level section intro content only (stop before first subsection h3)
      const directChunks = [];
      for (const el of Array.from(sec.children)) {
        if (el.tagName === 'H3') break;
        directChunks.push(el.textContent || '');
      }
      const directText = directChunks.join(' ').replace(/\s+/g, ' ').trim();

      const combined = `${secTitle} ${keywords} ${directText}`;
      entries.push({
        id: sec.id,
        title: secTitle,
        section: secTitle,
        keywords: keywords.toLowerCase(),
        text: directText,
        textLower: combined.toLowerCase(),
        textNormalized: normalizeSearchText(combined),
      });

      // Index each subsection h3[id] and each word of the word list
      const subHeadings = Array.from(sec.querySelectorAll('h3[id], dt[id]'));
      subHeadings.forEach((h3) => {
        const chunks = [];
        let node = h3.nextElementSibling;
        while (node && node.tagName !== 'H3' && node.tagName !== 'H2' && node.tagName !== 'DT') {
          chunks.push(node.textContent || '');
          node = node.nextElementSibling;
        }
        const subTitle = h3.textContent.trim();
        const subKeywords = h3.tagName === 'DT' ? '' : `${keywords} ${h3.getAttribute('data-keywords') || ''}`.trim();
        const subText = chunks.join(' ').replace(/\s+/g, ' ').trim();
        // A word is found by its name; its definition would crowd out the pages that use other words.
        const subCombined = h3.tagName === 'DT' ? subTitle : `${subTitle} ${secTitle} ${subKeywords} ${subText}`;
        entries.push({
          id: h3.id,
          title: subTitle,
          section: secTitle,
          keywords: subKeywords.toLowerCase(),
          text: subText,
          textLower: subCombined.toLowerCase(),
          textNormalized: normalizeSearchText(subCombined),
        });
      });
    });
    return entries;
  }

  const searchIndex = buildSearchIndex();
  let selectedIdx = -1;
  let currentMatches = [];
  let suppressFocusReopen = false;

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function highlightTerms(text, terms) {
    const unique = Array.from(new Set(terms.filter(Boolean))).sort((a, b) => b.length - a.length);
    if (unique.length === 0) return escapeHtml(text);
    const pattern = unique.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const re = new RegExp(`(${pattern})`, 'ig');
    return text
      .split(re)
      .map((part, idx) => (idx % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
      .join('');
  }

  function makeSnippet(text, terms) {
    if (!text) return '';
    const lower = text.toLowerCase();
    let bestPos = -1;
    for (const term of terms) {
      const idx = lower.indexOf(term);
      if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
        bestPos = idx;
      }
    }
    const start = bestPos > 48 ? bestPos - 48 : 0;
    const raw = text.slice(start, start + 150).trim();
    const prefix = start > 0 ? '...' : '';
    const suffix = start + 150 < text.length ? '...' : '';
    return `${prefix}${highlightTerms(raw, terms)}${suffix}`;
  }

  const QUESTION_WORDS = new Set('a an the is are do does i my to of what where how why'.split(' '));

  /** "what is a sightline?" asks about "sightline". */
  function queryTerms(query) {
    const words = query.split(/[\s?]+/).filter(Boolean);
    const asked = words.filter((w) => !QUESTION_WORDS.has(w));
    return asked.length ? asked : words;
  }

  function searchEntries(rawQuery, entries) {
    const query = (rawQuery || '').trim().toLowerCase();
    if (!query) return [];

    const terms = queryTerms(query);
    const scored = [];

    for (const entry of entries) {
      const normText = entry.textNormalized || normalizeSearchText(entry.textLower);
      const allMatch = terms.every((t) => {
        if (entry.textLower.includes(t)) return true;
        const normTerm = normalizeSearchText(t);
        return normTerm ? normText.includes(normTerm) : false;
      });
      if (!allMatch) continue;
      let score = 0;
      const titleLower = entry.title.toLowerCase();
      const titleNorm = normalizeSearchText(titleLower);
      for (const t of terms) {
        const normTerm = normalizeSearchText(t);
        if (titleLower === t || (normTerm && titleNorm === normTerm)) score += 40;
        else if (titleLower.includes(t) || (normTerm && titleNorm.includes(normTerm))) score += 20;
        if (entry.keywords.includes(t) || (normTerm && normalizeSearchText(entry.keywords).includes(normTerm))) {
          score += 10;
        }
        score += 2;
      }
      scored.push({ entry, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored;
  }

  function closeSearchResults(clearStatus) {
    if (resultsEl) {
      resultsEl.hidden = true;
    }
    if (searchInput) {
      searchInput.setAttribute('aria-expanded', 'false');
      searchInput.removeAttribute('aria-activedescendant');
    }
    if (clearStatus && searchStatus) {
      searchStatus.textContent = '';
    }
  }

  function runSearch(rawQuery) {
    if (!resultsEl) return;
    const query = rawQuery.trim().toLowerCase();
    if (!query) {
      resultsEl.innerHTML = '';
      currentMatches = [];
      selectedIdx = -1;
      closeSearchResults(true);
      return;
    }

    const terms = queryTerms(query);
    const scored = searchEntries(query, searchIndex);
    currentMatches = scored.slice(0, 12).map((s) => s.entry);
    selectedIdx = currentMatches.length > 0 ? 0 : -1;

    if (currentMatches.length === 0) {
      resultsEl.innerHTML =
        '<div class="search-meta"><span>No matching documentation sections</span><span>Esc to close</span></div>';
      resultsEl.hidden = false;
      if (searchInput) {
        searchInput.setAttribute('aria-expanded', 'true');
        searchInput.removeAttribute('aria-activedescendant');
      }
      if (searchStatus) {
        searchStatus.textContent = 'No matching documentation sections';
      }
      return;
    }

    const itemsHtml = currentMatches
      .map((item, idx) => {
        const selected = idx === selectedIdx;
        const selectedClass = selected ? ' is-selected' : '';
        return `
          <button type="button" id="search-result-${idx}" role="option" aria-selected="${selected ? 'true' : 'false'}" class="search-result-item${selectedClass}" data-target-id="${escapeHtml(item.id)}" data-idx="${idx}">
            <div class="search-result-title">
              <span>${highlightTerms(item.title, terms)}</span>
              <span class="search-result-section">${escapeHtml(item.section)}</span>
            </div>
            <div class="search-result-snippet">${makeSnippet(item.text, terms)}</div>
          </button>`;
      })
      .join('');

    resultsEl.innerHTML = `
      <div class="search-meta">
        <span>${scored.length} result${scored.length === 1 ? '' : 's'}</span>
        <span>Enter to jump | Esc to close</span>
      </div>
      ${itemsHtml}`;
    resultsEl.hidden = false;
    if (searchInput) {
      searchInput.setAttribute('aria-expanded', 'true');
      searchInput.setAttribute('aria-activedescendant', `search-result-${selectedIdx}`);
    }
    if (searchStatus) {
      searchStatus.textContent = `${scored.length} result${scored.length === 1 ? '' : 's'} available`;
    }

    resultsEl.querySelectorAll('.search-result-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-target-id');
        if (id) jumpToTarget(id);
      });
    });
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
  }

  function jumpToTarget(id, options) {
    const target = document.getElementById(id);
    if (!target) return;
    closeSearchResults(false);
    target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    if (typeof target.getAttribute === 'function' && target.getAttribute('tabindex') === null) {
      target.setAttribute('tabindex', '-1');
    }
    if (typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch (_) {
        target.focus();
      }
    }
    if (window.history && window.history.replaceState) {
      window.history.replaceState(
        window.history.state || null,
        '',
        `${window.location.pathname}${window.location.search}#${id}`,
      );
    }
    const skipTocSync = id === 'main-content' || Boolean(options && options.skipTocSync);
    if (!skipTocSync) {
      target.classList.remove('section-flash');
      void target.offsetWidth;
      target.classList.add('section-flash');
      setActiveToc(id);
    }
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => runSearch(searchInput.value));
    searchInput.addEventListener('focus', () => {
      if (suppressFocusReopen) {
        suppressFocusReopen = false;
        return;
      }
      if (searchInput.value.trim()) runSearch(searchInput.value);
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        searchInput.value = '';
        runSearch('');
        searchInput.blur();
        return;
      }
      if (!currentMatches.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selectedIdx = (selectedIdx + 1) % currentMatches.length;
        updateSelectedResult();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        selectedIdx = (selectedIdx - 1 + currentMatches.length) % currentMatches.length;
        updateSelectedResult();
      } else if (e.key === 'Enter' && selectedIdx >= 0) {
        e.preventDefault();
        jumpToTarget(currentMatches[selectedIdx].id);
      }
    });
  }

  function updateSelectedResult() {
    if (!resultsEl) return;
    resultsEl.querySelectorAll('.search-result-item').forEach((el, idx) => {
      const selected = idx === selectedIdx;
      el.classList.toggle('is-selected', selected);
      el.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected) {
        if (searchInput && el.id) {
          searchInput.setAttribute('aria-activedescendant', el.id);
        }
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  document.addEventListener('click', (e) => {
    if (!resultsEl || resultsEl.hidden) return;
    const wrap = document.querySelector('.search-wrap');
    if (wrap && !wrap.contains(e.target)) {
      closeSearchResults(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && resultsEl && !resultsEl.hidden) {
      const wrap = document.querySelector('.search-wrap');
      if (wrap && e.target && wrap.contains(e.target) && e.target !== searchInput) {
        e.preventDefault();
        closeSearchResults(false);
        if (searchInput) {
          suppressFocusReopen = true;
          searchInput.focus();
        }
        return;
      }
    }
    const tag = (e.target && e.target.tagName) || '';
    const typing =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      (e.target && e.target.isContentEditable);
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (searchInput) {
        searchInput.focus();
        searchInput.select();
      }
    } else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (searchInput) {
        searchInput.focus();
      }
    }
  });

  // Support deep-link search queries via /docs?q=CGSPACK1 or /docs?q=macos
  try {
    const initialQuery = new URLSearchParams(window.location.search).get('q');
    if (initialQuery && searchInput) {
      searchInput.value = initialQuery;
      runSearch(initialQuery);
    }
  } catch (_) {
    // ignore URL parsing errors
  }

  window.HaloSightDocsSearch = {
    buildSearchIndex,
    normalizeSearchText,
    searchEntries,
    search: (query) => searchEntries(query, searchIndex),
    getIndex: () => searchIndex,
  };
})();
