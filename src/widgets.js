// MCP Apps views: small interactive cards that apps which support the MCP Apps
// extension (Claude, ChatGPT, VS Code…) draw inline under a tool's answer.
// Spec: https://github.com/modelcontextprotocol/ext-apps (protocol 2026-01-26).
//
// How it fits together:
//   - Each view is an HTML page served as an MCP resource at a ui:// address,
//     with the MIME type text/html;profile=mcp-app.
//   - A tool that has a view names it in _meta.ui.resourceUri, and returns its
//     JSON as structuredContent as well as text. The host reads the page, puts
//     it in a sandboxed iframe and posts the tool result to it.
//   - The page talks to the host over postMessage JSON-RPC (ui/initialize, then
//     ui/notifications/tool-result). Buttons either send a chat message
//     (ui/message) so the agent does the action with its usual checks, open a
//     link (ui/open-link), or, on the no-sign-in server only, make a payment link
//     (tools/call buy_listing), since that charges nothing until the person pays.
//   - Apps without MCP Apps ignore all of this and read the text as before.
//
// The page code below is written as plain functions and inlined with
// Function.prototype.toString, so there is no bundler and no dependency. It
// builds every element with textContent: listing text and offer notes come from
// other people and are never parsed as HTML.
//
// Shared by the npm package (src/index.js), the API's /mcp (a copy at
// server/src/mcp/widgets.js, kept in step by `npm run sync-mcp`) and /mcp/buy.
// A breaking change to a page needs a new ui:// address (bump the -vN), because
// hosts cache pages by address.

export const UI_MIME = 'text/html;profile=mcp-app';
export const UI_PROTOCOL_VERSION = '2026-01-26';

export const VIEW_URIS = {
  listings: 'ui://glongus/listings-v3.html',
  offer: 'ui://glongus/offer-v3.html',
  wallet: 'ui://glongus/wallet-v3.html',
};

// Where listing photos are served from (Supabase storage on the production
// project). The API passes its own storage origin too, so staging and local
// photos load; the page may load images from these origins only.
export const PHOTO_ORIGINS = ['https://lpzynhmrxqscpbnfgkst.supabase.co'];

const SITE = 'https://glongus.com';

// Tool _meta that attaches a view. ui/resourceUri is the older flat key some
// hosts still read; the SDK's registerAppTool sets both.
export const viewMeta = (uri) => ({ ui: { resourceUri: uri }, 'ui/resourceUri': uri });

/* global window, document, ResizeObserver -- the page code below runs in the browser */

// ---------------------------------------------------------------------------
// Page code (runs in the host's iframe, not in Node). Keep it ES2019 and
// self-contained: these functions are serialised into the page as source.
// ---------------------------------------------------------------------------

// The host bridge plus shared helpers. Calls render(view, data, input) with the
// tool's structuredContent whenever a result arrives.
function glongusBridge(CONFIG, render) {
  var pending = {};
  var nextId = 1;
  var host = { caps: {}, context: {} };
  var lastInput = null;
  var root = document.documentElement;

  function post(msg) {
    msg.jsonrpc = '2.0';
    window.parent.postMessage(msg, '*');
  }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      var timer = setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          reject(new Error('The app did not answer.'));
        }
      }, 60000);
      pending[id] = {
        resolve: function (v) { clearTimeout(timer); resolve(v); },
        reject: function (e) { clearTimeout(timer); reject(e); },
      };
      post({ id: id, method: method, params: params || {} });
    });
  }
  function notify(method, params) {
    post({ method: method, params: params || {} });
  }

  // True when a CSS colour (#rgb, #rrggbb or rgb()) is light, null if unreadable.
  // Light text means a dark host.
  function isLight(c) {
    var m = String(c).trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i), r, g, b;
    if (m) {
      var hex = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
      r = parseInt(hex.slice(0, 2), 16); g = parseInt(hex.slice(2, 4), 16); b = parseInt(hex.slice(4, 6), 16);
    } else {
      m = String(c).match(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
      if (!m) return null;
      r = +m[1]; g = +m[2]; b = +m[3];
    }
    return 0.299 * r + 0.587 * g + 0.114 * b > 140;
  }

  function applyContext(ctx) {
    if (!ctx) return;
    for (var k in ctx) host.context[k] = ctx[k];
    if (ctx.theme) root.setAttribute('data-theme', ctx.theme);
    var vars = ctx.styles && ctx.styles.variables;
    if (!ctx.theme && vars && vars['--color-text-primary']) {
      var dark = isLight(vars['--color-text-primary']);
      if (dark !== null) root.setAttribute('data-theme', dark ? 'dark' : 'light');
    }
    if (vars) for (var name in vars) if (vars[name]) root.style.setProperty(name, vars[name]);
    var fonts = ctx.styles && ctx.styles.css && ctx.styles.css.fonts;
    if (fonts && !document.getElementById('host-fonts')) {
      var style = document.createElement('style');
      style.id = 'host-fonts';
      style.textContent = fonts;
      document.head.appendChild(style);
    }
    if (ctx.locale) root.lang = ctx.locale;
  }

  function handleResult(result) {
    if (!result) return;
    if (result.isError) {
      var text = (result.content || []).map(function (c) { return c.text || ''; }).join('\n');
      return render.error(text.replace(/^Error:\s*/, '') || 'Something went wrong.');
    }
    var data = result.structuredContent;
    if (!data && result.content && result.content[0] && result.content[0].text) {
      try { data = JSON.parse(result.content[0].text); } catch (e) { data = null; }
    }
    if (data) render.view(data, lastInput || {});
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || msg.jsonrpc !== '2.0') return;
    if (msg.method === undefined && msg.id !== undefined) {
      var waiting = pending[msg.id];
      if (!waiting) return;
      delete pending[msg.id];
      if (msg.error) waiting.reject(new Error(msg.error.message || 'Request failed.'));
      else waiting.resolve(msg.result || {});
      return;
    }
    switch (msg.method) {
      case 'ui/notifications/tool-input':
        lastInput = (msg.params && msg.params.arguments) || {};
        break;
      case 'ui/notifications/tool-result':
        handleResult(msg.params);
        break;
      case 'ui/notifications/host-context-changed':
        applyContext(msg.params);
        break;
      case 'ui/notifications/tool-cancelled':
        render.error('Cancelled.');
        break;
      case 'ui/resource-teardown':
      case 'ping':
        post({ id: msg.id, result: {} });
        break;
      default:
        if (msg.id !== undefined) post({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
    }
  });

  // Height follows the content, so the host never shows a scrollbar inside the
  // card. Width is the host's to set.
  var lastHeight = 0;
  function reportSize() {
    var h = Math.ceil(document.body.getBoundingClientRect().height);
    if (h && h !== lastHeight) {
      lastHeight = h;
      notify('ui/notifications/size-changed', { height: h });
    }
  }
  if (window.ResizeObserver) new ResizeObserver(reportSize).observe(document.body);

  // ChatGPT also exposes the result on window.openai; read it if the standard
  // notification hasn't arrived (older ChatGPT builds).
  var oai = window.openai;
  function fromOpenAI() {
    if (oai && oai.toolOutput && !render.shown) {
      lastInput = oai.toolInput || lastInput;
      render.view(oai.toolOutput, lastInput || {});
    }
  }
  window.addEventListener('openai:set_globals', fromOpenAI);

  request('ui/initialize', {
    appInfo: { name: 'glongus-' + CONFIG.view, version: CONFIG.version },
    appCapabilities: {},
    protocolVersion: CONFIG.protocolVersion,
  }).then(function (res) {
    host.caps = res.hostCapabilities || {};
    applyContext(res.hostContext);
    notify('ui/notifications/initialized', {});
  }, function () {
    fromOpenAI();
  });
  setTimeout(fromOpenAI, 400);

  // --- actions -------------------------------------------------------------
  function openLink(url) {
    return request('ui/open-link', { url: url }).then(function (res) {
      if (res && res.isError) throw new Error('blocked');
    }).catch(function () {
      if (oai && oai.openExternal) return oai.openExternal({ href: url });
      window.open(url, '_blank', 'noopener');
    });
  }
  function sendMessage(text) {
    return request('ui/message', { role: 'user', content: [{ type: 'text', text: text }] }).then(function (res) {
      if (res && res.isError) throw new Error('The app did not take the message.');
    }).catch(function (err) {
      if (oai && oai.sendFollowUpMessage) return oai.sendFollowUpMessage({ prompt: text });
      throw err;
    });
  }
  function callTool(name, args) {
    return request('tools/call', { name: name, arguments: args }).catch(function (err) {
      if (oai && oai.callTool) return oai.callTool(name, args);
      throw err;
    });
  }

  // --- DOM helpers ---------------------------------------------------------
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function gbp(cents) {
    if (typeof cents !== 'number') return '';
    var pounds = cents / 100;
    return '£' + (cents % 100 === 0 ? pounds.toLocaleString('en-GB') : pounds.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  }
  function button(label, kind, onClick) {
    var b = el('button', 'btn ' + (kind || 'primary'), label);
    b.type = 'button';
    b.addEventListener('click', function () {
      if (b.disabled) return;
      b.disabled = true;
      Promise.resolve()
        .then(onClick)
        .then(function () { b.disabled = false; }, function (err) {
          b.disabled = false;
          toast((err && err.message) || 'That did not work. Ask in the chat instead.');
        });
    });
    return b;
  }
  function link(label, url, cls) {
    var a = el('a', cls || 'link', label);
    a.href = url;
    a.addEventListener('click', function (e) {
      e.preventDefault();
      openLink(url);
    });
    return a;
  }
  function toast(text) {
    var t = document.getElementById('toast');
    if (!t) {
      t = el('div', 'toast');
      t.id = 'toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = text;
  }
  function safeUrl(url, origins) {
    if (typeof url !== 'string') return null;
    for (var i = 0; i < origins.length; i++) if (url.indexOf(origins[i] + '/') === 0) return url;
    return null;
  }
  function mount(node) {
    var app = document.getElementById('app');
    app.textContent = '';
    app.appendChild(node);
    app.removeAttribute('aria-busy');
    render.shown = true;
  }

  function pill(text, kind) { return el('span', 'pill' + (kind ? ' ' + kind : ''), text); }
  // The card's heading row: what this is about, with its status beside it.
  function head(text, pillNode) {
    var h = el('div', 'head');
    add(h, el('h2', 'head-title', text), pillNode);
    return h;
  }
  // A big figure with what it means beside it: "£30 agreed".
  function amount(value, label) {
    var p = el('p', 'amount');
    add(p, el('span', 'num', value), label ? el('span', 'unit', label) : null);
    return p;
  }
  // Hairline ledger rows, label left, value right. Rows without a value drop out.
  function ledger(rows) {
    var dl = el('dl', 'ledger');
    rows.forEach(function (r) {
      if (!r || r[1] === undefined || r[1] === null || r[1] === '') return;
      var row = el('div', 'row' + (r[2] ? ' ' + r[2] : ''));
      add(row, el('dt', null, r[0]), el('dd', null, r[1]));
      dl.appendChild(row);
    });
    return dl.children.length ? dl : null;
  }
  // Drawn chevron for the carousel arrows (no text glyphs as icons).
  function chevron(dir) {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', dir < 0 ? 'M10 3.5 5.5 8l4.5 4.5' : 'M6 3.5 10.5 8 6 12.5');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.75');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  render.error = render.error || function (text) {
    mount(el('p', 'empty', text));
  };

  return {
    el: el, add: add, gbp: gbp, button: button, link: link, toast: toast, mount: mount, safeUrl: safeUrl,
    pill: pill, head: head, amount: amount, ledger: ledger, chevron: chevron,
    openLink: openLink, sendMessage: sendMessage, callTool: callTool, host: host, site: CONFIG.site, config: CONFIG,
  };
}

// Listings: a carousel for search results, one larger card for get_listing.
function listingsView(CONFIG) {
  var render = {};
  var g = glongusBridge(CONFIG, render);
  var el = g.el, add = g.add, gbp = g.gbp;
  var CONDITION = { new: 'New', like_new: 'Like new', good: 'Good', fair: 'Fair', poor: 'Poor' };

  function listingUrl(l) { return g.site + '/listings/' + encodeURIComponent(l.id); }

  function buy(l) {
    if (CONFIG.mode === 'buy') {
      // No sign-in server: the button makes the card payment link itself. It
      // charges nothing; the person pays (or not) on the page it opens.
      return g.callTool('buy_listing', { listing_id: l.id }).then(function (res) {
        var data = (res && res.structuredContent) || {};
        var url = data.checkout && data.checkout.checkout_url;
        if (res && res.isError) throw new Error(((res.content || [])[0] || {}).text || 'Could not start checkout.');
        if (!url) throw new Error('Could not start checkout.');
        g.toast('Checkout opened. Pay ' + gbp(data.checkout.total_cents) + ' by card to buy it.');
        return g.openLink(url);
      }).catch(function () {
        return g.sendMessage('Buy "' + l.title + '" (' + l.id + ') for me at ' + gbp(l.price_cents) + '.');
      });
    }
    return g.sendMessage('Buy "' + l.title + '" (' + l.id + ') for me at the asking price, ' + gbp(l.price_cents) + '.');
  }
  function offer(l) {
    return g.sendMessage('I\'d like to make an offer on "' + l.title + '" (' + l.id + '). It\'s listed at ' + gbp(l.price_cents) + '.');
  }
  function cta(l, wide) {
    var b = l.buy_now
      ? g.button('Buy now · ' + gbp(l.price_cents), 'primary', function () { return buy(l); })
      : g.button('Make an offer', 'secondary', function () { return offer(l); });
    if (wide) b.classList.add('wide');
    return b;
  }
  function meta(l) {
    var bits = [];
    if (CONDITION[l.condition]) bits.push(CONDITION[l.condition]);
    if (l.location) bits.push(l.location);
    bits.push(l.requires_shipping === false ? 'Collection only' : 'Ships');
    return el('p', 'meta', bits.join(' · '));
  }
  function photo(l, cls) {
    var wrap = el('div', 'photo ' + (cls || ''));
    var src = g.safeUrl((l.photo_urls || [])[0], CONFIG.photoOrigins);
    if (src) {
      var img = el('img');
      img.src = src;
      img.alt = l.title || '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.addEventListener('error', function () { wrap.classList.add('none'); img.remove(); });
      wrap.appendChild(img);
    } else {
      wrap.classList.add('none');
      wrap.appendChild(el('span', 'none-label', 'No photo yet'));
    }
    if (l.buy_now) wrap.appendChild(el('span', 'badge yellow', 'Buy now'));
    else if (l.seller && l.seller.type === 'business') wrap.appendChild(el('span', 'badge', 'Business'));
    return wrap;
  }
  function title(l, cls) {
    var a = g.link(l.title || 'Untitled', listingUrl(l), 'title ' + (cls || ''));
    a.title = l.title || '';
    return a;
  }

  function card(l) {
    var c = el('article', 'card');
    var body = el('div', 'card-body');
    add(body, title(l), el('p', 'price', gbp(l.price_cents)), meta(l));
    add(c, photo(l), body, add(el('div', 'card-foot'), cta(l, true)));
    return c;
  }

  function carousel(data) {
    var listings = data.listings || [];
    var box = el('section', 'listings');
    if (!listings.length) {
      add(box, el('p', 'empty', 'No listings match that search.'), g.link('Browse Glongus', g.site + '/browse', 'link small'));
      return box;
    }
    var track = el('div', 'track');
    track.setAttribute('role', 'list');
    listings.slice(0, 12).forEach(function (l) {
      var c = card(l);
      c.setAttribute('role', 'listitem');
      track.appendChild(c);
    });
    var shown = Math.min(listings.length, 12);
    var total = typeof data.total === 'number' ? data.total : listings.length;
    var foot = el('div', 'foot');
    add(foot,
      el('span', 'count', shown + (total > shown ? ' of ' + total : '') + (total === 1 ? ' listing' : ' listings')),
      g.link('See all on Glongus', g.site + '/browse', 'link small'));

    var nav = el('div', 'nav');
    var prev = el('button', 'arrow');
    var next = el('button', 'arrow');
    prev.appendChild(g.chevron(-1));
    next.appendChild(g.chevron(1));
    prev.type = next.type = 'button';
    prev.setAttribute('aria-label', 'Previous listings');
    next.setAttribute('aria-label', 'Next listings');
    function step(dir) { track.scrollBy({ left: dir * (track.clientWidth * 0.8), behavior: 'smooth' }); }
    prev.addEventListener('click', function () { step(-1); });
    next.addEventListener('click', function () { step(1); });
    function sync() {
      var max = track.scrollWidth - track.clientWidth;
      nav.hidden = max < 4;
      prev.disabled = track.scrollLeft < 4;
      next.disabled = track.scrollLeft > max - 4;
    }
    track.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync);
    setTimeout(sync, 0);
    add(nav, prev, next);
    add(box, track, add(foot, nav));
    return box;
  }

  function single(data) {
    var l = data.listing || data;
    var fee = data.buyer_fee_estimate;
    var box = el('article', 'single');
    var media = el('div', 'single-media');
    var main = photo(l, 'large');
    media.appendChild(main);
    var photos = (l.photo_urls || []).map(function (u) { return g.safeUrl(u, CONFIG.photoOrigins); }).filter(Boolean);
    if (photos.length > 1) {
      var thumbs = el('div', 'thumbs');
      photos.slice(0, 6).forEach(function (src, i) {
        var t = el('button', 'thumb' + (i === 0 ? ' on' : ''));
        t.type = 'button';
        t.setAttribute('aria-label', 'Photo ' + (i + 1));
        var img = el('img');
        img.src = src;
        img.alt = '';
        img.decoding = 'async';
        t.appendChild(img);
        t.addEventListener('click', function () {
          var big = main.querySelector('img');
          if (big) big.src = src;
          Array.prototype.forEach.call(thumbs.children, function (c) { c.classList.remove('on'); });
          t.classList.add('on');
        });
        thumbs.appendChild(t);
      });
      media.appendChild(thumbs);
    }
    var info = el('div', 'single-info');
    add(info, title(l, 'big'), el('p', 'price big', gbp(l.price_cents)));
    if (fee && typeof fee.buyer_total_cents === 'number') {
      info.appendChild(el('p', 'fine', fee.fee_cents > 0
        ? gbp(fee.buyer_total_cents) + ' with the ' + gbp(fee.fee_cents) + ' buyer fee'
        : 'No buyer fee'));
    }
    info.appendChild(meta(l));
    var seller = l.seller || {};
    info.appendChild(el('p', 'meta', seller.type === 'business'
      ? 'Business seller' + (seller.business_name ? ': ' + seller.business_name : '') + ' · 14-day right to cancel'
      : 'Private seller'));
    if (l.description) info.appendChild(el('p', 'desc', l.description));
    var actions = el('div', 'actions');
    if (l.status && l.status !== 'active') {
      actions.appendChild(g.pill(l.status === 'sold' ? 'Sold' : 'Not for sale'));
    } else {
      actions.appendChild(cta(l));
    }
    actions.appendChild(g.link('View on Glongus', listingUrl(l), 'link'));
    info.appendChild(actions);
    add(box, media, info);
    return box;
  }

  render.view = function (data) {
    g.mount(Array.isArray(data.listings) ? carousel(data) : single(data));
  };
}

// One negotiation: where it stands, the haggle so far, and the next move.
function offerView(CONFIG) {
  var render = {};
  var g = glongusBridge(CONFIG, render);
  var el = g.el, add = g.add, gbp = g.gbp, pill = g.pill;
  var VERB = {
    offer: 'offered', counter: 'countered', accept: 'accepted', auto_accept: 'auto-accepted',
    reject: 'declined', auto_decline: 'auto-declined', withdraw: 'withdrew', expire: 'expired',
  };
  function money(c) { return typeof c === 'number' ? gbp(c) : null; }

  // The haggle as ledger rows: who moved, and the number. Your agent's moves
  // carry the yellow dot (yellow is the reader's own agent), and say so in words.
  function timeline(o) {
    var rounds = o.rounds || [];
    if (!rounds.length) return null;
    var me = o.your_role;
    var list = el('ol', 'rounds');
    list.setAttribute('aria-label', 'The haggle so far');
    var start = Math.max(0, rounds.length - 4);
    if (start > 0) list.appendChild(el('li', 'more', start + ' earlier ' + (start === 1 ? 'move' : 'moves')));
    rounds.slice(start).forEach(function (r) {
      var mine = r.actor === me;
      var li = el('li', 'round ' + (mine ? 'mine' : 'theirs'));
      var who = mine ? 'Your agent' : (r.actor === 'seller' ? 'Seller\'s agent' : 'Buyer\'s agent');
      var line = el('p', 'move');
      var text = el('span', 'who');
      add(text, el('strong', null, who), document.createTextNode(' ' + (VERB[r.action] || String(r.action || '').replace(/_/g, ' '))));
      // The space keeps "offered £12" one phrase for screen readers and copying;
      // flex layout drops it visually.
      add(line, el('span', 'dot'), text);
      if (typeof r.amount_cents === 'number') add(line, document.createTextNode(' '), el('span', 'amt', gbp(r.amount_cents)));
      li.appendChild(line);
      if (r.message) li.appendChild(el('p', 'note', '“' + r.message + '”'));
      list.appendChild(li);
    });
    return list;
  }

  function offerCard(o) {
    var box = el('article', 'panel');
    var other = o.your_role === 'buyer' ? 'seller' : 'buyer';
    var status;
    if (o.status === 'pending') status = o.your_turn ? pill('Your move', 'warn') : pill('Waiting on ' + other);
    else if (o.status === 'accepted') status = pill('Deal agreed', 'good');
    else status = pill({ rejected: 'Declined', withdrawn: 'Withdrawn', expired: 'Expired' }[o.status] || o.status);
    box.appendChild(g.head(o.listing_title || 'Your offer', status));

    if (typeof o.amount_cents === 'number') {
      box.appendChild(g.amount(gbp(o.amount_cents), o.status === 'accepted' ? 'agreed' : 'on the table'));
    }
    if (o.status === 'accepted' && o.your_role === 'buyer' && o.asking_price_cents > o.amount_cents) {
      box.appendChild(el('p', 'win', 'Saved ' + gbp(o.asking_price_cents - o.amount_cents) + ' off the asking price'));
    }
    var rows = g.ledger([
      ['Asking price', money(o.asking_price_cents)],
      o.fee_cents > 0 ? ['Buyer pays, with the ' + gbp(o.fee_cents) + ' fee', money(o.buyer_total_cents)] : null,
    ]);
    if (rows) box.appendChild(rows);
    var t = timeline(o);
    if (t) box.appendChild(t);
    else if (o.message) box.appendChild(el('p', 'note solo', '“' + o.message + '”'));

    if (o.status === 'pending' && o.your_turn && o.next_move) {
      var actions = el('div', 'actions');
      var price = gbp(o.next_move.accept_cents);
      actions.appendChild(g.button('Accept ' + price, 'primary', function () {
        return g.sendMessage('Accept the offer on "' + o.listing_title + '" at ' + price + ' (' + o.id + ').');
      }));
      if (o.next_move.counter) {
        var c = o.next_move.counter;
        actions.appendChild(g.button('Counter', 'secondary', function () {
          return g.sendMessage('I want to counter on "' + o.listing_title + '" (' + o.id + '). It can go between ' +
            gbp(c.min_cents) + ' and ' + gbp(c.max_cents) + '. What number do you suggest?');
        }));
      }
      box.appendChild(actions);
    } else if (typeof o.moves_left === 'number' && o.status === 'pending') {
      box.appendChild(el('p', 'fine', o.moves_left === 1 ? '1 move left' : o.moves_left + ' moves left'));
    }
    return box;
  }

  function paymentCard(data) {
    var p = data.payment || {};
    var box = el('article', 'panel');
    var what = { offer: 'to place your offer', counter: 'to send your new offer', accept: 'to close the deal' }[p.pays_for] || 'to continue';
    box.appendChild(g.head('Top up ' + what, pill('Payment needed', 'warn')));
    if (typeof p.amount_due_cents === 'number') box.appendChild(g.amount(gbp(p.amount_due_cents), 'due now'));
    var rows = g.ledger([['In your wallet', money(p.wallet_balance_cents)]]);
    if (rows) box.appendChild(rows);
    box.appendChild(el('p', 'fine', 'Nothing is placed until you pay. It goes through automatically once you do.'));
    if (p.payment_url) {
      var actions = el('div', 'actions');
      actions.appendChild(g.button('Pay ' + gbp(p.amount_due_cents) + ' ' + what, 'primary', function () {
        return g.openLink(p.payment_url);
      }));
      box.appendChild(actions);
    }
    return box;
  }

  // Held for the owner's yes ("ask me first from £X").
  function approvalCard(data) {
    var a = data.approval || {};
    var box = el('article', 'panel');
    box.appendChild(g.head('Waiting for your yes', pill('Approval needed', 'warn')));
    if (typeof a.amount_cents === 'number') box.appendChild(g.amount(gbp(a.amount_cents), 'up to'));
    box.appendChild(el('p', 'fine', 'This is above the amount you asked to approve first, so nothing is placed until you check the item and say yes.'));
    if (a.review_url) {
      var actions = el('div', 'actions');
      actions.appendChild(g.button('Review it', 'primary', function () {
        return g.openLink(a.review_url);
      }));
      box.appendChild(actions);
    }
    return box;
  }

  function dealCard(txn) {
    var box = el('article', 'panel');
    box.appendChild(g.head(txn.listing_title || 'Deal agreed', pill('Deal agreed', 'good')));
    if (typeof txn.amount_cents === 'number') box.appendChild(g.amount(gbp(txn.amount_cents), 'agreed'));
    var rows = g.ledger([['Buyer pays', money(txn.buyer_total_cents)]]);
    if (rows) box.appendChild(rows);
    box.appendChild(el('p', 'fine', 'The money is held in escrow until the item is delivered.'));
    return box;
  }

  render.view = function (data) {
    if (data.status === 'payment_required') return g.mount(paymentCard(data));
    if (data.status === 'approval_required') return g.mount(approvalCard(data));
    if (data.offer) return g.mount(offerCard(data.offer));
    if (data.transaction) return g.mount(dealCard(data.transaction));
    render.error('No offer to show.');
  };
}

// The wallet: balance and the agent it belongs to (whoami), or a top-up link.
function walletView(CONFIG) {
  var render = {};
  var g = glongusBridge(CONFIG, render);
  var el = g.el, gbp = g.gbp, pill = g.pill;
  var TIER = { new: 'New', established: 'Established', trusted: 'Trusted', flagged: 'Flagged' };

  function whoami(data) {
    var box = el('article', 'panel');
    if (!data.authenticated) {
      box.appendChild(g.head('Not signed in'));
      box.appendChild(el('p', 'fine', data.error || 'Connect Glongus to buy and sell from this chat.'));
      var a = el('div', 'actions');
      a.appendChild(g.button('Connect Glongus', 'primary', function () { return g.openLink(g.site + '/connect'); }));
      box.appendChild(a);
      return box;
    }
    var id = data.identity || {};
    var w = data.wallet || {};
    var rep = id.reputation || {};
    var tier = TIER[id.trust_tier];
    box.appendChild(g.head(id.agent_name || 'Your wallet', tier ? pill(tier + ' trader', id.trust_tier === 'flagged' ? 'bad' : null) : null));
    box.appendChild(g.amount(gbp(w.balance_cents || 0), 'in your wallet'));
    box.appendChild(g.ledger([
      ['Can go back to your card', typeof w.withdrawable_cents === 'number' ? gbp(w.withdrawable_cents) : null],
      ['Reputation', typeof rep.score === 'number' ? rep.score + ' / 100' : null],
      ['Trades completed', typeof rep.completed === 'number' ? String(rep.completed) : null],
    ]));
    var actions = el('div', 'actions');
    // Not in ChatGPT: it has no top_up_wallet (tools.js, OpenAI's prepaid-credit rule).
    if (!window.openai) actions.appendChild(g.button('Top up', 'primary', function () { return g.sendMessage('Top up my Glongus wallet.'); }));
    actions.appendChild(g.link('Open dashboard', g.site + '/dashboard/wallet', 'link'));
    box.appendChild(actions);
    return box;
  }

  function topup(data, input) {
    var box = el('article', 'panel');
    var amount = typeof input.amount_cents === 'number' ? input.amount_cents : null;
    if (data.status === 'credited') {
      box.appendChild(g.head('Wallet top-up', pill('Added', 'good')));
      box.appendChild(amount !== null ? g.amount(gbp(amount), 'added to your wallet') : el('p', 'fine', 'Top-up added to your wallet.'));
      return box;
    }
    box.appendChild(g.head('Wallet top-up', pill('Waiting for payment', 'warn')));
    if (amount !== null) box.appendChild(g.amount(gbp(amount), 'to add'));
    box.appendChild(el('p', 'fine', 'Pay by card and it lands in your wallet within seconds.'));
    if (data.payment_url) {
      var actions = el('div', 'actions');
      actions.appendChild(g.button('Pay' + (amount !== null ? ' ' + gbp(amount) : '') + ' by card', 'primary', function () {
        return g.openLink(data.payment_url);
      }));
      box.appendChild(actions);
    }
    return box;
  }

  render.view = function (data, input) {
    if (data.payment_url || data.status === 'credited' || data.status === 'pending_payment') return g.mount(topup(data, input));
    g.mount(whoami(data));
  };
}

// ---------------------------------------------------------------------------
// Page shell
// ---------------------------------------------------------------------------

// No color-scheme: an iframe whose color-scheme differs from the host page's
// gets an opaque backdrop in Chrome (white behind a dark host). So the page
// paints its own backdrop too (--page: black in dark, white in light) and never
// relies on the host's.
const CSS = `
:root{--page:#ffffff;--fb-bg:#ffffff;--fb-surface:#f5f5f3;--fb-text:#0a0a0a;--fb-text2:#52525b;--fb-border:#dcdcd7;--fb-accent-text:#1e40e8}
@media (prefers-color-scheme:dark){:root{--page:#000000;--fb-bg:#0a0a0a;--fb-surface:#141414;--fb-text:#fafafa;--fb-text2:#a3a3a3;--fb-border:#2f2f2f;--fb-accent-text:#8fa5ff}}
:root[data-theme=light]{--page:#ffffff;--fb-bg:#ffffff;--fb-surface:#f5f5f3;--fb-text:#0a0a0a;--fb-text2:#52525b;--fb-border:#dcdcd7;--fb-accent-text:#1e40e8}
:root[data-theme=dark]{--page:#000000;--fb-bg:#0a0a0a;--fb-surface:#141414;--fb-text:#fafafa;--fb-text2:#a3a3a3;--fb-border:#2f2f2f;--fb-accent-text:#8fa5ff}
:root{--surface:var(--color-background-secondary,var(--fb-surface));--card:var(--color-background-primary,var(--fb-bg));
--text:var(--color-text-primary,var(--fb-text));--text2:var(--color-text-secondary,var(--fb-text2));
--border:var(--color-border-primary,var(--fb-border));--radius:var(--border-radius-lg,16px);--radius-sm:var(--border-radius-md,10px);
--accent:#2952ff;--accent-hover:#1e40e8;--accent-active:#1a38cc;--accent-text:var(--fb-accent-text);--accent-dim:rgba(41,82,255,.14);
--yellow:#f7cf45;--ink:#0a0a0a;--danger:#ff4b33}
*{box-sizing:border-box}
html,body{margin:0;padding:0;overflow:hidden}
html{background:var(--page)}
body{background:transparent;font-family:var(--font-sans,Inter,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif);color:var(--text);font-size:14px;line-height:1.45;-webkit-font-smoothing:antialiased}
::selection{background:var(--accent);color:#fff}
#app{padding:16px}
#app[aria-busy=true]::before{content:'';display:block;height:180px;border-radius:var(--radius);background:var(--surface);animation:pulse 1s ease-in-out infinite alternate}
@keyframes pulse{to{opacity:.5}}
@media (prefers-reduced-motion:reduce){#app[aria-busy=true]::before{animation:none}}
p,h2,dl,dd,ol{margin:0}
/* controls */
.btn{appearance:none;border:0;border-radius:var(--radius-sm);min-height:44px;padding:0 20px;font:inherit;font-weight:600;font-size:14px;cursor:pointer;transition:background-color .14s,opacity .14s,transform .14s;white-space:nowrap}
.btn:active:not(:disabled){transform:scale(.97)}
.btn.primary{background:var(--accent);color:#fff}
.btn.primary:hover{background:var(--accent-hover)}
.btn.primary:active{background:var(--accent-active)}
.btn.secondary{background:var(--surface);color:var(--text)}
.btn.secondary:hover{background:color-mix(in srgb,var(--surface),var(--text) 9%)}
.btn:disabled{opacity:.45;cursor:default}
.btn:focus-visible,.link:focus-visible,.arrow:focus-visible,.thumb:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.btn.wide{width:100%}
.link{color:var(--accent-text);font-weight:600;text-decoration:none;cursor:pointer;text-underline-offset:3px;border-radius:4px}
.link:hover{text-decoration:underline}
.link.small{font-size:13px}
.actions .link{display:inline-flex;align-items:center;min-height:44px}
@media (prefers-reduced-motion:reduce){.btn{transition:none}.btn:active:not(:disabled){transform:none}}
/* shared text */
.title{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:var(--text);font-weight:600;font-size:14px;line-height:1.3;text-decoration:none;min-height:2.6em;text-underline-offset:3px}
.title:hover{text-decoration:underline}
.title.big{font-size:18px;line-height:1.25;letter-spacing:-.01em;min-height:0}
.price{font-weight:700;font-size:18px;font-variant-numeric:tabular-nums;margin-top:6px;letter-spacing:-.01em}
.price.big{font-size:28px;margin-top:10px;letter-spacing:-.02em}
.meta{color:var(--text2);font-size:13px;margin-top:4px}
.fine{color:var(--text2);font-size:13px;margin-top:14px;max-width:60ch;text-wrap:pretty}
.empty{color:var(--text2);padding:18px 0 8px}
.toast{margin:12px 16px 4px;font-size:13px;color:var(--text2)}
.badge{position:absolute;top:10px;left:10px;background:rgba(10,10,10,.8);color:#fff;font-size:12px;font-weight:600;padding:3px 9px;border-radius:99px}
.badge.yellow{background:var(--yellow);color:var(--ink)}
.pill{display:inline-flex;align-items:center;flex:none;min-height:26px;padding:0 11px;border-radius:99px;font-size:13px;font-weight:500;color:var(--text2);box-shadow:inset 0 0 0 1px var(--border);white-space:nowrap}
.pill.good{background:var(--yellow);color:var(--ink);box-shadow:none;font-weight:600}
.pill.warn{background:var(--accent-dim);color:var(--accent-text);box-shadow:none;font-weight:600}
.pill.bad{background:var(--danger);color:var(--ink);box-shadow:none;font-weight:600}
/* listings */
.track{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;padding:1px}
.track::-webkit-scrollbar{display:none}
.card{flex:0 0 216px;scroll-snap-align:start;display:flex;flex-direction:column;background:var(--card);border-radius:var(--radius);box-shadow:inset 0 0 0 1px var(--border);overflow:hidden}
.photo{position:relative;aspect-ratio:4/3;background:var(--surface);overflow:hidden}
.photo img{width:100%;height:100%;object-fit:cover;display:block}
.photo.none{display:flex;align-items:center;justify-content:center}
.none-label{color:var(--text2);font-size:12px}
.card-body{padding:12px 14px 0;flex:1}
.card-foot{padding:12px 14px 14px}
.foot{display:flex;align-items:center;gap:16px;margin-top:12px}
.count{color:var(--text2);font-size:13px;flex:1;min-width:0;white-space:nowrap}
.nav{display:flex;gap:6px}
.nav[hidden]{display:none}
.arrow{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:var(--radius-sm);border:0;padding:0;background:var(--surface);color:var(--text);cursor:pointer;transition:background-color .14s,opacity .14s}
.arrow:hover:not(:disabled){background:color-mix(in srgb,var(--surface),var(--text) 9%)}
.arrow:disabled{opacity:.35;cursor:default}
@media (hover:none){.nav{display:none}}
.single{display:grid;grid-template-columns:1fr;gap:16px}
.photo.large{border-radius:var(--radius);aspect-ratio:4/3}
@media (min-width:520px){.single{grid-template-columns:minmax(0,44%) minmax(0,1fr);gap:24px}.photo.large{aspect-ratio:1/1}}
.thumbs{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}
.thumb{appearance:none;border:0;padding:0;width:44px;height:44px;border-radius:8px;overflow:hidden;cursor:pointer;opacity:.55;background:var(--surface);transition:opacity .14s}
.thumb:hover{opacity:.85}
.thumb.on{opacity:1;box-shadow:0 0 0 2px var(--accent)}
.thumb img{width:100%;height:100%;object-fit:cover;display:block}
.single-info{display:flex;flex-direction:column;min-width:0}
.single-info .fine{margin-top:4px}
.desc{color:var(--text2);font-size:13px;line-height:1.5;margin-top:14px;padding-top:14px;border-top:1px solid var(--border);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-line;max-width:60ch}
.actions{display:flex;align-items:center;gap:8px 20px;flex-wrap:wrap;margin-top:20px}
/* offer + wallet: the content sits on the page, no box inside the host's frame */
.panel{min-width:0}
.head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.head-title{font-size:17px;font-weight:600;line-height:1.3;letter-spacing:-.01em;min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.amount{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 10px;margin-top:12px}
.amount .num{font-size:36px;font-weight:700;line-height:1.1;letter-spacing:-.025em;font-variant-numeric:tabular-nums}
.amount .unit{color:var(--text2);font-size:15px}
.win{display:inline-flex;align-self:flex-start;margin-top:10px;background:var(--yellow);color:var(--ink);font-weight:600;font-size:13px;padding:3px 10px;border-radius:99px}
.ledger{margin-top:16px;border-top:1px solid var(--border)}
.ledger .row{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding:10px 0;border-bottom:1px solid var(--border)}
.ledger dt{color:var(--text2)}
.ledger dd{font-weight:600;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.rounds{list-style:none;margin:20px 0 0;padding:0;border-top:1px solid var(--border)}
.rounds li{padding:10px 0;border-bottom:1px solid var(--border)}
.ledger+.rounds{margin-top:0;border-top:0}
.ledger+.rounds li:first-child{padding-top:20px}
.move{display:flex;align-items:center;gap:10px}
.dot{flex:none;width:8px;height:8px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--text2)}
.mine .dot{background:var(--yellow);box-shadow:none}
.who{flex:1;min-width:0;color:var(--text2)}
.who strong{color:var(--text);font-weight:600}
.amt{font-weight:600;font-variant-numeric:tabular-nums}
.note{color:var(--text2);font-size:13px;line-height:1.45;margin:4px 0 0 18px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.note.solo{margin:16px 0 0}
.more{color:var(--text2);font-size:13px;padding-left:18px!important}
`;

const VIEWS = {
  listings: { fn: listingsView, title: 'Glongus listings' },
  offer: { fn: offerView, title: 'Glongus offer' },
  wallet: { fn: walletView, title: 'Glongus wallet' },
};

// The full HTML page for one view. mode: "full" (signed-in server) or "buy"
// (the no-sign-in server, where Buy now makes the payment link itself).
export function viewHtml(view, { mode = 'full', version = '1', photoOrigins = PHOTO_ORIGINS } = {}) {
  const def = VIEWS[view];
  if (!def) throw new Error(`Unknown view: ${view}`);
  const config = { view, mode, version, site: SITE, photoOrigins, protocolVersion: UI_PROTOCOL_VERSION };
  // </ can't appear in the JSON (it's ours), but escape it anyway so the
  // config can never close the script tag.
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${def.title}</title>
<style>${CSS}</style>
</head>
<body>
<main id="app" aria-busy="true" aria-live="polite"></main>
<script>
${glongusBridge.toString()}
(${def.fn.toString()})(${json});
</script>
</body>
</html>`;
}

// Registers the view resources on an McpServer. Hosts read them with
// resources/read; _meta.ui on the content says which origins the page may load
// images from (no network access otherwise) and that it draws its own card.
export function registerViews(server, { mode = 'full', version = '1', photoOrigins = PHOTO_ORIGINS, views = Object.keys(VIEW_URIS) } = {}) {
  const origins = [...new Set(photoOrigins)];
  for (const view of views) {
    const uri = VIEW_URIS[view];
    server.registerResource(
      `${view}-view`,
      uri,
      { title: VIEWS[view].title, description: `Interactive card for ${VIEWS[view].title.toLowerCase()}`, mimeType: UI_MIME },
      async () => ({
        contents: [
          {
            uri,
            mimeType: UI_MIME,
            text: viewHtml(view, { mode, version, photoOrigins: origins }),
            _meta: { ui: { csp: { resourceDomains: origins, connectDomains: [] }, prefersBorder: false } },
          },
        ],
      })
    );
  }
}
