'use strict';

/* Token Launch Radar — page behaviour.
   The data arrives as window.RADAR_DATA from the data.js script the build
   writes beside the output root: a summary block plus every board row with
   its farm plan. Everything below is presentation: filter, sort, render,
   and the per-protocol detail view. Rank is the model's claim and stays on
   each row whatever order the page sorts by. */

(function () {
  var data = window.RADAR_DATA || null;

  var els = {
    rows: document.getElementById('stat-rows'),
    watchlist: document.getElementById('stat-watchlist'),
    tvl: document.getElementById('stat-tvl'),
    implied: document.getElementById('stat-implied'),
    asof: document.getElementById('stat-asof'),
    search: document.getElementById('search'),
    category: document.getElementById('category-filter'),
    chain: document.getElementById('chain-filter'),
    sort: document.getElementById('sort'),
    watchlistOnly: document.getElementById('watchlist-only'),
    count: document.getElementById('result-count'),
    body: document.getElementById('board-body'),
    empty: document.getElementById('empty-state'),
    detail: document.getElementById('detail'),
    detailName: document.getElementById('detail-name'),
    detailSub: document.getElementById('detail-sub'),
    detailStats: document.getElementById('detail-stats'),
    detailSteps: document.getElementById('detail-steps'),
    detailClose: document.getElementById('detail-close'),
    modelLine: document.getElementById('model-line')
  };

  var state = {
    query: '',
    category: '',
    chain: '',
    sort: 'rank',
    watchlistOnly: false,
    selectedSlug: null
  };

  /* ------------------------------------------------------------ format */

  function money(usd) {
    if (usd >= 1e9) return '$' + (usd / 1e9).toFixed(2) + 'B';
    if (usd >= 1e6) return '$' + (usd / 1e6).toFixed(1) + 'M';
    if (usd >= 1e3) return '$' + (usd / 1e3).toFixed(1) + 'K';
    return '$' + String(Math.round(usd));
  }

  function fullMoney(usd) {
    return '$' + String(Math.round(usd)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function changeText(change) {
    if (change === null || change === undefined) return '—';
    var sign = change > 0 ? '+' : '';
    return sign + change.toFixed(1) + '%';
  }

  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 90) return days + 'd';
    if (days < 730) return Math.round(days / 30.4) + ' mo';
    return (days / 365.25).toFixed(1) + ' yr';
  }

  function textCell(text) {
    var td = document.createElement('td');
    td.textContent = text;
    return td;
  }

  /* ------------------------------------------------------------ filters */

  function fillSelect(select, values, allLabel) {
    var seen = {};
    var options = [];
    values.forEach(function (value) {
      if (value && !seen[value]) {
        seen[value] = true;
        options.push(value);
      }
    });
    options.sort();
    options.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
    select.setAttribute('aria-label', allLabel);
  }

  function rowMatches(row) {
    if (state.watchlistOnly && !row.on_watchlist) return false;
    if (state.category && row.category !== state.category) return false;
    if (state.chain && row.chains.indexOf(state.chain) === -1) return false;
    if (state.query) {
      var haystack = (row.name + ' ' + row.slug + ' ' + (row.category || '') + ' ' + row.chains.join(' ')).toLowerCase();
      if (haystack.indexOf(state.query) === -1) return false;
    }
    return true;
  }

  var SORTERS = {
    rank: function (a, b) { return a.rank - b.rank; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd || a.rank - b.rank; },
    change: function (a, b) {
      var av = a.change_7d === null ? -Infinity : a.change_7d;
      var bv = b.change_7d === null ? -Infinity : b.change_7d;
      return bv - av || a.rank - b.rank;
    },
    age: function (a, b) {
      var av = a.age_days === null ? -1 : a.age_days;
      var bv = b.age_days === null ? -1 : b.age_days;
      return bv - av || a.rank - b.rank;
    },
    name: function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : a.rank - b.rank; }
  };

  /* ------------------------------------------------------------ render */

  function planCell(row) {
    var td = document.createElement('td');
    td.className = 'cell-plan';
    var first = document.createElement('span');
    first.className = 'plan-first';
    first.textContent = row.farm_steps[0] || '';
    var more = document.createElement('span');
    more.className = 'plan-more';
    more.textContent = 'Full plan (' + row.farm_steps.length + ' steps) →';
    td.appendChild(first);
    td.appendChild(more);
    return td;
  }

  function boardRow(row) {
    var tr = document.createElement('tr');
    tr.setAttribute('data-slug', row.slug);
    if (row.slug === state.selectedSlug) tr.className = 'selected';

    var rank = textCell('#' + row.rank);
    rank.className = 'cell-rank num';
    tr.appendChild(rank);

    var name = document.createElement('td');
    name.className = 'cell-name';
    name.appendChild(document.createTextNode(row.name));
    if (row.on_watchlist) {
      var badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'Watchlist';
      name.appendChild(badge);
    }
    var slug = document.createElement('span');
    slug.className = 'cell-slug';
    slug.textContent = row.slug;
    name.appendChild(slug);
    tr.appendChild(name);

    var category = textCell(row.category || 'Uncategorised');
    category.className = 'cell-category';
    tr.appendChild(category);

    var tvl = textCell(money(row.tvl_usd));
    tvl.className = 'cell-money num';
    tr.appendChild(tvl);

    var change = textCell(changeText(row.change_7d));
    change.className = 'cell-change num' + (row.change_7d === null ? '' : row.change_7d >= 0 ? ' up' : ' down');
    tr.appendChild(change);

    var age = textCell(ageText(row.age_days));
    age.className = 'cell-age num';
    tr.appendChild(age);

    var value = textCell(money(row.implied_value_usd));
    value.className = 'cell-value num';
    tr.appendChild(value);

    tr.appendChild(planCell(row));

    tr.addEventListener('click', function () { openDetail(row.slug); });
    return tr;
  }

  function render() {
    if (!data) return;
    var visible = data.rows.filter(rowMatches);
    visible.sort(SORTERS[state.sort] || SORTERS.rank);
    els.body.textContent = '';
    visible.forEach(function (row) { els.body.appendChild(boardRow(row)); });
    els.empty.hidden = visible.length > 0;
    els.count.textContent =
      'Showing ' + visible.length + ' of ' + data.rows.length + ' protocols' +
      (state.sort !== 'rank' ? ' — sorted by the page; ranks are unchanged' : '');
  }

  /* ------------------------------------------------------------ detail */

  function statItem(label, value) {
    var div = document.createElement('div');
    var dt = document.createElement('dt');
    dt.textContent = label;
    var dd = document.createElement('dd');
    dd.textContent = value;
    div.appendChild(dt);
    div.appendChild(dd);
    return div;
  }

  function findRow(slug) {
    if (!data) return null;
    for (var i = 0; i < data.rows.length; i++) {
      if (data.rows[i].slug === slug) return data.rows[i];
    }
    return null;
  }

  function openDetail(slug) {
    var row = findRow(slug);
    if (!row) return;
    state.selectedSlug = slug;
    els.detailName.textContent = row.name;
    els.detailSub.textContent =
      'Rank #' + row.rank + ' of ' + data.rows.length +
      ' · ' + (row.category || 'Uncategorised') +
      ' · ' + (row.chains.length ? row.chains.join(', ') : 'chain unrecorded') +
      (row.on_watchlist ? ' · on the snapshot watchlist' : ' · found below the watchlist floor');
    els.detailStats.textContent = '';
    els.detailStats.appendChild(statItem('Implied value', fullMoney(row.implied_value_usd)));
    els.detailStats.appendChild(statItem('TVL', fullMoney(row.tvl_usd)));
    els.detailStats.appendChild(statItem('7d TVL change', changeText(row.change_7d)));
    els.detailStats.appendChild(statItem('Tracked for', row.age_days === null ? 'not recorded' : row.age_days + ' days'));
    els.detailStats.appendChild(statItem('Value multiple', row.multiple.toFixed(2) + ' x TVL, calibrated from tokenized peers'));
    els.detailStats.appendChild(statItem('Launch odds (age cohort)', row.launch_odds === null || row.launch_odds === undefined ? 'not recorded' : Math.round(row.launch_odds * 100) + '% of similar-age protocols already have a token'));
    els.detailStats.appendChild(statItem('Token record', 'records no token in the snapshot'));
    els.detailSteps.textContent = '';
    row.farm_steps.forEach(function (step) {
      var li = document.createElement('li');
      li.textContent = step;
      els.detailSteps.appendChild(li);
    });
    els.detail.hidden = false;
    render();
    els.detail.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function closeDetail() {
    state.selectedSlug = null;
    els.detail.hidden = true;
    render();
  }

  /* ------------------------------------------------------------ wiring */

  function bindControls() {
    els.search.addEventListener('input', function () {
      state.query = els.search.value.trim().toLowerCase();
      render();
    });
    els.category.addEventListener('change', function () {
      state.category = els.category.value;
      render();
    });
    els.chain.addEventListener('change', function () {
      state.chain = els.chain.value;
      render();
    });
    els.sort.addEventListener('change', function () {
      state.sort = els.sort.value;
      render();
    });
    els.watchlistOnly.addEventListener('change', function () {
      state.watchlistOnly = els.watchlistOnly.checked;
      render();
    });
    els.detailClose.addEventListener('click', closeDetail);
  }

  function fillHeadline() {
    var summary = data.summary;
    els.rows.textContent = String(summary.rows);
    els.watchlist.textContent = summary.watchlist_covered + ' / 40';
    els.tvl.textContent = money(summary.board_tvl_usd);
    els.implied.textContent = money(summary.board_implied_usd);
    els.asof.textContent = data.as_of;
    els.modelLine.textContent =
      'Model ' + data.model + ' · snapshot ' + data.as_of + ' · ' +
      summary.pre_token_considered + ' pre-token protocols scored from ' +
      summary.protocols_in_snapshot + ' in the snapshot.';
  }

  function showNoData() {
    els.count.textContent = 'The board data file (data.js) was not found beside this page. Run the entry point to build it.';
    els.empty.hidden = false;
  }

  function init() {
    if (!data || !data.rows) {
      showNoData();
      return;
    }
    fillHeadline();
    fillSelect(els.category, data.rows.map(function (row) { return row.category; }), 'All categories');
    var chains = [];
    data.rows.forEach(function (row) { chains = chains.concat(row.chains); });
    fillSelect(els.chain, chains, 'All chains');
    bindControls();
    render();
  }

  init();
})();
