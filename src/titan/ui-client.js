(function () {
  'use strict';

  /**
   * Title 38's number.
   *
   * This asset is served to the browser as a standalone file, so it cannot
   * import the service's constant (`src/core/titles.ts`); it carries its own
   * named copy of the mission title instead.
   */
  const TITLE_38 = 38;

  function byId(id) {
    return document.getElementById(id);
  }

  function clear(node) {
    while (node.firstChild !== null) node.removeChild(node.firstChild);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className !== '') node.className = className;
    if (text !== '') node.textContent = text;
    return node;
  }

  const searchView = byId('search-view');
  const sectionView = byId('section-view');
  const searchForm = byId('search-form');
  const qInput = byId('q');
  const kindSelect = byId('kind');
  const titleInput = byId('search-title');
  const partInput = byId('part');
  const chapterInput = byId('chapter');
  const perPageSelect = byId('per-page');
  const statusLine = byId('search-status');
  const cautionLine = byId('search-caution');
  const hitsList = byId('search-hits');
  const pager = byId('search-pager');
  const announcer = byId('view-announcer');
  const sectionError = byId('section-error');
  const sectionHeading = byId('section-heading');
  const copyButton = byId('copy-citation');
  const pinButton = byId('pin-section');
  const copyStatus = byId('copy-status');
  const pinboard = byId('pinboard');
  const pinboardCount = byId('pinboard-count');
  const pinboardStatus = byId('pinboard-status');
  const pinboardList = byId('pinboard-list');
  const pinboardPacket = byId('pinboard-packet');
  const copyPacketButton = byId('copy-packet');
  const clearPinsButton = byId('clear-pins');
  const citationBlock = byId('citation-block');
  const sectionPath = byId('section-path');
  const sectionMeta = byId('section-meta');
  const sectionCodified = byId('section-codified');
  const sectionText = byId('section-text');
  const sectionReferences = byId('section-references');
  const refPreview = byId('ref-preview');
  const sectionAuthority = byId('section-authority');
  const sectionAuthorityHeading = byId('section-authority-heading');
  const sectionCitedBy = byId('section-citedby');
  const sectionDateMismatch = byId('section-date-mismatch');
  const sectionLink = byId('section-link');
  const sectionCompareLink = byId('section-compare-link');
  const demoNotice = byId('demo-notice');
  /**
   * The demo notice sentence, kept here (not in the shell) so there is one
   * copy of it: the shell ships only the element, marked `data-demo` when
   * the server runs `serve --demo`, and this script supplies the words when
   * it reveals the banner.
   */
  const DEMO_NOTICE_TEXT =
    'Demo mode: this server is serving curated demo excerpts — Title 38 veterans’ benefits provisions and a small set of contractor provisions from Titles 32 and 48. Some of these excerpts are complete provisions and some are abbreviated. Verify any quotation against the current eCFR before relying on it.';
  // Incremented on every navigation; a response may only mutate the DOM
  // while the generation it captured is still current.
  let routeGeneration = 0;
  // The view that was showing before this navigation; null until the first
  // render has happened. The keyboard moves only when the VIEW changes.
  let lastView = null;
  const browseView = byId('browse-view');
  const browseError = byId('browse-error');
  const browseStatus = byId('browse-status');
  const browseForm = byId('browse-form');
  const browseTitle = byId('browse-title');
  const browseCrumbs = byId('browse-crumbs');
  const browseHeading = byId('browse-heading');
  const browseLevelHeading = byId('browse-level-heading');
  const browseList = byId('browse-list');

  const CFR_TITLE_NAMES = {
    1: 'General Provisions',
    2: 'Federal Financial Assistance',
    3: 'The President',
    4: 'Accounts',
    5: 'Administrative Personnel',
    6: 'Domestic Security',
    7: 'Agriculture',
    8: 'Aliens and Nationality',
    9: 'Animals and Animal Products',
    10: 'Energy',
    11: 'Federal Elections',
    12: 'Banks and Banking',
    13: 'Business Credit and Assistance',
    14: 'Aeronautics and Space',
    15: 'Commerce and Foreign Trade',
    16: 'Commercial Practices',
    17: 'Commodity and Securities Exchanges',
    18: 'Conservation of Power and Water Resources',
    19: 'Customs Duties',
    20: "Employees' Benefits",
    21: 'Food and Drugs',
    22: 'Foreign Relations',
    23: 'Highways',
    24: 'Housing and Urban Development',
    25: 'Indians',
    26: 'Internal Revenue',
    27: 'Alcohol, Tobacco Products and Firearms',
    28: 'Judicial Administration',
    29: 'Labor',
    30: 'Mineral Resources',
    31: 'Money and Finance: Treasury',
    32: 'National Defense',
    33: 'Navigation and Navigable Waters',
    34: 'Education',
    36: 'Parks, Forests, and Public Property',
    37: 'Patents, Trademarks, and Copyrights',
    38: "Pensions, Bonuses, and Veterans' Relief",
    39: 'Postal Service',
    40: 'Protection of Environment',
    41: 'Public Contracts and Property Management',
    42: 'Public Health',
    43: 'Public Lands: Interior',
    44: 'Emergency Management and Assistance',
    45: 'Public Welfare',
    46: 'Shipping',
    47: 'Telecommunication',
    48: 'Federal Acquisition Regulations System',
    49: 'Transportation',
    50: 'Wildlife and Fisheries',
  };

  function titleOptionLabel(num) {
    const name = CFR_TITLE_NAMES[num];
    return name ? 'Title ' + num + ' \u2014 ' + name : 'Title ' + num;
  }

  function ensureTitleOption(select, value) {
    if (select === null || value === '') return;
    for (let i = 0; i < select.options.length; i += 1) {
      if (select.options[i].value === value) {
        select.value = value;
        return;
      }
    }
    const opt = document.createElement('option');
    opt.value = value;
    const n = Number(value);
    opt.textContent = Number.isFinite(n) && n > 0 ? titleOptionLabel(n) : 'Title ' + value;
    select.appendChild(opt);
    select.value = value;
  }

  let titlesLoading = null;
  let titlesLoaded = false;

  function fillTitleSelect(select, options, placeholder) {
    if (select === null) return;
    const current = select.value;
    clear(select);
    const first = document.createElement('option');
    first.value = '';
    first.textContent = placeholder;
    select.appendChild(first);
    for (let i = 0; i < options.length; i += 1) {
      const opt = document.createElement('option');
      opt.value = String(options[i].title);
      opt.textContent = options[i].label;
      select.appendChild(opt);
    }
    if (current !== '') ensureTitleOption(select, current);
  }

  function loadTitleOptions() {
    if (titlesLoaded) return Promise.resolve(true);
    if (titlesLoading !== null) return titlesLoading;
    titlesLoading = fetch('/ui-titles.json')
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (body) {
        const titles = body && Array.isArray(body.titles) ? body.titles : [];
        const options = titles
          .map(function (entry) {
            return Number(entry && entry.title);
          })
          .filter(function (title) {
            return Number.isInteger(title) && Object.hasOwn(CFR_TITLE_NAMES, title);
          })
          .sort(function (a, b) {
            return a - b;
          })
          .map(function (title) {
            return { title, label: titleOptionLabel(title) };
          });
        if (!options.length) return false;
        fillTitleSelect(titleInput, options, 'All indexed titles');
        fillTitleSelect(browseTitle, options, 'Select an indexed title');
        titlesLoaded = true;
        return true;
      })
      .catch(function () {
        return false;
      })
      .finally(function () {
        titlesLoading = null;
      });
    return titlesLoading;
  }
  const redlineView = byId('redline-view');
  const redlineForm = byId('redline-form');
  const redlineFrom = byId('redline-from');
  const redlineTo = byId('redline-to');
  const redlineCitation = byId('redline-citation');
  const redlineError = byId('redline-error');
  const redlineHeading = byId('redline-heading');
  const redlineMeta = byId('redline-meta');
  const redlineOutput = byId('redline-output');
  // Per-submission request identity for the redline view. routeGeneration
  // only advances on NAVIGATION, so two submissions on the same #/redline
  // route would otherwise share one guard and a stale response could
  // overwrite a newer one. Every submission attempt - valid or not -
  // takes a fresh identity, and a response is applied only when its
  // identity is still the latest. Invalid submissions also take an
  // identity so an in-flight request from a previous attempt is
  // invalidated rather than left to resurrect stale text.
  let redlineRequestId = 0;
  // The route's title parameter, remembered across renders so a submit
  // rewrites the SAME authority instead of silently defaulting to
  // Title 38 for a bare citation (issue #371 review P1).
  let redlineTitle = '';
  // Tree navigation state: one entry per level, deepest last. It lives HERE,
  // never in the hash — #/browse is a single route and the stack is
  // depth-limited (root → chapter → part → subpart).
  let browseLevels = [];

  function clampInt(raw, fallback, max) {
    const value = parseInt(raw === null ? '' : raw, 10);
    if (!isFinite(value) || value < 1) return fallback;
    if (max !== null && value > max) return max;
    return value;
  }

  /**
   * Plain-error messages, in the reader's words.
   *
   * The service's message already names the rule that was broken — "the
   * chapter must be a Roman numeral such as I, II or IV". What a claims
   * practitioner must not be shown is the label the API puts on it, or a
   * validation library's own phrasing. The code is for a program; the
   * message is for the reader.
   */
  function plainErrorMessage(code, message) {
    const text = String(message === undefined || message === null ? '' : message);
    if (code !== 'invalid_input') return text;
    const prefix = 'invalid input: ';
    return text.indexOf(prefix) === 0 ? text.slice(prefix.length) : text;
  }

  /** The heading each view's keyboard focus moves to. */
  const VIEW_HEADINGS = {
    search: 'search-heading',
    section: 'section-heading',
    browse: 'browse-heading',
    redline: 'redline-heading',
  };

  /** What the live region says when a view opens. */
  const VIEW_LABELS = {
    search: 'Search.',
    section: 'Provision.',
    browse: 'Browse.',
    redline: 'Redline.',
  };

  const SECTION_ROUTE_PREFIX = '#/section/';

  /**
   * A `#/section/<citation>` route, optionally carrying the share-link
   * recorded date as `?date=YYYY-MM-DD` (issue #369). encodeURIComponent
   * never emits a literal `?` inside the citation, so the first `?` is
   * the split; old date-less links parse exactly as before. A malformed
   * percent-escape is not a route error: the citation is shown as it
   * arrived, so a link with a stray `%` still opens. A malformed date is
   * ignored (no mismatch notice), never fatal.
   */
  function isCalendarDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (match === null) return false;
    // setUTCFullYear, not Date.UTC: the latter maps years 0-99 onto
    // 1900-1999, which would reject every real date in years 0000-0099.
    const parsed = new Date(0);
    parsed.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return (
      parsed.getUTCFullYear() === Number(match[1]) &&
      parsed.getUTCMonth() === Number(match[2]) - 1 &&
      parsed.getUTCDate() === Number(match[3])
    );
  }

  /**
   * Decode a section-route citation. A stray `%` makes decodeURIComponent
   * throw on the WHOLE string; the historical fallback (use the raw
   * string) double-encodes the valid escapes of a title-qualified link
   * (`48%20CFR%20...%zz` fetched as literal `%20`). Instead, decode each
   * maximal run of valid `%XX` escapes and leave the rest as written, so
   * a stray `%` stays a stray `%` and everything else decodes.
   */
  function decodeRouteCitation(rawInput) {
    // A hand-typed form-encoded link uses `+` for a space (minted links
    // encode it as %20, and a literal %2B still decodes to `+` below).
    // No legitimate CFR citation contains `+`.
    const raw = rawInput.replace(/\+/g, ' ');
    try {
      return decodeURIComponent(raw);
    } catch {
      // Fall through to the manual scan below.
    }
    const isHex = (c) => (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
    // Decode one maximal %XX run byte-sequence greedily: longest valid
    // UTF-8 prefix first (1-4 escapes), an undecodable byte stays raw.
    // Decoding the whole run at once would let one bad byte (e.g. %FF)
    // keep its valid neighbours encoded too.
    const decodeRun = (run) => {
      const escapes = [];
      for (let k = 0; k < run.length; k += 3) escapes.push(run.slice(k, k + 3));
      let out = '';
      let at = 0;
      while (at < escapes.length) {
        let decoded = null;
        let used = 0;
        for (let len = Math.min(4, escapes.length - at); len >= 1; len -= 1) {
          try {
            decoded = decodeURIComponent(escapes.slice(at, at + len).join(''));
            used = len;
            break;
          } catch {
            // Try a shorter prefix.
          }
        }
        if (decoded === null) {
          out += escapes[at];
          at += 1;
        } else {
          out += decoded;
          at += used;
        }
      }
      return out;
    };
    let out = '';
    let i = 0;
    while (i < raw.length) {
      if (raw[i] === '%' && isHex(raw[i + 1]) && isHex(raw[i + 2])) {
        let j = i;
        while (j + 2 < raw.length && raw[j] === '%' && isHex(raw[j + 1]) && isHex(raw[j + 2])) {
          j += 3;
        }
        out += decodeRun(raw.slice(i, j));
        i = j;
      } else {
        out += raw[i];
        i += 1;
      }
    }
    return out;
  }

  function parseSectionRoute(hash) {
    const rest = hash.slice(SECTION_ROUTE_PREFIX.length);
    const splitAt = rest.indexOf('?');
    // Only a `?` that actually carries a `date` parameter splits the
    // route: a hand-typed old link like `#/section/4.125?foo` keeps its
    // historical reading (the whole remainder is the citation).
    const params = splitAt === -1 ? null : new URLSearchParams(rest.slice(splitAt + 1));
    const wanted = params === null ? null : params.get('date');
    const raw = wanted === null ? rest : rest.slice(0, splitAt);
    const citation = decodeRouteCitation(raw);
    // A date-shaped but impossible calendar date (2026-13-40) is ignored
    // like any malformed date — never offered as a dated eCFR link.
    const linkDate = wanted !== null && isCalendarDate(wanted) ? wanted : null;
    return { view: 'section', citation: citation, linkDate: linkDate };
  }

  function parseRedlineRoute(hash) {
    const params = new URLSearchParams(hash.slice('#/redline?'.length));
    return {
      view: 'redline',
      from: params.get('from') ?? '',
      to: params.get('to') ?? '',
      citation: params.get('citation') ?? '',
      title: params.get('title') ?? '',
    };
  }

  function parseHash() {
    const hash = window.location.hash;
    // Single browse route: no query params — the tree state stays in the click
    // handlers below. Any other unknown hash falls through to the search view.
    if (hash === '#/browse') return { view: 'browse' };
    // The redline route optionally carries its comparison in the hash
    // (`#/redline?from=..&to=..&citation=..&title=..`, issue #371) so a
    // shared link reopens the same comparison in a fresh tab; the bare
    // route keeps its historical empty-form behaviour.
    if (hash === '#/redline' || hash.indexOf('#/redline?') === 0) return parseRedlineRoute(hash);
    if (hash.indexOf(SECTION_ROUTE_PREFIX) === 0) return parseSectionRoute(hash);
    let rest = hash.indexOf('#/search') === 0 ? hash.slice('#/search'.length) : '';
    if (rest.charAt(0) === '?') rest = rest.slice(1);
    const params = new URLSearchParams(rest);
    return {
      view: 'search',
      q: params.get('q') === null ? '' : params.get('q'),
      title: params.get('title') || '',
      kind: params.get('kind') === null ? '' : params.get('kind'),
      part: params.get('part') === null ? '' : params.get('part'),
      chapter: params.get('chapter') === null ? '' : params.get('chapter'),
      page: clampInt(params.get('page'), 1, 10000),
      perPage: clampInt(params.get('per_page'), 10, 20),
    };
  }

  function hashForSearch(state) {
    const params = new URLSearchParams();
    if (state.q !== '') params.set('q', state.q);
    if (state.title) params.set('title', state.title);
    if (state.kind === 'section' || state.kind === 'appendix') params.set('kind', state.kind);
    if (state.part !== '') params.set('part', state.part);
    if (state.chapter !== '') params.set('chapter', state.chapter);
    if (state.page > 1) params.set('page', String(state.page));
    if (state.perPage !== 10) params.set('per_page', String(state.perPage));
    const query = params.toString();
    return '#/search' + (query === '' ? '' : '?' + query);
  }

  function withPage(state, page) {
    return {
      view: 'search',
      q: state.q,
      title: state.title,
      kind: state.kind,
      part: state.part,
      chapter: state.chapter,
      page: page,
      perPage: state.perPage,
    };
  }

  function searchUrlFromState(state) {
    const params = new URLSearchParams();
    params.set('q', state.q);
    if (state.title) params.set('title', state.title);
    if (state.kind === 'section' || state.kind === 'appendix') params.set('kind', state.kind);
    if (state.part !== '') params.set('part', state.part);
    if (state.chapter !== '') params.set('chapter', state.chapter);
    params.set('page', String(state.page));
    params.set('per_page', String(state.perPage));
    return '/api/v1/search?' + params.toString();
  }

  function sectionHref(citation) {
    return '#/section/' + encodeURIComponent(citation);
  }

  function appendCitationLink(listItem, citation, title) {
    const link = document.createElement('a');
    link.href = sectionHref(title + ' CFR ' + citation);
    link.textContent = citation;
    listItem.appendChild(link);
  }

  function isWordChar(character) {
    return character !== '' && /[\p{L}\p{N}]/u.test(character);
  }

  function markMatches(container, text, matches) {
    // 'matches' are the lowercased query tokens the API reports as visible in
    // this hit; their character offsets in the snippet are computed HERE and
    // rendered as <mark> elements around known spans. The snippet itself is
    // only ever inserted as text nodes — never parsed as HTML.
    const lower = text.toLowerCase();
    const ranges = [];
    for (let i = 0; i < matches.length; i += 1) {
      const token = String(matches[i]).toLowerCase();
      if (token === '') continue;
      let from = 0;
      for (;;) {
        const at = lower.indexOf(token, from);
        if (at === -1) break;
        if (!isWordChar(lower.charAt(at - 1))) ranges.push([at, at + token.length]);
        from = at + token.length;
      }
    }
    ranges.sort(function (left, right) {
      return left[0] - right[0] || left[1] - right[1];
    });
    const merged = [];
    for (let r = 0; r < ranges.length; r += 1) {
      const range = ranges[r];
      const last = merged[merged.length - 1];
      if (last !== undefined && range[0] <= last[1]) {
        if (range[1] > last[1]) last[1] = range[1];
      } else {
        merged.push([range[0], range[1]]);
      }
    }
    let cursor = 0;
    for (let m = 0; m < merged.length; m += 1) {
      const span = merged[m];
      if (span[0] > cursor) {
        container.appendChild(document.createTextNode(text.slice(cursor, span[0])));
      }
      const mark = document.createElement('mark');
      mark.textContent = text.slice(span[0], span[1]);
      container.appendChild(mark);
      cursor = span[1];
    }
    if (cursor < text.length) {
      container.appendChild(document.createTextNode(text.slice(cursor)));
    }
  }

  /**
   * The notice that this is codified text an agency deviation may replace.
   * Its words, links and date come from the server; without one, nothing shows.
   */
  function appendCodifiedNotice(container, record) {
    const notice = record.codifiedTextNotice;
    if (container === null || notice === null || typeof notice !== 'object') return;
    const line = el('p', 'codified-notice', String(notice.text));
    for (const entry of Array.isArray(notice.links) ? notice.links : []) {
      if (!String(entry.url).startsWith('https://')) continue;
      line.appendChild(document.createTextNode(' '));
      const link = document.createElement('a');
      link.href = entry.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = String(entry.label);
      line.appendChild(link);
    }
    line.appendChild(document.createTextNode(' (checked on ' + String(notice.checkedOn) + ')'));
    container.appendChild(line);
  }

  /** The same notice as plain lines, so a copied citation keeps the warning. */
  function codifiedNoticeLines(record) {
    const notice = record.codifiedTextNotice;
    if (notice === null || typeof notice !== 'object') return [];
    const links = Array.isArray(notice.links) ? notice.links : [];
    return [
      'NOTE: ' + String(notice.text) + ' (checked on ' + String(notice.checkedOn) + ')',
      ...links.map((entry) => String(entry.label) + ': ' + String(entry.url)),
    ];
  }

  function appendHit(hit) {
    const item = document.createElement('li');
    item.className = 'hit';
    // h2, not h3: the search view's own heading level is h2, and the
    // document's outline must not skip a level (the page starts at h1, so
    // the results were an h1 -> h3 jump).
    const heading = document.createElement('h2');
    const link = document.createElement('a');
    link.href = sectionHref(String(hit.title) + ' CFR ' + String(hit.citation));
    const label =
      hit.citationDisplay === undefined ||
      hit.citationDisplay === null ||
      hit.citationDisplay === ''
        ? String(hit.citation)
        : String(hit.citationDisplay);
    link.textContent = label;
    heading.appendChild(link);
    if (hit.direct === true) heading.appendChild(el('span', 'badge', 'direct hit'));
    item.appendChild(heading);
    let part = '';
    if (hit.part !== null && hit.part !== undefined) {
      part = ' — part ' + String(hit.part);
      if (hit.partTitle !== null && hit.partTitle !== undefined && String(hit.partTitle) !== '') {
        part = part + ': ' + String(hit.partTitle);
      }
    }
    item.appendChild(el('p', 'hit-meta', String(hit.heading) + part));
    const snippet = el('p', 'hit-snippet', '');
    markMatches(snippet, String(hit.snippet), Array.isArray(hit.matches) ? hit.matches : []);
    item.appendChild(snippet);
    appendCodifiedNotice(item, hit);
    hitsList.appendChild(item);
  }

  function renderPager(state, total) {
    const pages = Math.max(1, Math.ceil(total / state.perPage));
    pager.appendChild(
      el('p', 'pager-info', 'Page ' + state.page + ' of ' + pages + ' (' + total + ' candidates)'),
    );
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = 'Previous page';
    previous.disabled = state.page <= 1;
    previous.addEventListener('click', function () {
      window.location.hash = hashForSearch(withPage(state, state.page - 1));
    });
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = 'Next page';
    next.disabled = state.page >= pages;
    next.addEventListener('click', function () {
      window.location.hash = hashForSearch(withPage(state, state.page + 1));
    });
    pager.appendChild(previous);
    pager.appendChild(next);
  }

  /** A readable list of quoted terms: "a", "b" or "c". */
  function quoteList(words) {
    const quoted = [];
    for (let i = 0; i < words.length; i += 1) quoted.push('"' + String(words[i]) + '"');
    if (quoted.length === 1) return quoted[0];
    return quoted.slice(0, -1).join(', ') + ' or ' + quoted[quoted.length - 1];
  }

  /**
   * The caution line: what the RESULTS did not speak to, never what Title 38
   * covers. A term can be unmatched because the governing provision sits
   * outside the returned window, because it uses other words, or because the
   * corpus does not discuss it at all — so the wording names only the terms
   * and leaves the reason open.
   */
  function renderSearchCaution(body, total) {
    clear(cautionLine);
    const unmatched = Array.isArray(body.unmatchedTerms) ? body.unmatchedTerms : [];
    if (unmatched.length > 0) {
      cautionLine.textContent =
        'None of these results mention ' +
        quoteList(unmatched) +
        '. The provision that answers your question may not be among them.';
      cautionLine.hidden = false;
      return;
    }
    if (total === 0) {
      cautionLine.textContent =
        'No indexed provision matched these terms. Try different wording, or use Browse to find the relevant part.';
      cautionLine.hidden = false;
      return;
    }
    cautionLine.hidden = true;
  }

  function renderSearchResult(state, ok, body) {
    clear(hitsList);
    clear(pager);
    if (!ok || typeof body.error === 'string') {
      clear(cautionLine);
      cautionLine.hidden = true;
      statusLine.textContent = 'Search failed: ' + plainErrorMessage(body.error, body.message);
      return;
    }
    const total = typeof body.total === 'number' ? body.total : 0;
    const notice = typeof body.notice === 'string' ? body.notice : '';
    applyDemoNotice(body.demo);
    // The count is the CANDIDATE SET — every provision matching at least one
    // query term — not the number of hits on this page. The tier is always
    // the OR tier, so there is no match mode to report.
    statusLine.textContent =
      total +
      ' candidate' +
      (total === 1 ? '' : 's') +
      ' — page ' +
      String(body.page) +
      (notice === '' ? '' : ' — ' + notice);
    const hits = Array.isArray(body.hits) ? body.hits : [];
    for (let i = 0; i < hits.length; i += 1) appendHit(hits[i]);
    renderSearchCaution(body, total);
    renderPager(state, total);
  }

  /**
   * The redline view (M5 slice 2): the line-level diff of ONE provision
   * between two eCFR dates, rendered in the same shape the CLI prints, so
   * a reader sees the same diff in the browser as on the terminal.
   *
   * The wire serves the core's contract verbatim (fromIssueDate,
   * toIssueDate, citation, status, hunks, coarse). The coarse flag is
   * shown explicitly: above the line cap the diff is a whole-block
   * comparison, not a line-by-line one, and the reader must not mistake
   * it for one.
   */
  function renderRedline(state, generation) {
    searchView.hidden = true;
    sectionView.hidden = true;
    browseView.hidden = true;
    redlineView.hidden = false;
    clear(redlineError);
    clear(redlineHeading);
    clear(redlineMeta);
    redlineOutput.textContent = '';
    const from = state && typeof state.from === 'string' ? state.from : '';
    const to = state && typeof state.to === 'string' ? state.to : '';
    const citation = state && typeof state.citation === 'string' ? state.citation : '';
    const title = state && typeof state.title === 'string' ? state.title : '';
    redlineTitle = /^\d{1,2}$/.test(title) ? title : '';
    redlineFrom.value = from;
    redlineTo.value = to;
    redlineCitation.value = citation;
    // A complete compare link opens straight into its comparison (the
    // fresh-tab case); a bare or partial route just shows the form.
    if (from !== '' && to !== '' && citation !== '') {
      redlineRequestId += 1;
      loadRedline(from, to, citation, generation, redlineRequestId, title);
    }
  }

  /** Leaving the redline route clears it, so a hidden view holds no stale diff. */
  function clearRedline() {
    redlineView.hidden = true;
    clear(redlineError);
    clear(redlineHeading);
    clear(redlineMeta);
    redlineOutput.textContent = '';
  }

  function redlineHunkLine(hunk) {
    const from =
      hunk.fromLine === null || hunk.fromLine === undefined ? '-' : String(hunk.fromLine);
    const to = hunk.toLine === null || hunk.toLine === undefined ? '-' : String(hunk.toLine);
    let prefix = ' ';
    if (hunk.type === 'del') prefix = '-';
    else if (hunk.type === 'add') prefix = '+';
    return 'L' + from + ' | L' + to + ' | ' + prefix + ' ' + String(hunk.text);
  }

  function showRedlineError(message) {
    redlineError.textContent = message;
    redlineHeading.textContent = '';
    redlineMeta.textContent = '';
    redlineOutput.textContent = '';
  }

  /**
   * Whether a citation field already carries its own title authority, in
   * any form the core parser accepts (`38 CFR 4.130`, `38 C.F.R. § 4.130`,
   * or an agency name that stands for Title 48, `FAR 52.204-21`;
   * manual scan mirroring src/core/citations.ts, since the browser file's
   * linter rejects the nested-quantifier regex). Used to decide whether a
   * preserved route title may ride along on submit.
   */
  function hasTitledCitationPrefix(citation) {
    if (/^(?:FAR|DFARS)\s/i.test(citation)) return true;
    const head = /^(\d{1,2})\s+/.exec(citation);
    if (head === null) return false;
    let rest = citation.slice(head[0].length);
    for (const letter of ['C', 'F', 'R']) {
      if (rest.toUpperCase().charAt(0) !== letter) return false;
      rest = rest.slice(1);
      if (rest.startsWith('.')) rest = rest.slice(1);
    }
    rest = rest.trimStart();
    if (rest.startsWith('§')) rest = rest.slice(1).trimStart();
    return rest.length > 0;
  }

  function stripPartScope(citation) {
    // Mirrors the core mint/strip rule (src/core/citations.ts): sync mints
    // ` (part <any non-space, non-paren token>)`, so the strip accepts the
    // same token rather than assuming numeric parts.
    return String(citation).replace(/\s+\(part\s+[^()\s]+\)$/, '');
  }

  function datedEcfrLink(title, citation, date) {
    const upstream = stripPartScope(citation);
    const segment = /^Appendix\b/i.test(upstream) ? 'appendix-' : 'section-';
    return (
      'https://www.ecfr.gov/on/' +
      date +
      '/title-' +
      String(title) +
      '/' +
      segment +
      encodeURIComponent(upstream)
    );
  }

  function fillRedline(body) {
    const status = String(body.status);
    redlineHeading.textContent =
      String(body.title) + ' CFR ' + String(body.citation) + ': ' + status;
    let meta = 'from ' + String(body.fromIssueDate) + ' to ' + String(body.toIssueDate);
    if (body.coarse === true) {
      meta += ' — coarse diff: the provision is too large for a line-by-line comparison';
    }
    // The limit on what the two dates mean travels with the comparison
    // itself, so a reader of the change view is not left to find it
    // elsewhere. It is a sentence, not a link, and it is set as text.
    if (typeof body.notice === 'string' && body.notice !== '') {
      meta += ' — ' + body.notice;
    }
    clear(redlineMeta);
    redlineMeta.textContent = meta;
    // Dated source links for exactly the dates whose text exists in this
    // comparison (an added provision has no from-date text to link to).
    const addDatedLink = (date) => {
      redlineMeta.appendChild(document.createTextNode(' — '));
      const link = document.createElement('a');
      link.href = datedEcfrLink(body.title, body.citation, date);
      link.textContent = 'eCFR at ' + date;
      redlineMeta.appendChild(link);
    };
    if (body.fromText !== undefined) addDatedLink(String(body.fromIssueDate));
    if (body.toText !== undefined) addDatedLink(String(body.toIssueDate));
    const lines = [];
    if (status === 'unchanged') {
      lines.push('No text difference between the two dates.');
    } else {
      lines.push(
        '        | ' + String(body.fromIssueDate) + ' | ' + String(body.toIssueDate) + ' | text',
      );
      const hunks = Array.isArray(body.hunks) ? body.hunks : [];
      for (let i = 0; i < hunks.length; i += 1) lines.push(redlineHunkLine(hunks[i]));
    }
    redlineOutput.textContent = lines.join('\n');
  }

  function loadRedline(from, to, citation, generation, requestId, title) {
    clear(redlineError);
    redlineOutput.textContent = 'Loading…';
    const params = new URLSearchParams();
    params.set('from', from);
    params.set('to', to);
    params.set('citation', citation);
    if (typeof title === 'string' && title !== '') params.set('title', title);
    fetch('/api/v1/redline?' + params.toString())
      .then(function (response) {
        return response.json().then(function (body) {
          return { ok: response.ok, body: body };
        });
      })
      .then(function (result) {
        if (generation !== routeGeneration) return;
        if (requestId !== redlineRequestId) return;
        if (!result.ok || typeof result.body.error === 'string') {
          showRedlineError(
            'Redline failed: ' + plainErrorMessage(result.body.error, result.body.message),
          );
          return;
        }
        fillRedline(result.body);
      })
      .catch(function (error) {
        if (generation !== routeGeneration) return;
        if (requestId !== redlineRequestId) return;
        showRedlineError(
          'Request failed: ' + String(error && error.message ? error.message : error),
        );
      });
  }

  redlineForm.addEventListener('submit', function (event) {
    event.preventDefault();
    const from = redlineFrom.value.trim();
    const to = redlineTo.value.trim();
    const citation = redlineCitation.value.trim();
    // Every submission attempt takes a fresh request identity, including an
    // invalid one, so a response from a previous attempt can never overwrite
    // this attempt's result and an in-flight request is invalidated.
    redlineRequestId += 1;
    const requestId = redlineRequestId;
    // Invalid submission policy: a client-rejected submission does not fetch.
    // It clears any previously displayed comparison and shows the reason, so
    // a stale result is never presented as the answer to the current form;
    // taking the fresh identity above also invalidates any in-flight request.
    if (from === '' || to === '' || citation === '') {
      showRedlineError('A from date, a to date and a citation are all required.');
      return;
    }
    // The comparison state travels in the hash (issue #371): submitting
    // rewrites the route, and renderRedline prefills + auto-loads from
    // it — so the address bar link reopens this exact comparison. An
    // unchanged hash fires no hashchange, so load directly.
    // Preserve the route's title for a bare citation; a citation the
    // reader edited into title-qualified form carries its own authority
    // and the preserved one must not override it.
    const title = hasTitledCitationPrefix(citation) ? '' : redlineTitle;
    const params = new URLSearchParams();
    params.set('from', from);
    params.set('to', to);
    params.set('citation', citation);
    if (title !== '') params.set('title', title);
    const hash = '#/redline?' + params.toString();
    if (hash !== window.location.hash) {
      window.location.hash = hash;
      return;
    }
    loadRedline(from, to, citation, routeGeneration, requestId, title);
  });

  function hasNonDefaultAdvancedFilters(state) {
    return (
      state.kind === 'section' ||
      state.kind === 'appendix' ||
      state.part !== '' ||
      state.chapter !== '' ||
      state.perPage !== 10
    );
  }

  function syncSearchFilters(state) {
    const details = byId('search-filters');
    if (details !== null && hasNonDefaultAdvancedFilters(state)) details.open = true;
  }

  function renderSearch(state, generation) {
    searchView.hidden = false;
    sectionView.hidden = true;
    browseView.hidden = true;
    clearRedline();
    qInput.value = state.q;
    if (titleInput !== null) {
      ensureTitleOption(titleInput, state.title);
      titleInput.value = state.title;
    }
    kindSelect.value = state.kind === 'section' || state.kind === 'appendix' ? state.kind : '';
    partInput.value = state.part;
    chapterInput.value = state.chapter;
    perPageSelect.value = String(state.perPage);
    syncSearchFilters(state);
    void loadTitleOptions();
    clear(hitsList);
    clear(pager);
    if (state.q === '') {
      statusLine.textContent = 'Enter a query of at least 3 characters.';
      return;
    }
    statusLine.textContent = 'Searching…';
    fetch(searchUrlFromState(state))
      .then(function (response) {
        return response.json().then(function (body) {
          return { ok: response.ok, body: body };
        });
      })
      .then(function (result) {
        // Ownership check AFTER the body has been parsed: a slow parse
        // must not let a superseded response repaint the current view.
        if (generation !== routeGeneration) return;
        renderSearchResult(state, result.ok, result.body);
      })
      .catch(function (error) {
        if (generation !== routeGeneration) return;
        clear(hitsList);
        clear(pager);
        clear(cautionLine);
        cautionLine.hidden = true;
        statusLine.textContent =
          'Request failed: ' + String(error && error.message ? error.message : error);
      });
  }

  /** The cells of one pipe row, with the escaped pipes unescaped. */
  function tableCells(line) {
    const trimmed = line.trim();
    if (trimmed.indexOf('|') === -1) return [];
    const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    const cells = [];
    let current = '';
    for (let index = 0; index < inner.length; index += 1) {
      const char = inner.charAt(index);
      // A cell's own pipe is escaped by the parser; the separator row and
      // the cell boundary are not.
      if (char === '\\' && inner.charAt(index + 1) === '|') {
        current += '|';
        index += 1;
        continue;
      }
      if (char === '|') {
        cells.push(current.trim());
        current = '';
        continue;
      }
      current += char;
    }
    cells.push(current.trim());
    return cells;
  }

  /** True when the line is a markdown table row. */
  function isPipeRow(line) {
    return line.trim().indexOf('|') === 0;
  }

  /** True when the row is the table's separator (a row of dashes). */
  function isSeparatorRow(line) {
    const cells = tableCells(line);
    // The alignment colons are part of the dialect: the repository's own
    // table parser accepts `| :--- | ---: |`, so the renderer does too.
    return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
  }

  /**
   * True when the line at `index` starts a markdown table.
   *
   * A table is a header row and a separator row. A line that merely
   * begins with a pipe is a paragraph that happens to start with one, and
   * rendering it as a table would show a table with no body — and no way
   * to read what the line said.
   */
  function isTableStart(lines, index) {
    if (!isPipeRow(lines[index] ?? '')) return false;
    return isSeparatorRow(lines[index + 1] ?? '');
  }

  /** One markdown table, as a real table. */
  function renderTable(rows) {
    const table = el('table', 'rating-table');
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const cell of tableCells(rows[0] ?? '')) headRow.appendChild(el('th', '', cell));
    head.appendChild(headRow);
    table.appendChild(head);
    const body = document.createElement('tbody');
    // The parser emits a separator row under the header; a table without one
    // has no row to skip.
    const bodyRows =
      rows.length > 1 && isSeparatorRow(rows[1] ?? '') ? rows.slice(2) : rows.slice(1);
    for (const line of bodyRows) {
      const row = document.createElement('tr');
      for (const cell of tableCells(line)) row.appendChild(el('td', '', cell));
      body.appendChild(row);
    }
    table.appendChild(body);
    return table;
  }

  /**
   * Undo the escaping the connector applies to a provision's Markdown.
   *
   * The connector escapes the Markdown constructs that would render as a
   * link, an image or raw HTML, so that a Markdown renderer shows them as
   * written. This view is plain text, so it would show the escaped form
   * literally - "&lt;" instead of "<". The escapes are undone here, and
   * the DOM is still filled with text and never with markup.
   */
  function unescapeMarkdown(text) {
    return String(text)
      .replace(/&lt;/g, '<')
      .replace(/\\\]\(/g, '](')
      .replace(/!\\\[/g, '![')
      .replace(/\\\[/g, '[');
  }

  /**
   * Render a provision's markdown into the DOM.
   *
   * A provision arrives in TWO renderings: `text` (pipe-joined rows with no
   * separator) and `markdown` (a real markdown table). The UI used the
   * first, so § 4.130's rating tables — the most-read provision for this
   * audience — came out as an unaligned run-on block that wrapped
   * unpredictably on a narrow screen. The structured rendering was already
   * in the payload; the UI just did not use it.
   *
   * This renders the three shapes the parser emits — headings, paragraphs
   * and tables — with `createElement` and `textContent`, like everything
   * else here, so the no-HTML-sink posture holds: regulatory text never
   * reaches one.
   */
  function renderMarkdown(container, markdown) {
    clear(container);
    // CRLF is one line break, not two: a carriage left at the end of a
    // heading is a character the reader sees.
    const lines = unescapeMarkdown(
      String(markdown === undefined || markdown === null ? '' : markdown),
    ).split(/\r?\n/);
    let index = 0;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (line.trim() === '') {
        index += 1;
        continue;
      }
      if (isTableStart(lines, index)) {
        index = renderTableBlock(container, lines, index);
        continue;
      }
      if (/^###\s/.test(line)) {
        container.appendChild(el('h3', '', line.replace(/^###\s+/, '')));
        index += 1;
        continue;
      }
      index = renderParagraphBlock(container, lines, index);
    }
  }

  /** The table at `index`, and the index of the first line after it. */
  function renderTableBlock(container, lines, index) {
    const rows = [];
    while (index < lines.length && isPipeRow(lines[index] ?? '')) {
      rows.push(lines[index] ?? '');
      index += 1;
    }
    container.appendChild(renderTable(rows));
    return index;
  }

  /** The paragraph at `index`, and the index of the first line after it. */
  function renderParagraphBlock(container, lines, index) {
    const paragraph = [];
    while (index < lines.length) {
      const next = lines[index] ?? '';
      if (next.trim() === '' || isTableStart(lines, index) || /^###\s/.test(next)) break;
      paragraph.push(next);
      index += 1;
    }
    if (paragraph.length > 0) container.appendChild(el('p', '', paragraph.join('\n')));
    return index;
  }

  /**
   * The provision's statutory authority (issue #399): U.S. Code citations
   * from its section/part/subpart authority notes, linked to the current
   * Code where a supported permalink exists. Unsupported citations stay
   * source text — never a guessed destination. With no notes at all the
   * list says so plainly instead of implying there is no statute.
   */
  function fillStatutoryAuthority(section) {
    if (sectionAuthority === null) return;
    clear(sectionAuthority);
    const entries = Array.isArray(section.statutoryAuthority) ? section.statutoryAuthority : [];
    if (sectionAuthorityHeading !== null) {
      // Mirror the link-rendering predicate exactly: a heading promising
      // links must not appear when nothing rendered as a link.
      sectionAuthorityHeading.textContent = entries.some(
        (entry) =>
          entry !== null &&
          typeof entry === 'object' &&
          typeof entry.url === 'string' &&
          entry.url !== '',
      )
        ? 'Statutory authority — links open the current U.S. Code'
        : 'Statutory authority';
    }
    if (entries.length === 0) {
      sectionAuthority.appendChild(el('li', '', 'No statutory authority note in this copy.'));
      return;
    }
    for (const entry of entries) {
      if (entry === null || typeof entry !== 'object') continue;
      const item = document.createElement('li');
      const label =
        String(entry.uscTitle) +
        ' U.S.C. § ' +
        String(entry.uscSection) +
        ' (' +
        String(entry.scope) +
        ' authority)';
      if (typeof entry.url === 'string' && entry.url !== '') {
        const link = document.createElement('a');
        link.href = entry.url;
        link.textContent = label;
        item.appendChild(link);
      } else {
        item.textContent = label;
      }
      sectionAuthority.appendChild(item);
    }
  }

  function fillCompareLink(section) {
    if (sectionCompareLink === null) return;
    const compareParams = new URLSearchParams();
    compareParams.set('title', String(section.title));
    compareParams.set(
      'citation',
      String(section.title) + ' CFR ' + stripPartScope(section.citation),
    );
    sectionCompareLink.href = '#/redline?' + compareParams.toString();
  }

  function fillSection(section, linkDate) {
    setCurrentSection(section);
    sectionHeading.textContent = String(section.heading);
    applyDemoNotice(section.demo);
    const crumbs = [];
    if (typeof section.kind === 'string') crumbs.push(section.kind);
    if (typeof section.chapter === 'string' && section.chapter !== '') {
      crumbs.push('Chapter ' + section.chapter);
    }
    if (typeof section.part === 'string' && section.part !== '')
      crumbs.push('Part ' + section.part);
    if (typeof section.subpart === 'string' && section.subpart !== '') {
      crumbs.push('Subpart ' + section.subpart);
    }
    if (typeof section.path === 'string' && section.path !== '') crumbs.push(section.path);
    sectionPath.textContent = crumbs.join(' › ');
    let meta = 'Issue date: ' + String(section.issueDate);
    if (section.indexStale === true) meta += ' — index stale';
    sectionMeta.textContent = meta;
    if (typeof section.notice === 'string' && section.notice !== '') {
      sectionMeta.appendChild(document.createTextNode(' — ' + section.notice));
    }
    appendCodifiedNotice(sectionCodified, section);
    // The markdown is the structured rendering — the one with the rating
    // tables intact. The text is the fallback, for a payload that does not
    // carry it. A markdown body that is only whitespace carries nothing
    // either, and the text is what the reader should see.
    const markdown = typeof section.markdown === 'string' ? section.markdown : '';
    renderMarkdown(sectionText, markdown.trim() === '' ? String(section.text) : markdown);
    fillCitationBlock(section);
    fillStatutoryAuthority(section);
    fillCompareLink(section);
    fillDateMismatch(section, linkDate);
    fillShareLink(section);
    fillReferences(section);
    fillCitedBy(section);
  }

  /**
   * The provisions this one cites. A link when the provision is in this
   * copy; when it is not, the citation marked "not in this copy" — which
   * says what is true: the provision is not in THIS index. "not indexed"
   * reads as "this does not exist", which is a different claim — a section
   * can be in the CFR and missing from this copy. The pilot protocol
   * records this wording as the reason a participant has to make the
   * tool's inference for it.
   */
  function fillReferences(section) {
    const references = Array.isArray(section.references) ? section.references : [];
    const crossReferences = Array.isArray(section.crossReferences) ? section.crossReferences : [];
    for (let i = 0; i < references.length; i += 1) {
      const reference = references[i];
      const item = document.createElement('li');
      if (reference.available === true) {
        appendCitationLink(item, String(reference.citation), section.title);
      } else {
        item.textContent = String(reference.citation) + ' (not in this copy)';
      }
      sectionReferences.appendChild(item);
    }
    for (let j = 0; j < crossReferences.length; j += 1) {
      const cross = crossReferences[j];
      const item = document.createElement('li');
      const label = cross.title + ' CFR ' + cross.citation;
      if (cross.available === true) {
        const link = document.createElement('a');
        link.href = sectionHref(label);
        link.textContent = label;
        item.appendChild(link);
      } else if (Array.isArray(cross.candidates) && cross.candidates.length > 0) {
        item.appendChild(document.createTextNode(label + ' (multiple parts: '));
        for (let k = 0; k < cross.candidates.length; k += 1) {
          if (k > 0) item.appendChild(document.createTextNode(', '));
          const candidate = String(cross.candidates[k]);
          const link = document.createElement('a');
          link.href = sectionHref(cross.title + ' CFR ' + candidate);
          link.textContent = candidate;
          item.appendChild(link);
        }
        item.appendChild(document.createTextNode(')'));
      } else {
        item.appendChild(
          document.createTextNode(label + ' (not in this copy — Title ' + cross.title + ')'),
        );
        if (typeof cross.ecfrUrl === 'string' && cross.ecfrUrl !== '') {
          item.appendChild(document.createTextNode(' · '));
          const ext = document.createElement('a');
          ext.href = cross.ecfrUrl;
          ext.target = '_blank';
          ext.rel = 'noopener noreferrer';
          ext.textContent = 'Open on eCFR';
          item.appendChild(ext);
        }
      }
      sectionReferences.appendChild(item);
    }
    if (references.length === 0 && crossReferences.length === 0) {
      sectionReferences.appendChild(el('li', '', 'None indexed.'));
    }
  }

  /** The provisions that cite this one. */
  function fillCitedBy(section) {
    const citedBy = Array.isArray(section.citedBy) ? section.citedBy : [];
    for (let j = 0; j < citedBy.length; j += 1) {
      const backItem = document.createElement('li');
      appendCitationLink(backItem, String(citedBy[j]), section.title);
      sectionCitedBy.appendChild(backItem);
    }
    if (citedBy.length === 0) sectionCitedBy.appendChild(el('li', '', 'None indexed.'));
  }

  /**
   * Keep the persistent demo notice in step with what the server says the
   * text behind this payload IS.
   *
   * `demo` is the response's own flag, never a guess from the payload's
   * shape: `true` reveals the banner (supplying its words), `false` hides
   * it again, and a payload that carries no flag at all (browse, redline)
   * leaves it as it was — so the banner persists across routes on a demo
   * server and never appears on a live one. The unhide happens BEFORE the
   * text is set, so the `role="status"` live region is in the tree when
   * its content changes and assistive tech announces the change.
   */
  function applyDemoNotice(demo) {
    if (demoNotice === null) return;
    if (demo === true) {
      demoNotice.hidden = false;
      if (demoNotice.textContent === '') demoNotice.textContent = DEMO_NOTICE_TEXT;
    } else if (demo === false) {
      demoNotice.hidden = true;
    }
  }

  /**
   * The M5 copy block: the citation, heading, source date, the DATED
   * verification URL (the revision this text came from), and — when the
   * text carries an image marker — an explicit incompleteness warning, so
   * a copied citation can never imply complete coverage. Keyboard-reachable
   * button; the block is also shown in a readonly textarea, so it works
   * without clipboard permission.
   */
  /**
   * The copyable link TO THIS APP for the open provision (issue #369):
   * the full `N CFR <citation>` identity — part-qualified duplicates
   * included — plus the issue date this copy is of, so a recipient can
   * tell a newer/older local copy from the text the link was recorded
   * against. Distinct from the dated eCFR source link in the citation
   * block, which points at eCFR, not here.
   */
  function fillShareLink(section) {
    if (sectionLink === null) return;
    const hash =
      '#/section/' +
      encodeURIComponent(String(section.title) + ' CFR ' + String(section.citation)) +
      (isCalendarDate(String(section.issueDate)) ? '?date=' + String(section.issueDate) : '');
    // Trust only a serialized http(s) origin ("null" under an opaque
    // origin would mint a nonsense link), and normalize the pathname to
    // its directory so a stray `/ui.js` path never leaks into the base.
    const loc = window.location;
    const origin =
      typeof loc.origin === 'string' && /^https?:\/\/[^/]+$/.test(loc.origin) ? loc.origin : '';
    let basePath = '';
    if (origin !== '' && typeof loc.pathname === 'string' && loc.pathname !== '') {
      basePath = loc.pathname.endsWith('/')
        ? loc.pathname
        : loc.pathname.slice(0, loc.pathname.lastIndexOf('/') + 1);
    }
    sectionLink.value = origin + basePath + hash;
  }

  /**
   * When a share link carries a recorded date and this copy is of a
   * different issue, say so plainly — an older link must never silently
   * open newer (or older) text under the old date. The dated eCFR text
   * is offered only when an exact source link is known for this record
   * (derived from its dated URL by swapping the `/on/<date>/` segment);
   * a part-qualified record with a known verification gap gets words,
   * not an invented link.
   */
  function fillDateMismatch(section, linkDate) {
    if (sectionDateMismatch === null) return;
    const issueDate = String(section.issueDate);
    if (linkDate === null || linkDate === issueDate) {
      clear(sectionDateMismatch);
      sectionDateMismatch.textContent = '';
      sectionDateMismatch.hidden = true;
      return;
    }
    // Unhide BEFORE populating (the applyDemoNotice pattern), so the
    // role="status" region announces the mismatch when it appears.
    sectionDateMismatch.hidden = false;
    clear(sectionDateMismatch);
    sectionDateMismatch.textContent = '';
    sectionDateMismatch.appendChild(
      document.createTextNode(
        'This link was recorded for ' +
          linkDate +
          ', but this copy is the ' +
          issueDate +
          ' issue — the text below is the ' +
          issueDate +
          ' text, not the linked date. ',
      ),
    );
    const known =
      typeof section.sourceUrlAtIndexDate === 'string' && section.sourceUrlAtIndexDate !== ''
        ? section.sourceUrlAtIndexDate
        : '';
    const marker = '/on/' + issueDate + '/';
    const at = known.indexOf(marker);
    if (at !== -1) {
      const link = document.createElement('a');
      link.href = known.slice(0, at) + '/on/' + linkDate + '/' + known.slice(at + marker.length);
      link.textContent = 'Open the ' + linkDate + ' text at eCFR';
      sectionDateMismatch.appendChild(link);
    } else {
      sectionDateMismatch.appendChild(
        document.createTextNode('No exact dated eCFR link is known for this provision.'),
      );
    }
  }

  function fillCitationBlock(section) {
    const citation = String(section.citation);
    const title = section.title;
    const authority = title + ' CFR';
    let display;
    if (section.kind === 'appendix') {
      display = authority + ' ' + citation;
    } else {
      display = (title === TITLE_38 ? TITLE_38 + ' C.F.R.' : authority) + ' § ' + citation;
    }
    const lines = [];
    lines.push(display);
    if (typeof section.heading === 'string' && section.heading !== '') {
      lines.push(section.heading);
    }
    // The source label names what this text IS: the local index's copy of
    // the eCFR as of its issue date — not the annual CFR edition, whose
    // text can differ. A copied citation must not blur the two.
    lines.push(
      'Source: local eCFR copy of ' +
        authority +
        ' ' +
        citation +
        ' (local index issue date ' +
        String(section.issueDate) +
        ') — not the annual CFR edition.',
    );
    if (section.indexStale === true) {
      // Stale text is a limitation like the demo/image ones below: it
      // goes in the copied block BEFORE the verification link, so a
      // copied citation can never shed the warning and keep the link.
      lines.push(
        'NOTE: STALE COPY — this local index is older than its freshness window, so this text may not be the current regulation; verify against the current eCFR before relying on this citation.',
      );
    }
    lines.push(...codifiedNoticeLines(section));
    // The demo limitation goes BEFORE the verification link, so a copied
    // citation cannot carry a link that makes an abbreviated excerpt read
    // like sourced verbatim text.
    if (section.demo === true) {
      lines.push(
        'NOTE: DEMO MATERIAL — this is a curated demo excerpt; some demo excerpts are complete provisions and some are abbreviated; verify against the current eCFR before relying on this citation.',
      );
    }
    const body = String(section.text);
    if (body.indexOf('[image content not included:') !== -1) {
      lines.push(
        'NOTE: this provision contains graphic content (rating tables) that is NOT included in this text — verify the rating table at eCFR.',
      );
    }
    if (typeof section.sourceUrlAtIndexDate === 'string' && section.sourceUrlAtIndexDate !== '') {
      lines.push('Verify at the indexed revision: ' + section.sourceUrlAtIndexDate);
    } else if (typeof section.sourceUrlGap === 'string' && section.sourceUrlGap !== '') {
      // No exact official link exists for this record: say why, so a copied
      // citation never silently loses its verification line without a word.
      lines.push('Verification gap: ' + section.sourceUrlGap);
    }
    citationBlock.value = lines.join('\n');
  }

  copyButton.addEventListener('click', function () {
    const text = citationBlock.value;
    const clipboard = navigator.clipboard;
    if (clipboard !== undefined && clipboard.writeText !== undefined) {
      // The write can REJECT (blocked permission, non-secure context); an
      // unhandled rejection would surface as a console error and no
      // feedback, so both outcomes report honestly.
      clipboard.writeText(text).then(
        function () {
          copyStatus.textContent = 'Copied — the block below is also selectable.';
        },
        function () {
          copyStatus.textContent = 'Copy was blocked — select the block below and copy it.';
        },
      );
    } else {
      copyStatus.textContent = 'Select the block below and copy it (clipboard unavailable).';
    }
  });

  function renderSection(citation, generation, linkDate) {
    setCurrentSection(null);
    searchView.hidden = true;
    sectionView.hidden = false;
    browseView.hidden = true;
    clearRedline();
    clear(sectionReferences);
    if (sectionAuthority !== null) clear(sectionAuthority);
    if (sectionAuthorityHeading !== null)
      sectionAuthorityHeading.textContent = 'Statutory authority';
    clear(sectionCitedBy);
    clear(sectionText);
    sectionError.textContent = '';
    sectionHeading.textContent = citation;
    sectionPath.textContent = '';
    sectionMeta.textContent = '';
    if (sectionCodified !== null) clear(sectionCodified);
    if (sectionDateMismatch !== null) {
      clear(sectionDateMismatch);
      sectionDateMismatch.textContent = '';
      sectionDateMismatch.hidden = true;
    }
    if (sectionLink !== null) sectionLink.value = '';
    if (sectionCompareLink !== null) sectionCompareLink.href = '#/redline';
    if (citation === '') {
      sectionError.textContent = 'No citation given — use #/section/<citation> or search above.';
      return;
    }
    fetch('/api/v1/sections/' + encodeURIComponent(citation))
      .then(function (response) {
        return response.json().then(function (body) {
          return { ok: response.ok, body: body };
        });
      })
      .then(function (result) {
        if (generation !== routeGeneration) return;
        if (!result.ok || typeof result.body.error === 'string') {
          sectionError.textContent =
            'Failed to load ' +
            citation +
            ': ' +
            plainErrorMessage(result.body.error, result.body.message);
          return;
        }
        fillSection(result.body, linkDate ?? null);
      })
      .catch(function (error) {
        if (generation !== routeGeneration) return;
        sectionError.textContent =
          'Request failed: ' + String(error && error.message ? error.message : error);
      });
  }

  // ---- #/browse: lazy chapter/part/subpart/subject-group tree over /api/v1/browse ----

  /** Node text: the entry's label, or a "type: identifier" fallback. */
  function browseLabel(entry) {
    const label = typeof entry.label === 'string' ? entry.label : '';
    if (label !== '') return label;
    return String(entry.type) + ': ' + String(entry.identifier);
  }

  /** URL for one browse level; omitted levels mean "stop here". */
  function browseUrl(level) {
    const params = new URLSearchParams();
    if (level.title) params.set('title', level.title);
    if (level.subtitle) params.set('subtitle', level.subtitle);
    if (level.subchapter) params.set('subchapter', level.subchapter);
    if (level.chapter !== '') params.set('chapter', level.chapter);
    if (level.part !== '') params.set('part', level.part);
    if (level.subpart !== '') params.set('subpart', level.subpart);
    if (level.subjgrp !== '') params.set('subjgrp', level.subjgrp);
    const query = params.toString();
    return '/api/v1/browse' + (query === '' ? '' : '?' + query);
  }

  /** The next level reached by opening 'entry' from 'parent'. */
  function childLevel(parent, entry) {
    const type = String(entry.type);
    const next = {
      title: parent.title,
      subtitle: parent.subtitle,
      subchapter: parent.subchapter,
      chapter: parent.chapter,
      part: parent.part,
      subpart: parent.subpart,
      subjgrp: parent.subjgrp,
    };
    if (type === 'subtitle') next.subtitle = String(entry.identifier);
    else if (type === 'subchapter') next.subchapter = String(entry.identifier);
    else if (type === 'chapter') next.chapter = String(entry.identifier);
    else if (type === 'part') next.part = String(entry.identifier);
    else if (type === 'subpart') next.subpart = String(entry.identifier);
    else if (type === 'subject_group') next.subjgrp = String(entry.identifier);
    return next;
  }

  function appendBrowseEntry(item, entry, level) {
    const type = String(entry.type);
    const text = browseLabel(entry);
    if (type === 'section' || type === 'appendix') {
      // Leaf-linking rule: both identifiers are citations the reader route
      // accepts — appendix identifiers are full citations ("Appendix A to
      // Part 4"), section identifiers bare citations ("18.1").
      const leaf = document.createElement('a');
      leaf.href = sectionHref(
        level.title ? level.title + ' CFR ' + String(entry.identifier) : String(entry.identifier),
      );
      leaf.textContent = text;
      item.appendChild(leaf);
      return;
    }
    // A subject group is a DESCENDABLE level: its sections are the ones the
    // flat tree could not reach (1,910 of the corpus's 2,953 sections), so the
    // row opens them instead of rendering as inert text.
    if (['subtitle', 'subchapter', 'chapter', 'part', 'subpart', 'subject_group'].includes(type)) {
      const nav = document.createElement('button');
      nav.type = 'button';
      nav.textContent = text;
      nav.addEventListener('click', function () {
        // A click is not a navigation, but the level it starts must still
        // belong to the CURRENT route: a click after the user left the
        // browse view must not push a level or paint the tree.
        loadBrowseLevel(childLevel(level, entry), routeGeneration);
      });
      item.appendChild(nav);
      return;
    }
    // Any other type (a level the wire cannot descend into): entries are flat
    // {type, identifier, label} — no deeper fetch exists, so the row renders
    // expanded in place: label only, no link, no request, no dead end.
    item.textContent = text;
  }

  /** Breadcrumb from the deepest response's path; back-links restore the stack. */
  function renderBrowseCrumbs(levels) {
    clear(browseCrumbs);
    const deepest = levels[levels.length - 1];
    // path includes the deepest node as its last entry, and levels[0].node is
    // the root the path never contains — so crumbs[i] always maps to levels[i].
    const entries = [levels[0].result.node].concat(deepest.result.path);
    for (let i = 0; i < entries.length; i += 1) {
      if (i > 0) browseCrumbs.appendChild(document.createTextNode(' › '));
      const text = browseLabel(entries[i]);
      if (i === entries.length - 1) {
        browseCrumbs.appendChild(el('span', 'crumb-current', text));
        continue;
      }
      const back = document.createElement('a');
      back.href = '#/browse';
      back.textContent = text;
      back.addEventListener(
        'click',
        (function (index) {
          return function (event) {
            // Back-links pop the cached stack — they never trigger a fetch.
            event.preventDefault();
            browseLevels = browseLevels.slice(0, index + 1);
            renderBrowseLevel();
          };
        })(i),
      );
      browseCrumbs.appendChild(back);
    }
  }

  function renderBrowseLevel() {
    const level = browseLevels[browseLevels.length - 1];
    clear(browseError);
    if (browseStatus !== null) browseStatus.textContent = '';
    clear(browseList);
    if (browseLevelHeading !== null)
      browseLevelHeading.textContent = browseLabel(level.result.node);
    renderBrowseCrumbs(browseLevels);
    const children = Array.isArray(level.result.children) ? level.result.children : [];
    if (children.length === 0) {
      browseList.appendChild(el('li', '', 'No children at this level.'));
      return;
    }
    for (let i = 0; i < children.length; i += 1) {
      const item = document.createElement('li');
      appendBrowseEntry(item, children[i], level);
      browseList.appendChild(item);
    }
  }

  function showBrowseError(message) {
    if (browseLevels.length > 0) renderBrowseLevel();
    else {
      if (browseLevelHeading !== null) browseLevelHeading.textContent = '';
      clear(browseCrumbs);
      clear(browseList);
    }
    browseError.textContent = message;
    if (browseStatus !== null) browseStatus.textContent = '';
  }

  function loadBrowseLevel(level, generation) {
    clear(browseError);
    clear(browseCrumbs);
    clear(browseList);
    if (browseLevelHeading !== null) browseLevelHeading.textContent = '';
    if (browseStatus !== null) browseStatus.textContent = 'Loading title structure…';
    fetch(browseUrl(level))
      .then(function (response) {
        return response.json().then(function (body) {
          return { ok: response.ok, body: body };
        });
      })
      .then(function (result) {
        if (generation !== routeGeneration) return;
        if (!result.ok || typeof result.body.error === 'string') {
          showBrowseError(
            'Browse failed: ' + plainErrorMessage(result.body.error, result.body.message),
          );
          return;
        }
        browseLevels.push({ ...level, result: result.body });
        renderBrowseLevel();
      })
      .catch(function (error) {
        if (generation !== routeGeneration) return;
        showBrowseError(
          'Request failed: ' + String(error && error.message ? error.message : error),
        );
      });
  }

  function renderBrowse(generation) {
    searchView.hidden = true;
    sectionView.hidden = true;
    browseView.hidden = false;
    clearRedline();
    if (browseHeading !== null) browseHeading.textContent = 'Browse the CFR';
    void loadTitleOptions().then(function (ok) {
      if (generation !== routeGeneration) return;
      if (browseLevels.length > 0) {
        renderBrowseLevel();
        return;
      }
      const title = browseTitle === null ? '' : browseTitle.value;
      if (title === '') {
        clear(browseError);
        clear(browseCrumbs);
        clear(browseList);
        if (browseLevelHeading !== null) browseLevelHeading.textContent = '';
        if (browseStatus !== null)
          browseStatus.textContent =
            ok === false && !titlesLoaded
              ? 'Could not load indexed titles. Reload to try again.'
              : 'Select an indexed title to browse.';
        return;
      }
      loadBrowseLevel(
        { title: title, chapter: '', part: '', subpart: '', subjgrp: '' },
        generation,
      );
    });
  }

  if (browseForm !== null && browseTitle !== null) {
    browseForm.addEventListener('submit', function (event) {
      event.preventDefault();
      const title = browseTitle.value;
      if (title === '') {
        if (browseStatus !== null) browseStatus.textContent = 'Select an indexed title to browse.';
        return;
      }
      browseLevels = [];
      routeGeneration += 1;
      loadBrowseLevel(
        { title: title, chapter: '', part: '', subpart: '', subjgrp: '' },
        routeGeneration,
      );
    });
  }

  searchForm.addEventListener('submit', function (event) {
    event.preventDefault();
    window.location.hash = hashForSearch({
      view: 'search',
      q: qInput.value.trim(),
      title: titleInput === null ? '' : titleInput.value,
      kind: kindSelect.value,
      part: partInput.value.trim(),
      chapter: chapterInput.value.trim(),
      page: 1,
      perPage: clampInt(perPageSelect.value, 10, 20),
    });
  });

  // The tab that is current for a route. A section is reached from a search
  // hit, so the Search tab is the current one there.
  const TAB_FOR_VIEW = {
    search: 'search',
    section: 'search',
    browse: 'browse',
    redline: 'redline',
  };

  /**
   * Mark the current tab for assistive technology.
   *
   * The tabs are links, and a link that is the current view is what
   * `aria-current="page"` is for: without it a screen-reader user is told
   * which views EXIST but never which one they are looking at.
   */
  function markActiveTab(view) {
    const current = TAB_FOR_VIEW[view] || 'search';
    const names = ['search', 'browse', 'redline'];
    for (let i = 0; i < names.length; i += 1) {
      const tab = byId('tab-' + names[i]);
      if (tab === null) continue;
      if (names[i] === current) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
  }

  /**
   * Move the keyboard to the view that just opened.
   *
   * The heading takes the focus, and it takes it WITHOUT becoming a tab
   * stop: `tabindex="-1"` makes an element focusable on demand without
   * putting it in the tab order.
   */
  function moveFocusTo(view) {
    const target = byId(VIEW_HEADINGS[view]);
    if (target === null || typeof target.focus !== 'function') return;
    target.focus();
  }

  /**
   * Say which view opened.
   *
   * The live region carries the change of view, because a screen-reader
   * user gets no other signal that the page they were on is gone.
   */
  function announceView(view) {
    if (announcer === null) return;
    announcer.textContent = VIEW_LABELS[view] || '';
  }

  /**
   * True when the fragment is one of this app's routes.
   *
   * Everything else — the skip link's `#main`, an anchor someone typed —
   * is a fragment, not a destination, and must not change the view.
   */
  function isRouteHash(hash) {
    return hash === '' || hash.indexOf('#/') === 0;
  }

  /**
   * The skip link reaches the content — it does not navigate.
   *
   * The link points at `#main`, and a router that reads every fragment as a
   * route would throw away the view the reader was in — and the query they
   * had typed — to show them the search form again. So the click is handled
   * here: the fragment never changes, and the focus lands on the content
   * the link names.
   */
  function wireSkipLink() {
    const link = byId('skip-link');
    if (link === null || typeof link.addEventListener !== 'function') return;
    link.addEventListener('click', (event) => {
      if (event && typeof event.preventDefault === 'function') event.preventDefault();
      const main = byId('main');
      if (main === null || typeof main.focus !== 'function') return;
      main.focus();
    });
  }

  const PREVIEW_CACHE_CAP = 50;
  const previewCache = new Map();
  let previewGeneration = 0;
  let pendingSearchFocus = false;

  function hideRefPreview() {
    previewGeneration += 1;
    if (refPreview !== null) {
      refPreview.hidden = true;
      clear(refPreview);
    }
  }

  function renderRefPreviewCard(section) {
    if (refPreview === null) return;
    clear(refPreview);
    const header = el('div', 'ref-preview-header');
    const titleLabel =
      section.kind === 'appendix'
        ? section.title + ' CFR ' + section.citation
        : section.title + ' CFR § ' + section.citation;
    header.appendChild(el('strong', '', titleLabel + ' — ' + section.heading));
    const closeBtn = el('button', '', 'Close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close preview');
    closeBtn.addEventListener('click', hideRefPreview);
    header.appendChild(closeBtn);
    refPreview.appendChild(header);

    const rawText = String(section.text || '').trim();
    const excerpt = rawText.length > 240 ? rawText.slice(0, 240).trimEnd() + '…' : rawText;
    refPreview.appendChild(el('p', '', excerpt));
    appendCodifiedNotice(refPreview, section);
    const metaParts = ['Preview from local index (as of ' + section.issueDate + ')'];
    if (section.demo === true) metaParts.push('demo material — verify against eCFR');
    else if (section.indexStale === true) metaParts.push('stale index');
    refPreview.appendChild(el('p', 'ref-preview-meta', metaParts.join(' · ')));
    refPreview.hidden = false;
  }

  function previewCitationHref(href) {
    if (refPreview === null || typeof href !== 'string' || !href.startsWith('#/section/')) return;
    const raw = href.slice('#/section/'.length).split('?')[0] || '';
    const citation = decodeRouteCitation(raw);
    if (citation === '') return;
    previewGeneration += 1;
    const cached = previewCache.get(citation);
    if (cached !== undefined) {
      renderRefPreviewCard(cached);
      return;
    }
    const gen = previewGeneration;
    fetch('/api/v1/sections/' + encodeURIComponent(citation))
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (body) {
        if (gen !== previewGeneration || !body) return;
        if (previewCache.size >= PREVIEW_CACHE_CAP) {
          const oldest = previewCache.keys().next().value;
          if (oldest !== undefined) previewCache.delete(oldest);
        }
        previewCache.set(citation, body);
        renderRefPreviewCard(body);
      })
      .catch(function () {
        // Preview is best-effort; ignore transient errors.
      });
  }

  function wirePreviewContainer(container) {
    if (container === null || typeof container.addEventListener !== 'function') return;
    const onActivate = function (event) {
      const target = event && event.target;
      if (target === null || target === undefined || target.tagName !== 'A') return;
      const href =
        typeof target.getAttribute === 'function' ? target.getAttribute('href') : target.href;
      previewCitationHref(href);
    };
    container.addEventListener('mouseover', onActivate);
    container.addEventListener('focusin', onActivate);
  }

  function isEditableTarget(target) {
    if (target === null || target === undefined) return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function moveSearchHitFocus(delta) {
    if (hitsList === null || typeof hitsList.querySelectorAll !== 'function') return;
    const links = Array.prototype.slice.call(hitsList.querySelectorAll('a[href^="#/section/"]'));
    if (links.length === 0) return;
    const active = document.activeElement;
    const current = links.indexOf(active);
    const nextIndex =
      current === -1
        ? delta > 0
          ? 0
          : links.length - 1
        : (current + delta + links.length) % links.length;
    const target = links[nextIndex];
    if (target && typeof target.focus === 'function') target.focus();
  }

  function focusSearchInput(event) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (lastView !== 'search') {
      pendingSearchFocus = true;
      window.location.hash = '#/search';
      return;
    }
    if (qInput !== null && typeof qInput.focus === 'function') qInput.focus();
  }

  function handleGlobalKeydown(event) {
    if (!event || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      hideRefPreview();
      return;
    }
    if (isEditableTarget(event.target)) return;
    if (event.key === '/') {
      focusSearchInput(event);
      return;
    }
    if (event.key === 'c' && lastView === 'section' && copyButton !== null) {
      copyButton.click();
      return;
    }
    if ((event.key === 'j' || event.key === 'k') && lastView === 'search') {
      moveSearchHitFocus(event.key === 'j' ? 1 : -1);
    }
  }

  function wireKeyboardShortcuts() {
    if (typeof document.addEventListener !== 'function') return;
    document.addEventListener('keydown', handleGlobalKeydown);
  }

  function renderRoute() {
    hideRefPreview();
    // A fragment that is not one of this app's routes is not a navigation.
    // The skip link points at `#main`, and a router that treated that as a
    // route would throw away the view the reader was in — and the query
    // they had typed — to show them the search form again.
    //
    // The first render is exempt: a page loaded AT `#main` must still show
    // something.
    if (lastView !== null && !isRouteHash(window.location.hash)) return;
    // Route ownership: every navigation (including an empty search, the
    // browse tree and a repeat of the same route) invalidates the work
    // started by the previous one. A response may only touch the DOM while
    // its generation is still the current one — a late success, a late
    // error or a late body parse must never repaint a view the user has
    // already left (review finding P1-02).
    routeGeneration += 1;
    const generation = routeGeneration;
    const state = parseHash();
    markActiveTab(state.view);
    if (state.view === 'section') renderSection(state.citation, generation, state.linkDate);
    else if (state.view === 'browse') renderBrowse(generation);
    else if (state.view === 'redline') renderRedline(state, generation);
    else renderSearch(state, generation);
    // The keyboard follows the view. The focused element was inside the
    // view that was just hidden, so focus fell back to the body: a keyboard
    // or screen-reader user was dumped at the top of the document with no
    // announcement of the new view and nowhere to go next.
    //
    // Only when the VIEW changed: the first render is not a navigation, and
    // a second search on the same view updates in place — moving the
    // keyboard there would take it away from the field being typed in.
    if (state.view === 'search' && pendingSearchFocus) {
      pendingSearchFocus = false;
      if (qInput !== null && typeof qInput.focus === 'function') qInput.focus();
      if (lastView !== null && lastView !== state.view) announceView(state.view);
    } else if (lastView !== null && lastView !== state.view) {
      moveFocusTo(state.view);
      announceView(state.view);
    }
    lastView = state.view;
  }

  // ---- Session pinboard (localStorage) & Markdown research packet export ----

  const PINBOARD_STORAGE_KEY = 'cfr-free:pinboard:v1';
  const PINBOARD_CAP = 50;
  let currentSection = null;
  let pinnedItems = [];

  function pinIdFor(section) {
    return String(section.title) + ' CFR ' + String(section.citation);
  }

  function optStr(value) {
    return typeof value === 'string' ? value : '';
  }

  function sanitizePinEntry(raw) {
    if (typeof raw !== 'object' || raw === null) return null;
    const id = optStr(raw.id);
    const citation = optStr(raw.citation);
    if (id === '' || citation === '' || typeof raw.heading !== 'string') return null;
    const titleNum = Number(raw.title);
    if (!Number.isInteger(titleNum) || titleNum < 1 || titleNum > 50) return null;
    return {
      id: id,
      title: titleNum,
      citation: citation,
      kind: raw.kind === 'appendix' ? 'appendix' : 'section',
      heading: raw.heading,
      issueDate: optStr(raw.issueDate),
      demo: raw.demo === true,
      indexStale: raw.indexStale === true,
      sourceUrlAtIndexDate: optStr(raw.sourceUrlAtIndexDate),
      sourceUrlGap: optStr(raw.sourceUrlGap),
      excerpt: optStr(raw.excerpt).slice(0, 600),
    };
  }

  function readPinnedItems() {
    try {
      if (typeof localStorage === 'undefined' || localStorage === null) return [];
      const raw = localStorage.getItem(PINBOARD_STORAGE_KEY);
      if (typeof raw !== 'string' || raw === '') return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out = [];
      const seen = new Set();
      for (let i = 0; i < parsed.length && out.length < PINBOARD_CAP; i += 1) {
        const entry = sanitizePinEntry(parsed[i]);
        if (entry !== null && !seen.has(entry.id)) {
          seen.add(entry.id);
          out.push(entry);
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  function writePinnedItems(items) {
    try {
      if (typeof localStorage === 'undefined' || localStorage === null) return;
      localStorage.setItem(PINBOARD_STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Storage may be unavailable or full in private browsing; keep in-memory state.
    }
  }

  function updatePinButton() {
    if (pinButton === null) return;
    if (currentSection === null) {
      pinButton.disabled = true;
      pinButton.textContent = 'Pin provision';
      pinButton.setAttribute('aria-pressed', 'false');
      return;
    }
    const id = pinIdFor(currentSection);
    const isPinned = pinnedItems.some(function (item) {
      return item.id === id;
    });
    pinButton.disabled = false;
    pinButton.textContent = isPinned ? 'Unpin provision' : 'Pin provision';
    pinButton.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
  }

  function setCurrentSection(section) {
    currentSection = section;
    updatePinButton();
  }

  function renderPinboard() {
    if (pinboard === null || pinboardList === null || pinboardCount === null) return;
    pinboardCount.textContent = String(pinnedItems.length);
    clear(pinboardList);
    if (pinnedItems.length === 0) {
      pinboard.hidden = true;
      if (pinboardPacket !== null) {
        pinboardPacket.value = '';
        pinboardPacket.hidden = true;
      }
      if (pinboardStatus !== null) pinboardStatus.textContent = '';
      updatePinButton();
      return;
    }
    for (let i = 0; i < pinnedItems.length; i += 1) {
      const item = pinnedItems[i];
      const li = document.createElement('li');
      const link = document.createElement('a');
      link.href = sectionHref(item.id);
      const citeLabel =
        item.kind === 'appendix'
          ? item.title + ' CFR ' + item.citation
          : item.title + ' CFR § ' + item.citation;
      link.textContent = citeLabel + ' — ' + item.heading;
      li.appendChild(link);
      const removeBtn = el('button', '', 'Remove');
      removeBtn.type = 'button';
      removeBtn.setAttribute('aria-label', 'Remove ' + citeLabel);
      removeBtn.addEventListener('click', function () {
        pinnedItems = pinnedItems.filter(function (entry) {
          return entry.id !== item.id;
        });
        writePinnedItems(pinnedItems);
        renderPinboard();
      });
      li.appendChild(removeBtn);
      pinboardList.appendChild(li);
    }
    pinboard.hidden = false;
    updatePinButton();
  }

  function buildResearchPacketMarkdown(items) {
    const lines = ['# CFR Research Packet', ''];
    if (
      items.some(function (item) {
        return item.demo;
      })
    ) {
      lines.push(
        '> Warning: demo material — curated excerpts, some complete provisions and some abbreviated; verify against the current eCFR.',
      );
      lines.push('');
    }
    if (
      items.some(function (item) {
        return item.indexStale;
      })
    ) {
      lines.push(
        '> Note: one or more pinned provisions came from a stale local index; verify against the current eCFR.',
      );
      lines.push('');
    }
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const headingCite =
        item.kind === 'appendix'
          ? item.title + ' CFR ' + item.citation
          : item.title + ' CFR § ' + item.citation;
      lines.push('## ' + headingCite + ' — ' + item.heading);
      if (item.issueDate !== '') lines.push('- Indexed as of: ' + item.issueDate);
      if (item.demo) lines.push('- Demo material: yes (verify against current eCFR)');
      if (item.sourceUrlAtIndexDate !== '') {
        lines.push('- Verify: ' + item.sourceUrlAtIndexDate);
      } else if (item.sourceUrlGap !== '') {
        lines.push('- Verification gap: ' + item.sourceUrlGap);
      }
      if (item.excerpt !== '') {
        lines.push('');
        const quoted = item.excerpt
          .split(/\r?\n/)
          .map(function (line) {
            return '> ' + line;
          })
          .join('\n');
        lines.push(quoted);
      }
      lines.push('');
    }
    return lines.join('\n').trimEnd() + '\n';
  }

  function togglePinCurrentSection() {
    if (currentSection === null) return;
    const id = pinIdFor(currentSection);
    const existingIndex = pinnedItems.findIndex(function (item) {
      return item.id === id;
    });
    if (existingIndex !== -1) {
      pinnedItems.splice(existingIndex, 1);
      writePinnedItems(pinnedItems);
      renderPinboard();
      return;
    }
    if (pinnedItems.length >= PINBOARD_CAP) {
      if (pinboardStatus !== null) {
        pinboardStatus.textContent =
          'Pinboard limit reached (' +
          PINBOARD_CAP +
          ' provisions). Remove an item to pin another.';
      }
      return;
    }
    const rawText = String(currentSection.text || '').trim();
    const excerpt = rawText.length > 600 ? rawText.slice(0, 600).trimEnd() + '…' : rawText;
    pinnedItems.push({
      id: id,
      title: Number(currentSection.title),
      citation: String(currentSection.citation),
      kind: currentSection.kind === 'appendix' ? 'appendix' : 'section',
      heading: String(currentSection.heading || ''),
      issueDate: String(currentSection.issueDate || ''),
      demo: currentSection.demo === true,
      indexStale: currentSection.indexStale === true,
      sourceUrlAtIndexDate:
        typeof currentSection.sourceUrlAtIndexDate === 'string'
          ? currentSection.sourceUrlAtIndexDate
          : '',
      sourceUrlGap:
        typeof currentSection.sourceUrlGap === 'string' ? currentSection.sourceUrlGap : '',
      excerpt: excerpt,
    });
    writePinnedItems(pinnedItems);
    renderPinboard();
  }

  function copyResearchPacket() {
    if (pinnedItems.length === 0) return;
    const packet = buildResearchPacketMarkdown(pinnedItems);
    if (pinboardPacket !== null) {
      pinboardPacket.value = packet;
      pinboardPacket.hidden = false;
    }
    const clipboard = navigator.clipboard;
    if (clipboard !== undefined && clipboard.writeText !== undefined) {
      clipboard.writeText(packet).then(
        function () {
          if (pinboardStatus !== null) {
            pinboardStatus.textContent = 'Research packet copied to clipboard (also shown below).';
          }
        },
        function () {
          if (pinboardStatus !== null) {
            pinboardStatus.textContent = 'Copy was blocked — select the packet below and copy it.';
          }
        },
      );
    } else if (pinboardStatus !== null) {
      pinboardStatus.textContent = 'Select the packet below and copy it (clipboard unavailable).';
    }
  }

  function clearPinnedItems() {
    pinnedItems = [];
    writePinnedItems(pinnedItems);
    renderPinboard();
  }

  function wirePinboard() {
    pinnedItems = readPinnedItems();
    renderPinboard();
    if (pinButton !== null && typeof pinButton.addEventListener === 'function') {
      pinButton.addEventListener('click', togglePinCurrentSection);
    }
    if (copyPacketButton !== null && typeof copyPacketButton.addEventListener === 'function') {
      copyPacketButton.addEventListener('click', copyResearchPacket);
    }
    if (clearPinsButton !== null && typeof clearPinsButton.addEventListener === 'function') {
      clearPinsButton.addEventListener('click', clearPinnedItems);
    }
  }

  window.addEventListener('hashchange', renderRoute);
  wireSkipLink();
  wirePreviewContainer(sectionReferences);
  wirePreviewContainer(sectionCitedBy);
  wireKeyboardShortcuts();
  wirePinboard();
  // A demo shell marks the notice with `data-demo`; reveal it at load so the
  // banner is visible without interaction while the first payload is still
  // in flight. A live shell never carries the marker, so this is a no-op
  // there — and the script cannot reach the shell's `hidden` state through
  // the payload path until one arrives.
  if (demoNotice !== null && demoNotice.getAttribute('data-demo') === 'true') {
    applyDemoNotice(true);
  }
  renderRoute();
})();
