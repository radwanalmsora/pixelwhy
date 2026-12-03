/* PixelWhy report webview. Plain JavaScript, no dependencies.
 * All text from the project (file names, code lines) is inserted with textContent only,
 * and no inline styles are written into markup, so the strict content security policy holds. */
(function () {
  'use strict';

  const vscode = acquireVsCodeApi();
  const root = document.getElementById('app');
  root.className = 'app';
  const logo = root.dataset.icon || '';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const saved = vscode.getState() || {};
  const ui = {
    reportId: null,
    viewId: saved.viewId || null,
    regionId: null,
    mode: saved.mode || 'slider',
    zoom: saved.zoom || 'fit',
    split: 50,
    showIntended: false,
    progress: '',
    progressRegion: null,
    open: { warnings: false, files: false },
  };
  let model = { report: null, live: false, busy: false };

  // ---------- helpers ----------

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      el.append(typeof child === 'object' ? child : document.createTextNode(String(child)));
    }
    return el;
  }

  const ICONS = {
    scan: 'M13 8a5 5 0 1 1-1.6-3.7|M13 2.5v3h-3',
    target: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z|M8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z',
    open: 'M9 2.5h4.5V7|M13.5 2.5 7.5 8.5|M12 9.5v3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3',
    undo: 'M4 6.5h5.5a3 3 0 0 1 0 6H6|M6.5 3.5 3.5 6.5l3 3',
    check: 'M3 8.5l3.2 3.2L13 4.8',
    copy: 'M5.5 5.5h7v8h-7z|M3.5 10.5v-8h7',
    chat: 'M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z',
    stop: 'M4 4h8v8H4z',
    warn: 'M8 2.2 14.2 13H1.8z|M8 6.5v3|M8 11.3v.2',
    info: 'M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11Z|M8 7.2v4|M8 4.8v.2',
    eye: 'M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8 12.2 12.5 8 12.5 1.5 8 1.5 8Z|M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z',
  };

  function icon(name) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.5');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of (ICONS[name] || '').split('|')) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }

  const post = (type, extra) => vscode.postMessage(Object.assign({ type }, extra));
  const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
  const pct = (fraction) => fraction * 100 + '%';
  const seconds = (ms) => (ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' s');
  const openRegions = (view) => view.regions.filter((r) => !r.accepted);
  const changedViews = (report) => report.views.filter((v) => openRegions(v).length > 0);
  const regionNumber = (view, region) => view.regions.indexOf(region) + 1;

  function persist() {
    vscode.setState({ viewId: ui.viewId, mode: ui.mode, zoom: ui.zoom });
  }

  function currentView() {
    return model.report ? model.report.views.find((v) => v.id === ui.viewId) || null : null;
  }

  function currentRegion(view) {
    return view ? view.regions.find((r) => r.id === ui.regionId) || null : null;
  }

  function normalize() {
    const report = model.report;
    if (!report || !report.views.length) {
      ui.viewId = null;
      ui.regionId = null;
      ui.reportId = report ? report.id : null;
      return;
    }
    const fresh = ui.reportId !== report.id;
    ui.reportId = report.id;
    let view = report.views.find((v) => v.id === ui.viewId);
    if (!view || fresh) {
      view = changedViews(report)[0] || report.views[0];
      ui.viewId = view.id;
      ui.regionId = null;
    }
    const region = view.regions.find((r) => r.id === ui.regionId);
    if (!region || (region.accepted && !ui.showIntended)) {
      const first = openRegions(view)[0];
      ui.regionId = first ? first.id : null;
    }
  }

  // ---------- header ----------

  function headline(report) {
    if (!report) return h('span', null, 'Compare your app before and after your change.');
    if (!report.views.length) return h('span', null, report.warnings[0] || 'Nothing to compare.');
    const changed = changedViews(report);
    const base = report.baseRef + ' (' + report.baseCommit.slice(0, 7) + ')';
    if (!changed.length) {
      return h(
        'span',
        null,
        h('strong', { class: 'ok' }, 'No visual changes'),
        ' in ' + plural(report.views.length, 'view') + ' compared with ' + base,
      );
    }
    const areas = changed.reduce((sum, v) => sum + openRegions(v).length, 0);
    return h(
      'span',
      null,
      h('strong', null, changed.length + ' of ' + plural(report.views.length, 'view')),
      ' look different, ' + plural(areas, 'changed area') + ', compared with ' + base,
      report.durationMs ? ' · scanned in ' + seconds(report.durationMs) : '',
    );
  }

  function header() {
    const busy = model.busy;
    return h(
      'header',
      { class: 'header' },
      h('div', { class: 'brand' }, logo && h('img', { src: logo, alt: '' }), h('span', { class: 'name' }, 'PixelWhy')),
      h('div', { class: 'headline' }, headline(model.report)),
      h(
        'div',
        { class: 'actions' },
        busy
          ? h('button', { class: 'btn danger', onclick: () => post('cancel') }, icon('stop'), 'Cancel')
          : h('button', { class: 'btn primary', onclick: () => post('scan') }, icon('scan'), model.report ? 'Scan again' : 'Scan visual changes'),
      ),
    );
  }

  function progressStrip() {
    if (!model.busy) return null;
    return h(
      'div',
      { class: 'progress', role: 'status' },
      h('div', { class: 'bar' }),
      h('div', { class: 'text', 'data-progress': 'global' }, ui.progress || 'Working…'),
    );
  }

  // ---------- stage ----------

  function sizeStage(stage, view) {
    stage.style.aspectRatio = view.width + ' / ' + view.height;
    stage.style.width = ui.zoom === 'actual' ? view.width + 'px' : '100%';
  }

  function image(view, which) {
    const size =
      which === 'before' ? view.beforeSize : which === 'after' ? view.afterSize : { width: view.width, height: view.height };
    const img = h('img', { src: view.images[which], alt: which + ' screenshot', draggable: 'false', decoding: 'async' });
    img.style.width = pct(size.width / view.width);
    img.style.height = pct(size.height / view.height);
    return img;
  }

  function regionBoxes(view) {
    const boxes = [];
    for (const region of view.regions) {
      if (region.accepted && !ui.showIntended) continue;
      const number = regionNumber(view, region);
      const box = h(
        'button',
        {
          class: 'region' + (region.id === ui.regionId ? ' selected' : '') + (region.accepted ? ' intended' : ''),
          'aria-label': 'Area ' + number + ', ' + region.width + ' by ' + region.height + ' pixels',
          title: 'Area ' + number + ': ' + region.width + ' × ' + region.height + ' px',
          onclick: () => selectRegion(region.id, true),
        },
        h('span', { class: 'tag' }, String(number)),
      );
      box.style.left = pct(region.x / view.width);
      box.style.top = pct(region.y / view.height);
      box.style.width = pct(region.width / view.width);
      box.style.height = pct(region.height / view.height);
      boxes.push(box);
    }
    return boxes;
  }

  function sliderStage(view) {
    const stage = h('div', { class: 'stage single' });
    sizeStage(stage, view);
    const before = h('div', { class: 'layer' }, image(view, 'before'));
    const after = h('div', { class: 'layer' }, image(view, 'after'));
    const handle = h(
      'div',
      {
        class: 'handle',
        role: 'slider',
        tabindex: '0',
        'aria-label': 'Before and after position',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
      },
      '↔',
    );
    const divider = h('div', { class: 'divider' }, handle);

    const setSplit = (value) => {
      ui.split = Math.min(100, Math.max(0, value));
      divider.style.left = ui.split + '%';
      after.style.clipPath = 'inset(0 0 0 ' + ui.split + '%)';
      handle.setAttribute('aria-valuenow', String(Math.round(ui.split)));
    };
    const moveTo = (event) => {
      const rect = stage.getBoundingClientRect();
      setSplit(((event.clientX - rect.left) / rect.width) * 100);
    };
    stage.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('.region')) return;
      stage.setPointerCapture(event.pointerId);
      moveTo(event);
      const stop = () => {
        stage.removeEventListener('pointermove', moveTo);
        stage.removeEventListener('pointerup', stop);
        stage.removeEventListener('pointercancel', stop);
      };
      stage.addEventListener('pointermove', moveTo);
      stage.addEventListener('pointerup', stop);
      stage.addEventListener('pointercancel', stop);
    });
    handle.addEventListener('keydown', (event) => {
      const step = event.shiftKey ? 10 : 2;
      if (event.key === 'ArrowLeft') setSplit(ui.split - step);
      else if (event.key === 'ArrowRight') setSplit(ui.split + step);
      else if (event.key === 'Home') setSplit(0);
      else if (event.key === 'End') setSplit(100);
      else return;
      event.preventDefault();
    });
    setSplit(ui.split);

    stage.append(
      before,
      after,
      h('span', { class: 'chip left' }, 'Before'),
      h('span', { class: 'chip right' }, 'After'),
      ...regionBoxes(view),
      divider,
    );
    return stage;
  }

  function pairStage(view) {
    const framed = (which, label, withBoxes) => {
      const stage = h('div', { class: 'stage framed' }, image(view, which), h('span', { class: 'chip left' }, label));
      sizeStage(stage, view);
      if (withBoxes) stage.append(...regionBoxes(view));
      return stage;
    };
    return h('div', { class: 'pair' + (ui.zoom === 'actual' ? ' actual' : '') }, framed('before', 'Before', false), framed('after', 'After', true));
  }

  function changesStage(view) {
    const stage = h('div', { class: 'stage single' }, image(view, 'highlight'), ...regionBoxes(view));
    sizeStage(stage, view);
    return stage;
  }

  function stageFor(view) {
    if (ui.mode === 'side') return pairStage(view);
    if (ui.mode === 'changes') return changesStage(view);
    return sliderStage(view);
  }

  function toolbar() {
    const mode = (value, label) =>
      h('button', { 'aria-pressed': String(ui.mode === value), onclick: () => setMode(value) }, label);
    const zoom = (value, label) =>
      h('button', { 'aria-pressed': String(ui.zoom === value), onclick: () => setZoom(value) }, label);
    return h(
      'div',
      { class: 'toolbar' },
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Comparison mode' }, mode('slider', 'Slider'), mode('side', 'Side by side'), mode('changes', 'Changes')),
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Zoom' }, zoom('fit', 'Fit width'), zoom('actual', 'Actual size')),
      h('div', { class: 'spacer' }),
      h('div', { class: 'legend' }, h('i'), 'Changed area'),
    );
  }

  function tabs(report) {
    return h(
      'div',
      { class: 'tabs', role: 'tablist', 'aria-label': 'Compared views' },
      report.views.map((view) => {
        const count = openRegions(view).length;
        const scheme = view.colorScheme === 'dark' ? ' · dark' : '';
        return h(
          'button',
          {
            class: 'tab',
            role: 'tab',
            'aria-selected': String(view.id === ui.viewId),
            title: view.route + ' at ' + view.viewport.width + ' px',
            onclick: () => selectView(view.id),
          },
          h('span', { class: 'route' }, view.route),
          h('span', { class: 'meta' }, view.viewport.name + scheme),
          count ? h('span', { class: 'pill' }, String(count)) : h('span', { class: 'pill clean', title: 'No changes' }, icon('check')),
        );
      }),
    );
  }

  // ---------- sidebar ----------

  const CONFIDENCE = {
    confirmed: ['Confirmed cause', 'These lines reproduce the change on their own, and without them it disappears.'],
    sufficient: ['Sufficient cause', 'These lines reproduce the change on their own, but other edits can cause it too.'],
    incomplete: ['Narrowed down', 'The search stopped at the test limit. The cause is somewhere in these lines.'],
    unstable: ['Unstable area', 'This area changes by itself or could not be reproduced.'],
  };

  function areaList(view) {
    const open = openRegions(view);
    const intended = view.regions.filter((r) => r.accepted);
    const items = (ui.showIntended ? view.regions : open).map((region) => {
      const number = regionNumber(view, region);
      const cause = region.attribution && region.attribution.locations[0];
      return h(
        'li',
        null,
        h(
          'button',
          {
            class: 'area' + (region.accepted ? ' intended' : ''),
            'aria-current': String(region.id === ui.regionId),
            onclick: () => selectRegion(region.id, true),
          },
          h('span', { class: 'num' }, String(number)),
          h(
            'span',
            { class: 'label' },
            cause ? cause.file.split('/').pop() + ':' + cause.line : 'Area ' + number,
            h('small', null, region.width + ' × ' + region.height + ' px at ' + region.x + ', ' + region.y + (region.accepted ? ' · intended' : '')),
          ),
          cause ? h('span', { class: 'traced', title: 'Cause found' }, icon('target')) : null,
        ),
      );
    });
    return h(
      'section',
      { class: 'card' },
      h('h2', null, 'Changed areas', h('span', null, String(open.length))),
      items.length ? h('ul', { class: 'areas' }, items) : h('div', { class: 'body hint' }, 'Every area on this view is marked as intended.'),
      intended.length
        ? h(
            'label',
            { class: 'toggle' },
            h('input', {
              type: 'checkbox',
              checked: ui.showIntended,
              onchange: (event) => {
                ui.showIntended = event.target.checked;
                normalize();
                render();
              },
            }),
            'Show ' + intended.length + ' marked as intended',
          )
        : null,
    );
  }

  function diffBlock(location) {
    const MAX = 12;
    const rows = [];
    const addRows = (lines, kind, sign) => {
      for (const text of lines.slice(0, MAX)) {
        rows.push(h('div', { class: 'line ' + kind }, h('span', { class: 'gutter' }, sign), text === '' ? ' ' : text));
      }
      if (lines.length > MAX) rows.push(h('div', { class: 'more' }, '… ' + (lines.length - MAX) + ' more lines'));
    };
    addRows(location.removed, 'del', '−');
    addRows(location.added, 'add', '+');
    return rows.length ? h('div', { class: 'diff' }, rows) : null;
  }

  function causeCard(view, region) {
    const attribution = region.attribution;
    const [label, explanation] = CONFIDENCE[attribution.confidence] || CONFIDENCE.unstable;
    const canRevert = attribution.unitIds.length > 0 && model.live && !model.busy;
    return h(
      'div',
      null,
      h('div', { class: 'cause-head' }, h('span', { class: 'badge ' + attribution.confidence, title: explanation }, label)),
      attribution.note ? h('p', { class: 'note' }, attribution.note) : null,
      attribution.locations.map((location) => {
        const range = location.endLine > location.line ? location.line + '–' + location.endLine : String(location.line);
        const kind = location.kind === 'create' ? ' (new file)' : location.kind === 'delete' ? ' (deleted file)' : '';
        return h(
          'div',
          { class: 'location' },
          h(
            'button',
            {
              class: 'file-link',
              title: 'Open in the editor',
              onclick: () => post('open', { file: location.file, line: location.line, endLine: location.endLine }),
            },
            icon('open'),
            location.file + ':' + range + kind,
          ),
          diffBlock(location),
        );
      }),
      attribution.testRuns
        ? h('p', { class: 'meta-line' }, 'Checked with ' + plural(attribution.testRuns, 'test render') + ' in ' + seconds(attribution.durationMs) + '.')
        : null,
      canRevert
        ? h(
            'button',
            { class: 'btn danger block', onclick: () => post('revert', { viewId: view.id, regionId: region.id }) },
            icon('undo'),
            'Revert these lines',
          )
        : null,
    );
  }

  function detailsCard(view, region) {
    const number = regionNumber(view, region);
    const ids = { viewId: view.id, regionId: region.id };
    const tracing = model.busy && ui.progressRegion === region.id;
    let main;
    if (tracing) {
      main = h(
        'div',
        { class: 'stack' },
        h('div', { class: 'tracing' }, h('div', { class: 'spinner' }), h('span', { class: 'hint', 'data-progress': region.id }, ui.progress || 'Tracing…')),
      );
    } else if (region.attribution) {
      main = causeCard(view, region);
    } else {
      main = h(
        'div',
        null,
        h(
          'button',
          { class: 'btn primary block', disabled: !model.live || model.busy, onclick: () => post('explain', ids) },
          icon('target'),
          'Find the line responsible',
        ),
        h(
          'p',
          { class: 'hint' },
          model.live
            ? 'Re-renders your app with different subsets of your edits to isolate the exact lines.'
            : 'This scan session has ended. Scan again to trace the cause.',
        ),
      );
    }
    return h(
      'section',
      { class: 'card' },
      h('h2', null, 'Area ' + number, h('span', null, region.accepted ? 'Intended' : '')),
      h(
        'div',
        { class: 'body' },
        h('p', { class: 'stats' }, region.width + ' × ' + region.height + ' px at (' + region.x + ', ' + region.y + ') · ' + region.pixels.toLocaleString() + ' changed pixels'),
        main,
        h(
          'div',
          { class: 'actions-grid' },
          h('button', { class: 'btn ghost wide', disabled: model.busy, onclick: () => post('accept', ids) }, icon('check'), region.accepted ? 'Unmark intended' : 'Mark as intended'),
          h('button', { class: 'btn ghost', onclick: () => post('copyPrompt', ids), title: 'Copy a ready-to-use prompt for your AI agent' }, icon('copy'), 'Copy prompt'),
          h('button', { class: 'btn ghost', onclick: () => post('askChat', ids), title: 'Open VS Code chat with a ready-to-use prompt' }, icon('chat'), 'Ask in chat'),
        ),
      ),
    );
  }

  // ---------- body ----------

  function footer(report) {
    const warnings = report.warnings.slice();
    for (const view of report.views) {
      for (const warning of view.warnings) warnings.push(view.route + ' (' + view.viewport.name + '): ' + warning);
    }
    const section = (key, title, items, render) =>
      items.length
        ? h(
            'details',
            { class: 'card', open: ui.open[key], ontoggle: (event) => (ui.open[key] = event.target.open) },
            h('summary', null, title + ' (' + items.length + ')'),
            h('ul', null, items.map(render)),
          )
        : null;
    return h(
      'div',
      { class: 'footer' },
      section('warnings', 'Warnings', warnings, (w) => h('li', null, w)),
      section('files', 'Changed files', report.changedFiles, (f) => h('li', null, h('code', null, f.file), ' · ' + f.status)),
    );
  }

  function body(report) {
    const view = currentView() || report.views[0];
    const region = currentRegion(view);
    return h(
      'div',
      null,
      tabs(report),
      toolbar(),
      h(
        'div',
        { class: 'workbench' },
        h('div', { class: 'stage-wrap' }, stageFor(view)),
        h(
          'aside',
          { class: 'sidebar' },
          view.regions.length ? areaList(view) : h('section', { class: 'card' }, h('div', { class: 'body' }, h('div', { class: 'callout ok' }, icon('check'), 'No visual changes on this view.'))),
          region ? detailsCard(view, region) : null,
        ),
      ),
      footer(report),
    );
  }

  function emptyState() {
    const report = model.report;
    const note = report && report.warnings[0];
    return h(
      'div',
      { class: 'empty' },
      logo && h('img', { src: logo, alt: '' }),
      h('h1', null, 'See what your change did to your app'),
      h('p', null, 'PixelWhy renders your app before and after your uncommitted changes, shows every visual difference, and finds the exact line of code behind each one.'),
      note ? h('div', { class: 'callout warn' }, icon('info'), note) : null,
      h('button', { class: 'btn primary', disabled: model.busy, onclick: () => post('scan') }, icon('scan'), 'Scan visual changes'),
    );
  }

  // ---------- render ----------

  function render() {
    const wrap = document.querySelector('.stage-wrap');
    const tabsEl = document.querySelector('.tabs');
    const keep = {
      stage: wrap ? [wrap.scrollLeft, wrap.scrollTop] : null,
      tabs: tabsEl ? tabsEl.scrollLeft : 0,
    };
    const report = model.report;
    const content = [header(), progressStrip(), report && report.views.length ? body(report) : emptyState()];
    root.replaceChildren(...content.filter(Boolean));
    const nextWrap = document.querySelector('.stage-wrap');
    if (nextWrap && keep.stage) nextWrap.scrollTo(keep.stage[0], keep.stage[1]);
    const nextTabs = document.querySelector('.tabs');
    if (nextTabs) nextTabs.scrollLeft = keep.tabs;
  }

  function scrollToRegion() {
    const wrap = document.querySelector('.stage-wrap');
    const box = document.querySelector('.region.selected');
    if (!wrap || !box) return;
    const w = wrap.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    wrap.scrollTo({
      top: wrap.scrollTop + (b.top - w.top) - (w.height - b.height) / 2,
      left: wrap.scrollLeft + (b.left - w.left) - (w.width - b.width) / 2,
      behavior: reduceMotion ? 'auto' : 'smooth',
    });
  }

  function selectView(viewId) {
    ui.viewId = viewId;
    ui.regionId = null;
    normalize();
    persist();
    render();
  }

  function selectRegion(regionId, scroll) {
    ui.regionId = regionId;
    render();
    if (scroll) scrollToRegion();
  }

  function setMode(mode) {
    ui.mode = mode;
    persist();
    render();
  }

  function setZoom(zoom) {
    ui.zoom = zoom;
    persist();
    render();
  }

  function updateProgress() {
    for (const el of document.querySelectorAll('[data-progress]')) {
      const target = el.getAttribute('data-progress');
      if (target === 'global' || target === ui.progressRegion) el.textContent = ui.progress || 'Working…';
    }
  }

  window.addEventListener('message', (event) => {
    const message = event.data || {};
    if (message.type === 'state') {
      model = { report: message.report, live: !!message.live, busy: !!message.busy };
      if (!model.busy) {
        ui.progress = '';
        ui.progressRegion = null;
      }
      normalize();
      render();
    } else if (message.type === 'progress') {
      ui.progress = message.text || '';
      ui.progressRegion = message.regionId || null;
      const needsCard = ui.progressRegion && !document.querySelector('[data-progress="' + ui.progressRegion + '"]');
      if (needsCard) render();
      else updateProgress();
    } else if (message.type === 'select') {
      ui.viewId = message.viewId;
      ui.regionId = message.regionId || null;
      normalize();
      persist();
      render();
      if (message.regionId) scrollToRegion();
    }
  });

  render();
  post('ready');
})();
