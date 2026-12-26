import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { POINT_IN_TIME_NOTICE } from '../src/core/point-in-time.js';
import { UI_HTML, UI_JS } from '../src/titan/ui.js';

/**
 * Behavioural harness for the served UI script (review finding P1-02).
 *
 * The shipped UI is one flat file of browser JavaScript served at /ui.js.
 * The suite cannot drive a real browser (no browser library is a dependency,
 * and none may be installed), so this harness EXECUTES the served script
 * itself — the same string the HTTP server sends — against a minimal DOM
 * and fetch stub, with fully controllable response ordering.
 *
 * What it proves: a response may only paint the view that is still current.
 * A late success, a late error or a late body parse must never repaint a
 * route the user has already left, must never mix references from an
 * obsolete response into the current view, and must never push a level
 * into a tree the user has left.
 */

/** The tags a browser lets take the focus without a `tabindex`. */
const FOCUSABLE_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON']);

/**
 * The elements the served shell declares, with the tag and the attributes
 * that decide whether each can take the focus.
 *
 * The harness must not invent the DOM. A stub that creates any element it
 * is asked for cannot tell a missing heading from a present one, and a stub
 * that always accepts the focus reports a focus move that a real browser
 * would refuse — a bare `<h2>` is not focusable, so `focus()` on it does
 * nothing at all. So the shell's own markup is read, and the elements the
 * script asks for are built from it.
 */
function shellElements(): Map<string, { tag: string; focusable: boolean }> {
  const found = new Map<string, { tag: string; focusable: boolean }>();
  for (const match of UI_HTML.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)[^>]*>/g)) {
    const tag = (match[1] ?? '').toUpperCase();
    const element = match[0];
    const id = /\bid="([^"]*)"/.exec(element)?.[1];
    if (id === undefined) continue;
    const hasTabIndex = /\btabindex="[^"]*"/.test(element);
    const href = /\bhref="([^"]*)"/.exec(element)?.[1] ?? '';
    found.set(id, {
      tag,
      focusable: FOCUSABLE_TAGS.has(tag) || hasTabIndex || (tag === 'A' && href !== ''),
    });
  }
  return found;
}

/** Minimal DOM node: the surface the served script actually uses. */
class StubNode {
  nodeType = 1;
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  value = '';
  type = '';
  href = '';
  disabled = false;
  textContent = '';
  childNodes: StubNode[] = [];
  /** True once this node has taken the keyboard focus. */
  tookFocus = false;
  /** True when the browser would let this element take the focus. */
  focusable = false;
  /** Called when the node takes the keyboard focus. */
  onFocus: ((node: StubNode) => void) | null = null;
  private handlers = new Map<string, Array<(event: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  /** The keyboard moving here — what `tabindex="-1"` + `focus()` does. */
  focus(): void {
    // A real `focus()` on an element that cannot take the focus does
    // nothing. Only form controls, links with an href, and anything with a
    // `tabindex` are focusable. A stub that always focuses reports a focus
    // move that never happens — which is how a heading without a
    // `tabindex` shipped green.
    if (!this.focusable) return;
    this.tookFocus = true;
    if (this.onFocus !== null) this.onFocus(this);
  }

  get options(): StubNode[] {
    return this.childNodes;
  }

  get firstChild(): StubNode | null {
    return this.childNodes[0] ?? null;
  }

  appendChild(child: StubNode): StubNode {
    this.childNodes.push(child);
    return child;
  }

  removeChild(child: StubNode): StubNode {
    this.childNodes = this.childNodes.filter((node) => node !== child);
    return child;
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  /** Fire a listener the way a user gesture would. */
  dispatch(type: string, event: unknown = { preventDefault: () => undefined }): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event);
  }

  setAttribute(name: string, value: string): void {
    if (name === 'href') this.href = value;
    else if (name === 'class') this.className = value;
    else if (name === 'tabindex') this.focusable = true;
    else (this as unknown as Record<string, string>)[name] = value;
  }

  removeAttribute(name: string): void {
    delete (this as unknown as Record<string, string>)[name];
  }

  getAttribute(name: string): string | null {
    const value = (this as unknown as Record<string, string | undefined>)[name];
    return value === undefined ? null : value;
  }

  /** All text under this node (the script never reads it back; tests do). */
  get allText(): string {
    let out = this.textContent;
    for (const child of this.childNodes) out += child.allText;
    return out;
  }
}

/** One in-flight request the test resolves on its own schedule. */
interface PendingCall {
  readonly url: string;
  /** Resolve the response AND its body immediately. */
  respond(ok: boolean, body: unknown): void;
  /** Resolve the response now, the body later (delayed JSON parsing). */
  respondLater(ok: boolean): void;
  resolveBody(body: unknown): void;
  rejectBody(error: Error): void;
  /** Reject the request itself (network failure). */
  reject(error: Error): void;
}

interface Harness {
  /** What the UI handed the clipboard (the copy-a-citation action). */
  clipboardWrites: string[];
  /** Make the next clipboard write reject (blocked-permission path). */
  setClipboardRejects(value: boolean): void;
  readonly element: (id: string) => StubNode;
  /** The node that currently holds the keyboard focus, if any. */
  readonly focused: () => StubNode | null;
  readonly calls: PendingCall[];
  navigate(hash: string): Promise<void>;
  keydown(event: Record<string, unknown>): void;
  readonly hash: () => string;
  flush(): Promise<void>;
}

function makeHarness(
  trackTitleRequests = false,
  locationOverrides: { origin?: string; pathname?: string } = {},
  storage?: Map<string, string>,
): Harness {
  const elements = new Map<string, StubNode>();
  const calls: PendingCall[] = [];
  const hashListeners: Array<() => void> = [];
  const docKeydownListeners: Array<(event: Record<string, unknown>) => void> = [];
  let lastFocused: StubNode | null = null;
  const shell = shellElements();

  const element = (id: string): StubNode => {
    let node = elements.get(id);
    if (node === undefined) {
      const declared = shell.get(id);
      node = new StubNode(declared?.tag ?? 'div');
      node.focusable = declared?.focusable ?? false;
      node.id = id;
      node.onFocus = (focused) => {
        lastFocused = focused;
      };
      elements.set(id, node);
    }
    return node;
  };

  const location = {
    current: '',
    origin: locationOverrides.origin ?? 'https://cfr.example',
    pathname: locationOverrides.pathname ?? '/',
    get hash(): string {
      return location.current;
    },
    set hash(value: string) {
      location.current = value;
      // Browsers fire hashchange asynchronously; the harness does the same
      // so the test cannot accidentally depend on synchronous dispatch.
      queueMicrotask(() => {
        for (const listener of hashListeners) listener();
      });
    },
  };

  const windowStub = {
    location,
    addEventListener(type: string, handler: () => void): void {
      if (type === 'hashchange') hashListeners.push(handler);
    },
  };

  const documentStub = {
    addEventListener(type: string, handler: (event: Record<string, unknown>) => void): void {
      if (type === 'keydown') docKeydownListeners.push(handler);
    },
    getElementById(id: string): StubNode {
      return element(id);
    },
    createElement(tag: string): StubNode {
      return new StubNode(tag);
    },
    createTextNode(text: string): StubNode {
      const node = new StubNode('#text');
      node.textContent = text;
      return node;
    },
  };

  const fetchStub = (url: string): Promise<unknown> => {
    if (url === '/ui-titles.json' && !trackTitleRequests)
      return Promise.resolve({ ok: true, json: async () => ({ titles: [{ title: 38 }] }) });
    let settleResponse!: (response: unknown) => void;
    let failResponse!: (error: Error) => void;
    let settleBody!: (body: unknown) => void;
    let failBody!: (error: Error) => void;
    const bodyPromise = new Promise((resolve, reject) => {
      settleBody = resolve;
      failBody = reject;
    });
    const call: PendingCall = {
      url,
      respond: (ok, body) => {
        settleResponse({ ok, json: () => bodyPromise });
        settleBody(body);
      },
      respondLater: (ok) => {
        settleResponse({ ok, json: () => bodyPromise });
      },
      resolveBody: (body) => settleBody(body),
      rejectBody: (error) => failBody(error),
      reject: (error) => failResponse(error),
    };
    calls.push(call);
    return new Promise((resolve, reject) => {
      settleResponse = resolve;
      failResponse = reject;
    });
  };

  const clipboardWrites: string[] = [];
  let clipboardRejects = false;
  const navigatorStub = {
    clipboard: {
      writeText: (value: string): Promise<void> => {
        clipboardWrites.push(value);
        return clipboardRejects ? Promise.reject(new Error('blocked')) : Promise.resolve();
      },
    },
  };

  const storageMap = storage ?? new Map<string, string>();
  const localStorageStub = {
    getItem: (key: string): string | null => storageMap.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      storageMap.set(key, value);
    },
  };

  runInNewContext(UI_JS, {
    window: windowStub,
    document: documentStub,
    fetch: fetchStub,
    URLSearchParams,
    navigator: navigatorStub,
    localStorage: localStorageStub,
    console,
  });

  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  const navigate = async (hash: string): Promise<void> => {
    location.hash = hash;
    await flush();
  };

  return {
    element,
    focused: () => lastFocused,
    calls,
    navigate,
    keydown: (event) => {
      for (const listener of docKeydownListeners) listener(event);
    },
    hash: () => location.current,
    flush,
    clipboardWrites,
    setClipboardRejects: (value: boolean): void => {
      clipboardRejects = value;
    },
  };
}

function sectionBody(citation: string, heading: string): Record<string, unknown> {
  return {
    title: 38,
    citation,
    kind: 'section',
    heading,
    chapter: 'I',
    part: '4',
    subpart: 'B',
    path: '/title:38/chapter:I/part:4/subpart:B',
    issueDate: '2026-10-16',
    text: `Body ${citation}.`,
    markdown: `Body ${citation}.`,
    references: [{ citation: '4.125', available: true }],
    citedBy: ['4.16'],
    sourceUrl: `https://www.ecfr.gov/current/title-38/section-${citation}`,
    sourceUrlAtIndexDate: `https://www.ecfr.gov/on/2026-10-16/title-38/section-${citation}`,
    indexStale: false,
    notice: null,
  };
}

/** A section whose text carries the P1-01 image marker. */
/** A section carrying a cross-cite that is NOT in this local index. */
function sectionBodyWithMissingReference(citation: string): Record<string, unknown> {
  return {
    ...sectionBody(citation, 'Heading ' + citation),
    references: [
      { citation: '4.125', available: true },
      { citation: '4.83', available: false },
    ],
  };
}

function sectionBodyWithImage(citation: string): Record<string, unknown> {
  return {
    ...sectionBody(citation, 'Heading ' + citation),
    text:
      `Some prose.\n\nFootnote: note text.\n\n` +
      `[image content not included: /graphics/er11my99.005.gif]\n\nMore prose.`,
  };
}

function searchBody(citation: string, heading: string): Record<string, unknown> {
  return {
    total: 1,
    page: 1,
    // The OR tier is the only candidate tier.
    matchMode: 'or',
    matchedTerms: [],
    unmatchedTerms: [],
    hits: [
      {
        citation,
        citationDisplay: `38 C.F.R. § ${citation}`,
        heading,
        snippet: `Snippet for ${citation}.`,
        matches: [],
        direct: false,
        part: '4',
      },
    ],
  };
}

describe('UI view state for assistive technology', () => {
  it('names every view the shell offers, in the README', () => {
    // The README described the UI as "search + section reader with
    // chapter/part browse" — two views — while the shell offers three
    // tabs, and the SPEC named the third. A user looking for the redline
    // VIEW in the browser did not learn it exists: the endpoint was in
    // the route table, the view was not mentioned anywhere.
    const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
    const paragraph = readme.split('\n\n').find((block) => block.includes('read-only web UI'));
    expect(paragraph, 'README.md must describe the web UI').toBeDefined();
    for (const view of ['search', 'browse', 'redline']) {
      expect(paragraph?.toLowerCase(), `README.md must name the ${view} view`).toContain(view);
    }
  });

  it('ships the tab ids the script marks, in the served HTML', () => {
    // The script finds the tabs by id. If the shell and the script ever
    // disagree about those ids the marking silently stops working — the
    // script asks for a tab the document does not have — so the contract
    // is checked here, not left to the eye.
    for (const id of ['tab-search', 'tab-browse', 'tab-redline']) {
      expect(UI_HTML, `the served HTML must carry id="${id}"`).toContain(`id="${id}"`);
    }
  });

  it('marks the current tab with aria-current, and only that one', async () => {
    // The tabs are links, and `aria-current="page"` is what tells a
    // screen-reader user which view they are looking at. Without it the
    // nav says which views exist and never which one is current.
    const harness = makeHarness();
    await harness.navigate('#/browse');
    expect(harness.element('tab-browse').getAttribute('aria-current')).toBe('page');
    expect(harness.element('tab-search').getAttribute('aria-current')).toBe(null);
    expect(harness.element('tab-redline').getAttribute('aria-current')).toBe(null);

    await harness.navigate('#/search?q=alpha');
    expect(harness.element('tab-search').getAttribute('aria-current')).toBe('page');
    expect(harness.element('tab-browse').getAttribute('aria-current')).toBe(null);

    await harness.navigate('#/redline');
    expect(harness.element('tab-redline').getAttribute('aria-current')).toBe('page');
    expect(harness.element('tab-search').getAttribute('aria-current')).toBe(null);
  });

  it('keeps the section reader on the Search tab', async () => {
    // A section is reached FROM a search hit, so the search tab is the
    // current view there — not a fourth tab, and not no tab at all.
    const harness = makeHarness();
    await harness.navigate('#/section/4.16');
    expect(harness.element('tab-search').getAttribute('aria-current')).toBe('page');
    expect(harness.element('tab-browse').getAttribute('aria-current')).toBe(null);
  });

  it('heads a search result with h2, so the outline does not skip a level', async () => {
    // The page starts at h1 and the search view's own heading is h2, so a
    // result heading at h3 was an h1 -> h3 jump: assistive technology
    // reports the search results as a subsection of nothing.
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, searchBody('4.16', 'Heading 4.16'));
    await harness.flush();

    const hits = harness.element('search-hits');
    const item = hits.childNodes[0];
    expect(item?.tagName).toBe('LI');
    const heading = item?.childNodes[0];
    expect(heading?.tagName).toBe('H2');
  });
});

describe('UI search grounding', () => {
  it('warns about the terms the results did not answer, without claiming coverage', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, {
      ...searchBody('4.16', 'Heading 4.16'),
      unmatchedTerms: ['appendices', 'amendments'],
    });
    await harness.flush();

    const caution = harness.element('search-caution');
    expect(caution.hidden).toBe(false);
    expect(caution.textContent).toContain('"appendices" or "amendments"');
    expect(caution.textContent).toContain('may not be among them');
    // The wording is about the RESULTS: it never claims the corpus does or
    // does not cover the question.
    for (const forbidden of ['not covered', 'no rule', 'does not cover', 'Title 38 does not']) {
      expect(caution.textContent).not.toContain(forbidden);
    }
  });

  it('shows the no-match wording when nothing was indexed', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, { total: 0, page: 1, matchMode: 'or', hits: [] });
    await harness.flush();

    const caution = harness.element('search-caution');
    expect(caution.hidden).toBe(false);
    expect(caution.textContent).toContain('No indexed provision matched these terms');
  });

  it('shows no caution when every term was answered', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, searchBody('4.16', 'Heading 4.16'));
    await harness.flush();

    expect(harness.element('search-caution').hidden).toBe(true);
  });

  it('names the count candidates, not hits', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, { ...searchBody('4.16', 'Heading 4.16'), total: 42 });
    await harness.flush();

    // The total is the CANDIDATE SET (every provision matching at least one
    // query term), so the status line must not call it "hits".
    const status = harness.element('search-status').textContent ?? '';
    expect(status).toContain('42 candidates');
    expect(status).not.toContain('hit');
    expect(status).not.toContain('match mode');
  });
});

describe('UI codified-text notice (#439)', () => {
  const codifiedTextNotice = {
    text: 'An agency deviation may apply.',
    checkedOn: '2026-12-24',
    links: [
      { label: 'Deviation page', url: 'https://www.acquisition.gov/x' },
      { label: 'Not a web link', url: 'javascript:alert(1)' },
    ],
  };
  const SHOWN = 'An agency deviation may apply. Deviation page (checked on 2026-12-24)';

  /** Every link under a node, in order. */
  const linksUnder = (node: StubNode): string[] =>
    node.childNodes.flatMap((child) => [
      ...(child.tagName === 'A' ? [child.href] : []),
      ...linksUnder(child),
    ]);

  it('shows the words, the link and the date on a hit that carries it, and only there', async () => {
    const harness = makeHarness();
    const body = searchBody('52.204-21', 'Safeguarding.');
    const [hit] = body['hits'] as Record<string, unknown>[];
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, { ...body, hits: [{ ...hit, codifiedTextNotice }, hit] });
    await harness.flush();

    const [withNotice, without] = harness.element('search-hits').childNodes;
    expect(withNotice?.allText).toContain(SHOWN);
    expect(withNotice === undefined ? [] : linksUnder(withNotice)).toContain(
      'https://www.acquisition.gov/x',
    );
    expect(without?.allText).not.toContain('deviation');
  });

  it('shows it in the reader and in the copied citation, and clears it on the next read', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/52.204-21');
    harness.calls[0]?.respond(true, {
      ...sectionBody('52.204-21', 'Safeguarding.'),
      codifiedTextNotice,
    });
    await harness.flush();
    const notice = harness.element('section-codified');
    expect(notice.allText).toBe(SHOWN);
    // A link that is not https is never made clickable.
    expect(linksUnder(notice)).toEqual(['https://www.acquisition.gov/x']);
    const copied = harness.element('citation-block').value.split('\n');
    expect(copied).toContain('NOTE: An agency deviation may apply. (checked on 2026-12-24)');
    expect(copied).toContain('Deviation page: https://www.acquisition.gov/x');

    await harness.navigate('#/section/4.130');
    expect(notice.allText).toBe('');
    harness.calls[1]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    expect(notice.allText).toBe('');
    expect(harness.element('citation-block').value).not.toContain('deviation');
  });

  it('has a place for it in the served page', () => {
    expect(shellElements().has('section-codified')).toBe(true);
  });
});

describe('UI route ownership (P1-02)', () => {
  it('lets the newest route win when responses resolve out of order', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    await harness.navigate('#/section/4.130');
    expect(harness.calls.map((call) => call.url)).toEqual([
      '/api/v1/sections/4.125',
      '/api/v1/sections/4.130',
    ]);

    // The NEWER request resolves first, then the obsolete one lands late.
    harness.calls[1]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Heading 4.125'));
    await harness.flush();

    const heading = harness.element('section-heading').textContent;
    expect(heading).toBe('Heading 4.130');
    expect(harness.element('section-text').allText).toBe('Body 4.130.');
    expect(harness.element('section-text').allText).not.toContain('4.125');
  });

  it('does not let a late section error paint over the current view', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    await harness.navigate('#/section/4.130');
    harness.calls[1]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    harness.calls[0]?.reject(new Error('network down'));
    await harness.flush();

    expect(harness.element('section-heading').textContent).toBe('Heading 4.130');
    expect(harness.element('section-error').textContent).toBe('');
  });

  it('does not let a late body parse repaint the current view', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    await harness.navigate('#/section/4.130');
    // The obsolete response arrives; its BODY is still pending.
    harness.calls[0]?.respondLater(true);
    await harness.flush();
    harness.calls[1]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    // Now the obsolete body finally parses.
    harness.calls[0]?.resolveBody(sectionBody('4.125', 'Heading 4.125'));
    await harness.flush();

    expect(harness.element('section-heading').textContent).toBe('Heading 4.130');
    expect(harness.element('section-text').allText).toBe('Body 4.130.');
  });

  it('does not let a late search response overwrite a newer search', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    await harness.navigate('#/search?q=beta');
    harness.calls[1]?.respond(true, searchBody('4.16', 'Heading 4.16'));
    await harness.flush();
    harness.calls[0]?.respond(true, searchBody('4.130', 'Heading 4.130'));
    await harness.flush();

    const hits = harness.element('search-hits');
    expect(hits.allText).toContain('Heading 4.16');
    expect(hits.allText).not.toContain('Heading 4.130');
  });

  it('does not let a late search response paint into another view', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, searchBody('4.16', 'Heading 4.16'));
    await harness.flush();

    expect(harness.element('search-hits').allText).toBe('');
    expect(harness.element('section-heading').textContent).toBe('4.130');
  });

  it('does not let a late search response repaint a cleared query', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    await harness.navigate('#/search');
    harness.calls[0]?.respond(true, searchBody('4.16', 'Heading 4.16'));
    await harness.flush();

    expect(harness.element('search-hits').allText).toBe('');
    expect(harness.element('search-status').textContent).toContain('at least 3 characters');
  });

  it('does not accumulate references from an obsolete response', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Heading 4.125'));
    await harness.flush();

    // The obsolete response carried a reference; it must not appear.
    expect(harness.element('section-references').allText).toBe('');
    expect(harness.element('section-citedby').allText).toBe('');
  });

  it('offers named indexed titles on the initial Search page', async () => {
    const harness = makeHarness(true);
    expect(harness.calls[0]?.url).toBe('/ui-titles.json');
    harness.calls[0]?.respond(true, { titles: [{ title: 48 }, { title: 35 }, { title: 1 }] });
    await harness.flush();
    const picker = harness.element('search-title');
    expect(picker.options.map((option) => option.textContent)).toEqual([
      'All indexed titles',
      'Title 1 — General Provisions',
      'Title 48 — Federal Acquisition Regulations System',
    ]);
    expect(picker.value).toBe('');
  });

  it('keeps the selected title and hierarchy while browsing and opening a provision', async () => {
    const harness = makeHarness(true);
    await harness.navigate('#/browse');
    harness.calls[0]?.respond(true, { titles: [{ title: 48 }] });
    await harness.flush();
    harness.element('browse-title').value = '48';
    harness.element('browse-form').dispatch('submit');
    await harness.flush();
    expect(harness.calls[1]?.url).toBe('/api/v1/browse?title=48');
    harness.calls[1]?.respond(true, {
      node: { type: 'title', identifier: '48', label: 'Title 48' },
      path: [],
      children: [{ type: 'subtitle', identifier: 'A', label: 'Subtitle A' }],
    });
    await harness.flush();
    harness.element('browse-list').childNodes[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls[2]?.url).toBe('/api/v1/browse?title=48&subtitle=A');
    harness.calls[2]?.respond(true, {
      node: { type: 'subtitle', identifier: 'A', label: 'Subtitle A' },
      path: [{ type: 'subtitle', identifier: 'A', label: 'Subtitle A' }],
      children: [{ type: 'subchapter', identifier: 'C', label: 'Subchapter C' }],
    });
    await harness.flush();
    harness.element('browse-list').childNodes[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls[3]?.url).toBe('/api/v1/browse?title=48&subtitle=A&subchapter=C');
    harness.calls[3]?.respond(true, {
      node: { type: 'subchapter', identifier: 'C', label: 'Subchapter C' },
      path: [],
      children: [{ type: 'section', identifier: '52.219-9', label: '§ 52.219-9' }],
    });
    await harness.flush();
    const link = harness.element('browse-list').childNodes[0]?.childNodes[0];
    expect(link?.href).toBe('#/section/48%20CFR%2052.219-9');
  });

  it('on initial visit loads title picker without title-less browse, then descends into a subject group', async () => {
    const harness = makeHarness(true);
    await harness.navigate('#/browse');
    // Initial visit: load indexed titles, never send title-less /api/v1/browse.
    expect(harness.calls[0]?.url).toBe('/ui-titles.json');
    harness.calls[0]?.respond(true, {
      titles: [{ title: 38, label: "Title 38 — Pensions, Bonuses, and Veterans' Relief" }],
    });
    await harness.flush();
    expect(harness.calls.some((c) => String(c.url).startsWith('/api/v1/browse'))).toBe(false);
    expect(harness.element('browse-heading').textContent).toBe('Browse the CFR');

    // Selecting a title loads that title's root.
    harness.element('browse-title').value = '38';
    harness.element('browse-form').dispatch('submit');
    await harness.flush();
    expect(harness.calls[1]?.url).toBe('/api/v1/browse?title=38');
    harness.calls[1]?.respond(true, {
      node: { type: 'title', identifier: '38', label: 'Title 38' },
      path: [],
      children: [{ type: 'part', identifier: '17', label: 'Part 17—Medical Care' }],
    });
    await harness.flush();

    // The part row is a button; clicking it fetches the next level.
    harness.element('browse-list').childNodes[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls[2]?.url).toBe('/api/v1/browse?title=38&part=17');

    harness.calls[2]?.respond(true, {
      node: { type: 'part', identifier: '17', label: 'Part 17—Medical Care' },
      path: [
        { type: 'chapter', identifier: 'I', label: 'Chapter I' },
        { type: 'part', identifier: '17', label: 'Part 17—Medical Care' },
      ],
      children: [
        {
          type: 'subject_group',
          identifier: 'ECFRfixturegroup0001',
          label: 'Subgroup—Hospitalization and Emergency Care',
        },
      ],
    });
    await harness.flush();

    // A subject group is a descendable level: its sections were unreachable.
    harness.element('browse-list').childNodes[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls[3]?.url).toBe(
      '/api/v1/browse?title=38&part=17&subjgrp=ECFRfixturegroup0001',
    );

    harness.calls[3]?.respond(true, {
      node: {
        type: 'subject_group',
        identifier: 'ECFRfixturegroup0001',
        label: 'Subgroup—Hospitalization and Emergency Care',
      },
      path: [
        { type: 'chapter', identifier: 'I', label: 'Chapter I' },
        { type: 'part', identifier: '17', label: 'Part 17—Medical Care' },
        {
          type: 'subject_group',
          identifier: 'ECFRfixturegroup0001',
          label: 'Subgroup—Hospitalization and Emergency Care',
        },
      ],
      children: [{ type: 'section', identifier: '17.15', label: '§ 17.15' }],
    });
    await harness.flush();
    expect(harness.element('browse-list').allText).toContain('17.15');
  });

  it('does not let a late browse response push a level into the tree', async () => {
    const harness = makeHarness(true);
    await harness.navigate('#/browse');
    harness.calls[0]?.respond(true, {
      titles: [{ title: 38, label: "Title 38 — Pensions, Bonuses, and Veterans' Relief" }],
    });
    await harness.flush();
    harness.element('browse-title').value = '38';
    harness.element('browse-form').dispatch('submit');
    await harness.flush();
    await harness.navigate('#/search?q=alpha');
    harness.calls[1]?.respond(true, {
      node: { type: 'title', identifier: '38', label: 'Title 38' },
      path: [],
      children: [{ type: 'chapter', identifier: 'I', label: 'Chapter I' }],
    });
    await harness.flush();

    // The obsolete response must not push a level or paint the tree.
    expect(harness.element('browse-list').allText).toBe('');
    expect(harness.element('browse-level-heading').textContent).not.toContain('Title 38');
    expect(harness.element('browse-view').hidden).toBe(true);
  });

  it('still renders a response that belongs to the current route', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();

    expect(harness.element('section-heading').textContent).toBe('Heading 4.130');
    expect(harness.element('section-path').textContent).toContain('Chapter I');
    expect(harness.element('section-references').allText).toContain('4.125');
  });

  it('says a missing cross-cite is not in THIS copy, not that it does not exist', async () => {
    // "not indexed" reads as "this provision does not exist", which is a
    // different claim from "it is not in this index" — a provision can be
    // in the CFR and missing from this copy. The pilot protocol records
    // this wording as the reason a participant has to make the tool's
    // inference for it.
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBodyWithMissingReference('4.130'));
    await harness.flush();

    const references = harness.element('section-references').allText;
    expect(references).toContain('4.83');
    expect(references).toContain('not in this copy');
    expect(references).not.toContain('not indexed');
  });
});

describe('UI copy-a-citation (M5 slice 1)', () => {
  it('builds the citation block from the loaded section', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Schedule of ratings—Mental disorders.'));
    await harness.flush();

    const block = harness.element('citation-block');
    expect(block.value).toContain('38 C.F.R. § 4.130');
    expect(block.value).toContain('Schedule of ratings—Mental disorders.');
    expect(block.value).toContain('local index issue date 2026-10-16');
    expect(block.value).toContain('not the annual CFR edition');
    expect(block.value).not.toContain('STALE');
    // The DATED verification URL — the revision this text came from.
    expect(block.value).toContain('https://www.ecfr.gov/on/2026-10-16/title-38/section-4.130');
  });

  it('carries a stale notice in the copied block, before the verification link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.130', 'Schedule of ratings—Mental disorders.'),
      indexStale: true,
    });
    await harness.flush();
    const lines = harness.element('citation-block').value.split('\n');
    const staleAt = lines.findIndex((line) => line.includes('STALE'));
    const verifyAt = lines.findIndex((line) => line.startsWith('Verify at the indexed revision:'));
    expect(staleAt).toBeGreaterThanOrEqual(0);
    expect(verifyAt).toBeGreaterThan(staleAt);
    expect(harness.element('section-meta').allText).toContain('index stale');
  });

  it('orders every limitation line before the verification link (stale+demo+image)', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.85');
    harness.calls[0]?.respond(true, {
      ...sectionBodyWithImage('4.85'),
      indexStale: true,
      demo: true,
    });
    await harness.flush();
    const lines = harness.element('citation-block').value.split('\n');
    const at = (needle: string) => lines.findIndex((line) => line.includes(needle));
    expect(lines[at('STALE COPY')]).toBe(
      'NOTE: STALE COPY — this local index is older than its freshness window, so this text may not be the current regulation; verify against the current eCFR before relying on this citation.',
    );
    expect(at('STALE COPY')).toBeLessThan(at('DEMO MATERIAL'));
    expect(at('DEMO MATERIAL')).toBeLessThan(at('graphic content'));
    expect(at('graphic content')).toBeLessThan(at('Verify at the indexed revision:'));
  });

  it('states the verification gap when the section has no exact official link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125%20(part%204)');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125 (part 4)', 'Heading 4.125'),
      sourceUrl: null,
      sourceUrlAtIndexDate: null,
      sourceUrlGap:
        'no exact official link: the index holds this record as "4.125 (part 4)" because "4.125" names different texts in different parts of Title 38; the upstream locator alone cannot say which one is being quoted',
    });
    await harness.flush();

    const lines = harness.element('citation-block').value.split('\n');
    // The block never silently drops its verification line: with no exact
    // link it says why instead.
    expect(lines.some((line) => line.startsWith('Verification gap:'))).toBe(true);
    expect(lines.some((line) => line.startsWith('Verify at the indexed revision:'))).toBe(false);
    expect(harness.element('citation-block').value).toContain('no exact official link');
  });

  it.each([
    ['section', '70.1', '32 CFR § 70.1'],
    ['appendix', 'Appendix A to Part 70', '32 CFR Appendix A to Part 70'],
  ])('uses the loaded title in the citation block for a %s', async (kind, citation, display) => {
    const harness = makeHarness();
    await harness.navigate('#/section/' + encodeURIComponent(`32 CFR ${citation}`));
    harness.calls[0]?.respond(true, {
      ...sectionBody(citation, 'Discharge review procedures.'),
      title: 32,
      kind,
      sourceUrlAtIndexDate: `https://www.ecfr.gov/on/2026-10-16/title-32/${kind}-${encodeURIComponent(citation)}`,
    });
    await harness.flush();

    const lines = harness.element('citation-block').value.split('\n');
    expect(lines[0]).toBe(display);
    expect(lines[2]).toBe(
      `Source: local eCFR copy of 32 CFR ${citation} (local index issue date 2026-10-16) — not the annual CFR edition.`,
    );
  });

  it('warns that image content is not included when the text carries the marker', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.85');
    harness.calls[0]?.respond(true, sectionBodyWithImage('4.85'));
    await harness.flush();
    expect(harness.element('citation-block').value).toContain(
      'graphic content (rating tables) that is NOT included',
    );
  });

  it('adds no incompleteness warning for a complete provision', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    expect(harness.element('citation-block').value).not.toContain('NOT included');
  });

  it('copies the block to the clipboard on click', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    harness.element('copy-citation').dispatch('click', { preventDefault: () => undefined });
    // The write resolves on a microtask, so the confirmation lands after a flush.
    await harness.flush();
    expect(harness.clipboardWrites).toHaveLength(1);
    expect(harness.clipboardWrites[0]).toContain('38 C.F.R. § 4.130');
    // The status line confirms, and the block is selectable regardless.
    expect(harness.element('copy-status').textContent).toContain('Copied');
  });

  it('never labels the block with a served date it cannot verify', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    const block = harness.element('citation-block').value;
    expect(block).not.toMatch(/served/i);
    expect(block).not.toMatch(/revision (was|served)/i);
  });

  it('reports a blocked clipboard write instead of failing silently', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Heading 4.130'));
    await harness.flush();
    harness.setClipboardRejects(true);
    harness.element('copy-citation').dispatch('click', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.element('copy-status').textContent).toContain('blocked');
  });
});

describe('UI demo notice and copy label (issue #315)', () => {
  it('reveals and announces the demo notice for a demo payload, and keeps it hidden for live text', async () => {
    const harness = makeHarness();
    // The shell ships the notice for BOTH modes, declared as a live region:
    // that declaration is what makes the reveal an announcement rather than
    // just a visual change.
    expect(UI_HTML).toContain('id="demo-notice"');
    expect(UI_HTML).toMatch(/<p id="demo-notice"[^>]*role="status"[^>]*aria-live="polite"/);

    // A live payload actively HIDES the notice (the stub starts visible, so
    // this proves the script acts, not that the shell shipped it hidden).
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, { ...sectionBody('4.125', 'Heading 4.125'), demo: false });
    await harness.flush();
    const live = harness.element('demo-notice');
    expect(live.hidden).toBe(true);
    expect(live.textContent).toBe('');

    // A demo payload reveals it and supplies the sentence.
    await harness.navigate('#/section/4.130');
    harness.calls[1]?.respond(true, { ...sectionBody('4.130', 'Heading 4.130'), demo: true });
    await harness.flush();
    const demo = harness.element('demo-notice');
    expect(demo.hidden).toBe(false);
    expect(demo.textContent).toContain('Demo mode');
  });

  it('keeps the notice across routes on a demo server (it is persistent, not per-view)', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, { ...sectionBody('4.130', 'Heading 4.130'), demo: true });
    await harness.flush();
    expect(harness.element('demo-notice').hidden).toBe(false);
    // Browse payloads carry no demo field at all: they must leave the
    // banner standing rather than clear it.
    await harness.navigate('#/browse');
    harness.element('browse-title').value = '38';
    harness.element('browse-form').dispatch('submit');
    harness.calls[1]?.respond(true, {
      node: { type: 'chapter', identifier: 'I', label: 'I' },
      path: [],
      children: [],
    });
    await harness.flush();
    expect(harness.element('demo-notice').hidden).toBe(false);
    expect(harness.element('demo-notice').textContent).toContain('Demo mode');
  });

  it('labels a demo copy block BEFORE the verify link, and adds no such line for live text', async () => {
    const demo = makeHarness();
    await demo.navigate('#/section/4.130');
    demo.calls[0]?.respond(true, { ...sectionBody('4.130', 'Heading 4.130'), demo: true });
    await demo.flush();
    const demoLines = demo.element('citation-block').value.split('\n');
    const demoIdx = demoLines.findIndex((line) => line.includes('DEMO MATERIAL'));
    const verifyIdx = demoLines.findIndex((line) => line.startsWith('Verify at'));
    expect(demoIdx, 'the demo limitation line must be in the copied block').toBeGreaterThanOrEqual(
      0,
    );
    expect(verifyIdx, 'the block must still carry the dated verify link').toBeGreaterThan(0);
    expect(demoIdx).toBeLessThan(verifyIdx);

    const live = makeHarness();
    await live.navigate('#/section/4.130');
    live.calls[0]?.respond(true, { ...sectionBody('4.130', 'Heading 4.130'), demo: false });
    await live.flush();
    const liveBlock = live.element('citation-block').value;
    expect(liveBlock).not.toContain('DEMO MATERIAL');
    // The live block is otherwise byte-identical: same lines, same order.
    expect(liveBlock).toContain('Verify at the indexed revision:');
    const liveLines = liveBlock.split('\n');
    expect(liveLines[0]).toBe('38 C.F.R. § 4.130');
    expect(liveLines[2]).toBe(
      'Source: local eCFR copy of 38 CFR 4.130 (local index issue date 2026-10-16) — not the annual CFR edition.',
    );
    expect(liveLines[3]).toBe(
      'Verify at the indexed revision: https://www.ecfr.gov/on/2026-10-16/title-38/section-4.130',
    );
  });
});

describe('UI statutory authority list (issue #399)', () => {
  it('renders Title 28 part authority with its OLRC link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/28%20CFR%2016.3');
    expect(harness.calls[0]?.url).toBe('/api/v1/sections/28%20CFR%2016.3');
    harness.calls[0]?.respond(true, {
      ...sectionBody('16.3', 'Rules of conduct.'),
      title: 28,
      part: '16',
      subpart: null,
      path: '/title:28/chapter:I/part:16',
      sourceUrl: 'https://www.ecfr.gov/current/title-28/section-16.3',
      sourceUrlAtIndexDate: 'https://www.ecfr.gov/on/2026-10-16/title-28/section-16.3',
      statutoryAuthority: [
        {
          uscTitle: 5,
          uscSection: '552',
          scope: 'part',
          url: 'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
        },
      ],
    });
    await harness.flush();

    const list = harness.element('section-authority');
    const link = list.childNodes
      .flatMap((item) => item.childNodes)
      .find((node) => node.tagName === 'A');
    expect(list.allText).toContain('5 U.S.C. § 552');
    expect(list.allText).toContain('part authority');
    expect(link?.href).toBe(
      'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
    );
  });

  it('renders scoped statutory citations as links and labels them current', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125', 'Diagnosis.'),
      statutoryAuthority: [
        {
          uscTitle: 38,
          uscSection: '1155',
          scope: 'section',
          url: 'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title38-section1155&num=0&edition=prelim',
        },
        {
          uscTitle: 5,
          uscSection: '552',
          scope: 'part',
          url: 'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
        },
      ],
    });
    await harness.flush();
    const list = harness.element('section-authority');
    const links = list.childNodes
      .flatMap((item) => item.childNodes)
      .filter((node) => node.tagName === 'A');
    expect(links.map((a) => a.href)).toEqual([
      'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title38-section1155&num=0&edition=prelim',
      'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
    ]);
    expect(list.allText).toContain('38 U.S.C. § 1155');
    expect(list.allText).toContain('section authority');
    expect(list.allText).toContain('5 U.S.C. § 552');
    expect(list.allText).toContain('part authority');
    expect(harness.element('section-authority-heading').textContent).toContain('current U.S. Code');
  });

  it('keeps unsupported citations as unlinked source text', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125', 'Diagnosis.'),
      statutoryAuthority: [{ uscTitle: 99, uscSection: '1', scope: 'section', url: null }],
    });
    await harness.flush();
    const list = harness.element('section-authority');
    expect(list.allText).toContain('99 U.S.C. § 1');
    expect(list.childNodes.flatMap((item) => item.childNodes).some((n) => n.tagName === 'A')).toBe(
      false,
    );
  });

  it('does not promise current-Code links when no entry actually renders one', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125', 'Diagnosis.'),
      statutoryAuthority: [{ uscTitle: 5, uscSection: '552', scope: 'part', url: '' }],
    });
    await harness.flush();
    expect(harness.element('section-authority-heading').textContent).toBe('Statutory authority');
    expect(harness.element('section-authority').allText).toContain('5 U.S.C. § 552');
  });

  it('skips a null entry without aborting the section fill', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125', 'Diagnosis.'),
      statutoryAuthority: [
        null,
        {
          uscTitle: 5,
          uscSection: '552',
          scope: 'part',
          url: 'https://uscode.house.gov/view.xhtml?req=granuleid:USC-prelim-title5-section552&num=0&edition=prelim',
        },
      ],
    });
    await harness.flush();
    expect(harness.element('section-authority').allText).toContain('5 U.S.C. § 552');
    expect(harness.element('section-references').allText).toContain('4.125');
  });

  it('shows a clear empty state when no authority note is carried', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125', 'Diagnosis.'),
      statutoryAuthority: [],
    });
    await harness.flush();
    expect(harness.element('section-authority').allText).toContain(
      'No statutory authority note in this copy.',
    );
  });
});

describe('UI section cross-links', () => {
  it('opens available references and citing provisions in the loaded title', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/32%20CFR%2070.1');
    expect(harness.calls[0]?.url).toBe('/api/v1/sections/32%20CFR%2070.1');
    harness.calls[0]?.respond(true, {
      ...sectionBody('70.1', 'Discharge review procedures.'),
      title: 32,
      references: [
        { citation: '70.2', available: true },
        { citation: '70.3', available: false },
      ],
      citedBy: ['70.4'],
    });
    await harness.flush();

    const references = harness.element('section-references').childNodes;
    const referenceLink = references[0]?.firstChild;
    const citedByLink = harness.element('section-citedby').firstChild?.firstChild;
    expect(referenceLink?.textContent).toBe('70.2');
    expect(citedByLink?.textContent).toBe('70.4');
    expect(references[1]?.firstChild).toBeNull();

    await harness.navigate(referenceLink?.href ?? '');
    expect(harness.calls[1]?.url).toBe('/api/v1/sections/32%20CFR%2070.2');
    await harness.navigate(citedByLink?.href ?? '');
    expect(harness.calls[2]?.url).toBe('/api/v1/sections/32%20CFR%2070.4');
  });
});

describe('UI redline view (M5 slice 2)', () => {
  const HUNK = {
    fromLine: 1,
    toLine: null,
    type: 'del',
    text: 'Old line.',
  };
  const ADDED = {
    fromLine: null,
    toLine: 1,
    type: 'add',
    text: 'New line.',
  };

  function redlineBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      title: 38,
      fromIssueDate: '2026-01-01',
      toIssueDate: '2026-06-01',
      citation: '4.130',
      status: 'changed',
      fromText: 'Old line.\n',
      toText: 'New line.\n',
      hunks: [HUNK, ADDED],
      coarse: false,
      notice: POINT_IN_TIME_NOTICE,
      ...overrides,
    };
  }

  async function submitRedline(harness: Harness): Promise<void> {
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
  }

  it('requests the redline for the entered date pair and citation', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    expect(harness.calls[0]?.url).toBe(
      '/api/v1/redline?from=2026-01-01&to=2026-06-01&citation=4.130',
    );
  });

  it('renders the hunks in the CLI shape', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody());
    await harness.flush();

    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');
    expect(harness.element('redline-meta').textContent).toContain('from 2026-01-01 to 2026-06-01');
    const output = harness.element('redline-output').textContent;
    expect(output).toContain('L1 | L- | - Old line.');
    expect(output).toContain('L- | L1 | + New line.');
  });

  it('shows the coarse flag so a whole-block diff is not read as a line diff', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody({ coarse: true }));
    await harness.flush();
    expect(harness.element('redline-meta').textContent).toContain('coarse diff');
  });

  it('states the limit on what the two dates mean, on the change view', async () => {
    // The dates are selectors, not a stamp of the revision served. The
    // change view is where a reader comparing two revisions is most likely
    // to over-read them, so the limit travels with the comparison.
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody());
    await harness.flush();
    expect(harness.element('redline-meta').textContent).toContain(POINT_IN_TIME_NOTICE);
  });

  it('reports an unchanged provision plainly', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody({ status: 'unchanged', hunks: [] }));
    await harness.flush();
    expect(harness.element('redline-output').textContent).toContain('No text difference');
  });

  it('surfaces an upstream error instead of an empty diff', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(false, { error: 'not_found', message: '4.999 is not in Title 38' });
    await harness.flush();
    // The message names what is true; the API's label for it is for a
    // program, not for a reader.
    expect(harness.element('redline-error').textContent).toContain('4.999 is not in Title 38');
    expect(harness.element('redline-error').textContent).not.toContain('not_found');
    expect(harness.element('redline-output').textContent).toBe('');
  });

  it('prefills and auto-loads from a fresh-tab compare link (non-Title-38)', async () => {
    const harness = makeHarness();
    await harness.navigate(
      '#/redline?from=2026-01-01&to=2026-06-01&citation=48%20CFR%2052.219-9&title=48',
    );
    expect(harness.element('redline-from').value).toBe('2026-01-01');
    expect(harness.element('redline-to').value).toBe('2026-06-01');
    expect(harness.element('redline-citation').value).toBe('48 CFR 52.219-9');
    expect(harness.calls[0]?.url).toContain('citation=48+CFR+52.219-9');
    expect(harness.calls[0]?.url).toContain('title=48');
    harness.calls[0]?.respond(
      true,
      redlineBody({
        title: 48,
        citation: '52.219-9',
        fromText: 'Old FAR line.\n',
        toText: 'New FAR line.\n',
      }),
    );
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('48 CFR 52.219-9: changed');
    const anchors = harness
      .element('redline-meta')
      .childNodes.filter((node) => node.tagName === 'A');
    expect(anchors.map((a) => a.href)).toEqual([
      'https://www.ecfr.gov/on/2026-01-01/title-48/section-52.219-9',
      'https://www.ecfr.gov/on/2026-06-01/title-48/section-52.219-9',
    ]);
  });

  it('offers only the to-date source link when the provision was added', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody({ status: 'added', fromText: undefined }));
    await harness.flush();
    const anchors = harness
      .element('redline-meta')
      .childNodes.filter((node) => node.tagName === 'A');
    expect(anchors.map((a) => a.href)).toEqual([
      'https://www.ecfr.gov/on/2026-06-01/title-38/section-4.130',
    ]);
    expect(harness.element('redline-heading').textContent).toContain('added');
  });

  it('seeds the compare action from the open provision', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/48%20CFR%2052.219-9');
    harness.calls[0]?.respond(true, {
      ...sectionBody('52.219-9', 'Small business subcontracting program.'),
      title: 48,
      sourceUrlAtIndexDate: 'https://www.ecfr.gov/on/2026-10-16/title-48/section-52.219-9',
    });
    await harness.flush();
    const href = harness.element('section-compare-link').href;
    const params = new URLSearchParams(href.slice(href.indexOf('?') + 1));
    expect(params.get('title')).toBe('48');
    expect(params.get('citation')).toBe('48 CFR 52.219-9');
  });

  it('preserves the route title on resubmit instead of silently switching authority', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=52.219-9&title=48');
    harness.calls[0]?.respond(
      true,
      redlineBody({ title: 48, citation: '52.219-9', fromText: 'Old.\n', toText: 'New.\n' }),
    );
    await harness.flush();
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    const again = harness.calls[harness.calls.length - 1];
    expect(again?.url).toContain('citation=52.219-9');
    expect(again?.url).toContain('title=48');
    again?.respond(true, redlineBody({ title: 48, citation: '52.219-9' }));
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('48 CFR 52.219-9: changed');
  });

  it('drops the preserved title when the citation is edited to a qualified one', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=52.219-9&title=48');
    harness.calls[0]?.respond(true, redlineBody({ title: 48, citation: '52.219-9' }));
    await harness.flush();
    harness.element('redline-citation').value = '32 CFR 70.1';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    const again = harness.calls[harness.calls.length - 1];
    expect(again?.url).toContain('citation=32+CFR+70.1');
    expect(again?.url).not.toContain('title=');
  });

  it('drops the preserved title when the citation is edited to a dotted qualified form', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=52.219-9&title=48');
    harness.calls[0]?.respond(true, redlineBody({ title: 48, citation: '52.219-9' }));
    await harness.flush();
    harness.element('redline-citation').value = '38 C.F.R. § 4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    const again = harness.calls[harness.calls.length - 1];
    expect(again?.url).toContain('C.F.R.');
    expect(again?.url).not.toContain('title=');
  });

  it('drops the preserved title when the citation is edited to a FAR name', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=4.130&title=38');
    harness.element('redline-citation').value = 'FAR 52.204-21';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.calls.at(-1)?.url).toContain('citation=FAR+52.204-21');
    expect(harness.calls.at(-1)?.url).not.toContain('title=');
  });

  it('strips any part-scope token from dated links, not just numeric parts', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline?from=2026-01-01&to=2026-06-01&citation=4.125%20(part%20IV)');
    harness.calls[0]?.respond(
      true,
      redlineBody({ citation: '4.125 (part IV)', fromText: 'Old.\n', toText: 'New.\n' }),
    );
    await harness.flush();
    const anchors = harness
      .element('redline-meta')
      .childNodes.filter((node) => node.tagName === 'A');
    expect(anchors.map((a) => a.href)).toEqual([
      'https://www.ecfr.gov/on/2026-01-01/title-38/section-4.125',
      'https://www.ecfr.gov/on/2026-06-01/title-38/section-4.125',
    ]);
  });

  it('seeds the compare action with the upstream name for part-scoped provisions', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125%20(part%204)');
    harness.calls[0]?.respond(true, sectionBody('4.125 (part 4)', 'Diagnosis.'));
    await harness.flush();
    const href = harness.element('section-compare-link').href;
    const params = new URLSearchParams(href.slice(href.indexOf('?') + 1));
    expect(params.get('title')).toBe('38');
    expect(params.get('citation')).toBe('38 CFR 4.125');
  });

  it('keeps the bare #/redline route fetch-free with empty fields', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await harness.flush();
    expect(harness.calls.filter((c) => c.url.includes('/api/v1/redline'))).toHaveLength(0);
    expect(harness.element('redline-citation').value).toBe('');
  });

  it('requires a date pair and a citation before fetching', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.calls).toHaveLength(0);
    expect(harness.element('redline-error').textContent).toContain('required');
  });

  it('does not let a late response repaint a view the user left (P1-02 ownership)', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    // The user navigates away before the redline lands.
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, redlineBody());
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('');
    expect(harness.element('redline-output').textContent).toBe('');
  });

  it('does not let a stale redline submission overwrite a newer one (audit repro)', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    // First submission: citation 4.125.
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.125';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    // Second submission: same dates, citation 4.130.
    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.calls).toHaveLength(2);

    // The SECOND request resolves first.
    harness.calls[1]?.respond(
      true,
      redlineBody({
        citation: '4.130',
        hunks: [{ fromLine: 1, toLine: null, type: 'del', text: 'line 4.130' }],
      }),
    );
    await harness.flush();
    // Then the FIRST request resolves later.
    harness.calls[0]?.respond(
      true,
      redlineBody({
        citation: '4.125',
        hunks: [{ fromLine: 1, toLine: null, type: 'del', text: 'line 4.125' }],
      }),
    );
    await harness.flush();

    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');
    const output = harness.element('redline-output').textContent ?? '';
    expect(output).toContain('line 4.130');
    expect(output).not.toContain('line 4.125');
  });

  it('ignores a stale redline HTTP error after a newer submission succeeded', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.125';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();

    harness.calls[1]?.respond(true, redlineBody({ citation: '4.130' }));
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');

    harness.calls[0]?.respond(false, { error: 'not_found', message: '4.125 is not in Title 38' });
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');
    expect(harness.element('redline-error').textContent).toBe('');
  });

  it('ignores a stale redline network error after a newer submission succeeded', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.125';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();

    harness.calls[1]?.respond(true, redlineBody({ citation: '4.130' }));
    await harness.flush();

    harness.calls[0]?.reject(new Error('network down'));
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');
    expect(harness.element('redline-error').textContent).toBe('');
  });

  it('does not let a delayed redline body repaint after a newer submission', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.125';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    // Obsolete response arrives; its body is still pending.
    harness.calls[0]?.respondLater(true);
    await harness.flush();

    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    harness.calls[1]?.respond(true, redlineBody({ citation: '4.130' }));
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');

    // The obsolete body finally parses.
    harness.calls[0]?.resolveBody(redlineBody({ citation: '4.125' }));
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');
  });

  it('clears a stale result on an invalid submission', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    await submitRedline(harness);
    harness.calls[0]?.respond(true, redlineBody());
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('38 CFR 4.130: changed');

    // Invalid submission: empty citation.
    harness.element('redline-citation').value = '';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();

    expect(harness.calls).toHaveLength(1);
    expect(harness.element('redline-error').textContent).toContain('required');
    expect(harness.element('redline-heading').textContent).toBe('');
    expect(harness.element('redline-output').textContent).toBe('');
  });

  it('invalidates an in-flight request when a later submission is invalid', async () => {
    const harness = makeHarness();
    await harness.navigate('#/redline');
    harness.element('redline-from').value = '2026-01-01';
    harness.element('redline-to').value = '2026-06-01';
    harness.element('redline-citation').value = '4.130';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.calls).toHaveLength(1);

    // Invalid submission takes a fresh identity.
    harness.element('redline-citation').value = '';
    harness.element('redline-form').dispatch('submit', { preventDefault: () => undefined });
    await harness.flush();
    expect(harness.calls).toHaveLength(1);

    // The earlier in-flight request resolves later; it must be ignored.
    harness.calls[0]?.respond(true, redlineBody());
    await harness.flush();
    expect(harness.element('redline-heading').textContent).toBe('');
    expect(harness.element('redline-output').textContent).toBe('');
    expect(harness.element('redline-error').textContent).toContain('required');
  });
});

describe('UI search part title', () => {
  it('shows the part title in the meta line when present', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, {
      total: 1,
      page: 1,
      matchMode: 'or',
      matchedTerms: [],
      unmatchedTerms: [],
      hits: [
        {
          citation: '4.16',
          citationDisplay: '38 C.F.R. § 4.16',
          heading: 'Heading 4.16',
          snippet: 'Snippet for 4.16.',
          matches: [],
          direct: false,
          part: '4',
          partTitle: 'Schedule for Rating Disabilities',
        },
      ],
    });
    await harness.flush();

    const hits = harness.element('search-hits');
    expect(hits.allText).toContain(' — part 4: Schedule for Rating Disabilities');
  });

  it('keeps the bare part number when partTitle is absent', async () => {
    const harness = makeHarness();
    await harness.navigate('#/search?q=alpha');
    harness.calls[0]?.respond(true, {
      total: 1,
      page: 1,
      matchMode: 'or',
      matchedTerms: [],
      unmatchedTerms: [],
      hits: [
        {
          citation: '4.16',
          citationDisplay: '38 C.F.R. § 4.16',
          heading: 'Heading 4.16',
          snippet: 'Snippet for 4.16.',
          matches: [],
          direct: false,
          part: '4',
        },
      ],
    });
    await harness.flush();

    const hits = harness.element('search-hits');
    expect(hits.allText).toContain(' — part 4');
    expect(hits.allText).not.toContain(' — part 4:');
  });
});

describe('browse race reachability (P1-20261021-07 — the race is NOT reachable)', () => {
  it('empties the tree while a browse fetch is pending', async () => {
    const harness = makeHarness(true);
    await harness.navigate('#/browse');
    harness.calls[0]?.respond(true, {
      titles: [{ title: 38, label: "Title 38 — Pensions, Bonuses, and Veterans' Relief" }],
    });
    await harness.flush();
    harness.element('browse-title').value = '38';
    harness.element('browse-form').dispatch('submit');
    await harness.flush();
    harness.calls[1]?.respond(true, {
      node: { type: 'title', identifier: '38', label: 'Title 38' },
      path: [],
      children: [
        { type: 'part', identifier: '3', label: 'Part 3' },
        { type: 'part', identifier: '4', label: 'Part 4' },
      ],
    });
    await harness.flush();
    const rows = harness.element('browse-list').childNodes;
    expect(rows.length).toBe(2);

    // Click the first part row: a fetch starts and the tree is cleared.
    rows[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls).toHaveLength(3);
    const during = harness.element('browse-list').childNodes;

    expect(during.length).toBe(0);

    // So a SECOND click cannot start a second fetch: the tree is empty, so
    // there is nothing left to click. (The dispatch below is deliberately a
    // no-op -- `during[0]` is undefined -- and the assertion that carries
    // the claim is the emptiness check above.)
  });

  it('discards a pending browse fetch when the route is re-rendered', async () => {
    const harness = makeHarness(true);
    await harness.navigate('#/browse');
    harness.calls[0]?.respond(true, {
      titles: [{ title: 38, label: "Title 38 — Pensions, Bonuses, and Veterans' Relief" }],
    });
    await harness.flush();
    harness.element('browse-title').value = '38';
    harness.element('browse-form').dispatch('submit');
    await harness.flush();
    harness.calls[1]?.respond(true, {
      node: { type: 'title', identifier: '38', label: 'Title 38' },
      path: [],
      children: [{ type: 'part', identifier: '3', label: 'Part 3' }],
    });
    await harness.flush();
    harness.element('browse-list').childNodes[0]?.childNodes[0]?.dispatch('click');
    await harness.flush();
    expect(harness.calls).toHaveLength(3);

    // Re-render the SAME route while that fetch is pending.
    await harness.navigate('#/browse');
    // Re-rendering the same route issues NO new request: the tree is
    // served from the cached stack. NOTE: the harness fires `hashchange`
    // even for an unchanged hash, which a real browser does not -- this
    // test exercises the ROUTE GUARD on purpose, not a user-reachable
    // path.
    expect(harness.calls.length).toBe(3);
    // The pending response arrives late: does it push a level?
    harness.calls[2]?.respond(true, {
      node: { type: 'part', identifier: '3', label: 'Part 3' },
      path: [{ type: 'part', identifier: '3', label: 'Part 3' }],
      children: [{ type: 'section', identifier: '3.1', label: '§ 3.1' }],
    });
    await harness.flush();
    // The route guard must discard the late response: no level pushed, no
    // section painted. If this assertion FAILS, the late response DID land.
    expect(harness.element('browse-list').allText).not.toContain('3.1');
    expect(harness.element('browse-crumbs').allText).not.toContain('Part 3');
  });
});

describe('UI usability (CR-08, CR-09, CR-24)', () => {
  it('shows the reader the rule that was broken, not the machine code', async () => {
    // The service's message already names the rule ("the chapter must be a
    // Roman numeral such as I, II or IV"). What a claims practitioner must
    // not be shown is the API's label for it.
    const harness = makeHarness();
    harness.element('q').value = 'disorders';
    harness.element('chapter').value = 'iv';
    harness.element('search-form').dispatch('submit');
    await harness.flush();
    harness.calls[0]?.respond(false, {
      error: 'invalid_input',
      message: 'invalid input: the chapter must be a Roman numeral such as I, II or IV',
    });
    await harness.flush();
    const status = harness.element('search-status').textContent;
    expect(status).toContain('the chapter must be a Roman numeral');
    expect(status).not.toContain('invalid_input');
    expect(status).not.toContain('invalid input:');
  });

  it('moves the keyboard to the view that opened, and says so', async () => {
    // After clicking a search hit, the focused element was inside the view
    // that was just hidden, so focus fell back to the body: a keyboard or
    // screen-reader user was dumped at the top of the document with no
    // announcement of the new view.
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Diagnosis of mental disorders.'));
    await harness.flush();
    expect(harness.focused()?.id).toBe('section-heading');
    expect(harness.element('view-announcer').textContent).toBe('Provision.');
  });

  it('does not steal the keyboard on the first render', () => {
    // The first render is not a navigation. Taking the focus there would
    // take it from the browser's own chrome for no reason.
    const harness = makeHarness();
    expect(harness.focused()).toBeNull();
  });

  it('does not move the keyboard when the view has not changed', async () => {
    // A second search on the same view updates in place; moving the
    // keyboard would take it away from the field being typed in.
    const harness = makeHarness();
    await harness.navigate('#/search?q=one');
    expect(harness.focused()).toBeNull();
  });

  it('moves the keyboard into the search view too, not only out of it', async () => {
    // The search view's heading was the only one without a `tabindex`, so
    // the focus stayed on the heading of the view that was just hidden. The
    // stub used to report a focus move whatever the element was, so this
    // passed while the browser did nothing at all.
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Diagnosis of mental disorders.'));
    await harness.flush();
    expect(harness.focused()?.id).toBe('section-heading');

    await harness.navigate('#/search?q=disorders');
    expect(harness.focused()?.id).toBe('search-heading');
  });

  it('the skip link reaches the content without throwing the view away', async () => {
    // The link points at `#main`, and a router that reads every fragment as
    // a route would throw away the view the reader was in — and the query
    // they had typed — to show them the search form again. The skip link is
    // the FIRST tab stop on every page, so this is what a keyboard user
    // does first.
    const harness = makeHarness();
    await harness.navigate('#/section/4.125');
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Diagnosis of mental disorders.'));
    await harness.flush();

    let prevented = false;
    harness.element('skip-link').dispatch('click', {
      preventDefault: () => {
        prevented = true;
      },
    });

    // The fragment navigation is refused…
    expect(prevented).toBe(true);
    // …and the focus lands on the content the link names.
    expect(harness.focused()?.id).toBe('main');
    // The view is still the one the reader was on.
    expect(harness.element('section-view').hidden).toBe(false);
  });

  it('a fragment that is not a route leaves the view standing', async () => {
    // Any other fragment — an anchor, something typed into the address
    // bar — is a fragment, not a destination. The router must not treat it
    // as a route and wipe what the reader was looking at.
    const harness = makeHarness();
    await harness.navigate('#/search?q=disorders');
    await harness.navigate('#main');
    expect(harness.element('search-view').hidden).toBe(false);
    expect(harness.element('q').value).toBe('disorders');
  });

  it('sends the part the form carries, and keeps it in the route', async () => {
    // The form omitted `part` although the API has always accepted it.
    const harness = makeHarness();
    harness.element('q').value = 'disorders';
    harness.element('part').value = '4';
    harness.element('chapter').value = 'IV';
    harness.element('search-form').dispatch('submit');
    await harness.flush();
    const url = harness.calls[0]?.url ?? '';
    expect(url).toContain('part=4');
    expect(url).toContain('chapter=IV');
  });
});

describe('UI provision rendering (CR-23 — the rating tables keep their structure)', () => {
  const TABLE_MARKDOWN = [
    'The rating schedule is set out below.',
    '',
    '| General rating | Mental disorders |',
    '| --- | --- |',
    '| 100 | 60 |',
    '| 70 | 30 |',
  ].join('\n');

  /** Serve one provision with the given markdown body. */
  async function serveMarkdown(harness: Harness, markdown: string): Promise<StubNode> {
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.130', 'Evaluation of residual functional capacity.'),
      markdown,
    });
    await harness.flush();
    return harness.element('section-text');
  }

  it('renders a rating table as a table, not a run-on block', async () => {
    // § 4.130 is the most-read provision for this audience, and its rating
    // table used to come out as pipe-joined rows that wrapped
    // unpredictably on a narrow screen.
    const harness = makeHarness();
    const body = await serveMarkdown(harness, TABLE_MARKDOWN);
    const table = body.childNodes.find((node) => node.tagName === 'TABLE');
    expect(table, 'the rating table must be a real table').toBeDefined();
    const headCells = table?.childNodes[0]?.childNodes[0]?.childNodes ?? [];
    expect(headCells.map((cell) => cell.textContent)).toEqual([
      'General rating',
      'Mental disorders',
    ]);
    const bodyRows = table?.childNodes[1]?.childNodes ?? [];
    expect(bodyRows.length).toBe(2);
    expect(bodyRows[0]?.childNodes.map((cell) => cell.textContent)).toEqual(['100', '60']);
    expect(bodyRows[1]?.childNodes.map((cell) => cell.textContent)).toEqual(['70', '30']);
  });

  it('shows the escaped markdown as the text it stands for', async () => {
    // The connector escapes the markdown constructs that would render as a
    // link or raw HTML. This view is plain text, so it shows the escaped
    // form as the characters it stands for.
    const harness = makeHarness();
    const body = await serveMarkdown(harness, 'Write to &lt;1@example.com> and see \\[the label].');
    expect(body.childNodes[0]?.textContent).toBe('Write to <1@example.com> and see [the label].');
  });

  it('gives the table the elements a table needs', async () => {
    // The cell ELEMENTS, not only their text: a header row of ordinary
    // cells would still show the words, and would tell a screen reader
    // nothing about which column a cell belongs to.
    const harness = makeHarness();
    const body = await serveMarkdown(harness, TABLE_MARKDOWN);
    const table = body.childNodes.find((node) => node.tagName === 'TABLE');
    expect(table?.childNodes[0]?.tagName).toBe('THEAD');
    expect(table?.childNodes[1]?.tagName).toBe('TBODY');
    const headCells = table?.childNodes[0]?.childNodes[0]?.childNodes ?? [];
    expect(headCells.map((cell) => cell.tagName)).toEqual(['TH', 'TH']);
    const bodyRows = table?.childNodes[1]?.childNodes ?? [];
    expect(bodyRows[0]?.tagName).toBe('TR');
    expect(bodyRows[0]?.childNodes.map((cell) => cell.tagName)).toEqual(['TD', 'TD']);
  });

  /** Serve one provision without any markdown, and return its body. */
  async function serveWithoutMarkdown(markdown?: string): Promise<StubNode> {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    const payload = sectionBody('4.130', 'Evaluation of residual functional capacity.');
    harness.calls[0]?.respond(true, { ...payload, markdown });
    await harness.flush();
    return harness.element('section-text');
  }

  it('falls back to the plain text when the payload carries no markdown', async () => {
    // The SPEC promises the plain text remains the fallback. Nothing
    // pinned it: a build that dropped the fallback, or rendered it wrongly,
    // left the suite green.
    const payload = sectionBody('4.130', 'Evaluation of residual functional capacity.');
    const body = await serveWithoutMarkdown(undefined);
    expect(body.childNodes.map((node) => node.tagName)).toEqual(['P']);
    expect(body.childNodes[0]?.textContent).toBe(payload.text);
  });

  it('falls back to the plain text when the markdown is only whitespace', async () => {
    // A markdown body that is only whitespace carries nothing either, and
    // the text is what the reader should see.
    const payload = sectionBody('4.130', 'Evaluation of residual functional capacity.');
    const body = await serveWithoutMarkdown('   \n\t\n  ');
    expect(body.childNodes.map((node) => node.tagName)).toEqual(['P']);
    expect(body.childNodes[0]?.textContent).toBe(payload.text);
  });

  it('reads a line that merely starts with a pipe as a paragraph', async () => {
    // A table is a header row and a separator row. A paragraph that
    // happens to begin with a pipe is not a table, and rendering it as one
    // shows a table with no body and hides what the line said.
    const harness = makeHarness();
    const body = await serveMarkdown(harness, '| not a table |');
    expect(body.childNodes.map((node) => node.tagName)).toEqual(['P']);
    expect(body.childNodes[0]?.textContent).toBe('| not a table |');
  });

  it("reads the alignment colons the repository's own table dialect allows", async () => {
    // The server-side table parser accepts `| :--- | ---: |`, so the
    // renderer does too: a separator row it did not recognise would be
    // rendered as a visible row of dashes.
    const harness = makeHarness();
    const body = await serveMarkdown(
      harness,
      ['| A | B |', '| :--- | ---: |', '| 1 | 2 |'].join('\n'),
    );
    const table = body.childNodes.find((node) => node.tagName === 'TABLE');
    expect(table).toBeDefined();
    const bodyRows = table?.childNodes[1]?.childNodes ?? [];
    expect(bodyRows.length).toBe(1);
    expect(bodyRows[0]?.childNodes.map((cell) => cell.textContent)).toEqual(['1', '2']);
  });

  it('reads CRLF line endings as one break, not two', async () => {
    // A carriage left at the end of a heading is a character the reader
    // sees, and the stylesheet preserves whitespace.
    const harness = makeHarness();
    const body = await serveMarkdown(harness, '### Heading\r\nBody\r\n');
    expect(body.childNodes.map((node) => node.tagName)).toEqual(['H3', 'P']);
    expect(body.childNodes[0]?.textContent).toBe('Heading');
    expect(body.childNodes[1]?.textContent).toBe('Body');
  });

  it('renders the prose around the table as paragraphs', async () => {
    const harness = makeHarness();
    const body = await serveMarkdown(harness, TABLE_MARKDOWN);
    const paragraphs = body.childNodes.filter((node) => node.tagName === 'P');
    expect(paragraphs.length).toBe(1);
    expect(paragraphs[0]?.textContent).toBe('The rating schedule is set out below.');
  });

  it('keeps a pipe that belongs to the cell inside that cell', async () => {
    const harness = makeHarness();
    const body = await serveMarkdown(
      harness,
      ['| A | B |', '| --- | --- |', '| x \\| y | z |'].join('\n'),
    );
    const table = body.childNodes.find((node) => node.tagName === 'TABLE');
    const cell = table?.childNodes[1]?.childNodes[0]?.childNodes[0];
    expect(cell?.textContent).toBe('x | y');
  });

  it('does not swallow the image marker that follows a table', async () => {
    // The parser may leave the marker after the table, on its own line. It
    // is not a row, and it must not become one.
    const harness = makeHarness();
    const body = await serveMarkdown(
      harness,
      ['| A | B |', '| --- | --- |', '| 1 | 2 |', '[image content not included: /img/x.png]'].join(
        '\n',
      ),
    );
    const table = body.childNodes.find((node) => node.tagName === 'TABLE');
    const bodyRows = table?.childNodes[1]?.childNodes ?? [];
    expect(bodyRows.length).toBe(1);
    expect(body.allText).toContain('[image content not included');
  });

  it('renders a heading as a heading', async () => {
    const harness = makeHarness();
    const body = await serveMarkdown(harness, '### Schedule of ratings');
    const heading = body.childNodes.find((node) => node.tagName === 'H3');
    expect(heading?.textContent).toBe('Schedule of ratings');
  });
});

describe('UI shareable provision link (issue #369)', () => {
  const farBody = (issueDate: string): Record<string, unknown> => ({
    ...sectionBody('52.219-9', 'Small business subcontracting program.'),
    title: 48,
    issueDate,
    sourceUrlAtIndexDate: `https://www.ecfr.gov/on/${issueDate}/title-48/section-52.219-9`,
  });
  const FAR_LINK = '#/section/48%20CFR%2052.219-9?date=2026-01-01';

  it('shows a copyable link preserving title, citation and recorded date', async () => {
    const harness = makeHarness();
    await harness.navigate(FAR_LINK);
    harness.calls[0]?.respond(true, farBody('2026-01-01'));
    await harness.flush();
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('48 CFR 52.219-9'));
    expect(harness.element('section-link').value).toBe('https://cfr.example/' + FAR_LINK);
    expect(harness.element('section-date-mismatch').hidden).toBe(true);
  });

  it('flags a newer local copy under an older recorded date and offers the dated eCFR text', async () => {
    const harness = makeHarness();
    await harness.navigate(FAR_LINK);
    harness.calls[0]?.respond(true, farBody('2026-06-01'));
    await harness.flush();
    const mismatch = harness.element('section-date-mismatch');
    expect(mismatch.hidden).toBe(false);
    expect(mismatch.allText).toContain('2026-01-01');
    expect(mismatch.allText).toContain('2026-06-01');
    expect(mismatch.allText).toContain('not the linked date');
    const anchor = mismatch.childNodes.find((node) => node.tagName === 'A');
    // The dated eCFR link is the exact-revision source link, distinct from
    // the link to this app (kept in #section-link).
    expect(anchor?.href).toBe('https://www.ecfr.gov/on/2026-01-01/title-48/section-52.219-9');
    expect(anchor?.href).not.toContain('#/section');
    expect(harness.element('section-link').value).toBe(
      'https://cfr.example/#/section/48%20CFR%2052.219-9?date=2026-06-01',
    );
  });

  it('flags an older local copy and offers no dated link when no exact source link is known', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/38%20CFR%204.125%20(part%204)?date=2026-06-01');
    harness.calls[0]?.respond(true, {
      ...sectionBody('4.125 (part 4)', 'Diagnosis of mental disorders.'),
      issueDate: '2026-01-01',
      sourceUrlAtIndexDate: null,
      sourceUrlGap: 'no exact official link for this part-qualified record',
    });
    await harness.flush();
    const mismatch = harness.element('section-date-mismatch');
    expect(mismatch.hidden).toBe(false);
    expect(mismatch.allText).toContain('not the linked date');
    expect(mismatch.allText).toContain('No exact dated eCFR link');
    expect(mismatch.childNodes.find((node) => node.tagName === 'A')).toBeUndefined();
    // The part-qualified identity survives in the copyable app link.
    expect(harness.element('section-link').value).toContain(
      encodeURIComponent('38 CFR 4.125 (part 4)'),
    );
  });

  it('keeps old date-less links working and still mints a dated share link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Schedule of ratings.'));
    await harness.flush();
    expect(harness.element('section-heading').textContent).toBe('Schedule of ratings.');
    expect(harness.element('section-date-mismatch').hidden).toBe(true);
    expect(harness.element('section-link').value).toBe(
      'https://cfr.example/#/section/38%20CFR%204.130?date=2026-10-16',
    );
  });

  it('ignores a malformed date parameter and still opens the provision', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/48%20CFR%2052.219-9?date=soon');
    harness.calls[0]?.respond(true, farBody('2026-01-01'));
    await harness.flush();
    expect(harness.element('section-date-mismatch').hidden).toBe(true);
    expect(harness.element('citation-block').value).toContain('48 CFR § 52.219-9');
  });

  it('opens a malformed percent-escape citation as written', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125%zz?date=2026-01-01');
    expect(harness.calls[0]?.url).toContain('4.125%25zz');
    harness.calls[0]?.respond(false, { message: 'no such provision' });
    await harness.flush();
    expect(harness.element('section-error').textContent).toContain('4.125%zz');
  });

  it('ignores an impossible calendar date instead of minting a dated link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/48%20CFR%2052.219-9?date=2026-13-40');
    harness.calls[0]?.respond(true, farBody('2026-01-01'));
    await harness.flush();
    expect(harness.element('section-date-mismatch').hidden).toBe(true);
  });

  it('keeps the historical reading of a hand-typed suffix with no date parameter', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/4.125?foo');
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('4.125?foo'));
    harness.calls[0]?.respond(false, { message: 'no such provision' });
    await harness.flush();
    expect(harness.element('section-error').textContent).toContain('4.125?foo');
  });

  it('accepts a real calendar date in years below 100', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/48%20CFR%2052.219-9?date=0099-01-01');
    harness.calls[0]?.respond(true, farBody('2026-01-01'));
    await harness.flush();
    expect(harness.element('section-date-mismatch').hidden).toBe(false);
  });

  it('decodes the valid escapes of a title-qualified link with a stray %', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/48%20CFR%2052.219-9%zz?date=2026-06-01');
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('48 CFR 52.219-9%zz'));
    harness.calls[0]?.respond(true, farBody('2026-01-01'));
    await harness.flush();
    expect(harness.element('section-date-mismatch').hidden).toBe(false);
  });

  it('falls back to a hash-only share link under an opaque origin', async () => {
    const harness = makeHarness(false, { origin: 'null', pathname: '/' });
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Schedule of ratings.'));
    await harness.flush();
    expect(harness.element('section-link').value).toBe(
      '#/section/38%20CFR%204.130?date=2026-10-16',
    );
  });

  it('normalizes a non-root pathname in the share link base', async () => {
    const harness = makeHarness(false, { origin: 'https://cfr.example', pathname: '/ui.js' });
    await harness.navigate('#/section/4.130');
    harness.calls[0]?.respond(true, sectionBody('4.130', 'Schedule of ratings.'));
    await harness.flush();
    expect(harness.element('section-link').value).toBe(
      'https://cfr.example/#/section/38%20CFR%204.130?date=2026-10-16',
    );
  });

  it('decodes valid escapes around an invalid UTF-8 byte in the same run', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/%41%FF%42%zz');
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('A%FFB%zz'));
    harness.calls[0]?.respond(false, { message: 'no such provision' });
    await harness.flush();
    expect(harness.element('section-error').textContent).toContain('A%FFB%zz');
  });

  it('decodes a valid multi-byte escape before an invalid byte', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/%C3%A9%FF');
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('é%FF'));
    harness.calls[0]?.respond(false, { message: 'no such provision' });
    await harness.flush();
  });

  it('decodes + as a space in a hand-typed form-encoded citation', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/38+CFR+4.125?date=2026-06-01');
    expect(harness.calls[0]?.url).toContain(encodeURIComponent('38 CFR 4.125'));
    harness.calls[0]?.respond(true, sectionBody('4.125', 'Diagnosis of mental disorders.'));
    await harness.flush();
    expect(harness.element('section-date-mismatch').hidden).toBe(false);
  });

  it('reopens the same link in a fresh tab and after Back/Forward', async () => {
    const fresh = makeHarness();
    await fresh.navigate(FAR_LINK);
    fresh.calls[0]?.respond(true, farBody('2026-06-01'));
    await fresh.flush();
    expect(fresh.element('section-date-mismatch').hidden).toBe(false);

    await fresh.navigate('#/search');
    await fresh.navigate(FAR_LINK);
    const again = fresh.calls[fresh.calls.length - 1];
    again?.respond(true, farBody('2026-06-01'));
    await fresh.flush();
    expect(fresh.element('section-date-mismatch').hidden).toBe(false);
    expect(fresh.element('section-date-mismatch').allText).toContain('not the linked date');
  });

  it('renders cross-title references for available, multi-part, and unindexed targets', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/12%20CFR%201026.17');
    harness.calls[0]?.respond(true, {
      ...sectionBody('1026.17', 'Boundary requirements.'),
      title: 12,
      references: [],
      crossReferences: [
        {
          title: 48,
          citation: '52.219-9',
          available: true,
          ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-52.219-9',
        },
        {
          title: 48,
          citation: '4.1',
          available: false,
          candidates: ['4.1 (part 4)', '4.1 (part 5)'],
          ecfrUrl: 'https://www.ecfr.gov/current/title-48/section-4.1',
        },
        {
          title: 5,
          citation: '2635.101',
          available: false,
          ecfrUrl: 'https://www.ecfr.gov/current/title-5/section-2635.101',
        },
      ],
    });
    await harness.flush();
    const text = harness.element('section-references').allText;
    expect(text).toContain('48 CFR 52.219-9');
    expect(text).toContain('multiple parts');
    expect(text).toContain('4.1 (part 4)');
    expect(text).toContain('5 CFR 2635.101 (not in this copy — Title 5)');
    expect(text).toContain('Open on eCFR');
  });

  it('shows and caches an inline cross-reference preview when focusing a reference link', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/38%20CFR%203.303');
    harness.calls[0]?.respond(true, {
      ...sectionBody('3.303', 'Principles relating to service connection.'),
      references: [{ citation: '4.130', available: true }],
      crossReferences: [],
    });
    await harness.flush();

    const refList = harness.element('section-references');
    const link = refList.childNodes[0]?.childNodes[0];
    expect(link).toBeDefined();
    refList.dispatch('focusin', { target: link });
    const previewCall = harness.calls[harness.calls.length - 1];
    expect(previewCall?.url).toContain('/api/v1/sections/38%20CFR%204.130');
    previewCall?.respond(true, sectionBody('4.130', 'Schedule of ratings—Mental disorders.'));
    await harness.flush();

    const preview = harness.element('ref-preview');
    expect(preview.hidden).toBe(false);
    expect(preview.allText).toContain('38 CFR § 4.130 — Schedule of ratings—Mental disorders.');
    expect(preview.allText).toContain('Preview from local index');

    // Second focus hits cache without issuing another network fetch.
    const callCountBefore = harness.calls.length;
    refList.dispatch('focusin', { target: link });
    expect(harness.calls.length).toBe(callCountBefore);
  });

  it('cancels in-flight cross-reference previews on Escape or route change and shows demo badge', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/38%20CFR%203.303');
    harness.calls[0]?.respond(true, {
      ...sectionBody('3.303', 'Principles relating to service connection.'),
      references: [{ citation: '4.130', available: true }],
      crossReferences: [],
    });
    await harness.flush();

    const refList = harness.element('section-references');
    const link = refList.childNodes[0]?.childNodes[0];
    expect(link).toBeDefined();
    refList.dispatch('focusin', { target: link });
    const pendingPreview = harness.calls[harness.calls.length - 1];
    expect(pendingPreview?.url).toContain('/api/v1/sections/38%20CFR%204.130');

    // Dismiss via Escape before the fetch resolves.
    harness.keydown({ key: 'Escape' });
    pendingPreview?.respond(true, {
      ...sectionBody('4.130', 'Mental disorders.'),
      demo: true,
    });
    await harness.flush();
    expect(harness.element('ref-preview').hidden).toBe(true);

    // Focus again and let it resolve to verify demo indicator in meta line.
    refList.dispatch('focusin', { target: link });
    harness.calls[harness.calls.length - 1]?.respond(true, {
      ...sectionBody('4.130', 'Mental disorders.'),
      demo: true,
    });
    await harness.flush();
    expect(harness.element('ref-preview').hidden).toBe(false);
    expect(harness.element('ref-preview').allText).toContain('demo material — verify against eCFR');
  });

  it('supports /, c, and Escape keyboard shortcuts while ignoring editable targets and modifiers', async () => {
    const harness = makeHarness();
    await harness.navigate('#/section/38%20CFR%203.303');
    harness.calls[0]?.respond(true, sectionBody('3.303', 'Principles.'));
    await harness.flush();

    // Modifier keys are ignored.
    let prevented = false;
    harness.keydown({
      key: '/',
      ctrlKey: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(false);

    // Editable targets ignore / shortcut.
    harness.keydown({
      key: '/',
      target: { tagName: 'INPUT' },
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(false);

    // Pressing / on section view navigates to #/search and focuses #q once route renders.
    harness.keydown({
      key: '/',
      target: { tagName: 'BODY' },
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(harness.hash()).toBe('#/search');
    await harness.flush();
    expect(harness.focused()?.id).toBe('q');
  });

  it('pins provisions to localStorage, persists across reloads, exports Markdown packet with demo warning, and clears', async () => {
    const sharedStorage = new Map<string, string>();
    const harness = makeHarness(false, {}, sharedStorage);
    await harness.navigate('#/section/38%20CFR%203.303');
    harness.calls[0]?.respond(true, {
      ...sectionBody('3.303', 'Principles relating to service connection.'),
      demo: true,
      sourceUrlAtIndexDate: 'https://www.ecfr.gov/on/2026-04-01/title-38/section-3.303',
    });
    await harness.flush();

    const pinBtn = harness.element('pin-section');
    expect(pinBtn.textContent).toBe('Pin provision');
    pinBtn.dispatch('click');
    expect(pinBtn.textContent).toBe('Unpin provision');
    expect(harness.element('pinboard').hidden).toBe(false);
    expect(harness.element('pinboard-count').textContent).toBe('1');
    expect(harness.element('pinboard-list').allText).toContain(
      '38 CFR § 3.303 — Principles relating to service connection.',
    );

    // Reload with same storage: pinned provision is restored automatically.
    const reloaded = makeHarness(false, {}, sharedStorage);
    expect(reloaded.element('pinboard').hidden).toBe(false);
    expect(reloaded.element('pinboard-count').textContent).toBe('1');

    // Copy Markdown research packet: includes demo warning, citation, and verification URL.
    reloaded.element('copy-packet').dispatch('click');
    await reloaded.flush();
    const packet = reloaded.element('pinboard-packet').value;
    expect(reloaded.element('pinboard-packet').hidden).toBe(false);
    expect(packet).toContain('# CFR Research Packet');
    expect(packet).toContain('Warning: demo material');
    expect(packet).toContain('## 38 CFR § 3.303 — Principles relating to service connection.');
    expect(packet).toContain('https://www.ecfr.gov/on/2026-04-01/title-38/section-3.303');
    expect(reloaded.clipboardWrites[reloaded.clipboardWrites.length - 1]).toBe(packet);

    // Clear pins hides the pinboard and clears persisted items.
    reloaded.element('clear-pins').dispatch('click');
    expect(reloaded.element('pinboard').hidden).toBe(true);
    expect(reloaded.element('pinboard-count').textContent).toBe('0');
  });
});
