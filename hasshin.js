// 稼働状況マップ 発信ページ（v2.14・2026-12-02）
// 画面だけをここ（GitHub Pages）に置き、処理は医師会の Apps Script が行う。
// - Apps Script の URL はこのファイルに書かない。理事会LINEノートのリンクの「#k=…」で受け取る
// - 合言葉は送るだけで、このページには保存しない
// - サーバーから来た文字は textContent でだけ表示する（HTMLとして解釈しない）
// - 古めのスマホ（iOS 13・少し前の Android）でも動くよう、.finally・?.・?? ・アロー関数は使わない
(function () {
  'use strict';
  // 他のサイトに埋め込まれていたら何も表示しない（なりすまし画面への埋め込み対策）
  if (window.top !== window.self) { document.body.textContent = ''; return; }

  var $ = function (id) { return document.getElementById(id); };
  var m = /(?:^#|&)k=(AKfycb[A-Za-z0-9_-]{20,200})(?:&|$)/.exec(location.hash || '');
  if (!m) { $('nokey').hidden = false; return; }
  var API = 'https://script.google.com/macros/s/' + m[1] + '/exec';
  $('app').hidden = false;

  // T1（試し 12/3）：本物の受け口は起き上がりが遅い（GET 3〜12秒・POST 3〜8秒）。読み込みは30秒まで待つ
  var LOAD_TIMEOUT = 30000;   // 読み込みは30秒で時間切れ
  var POST_TIMEOUT = 120000;  // 送信は地図の作り直しを待つことがあるので長め（45秒以上）
  var SLOW_MS = 10000;        // これを過ぎたら「少し時間がかかっています」と出す
  var S = null;               // サーバーから読んだ今の状態
  var busy = false;           // 送信中
  var serverBusy = false;     // サーバーで発信の処理中（status の busy）
  var s1Opened = false;       // 畳んだ①を人が開いたか
  var s2Opened = false;       // 畳んだ②（本番中）を人が開いたか
  var justReset = false;      // このページで①を済ませた直後か
  var resetNext = null;
  var resetKind = '';         // 直前の①で片付けた状態（T3）       // ①の完了の帯の「次にすること」（読み込み直した件数で決める・F4）

  function show(el, text) { el.textContent = text || ''; el.hidden = !text; }
  function clearErrors() { show($('err1')); show($('err2')); }
  function kindNow() {
    var r = document.querySelector('input[name=kind]:checked');
    return r ? r.value : '';
  }
  function kindName(k) { return k === 'honban' ? '本番' : k === 'kunren' ? '訓練' : ''; }

  // 時間切れつきの通信（.finally を使わない）
  function withTimeout(p, ms) {
    return new Promise(function (res, rej) {
      var t = setTimeout(function () { rej(new Error('timeout')); }, ms);
      p.then(function (v) { clearTimeout(t); res(v); }, function (e) { clearTimeout(t); rej(e); });
    });
  }
  // 時間切れは、返事の本文を読み終わるまで効かせる（v2.14 C7）。
  // T2：返事が JSON として読めない（受け口が案内の文字を返した）ときは、つながらないときと分けて notJson の印を付ける
  function getJSON(url, opt, ms) {
    return withTimeout(fetch(url, opt).then(function (r) { return r.text(); }).then(function (t) {
      try { return JSON.parse(t); } catch (e) { var x = new Error('notjson'); x.notJson = true; throw x; }
    }), ms);
  }
  // 版を数字として比べる（2.14 < 2.15 < 2.20）。a が b より古ければ true
  function older(a, b) {
    var x = String(a || '').split('.'), y = String(b).split('.');
    for (var i = 0; i < Math.max(x.length, y.length); i++) {
      var p = parseInt(x[i] || '0', 10), q = parseInt(y[i] || '0', 10);
      if (isNaN(p)) return true;
      if (p !== q) return p < q;
    }
    return false;
  }
  var NEED_V = '2.14';

  // ---------- ボタンの見た目と押せるか ----------
  function updateButtons() {
    var ready = !!(S && S.ok && S.pinSet !== false) && !busy && !serverBusy;
    $('btn1').disabled = !ready;
    var b = $('btn2'), k = kindNow(), w = '';
    var nr = S && S.recips ? S.recips.length : 0;
    var reports = S ? S.n : 0;
    b.className = 'b2' + (k ? ' ' + k : '');
    if (!ready) { b.disabled = true; b.textContent = busy ? '送信中…' : serverBusy ? 'いま処理中です（少し待って読み込み直す）' : '② 連絡メールを送信する'; b.className = 'b2'; }
    else if (!nr) { b.disabled = true; b.textContent = '宛先がありません（事務局へ）'; b.className = 'b2'; }
    else if (!k) { b.disabled = true; b.textContent = '訓練か本番を選んでください'; }
    else if (k === 'kunren' && S.state === 'honban') {
      b.disabled = true; b.textContent = '本番中は訓練を送れません';
      w = 'いまは本番中です。訓練の連絡は送れません。';
    } else if (k === 'honban' && S.state === 'kunren' && reports > 0) {
      b.disabled = true; b.textContent = '先に ① リセットが要ります';
      w = '訓練の報告が ' + reports + ' 件残っています。上の「① リセット」で片付けてから本番を送ってください。';
    } else {
      b.disabled = false;
      b.textContent = '【' + kindName(k) + '】' + nr + ' 宛先へ送信する';
    }
    show($('kindWarn'), w);
    $('btn1').textContent = busy ? '送信中…' : serverBusy ? 'いま処理中です' : '① リセットする';
  }

  // ---------- 読み込み ----------
  function showOffline(msg) {
    if (resetNext) { resetNext.textContent = '次にすること：つながったら、いちばん上の「いまの状態」で地図の報告の件数を確かめる'; resetNext = null; }
    $('loading').hidden = true;
    $('state').hidden = true;
    show($('errTop'), msg);
    $('offline').hidden = false;
    S = null; serverBusy = false;
    updateButtons();
  }

  function fmt(at) { return at ? String(at).replace(/^\d{4}\//, '') : ''; } // 2026/12/02 21:05 → 12/02 21:05

  function render(s) {
    // 画面と処理は別々に更新される。処理（Apps Script）が古いままなら押せなくする（v2.14 C3）
    // D6: 版の数字に加えて、busy（真偽）が入っているかも見る
    if (!s.v || older(s.v, NEED_V) || typeof s.busy !== 'boolean') {
      showOffline('プログラムの更新待ちです。事務局の更新が済むまで、このページは使えません。急ぐときは理事会LINEで知らせ、事務局へ連絡してください。');
      return;
    }
    S = s;
    serverBusy = !!s.busy;
    $('loading').hidden = true;
    $('offline').hidden = true;
    if (s.pinSet === false) {
      showOffline('合言葉がまだ設定されていません。事務局へご連絡ください。');
      return;
    }
    // いまの状態
    var st = s.state || 'none';
    $('state').className = 'state ' + st;
    $('stateLabel').textContent = st === 'honban' ? '本番中' : st === 'kunren' ? '訓練中' : '平常';
    $('stateCount').textContent = '地図の報告：' + s.n + ' 件';
    var L = s.last || {};
    $('lastReset').textContent = '最後の①：' + (L.reset ? fmt(L.reset.at) + (L.reset.kind ? '（' + kindName(L.reset.kind) + 'の報告を片付け）' : '') : 'まだありません');
    $('lastSend').textContent = '最後の②：' + (L.send ? fmt(L.send.at) + '【' + kindName(L.send.kind) + '】' : 'まだありません');
    $('state').hidden = false;

    $('cnt').textContent = s.n;
    var rs = s.recips || [];
    $('rc').textContent = rs.length;
    $('recipShort').textContent = rs.length ? rs[0] + (rs.length > 1 ? ' ほか' + (rs.length - 1) + '宛先' : '') : '（宛先なし）';
    var tb = $('recipList'); tb.textContent = '';
    for (var i = 0; i < rs.length; i++) { var tr = tb.insertRow(); tr.insertCell().textContent = rs[i]; }
    if (s.mail) { $('subj').textContent = s.mail.subject; $('mbody').textContent = s.mail.body; }
    var Lm = s.limits;
    if (Lm) {
      $('rules').textContent = '合言葉を ' + Lm.pinMaxFails + ' 回続けて間違えると ' + Lm.pinLockMin + ' 分間使えません。' +
        '連絡メールは ' + Lm.cooldownMin + ' 分に1回・24時間に ' + Lm.maxPerDay + ' 回まで。いつ誰が送ったかは「発信記録」に残ります。';
    }

    // ①：②が済んでいる（訓練中・本番中）なら畳む。本番中で報告があれば確認つき
    var fold = st !== 'none' && !s1Opened;
    $('s1fold').hidden = !fold;
    $('s1body').hidden = fold;
    $('s1foldText').textContent = st === 'honban'
      ? '本番中です。報告を片付けるのは、災害の対応が終わってからです。'
      : '訓練中です。訓練の後片付けをするときは、下のボタンで開いてください。';
    // ②：本番中（本番の連絡を送ったあと）は畳む。2人目が同じ本番をもう一度送らないように
    var fold2 = st === 'honban' && !s2Opened;
    $('s2fold').hidden = !fold2;
    $('s2body').hidden = fold2;
    $('s2foldText').textContent = '本番の連絡は ' + (L.send && L.send.kind === 'honban' ? fmt(L.send.at) + ' に' : '') + '送信済みです。';
    show($('honbanWarn'), (st === 'honban' && s.n > 0)
      ? '本番中です。押すと「本番の報告 ' + s.n + ' 件を片付けてよいか」を確かめます。' : '');

    // ほかの人の①②（または地図の作り直し）がサーバーで処理中（v2.14 C8）
    if (serverBusy) {
      show($('errTop'), 'いま処理中です。少し待ってから「もう一度読み込む」を押してください。');
      $('offline').hidden = false;
    }

    // ①の直後：次にすることを、読み込み直した件数で決める（F4）
    if (resetNext) {
      // T3：本番・訓練の片付けのあとは②を促さない。平常からの①のときだけ「次は②」
      resetNext.textContent = s.n === 0
        ? (resetKind === 'honban' ? 'これで終わりです。次の災害や訓練のときは、①→②の順に押します。'
          : resetKind === 'kunren' ? '訓練の後片付けは、これで終わりです。'
          : '次にすること：下の「② 連絡メール」を送る')
        : '次にすること：もう一度「① リセット」を押して、残った報告 ' + s.n + ' 件を片付ける';
      resetNext = null;
    }

    // 流れの表示
    if (st !== 'none') { $('f1').className = 'fin'; $('f2').className = 'fin'; }
    else if (justReset) { $('f1').className = 'fin'; $('f2').className = 'cur'; }
    else { $('f1').className = 'cur'; $('f2').className = ''; }
    updateButtons();
  }

  var loadSeq = 0;
  function load() {
    var my = ++loadSeq;
    $('loading').hidden = false;
    $('loadingText').textContent = '読み込み中…';
    $('offline').hidden = true;
    // T1：10秒を過ぎたら、待てばよいと分かる一言
    setTimeout(function () {
      if (my === loadSeq && !$('loading').hidden) $('loadingText').textContent = '読み込み中… 少し時間がかかっています（30秒ほど待ちます）';
    }, SLOW_MS);
    getJSON(API + '?api=status', { method: 'GET', redirect: 'follow', credentials: 'omit', cache: 'no-store' }, LOAD_TIMEOUT)
      .then(function (s) {
        if (my !== loadSeq) return;
        if (!s || !s.ok) { showOffline((s && s.err) || '読み込みに失敗しました。少し待ってから「もう一度読み込む」を押してください。'); return; }
        render(s);
      }, function (e) {
        if (my !== loadSeq) return;
        if (e && e.notJson) { showOffline('受け口からの返事を読めませんでした。少し待ってから「もう一度読み込む」を押してください。'); return; }
        // M2（院長 12/4）：代わりの手（報告フォームのURLを災害用メーリングリストへ）を添えて2文に
        showOffline('発信の仕組みにつながりません（電波のよい所で「もう一度読み込む」を押し、だめなら理事会LINEで知らせて事務局へ連絡してください）。' +
          '急ぐときは、稼働状況の報告フォームのURLを、災害用メーリングリストへ直接送ってください。');
      });
  }

  // ---------- 送信 ----------
  function post(body) {
    clearErrors();
    busy = true; updateButtons();
    body.api = 1;
    // text/plain で送る（事前確認の通信が要らない形。合言葉は本文で送り、URLには載せない）
    var slow = setTimeout(function () { // T1：送信も10秒を過ぎたら一言
      if (busy) { $('btn1').textContent = '送信中… そのままお待ちください'; $('btn2').textContent = '送信中… そのままお待ちください'; }
    }, SLOW_MS);
    var p = getJSON(API, { method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) }, POST_TIMEOUT);
    return p.then(function (r) { clearTimeout(slow); busy = false; updateButtons(); return r; },
      function (e) { clearTimeout(slow); busy = false; updateButtons(); throw e; });
  }

  // 失敗の知らせは押したボタンのすぐ上に出し、そこへ画面を動かす
  function fail(el, msg) {
    show(el, msg);
    if (el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // T2：返事が JSON でない＝受け口に届いた形が違った（何も実行されていない側）。つながらないときと文を分ける
  var notJsonErr = 'うまく届きませんでした。何も実行されていない可能性が高いです。いちばん上の「いまの状態」と時刻を確かめてから、もう一度押してください。';
  function postErr(e) { return e && e.notJson ? notJsonErr : netErr; }
  var netErr = '通信が切れました。送れたかどうか分かりません。サーバーではまだ処理中かもしれないので、1分ほど待ってから、いちばん上の「最後の①・②」の時刻で確かめてください。';

  function done(kind, r) {
    var stamp = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
    var b = $('banner'); b.textContent = '';
    var t = document.createElement('b');
    var w = document.createElement('span'); w.className = 'when'; w.textContent = stamp;
    var p = document.createElement('div');
    var nx = document.createElement('div'); nx.className = 'next';
    if (kind === 'reset') {
      t.textContent = '✅ ① リセットが終わりました';
      // E4・F4:「全機関が未回答」は left === 0 のときだけ。サーバーの warn はそのまま出す。
      // 次にすることは、①のあと読み込み直した「いまの状態」の件数で決める（resetNext）
      p.textContent = r.left === 0
        ? '前回の報告 ' + r.n + ' 件を片付け、全機関を「⚪未回答」に戻しました。'
        : '前回の報告 ' + r.n + ' 件を片付けました。' + (r.left > 0 || r.warn ? '' : '残りの件数を確かめられませんでした。'); // サーバーの warn があればそちらで出す
      if (r.admin) { nx.textContent = '次にすること：①は押さずに、システム管理（森田）へ連絡する'; resetNext = null; }
      else { nx.textContent = '次にすること：いまの状態を読み込んでいます…'; resetNext = nx; }
      resetKind = r.kind || '';
      justReset = !resetKind; s1Opened = false; // 平常からの①のときだけ「次は②」
      $('s1').className = 'step donestep';
    } else {
      t.textContent = '✅ ② 連絡メールを送りました【' + kindName(r.kind) + '】';
      p.textContent = (r.total ? r.n + '／' + r.total : r.n) + ' 宛先へ送りました。';
      nx.textContent = '次にすること：理事会LINEに「稼働状況報告フォーム」のURLを流す';
      justReset = false; s1Opened = false; s2Opened = false;
      $('s1').className = 'step'; $('s2').className = 'step donestep';
    }
    b.appendChild(t); b.appendChild(w); b.appendChild(p);
    if (r.warn) {
      var parts = String(r.warn).split('\n');
      for (var i = 0; i < parts.length; i++) { var q = document.createElement('div'); q.className = 'warn'; q.textContent = '⚠️ ' + parts[i]; b.appendChild(q); }
    }
    b.appendChild(nx);
    b.hidden = false;
    if (b.scrollIntoView) b.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // seen＝同意したときに見た件数（サーバーの今の件数がそれより多ければ、同意を取り直す）
  function doReset(pin, seen) {
    var body = { action: 'reset', pin: pin };
    if (seen !== null && seen !== undefined) { body.force = 1; body.seen = seen; }
    post(body).then(function (r) {
      if (r && r.ok && r.done === 'reset') { done('reset', r); load(); return; }
      if (r && r.need === 'force' && (seen === null || seen === undefined || r.n > seen)) {
        // 開いたあとに本番の報告が届いた場合など。サーバーの件数で確かめ直す
        if (window.confirm((r.err || '本番の報告があります。') + '\n\n本番の報告 ' + r.n + ' 件を片付けますか？\n災害の対応が続いているなら「キャンセル」を押してください。')) {
          doReset(pin, r.n);
        } else {
          fail($('err1'), '片付けをやめました（何も変わっていません）。');
          load();
        }
        return;
      }
      fail($('err1'), (r && r.err) || 'エラーが発生しました。');
    }, function (e) { fail($('err1'), postErr(e)); load(); });
  }

  $('form1').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    clearErrors();
    var pin = $('pin1').value;
    if (!pin) { fail($('err1'), '合言葉を入れてください。'); return; }
    hidePin('pin1', 'eye1');
    var seen = null;
    if (S && S.state === 'honban' && S.n > 0) {
      if (!window.confirm('本番の報告 ' + S.n + ' 件を片付けます。\n災害の対応が続いているなら「キャンセル」を押してください。\n\n片付けますか？')) return;
      seen = S.n;
    }
    doReset(pin, seen);
  });

  $('form2').addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (busy) return;
    clearErrors();
    var k = kindNow();
    var sender = $('sender').value.replace(/^\s+|\s+$/g, '');
    var pin = $('pin2').value;
    if (!k) { fail($('err2'), '「訓練」か「本番」かを選んでください。'); return; }
    if (!sender) { fail($('err2'), '発信者（役職と氏名）を入れてください。'); $('sender').focus(); return; }
    if (!pin) { fail($('err2'), '合言葉を入れてください。'); return; }
    var nr = S && S.recips ? S.recips.length : 0;
    var L = (S && S.last) || {};
    var again = (k === 'honban' && S && S.state === 'honban')
      ? '本番の連絡は ' + (L.send && L.send.kind === 'honban' ? fmt(L.send.at) + ' に' : 'すでに') + '送信済みです。もう一度送りますか？\n\n' : '';
    var msg = again + (k === 'honban' ? '【本番】実際の災害の連絡として' : '【訓練】の連絡として') +
      '、報告のお願いメールを ' + nr + ' 宛先へ送ります。\n発信者：' + sender + '\n\n送信してよろしいですか？';
    hidePin('pin2', 'eye2'); // 送るとき（取りやめても）合言葉は消して隠す
    if (!window.confirm(msg)) return;
    post({ action: 'send', pin: pin, kind: k, sender: sender, note: $('note').value, confirm: '1' })
      .then(function (r) {
        if (r && r.ok && r.done === 'send') { done('send', r); load(); }
        else fail($('err2'), (r && r.err) || 'エラーが発生しました。');
      }, function (e) { fail($('err2'), postErr(e)); load(); });
  });

  // 訓練・本番を選んだらボタンの色と文字を変える
  var radios = document.querySelectorAll('input[name=kind]');
  for (var i = 0; i < radios.length; i++) radios[i].addEventListener('change', updateButtons);

  // 合言葉の欄を空にして、伏せ字に戻す（「表示する」にしたままにしない）
  function hidePin(inputId, btnId) {
    var inp = $(inputId);
    inp.value = ''; inp.type = 'password'; $(btnId).textContent = '表示する';
  }

  // 合言葉の「表示する」
  function eye(btnId, inputId) {
    $(btnId).addEventListener('click', function () {
      var inp = $(inputId), showing = inp.type === 'text';
      inp.type = showing ? 'password' : 'text';
      this.textContent = showing ? '表示する' : '隠す';
    });
  }
  eye('eye1', 'pin1'); eye('eye2', 'pin2');

  $('s1open').addEventListener('click', function () {
    s1Opened = true; $('s1fold').hidden = true; $('s1body').hidden = false;
  });
  $('s2open').addEventListener('click', function () {
    s2Opened = true; $('s2fold').hidden = true; $('s2body').hidden = false;
  });
  $('reload').addEventListener('click', load);

  updateButtons();
  load();
})();
