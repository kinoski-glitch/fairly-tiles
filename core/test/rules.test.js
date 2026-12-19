// ルール処理のテスト。点数は標準の点数表と照らし合わせて手で確かめた値。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseKinds, parseTiles, kindOf, isRed, doraOf, kindName } from '../src/rules/tiles.js';
import { toCounts, isAgari, waits, shanten, decompose } from '../src/rules/agari.js';
import { scoreHand, DEFAULT_RULES } from '../src/rules/score.js';
import { randomInt } from '../src/crypto.js';

const K = (s) => parseKinds(s).kinds;
const C = (s) => toCounts(K(s));

// 表記からの入力づくり。鳴きは 'c123m'(チー) 'p777z'(ポン) 'k1111m'(明槓) 'a1111m'(暗槓)
const MELD = { c: 'chi', p: 'pon', k: 'minkan', a: 'ankan' };
function input({ hand, win, melds = [], dora = [], ura = [], ...ctx }) {
  const h = parseKinds(hand), w = parseKinds(win);
  const ms = melds.map((m) => ({ type: MELD[m[0]], ...parseKinds(m.slice(1)) }));
  return {
    concealed: h.kinds, winTile: w.kinds[0],
    melds: ms.map(({ type, kinds }) => ({ type, kinds })),
    aka: h.aka + w.aka + ms.reduce((s, m) => s + m.aka, 0),
    dora: dora.map((d) => K(d)[0]), ura: ura.map((d) => K(d)[0]),
    seatWind: 1, roundWind: 0, ...ctx, // 既定は 東場の南家(子)
  };
}
const score = (o, rules) => scoreHand(input(o), rules);
const names = (r) => r.yaku.map((y) => y.name).sort();
const same = (r, list) => { assert.ok(r, '和了になるはず'); assert.deepEqual(names(r), [...list].sort()); };

// ---- 牌の表記 ----------------------------------------------------------------

test('牌の番号と表記', () => {
  assert.deepEqual(K('19m19p19s1234567z'), [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33]);
  assert.deepEqual(K('東南西北白發中'), K('1234567z'));
  assert.deepEqual(parseKinds('0m50p'), { kinds: [4, 13, 13], aka: 2 });
  const ids = parseTiles('0m555m');
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(ids.map(kindOf), [4, 4, 4, 4]);
  assert.deepEqual(ids.map(isRed), [true, false, false, false]);
  assert.throws(() => parseTiles('00m'));
  assert.throws(() => parseTiles('11111m'));
  assert.equal(doraOf(K('9m')[0]), K('1m')[0]);
  assert.equal(doraOf(K('北')[0]), K('東')[0]);
  assert.equal(doraOf(K('中')[0]), K('白')[0]);
  assert.equal(kindName(K('5p')[0]), '5p');
  assert.equal(kindName(K('發')[0]), '發');
});

// ---- 和了の形・待ち・向聴数 ------------------------------------------------------

test('和了の形', () => {
  assert.ok(isAgari(C('123m456p789s11122z')));
  assert.ok(isAgari(C('1122m3344p5566s77z'))); // 七対子
  assert.ok(isAgari(C('19m19p19s12345677z'))); // 国士無双
  assert.ok(!isAgari(C('1122m3344p5566s7z1z')));
  assert.ok(!isAgari(C('1111m2222p3333s44z'))); // 同じ牌4枚は2組の対子と数えない
  // 111222333m は「刻子3つ」と「順子3つ」の2通りに読める
  assert.equal(decompose(C('111222333m456p99s')).length, 2);
});

test('待ち牌', () => {
  assert.deepEqual(waits(C('1112345678999m')), K('123456789m')); // 九蓮宝燈の九面待ち
  assert.deepEqual(waits(C('19m19p19s1234567z')), K('19m19p19s1234567z')); // 国士の十三面待ち
  assert.deepEqual(waits(C('123m456p789s1122z')), K('12z'));
  assert.deepEqual(waits(C('111m234p567s7899s')), K('69s'));
  assert.deepEqual(waits(C('123m456p789s13s1z')), []);
  assert.deepEqual(waits(C('123m456p789s1111z')), []); // 4枚とも手にある牌の単騎は聴牌と認めない
  assert.deepEqual(waits(C('1111m234p567s789s')), []);
});

test('向聴数', () => {
  assert.equal(shanten(C('123m456p789s11122z')), -1);
  assert.equal(shanten(C('123m456p789s1122z')), 0);
  assert.equal(shanten(C('19m19p19s1234566z')), 0); // 国士の聴牌
  assert.equal(shanten(C('1122m3344p5566s7z')), 0); // 七対子の聴牌
  assert.equal(shanten(C('147m258p369s1234z')), 6); // 七対子で数えて6
  assert.equal(shanten(C('123m456p78s')), 0); // 2つ鳴いて手が8枚
  assert.equal(shanten(C('13m57p9s11z')), 1); // 2つ鳴いて手が7枚
});

// ---- 点数計算 ----------------------------------------------------------------

test('平和のロン 1翻30符 1000点', () => {
  const r = score({ hand: '23m456m789p234s55p', win: '4m' });
  same(r, ['平和']);
  assert.equal(r.han, 1); assert.equal(r.fu, 30);
  assert.deepEqual(r.payments, { ron: 1000 }); assert.equal(r.total, 1000);
});

test('親のリーチ・ツモ・平和 3翻20符 1300オール', () => {
  const r = score({ hand: '23m456m789p234s55p', win: '4m', tsumo: true, riichi: 1, seatWind: 0 });
  same(r, ['平和', '立直', '門前清自摸和']);
  assert.equal(r.han, 3); assert.equal(r.fu, 20);
  assert.deepEqual(r.payments, { dealer: null, child: 1300 }); assert.equal(r.total, 3900);
});

test('喰いタン 1翻30符', () => {
  const r = score({ hand: '234m567p345s6s', win: '6s', melds: ['p888s'] });
  same(r, ['断幺九']); assert.equal(r.fu, 30); assert.deepEqual(r.payments, { ron: 1000 });
  const t = score({ hand: '234m567p345s6s', win: '6s', melds: ['p888s'], tsumo: true });
  assert.deepEqual(t.payments, { dealer: 500, child: 300 }); assert.equal(t.total, 1100);
});

test('喰い平和の形は30符', () => {
  const r = score({ hand: '567p345s66s78s', win: '6s', melds: ['c234m'] });
  same(r, ['断幺九']); assert.equal(r.fu, 30); assert.deepEqual(r.payments, { ron: 1000 });
});

test('役牌の中をポン', () => {
  const r = score({ hand: '123m456p789s5s', win: '5s', melds: ['p777z'] });
  same(r, ['役牌 中']); assert.equal(r.fu, 30); assert.deepEqual(r.payments, { ron: 1000 });
});

test('役なしは和了できない(ドラがあっても)', () => {
  assert.equal(score({ hand: '123m456p789s11z46s', win: '5s', seatWind: 1, roundWind: 1, dora: ['4s'] }), null);
  assert.equal(score({ hand: '567p345s66s78s', win: '9s', melds: ['c234m'] }), null);
});

test('符の計算: リーチ・暗刻・単騎', () => {
  // 20 + 門前ロン10 + 么九暗刻8×2 + 単騎2 = 48 → 50符
  const r = score({ hand: '111m999p234s567s5p', win: '5p', riichi: 1 });
  assert.equal(r.han, 1); assert.equal(r.fu, 50); assert.deepEqual(r.payments, { ron: 1600 });
  // ツモ: 20 + ツモ2 + 8×2 + 単騎2 = 40符、2翻 → 700/1300
  const t = score({ hand: '111m999p234s567s5p', win: '5p', riichi: 1, tsumo: true });
  assert.equal(t.han, 2); assert.equal(t.fu, 40); assert.deepEqual(t.payments, { dealer: 1300, child: 700 });
});

test('嵌張・辺張待ちは2符', () => {
  const r = score({ hand: '13m456p789s234s55p', win: '2m', riichi: 1 });
  assert.equal(r.wait, 'kanchan'); assert.equal(r.fu, 40); assert.deepEqual(r.payments, { ron: 1300 });
  const p = score({ hand: '12m456p789s234s55p', win: '3m', riichi: 1 });
  assert.equal(p.wait, 'penchan'); assert.equal(p.fu, 40); assert.deepEqual(p.payments, { ron: 1300 });
});

test('連風牌の雀頭の符(設定)', () => {
  // 親のリーチ・ツモ。20 + ツモ2 + 暗刻4 + 東の雀頭 + 嵌張2
  const b = { hand: '222m456p789s11z13s', win: '2s', riichi: 1, tsumo: true, seatWind: 0, roundWind: 0 };
  const r = score(b); // 雀頭2符 → 30符 → 1000オール
  assert.equal(r.fu, 30); assert.deepEqual(r.payments, { dealer: null, child: 1000 });
  const r4 = score(b, { ...DEFAULT_RULES, renpuuPairFu: 4 }); // 雀頭4符 → 40符 → 1300オール
  assert.equal(r4.fu, 40); assert.deepEqual(r4.payments, { dealer: null, child: 1300 });
});

test('七対子 25符', () => {
  const r = score({ hand: '1122m3344p5566s7z', win: '7z' });
  same(r, ['七対子']); assert.equal(r.fu, 25); assert.deepEqual(r.payments, { ron: 1600 });
  const t = score({ hand: '1122m3344p5566s7z', win: '7z', tsumo: true, riichi: 1 });
  assert.equal(t.han, 4); assert.deepEqual(t.payments, { dealer: 3200, child: 1600 });
  const d = score({ hand: '1122m3344p5566s7z', win: '7z', seatWind: 0 });
  assert.deepEqual(d.payments, { ron: 2400 });
});

test('二盃口は七対子より高く読む', () => {
  const r = score({ hand: '112233m445566p7s', win: '7s' });
  same(r, ['二盃口']); assert.equal(r.han, 3); assert.equal(r.fu, 40);
  assert.deepEqual(r.payments, { ron: 5200 });
});

test('ロンで完成した刻子は暗刻に数えない', () => {
  // ロン: 対々和のみ 2翻。20 + 暗刻4 + 暗刻4 + 明刻(ロン)2 + ポン2 = 32 → 40符 → 2600
  const r = score({ hand: '222m444p99s33m', win: '3m', melds: ['p777s'] });
  same(r, ['対々和']); assert.equal(r.fu, 40); assert.deepEqual(r.payments, { ron: 2600 });
  // ツモなら三暗刻もつく 4翻40符 → 満貫
  const t = score({ hand: '222m444p99s33m', win: '3m', melds: ['p777s'], tsumo: true });
  same(t, ['三暗刻', '対々和']); assert.equal(t.limit, '満貫');
  assert.deepEqual(t.payments, { dealer: 4000, child: 2000 });
});

test('混一色・一気通貫・場風(鳴き)', () => {
  const r = score({ hand: '456m789m111z2z', win: '2z', melds: ['c123m'] });
  same(r, ['一気通貫', '場風 東', '混一色']);
  assert.equal(r.han, 4); assert.equal(r.fu, 40); assert.deepEqual(r.payments, { ron: 8000 });
});

test('清一色・断幺九 跳満', () => {
  const r = score({ hand: '234m456m678m22m88m', win: '8m' });
  same(r, ['断幺九', '清一色']); assert.equal(r.limit, '跳満');
  assert.deepEqual(r.payments, { ron: 12000 });
});

test('純全帯幺九・平和 4翻30符 7700', () => {
  const r = score({ hand: '123m789m123p99s78s', win: '9s' });
  same(r, ['平和', '純全帯幺九']); assert.equal(r.han, 4); assert.equal(r.fu, 30);
  assert.deepEqual(r.payments, { ron: 7700 });
});

test('三色同順(鳴き)', () => {
  const r = score({ hand: '123m123s456m9p', win: '9p', melds: ['c123p'] });
  same(r, ['三色同順']); assert.deepEqual(r.payments, { ron: 1000 });
});

test('小三元・混一色・役牌', () => {
  const r = score({ hand: '555z666z77z234m88m', win: '8m' });
  same(r, ['小三元', '役牌 白', '役牌 發', '混一色']);
  assert.equal(r.han, 7); assert.deepEqual(r.payments, { ron: 12000 });
});

test('ドラ・赤ドラ・裏ドラ', () => {
  const r = score({ hand: '23m406p789s234s55p', win: '4m', riichi: 1, dora: ['1m'], ura: ['1z'] });
  assert.deepEqual(r.dora, { dora: 1, aka: 1, ura: 0, nuki: 0 });
  assert.equal(r.han, 4); assert.equal(r.fu, 30); assert.deepEqual(r.payments, { ron: 7700 });
  const u = score({ hand: '23m406p789s234s55p', win: '4m', riichi: 1, dora: ['1m'], ura: ['4p'] });
  assert.deepEqual(u.dora, { dora: 1, aka: 1, ura: 3, nuki: 0 }); assert.equal(u.limit, '跳満');
  // リーチしていなければ裏ドラは数えない
  const n = score({ hand: '23m406p789s234s55p', win: '4m', dora: ['1m'], ura: ['4p'] });
  assert.deepEqual(n.dora, { dora: 1, aka: 1, ura: 0, nuki: 0 });
});

test('槓子のドラは4枚分、符は暗槓32', () => {
  // 20 + 門前ロン10 + 暗槓(么九)32 + 単騎2 = 64 → 70符。立直1 + ドラ4 = 5翻 → 満貫
  const r = score({ hand: '234m567p678s5s', win: '5s', melds: ['a9999m'], riichi: 1, dora: ['8m'] });
  assert.equal(r.fu, 70); assert.equal(r.dora.dora, 4); assert.equal(r.limit, '満貫');
  // 1翻70符 → 2300
  const s = score({ hand: '234m567p678s5s', win: '5s', melds: ['a9999m'], riichi: 1 });
  assert.equal(s.fu, 70); assert.deepEqual(s.payments, { ron: 2300 });
});

test('本場と供託', () => {
  const r = score({ hand: '23m456m789p234s55p', win: '4m', honba: 2, kyotaku: 1 });
  assert.deepEqual(r.payments, { ron: 1600 }); assert.equal(r.total, 2600);
  const t = score({ hand: '23m456m789p234s55p', win: '4m', tsumo: true, honba: 1 });
  assert.deepEqual(t.payments, { dealer: 800, child: 500 }); // 2翻20符 400/700 + 100ずつ
});

test('状況役: 一発・海底・河底・嶺上・槍槓・ダブル立直', () => {
  const b = { hand: '23m456m789p234s55p', win: '4m' };
  same(score({ ...b, riichi: 1, ippatsu: true }), ['一発', '平和', '立直']);
  same(score({ ...b, riichi: 2 }), ['ダブル立直', '平和']);
  same(score({ ...b, tsumo: true, haitei: true }), ['平和', '海底摸月', '門前清自摸和']);
  same(score({ ...b, houtei: true }), ['平和', '河底撈魚']);
  same(score({ ...b, chankan: true }), ['平和', '槍槓']);
  // 嶺上開花にもツモ符2が付く。20 + ツモ2 + 明槓(中張)8 + 単騎2 = 32 → 40符
  const r = score({ hand: '234m567p678s5s', win: '5s', melds: ['k2222p'], tsumo: true, rinshan: true });
  same(r, ['嶺上開花', '断幺九']); assert.equal(r.fu, 40); // 明槓(中張)8 を足して 32 → 40
});

test('数え役満と三倍満', () => {
  const b = { hand: '123456789m23m55m', win: '1m', tsumo: true, riichi: 1 };
  const r = score(b);
  same(r, ['一気通貫', '一盃口', '平和', '清一色', '立直', '門前清自摸和']);
  assert.equal(r.han, 12); assert.equal(r.limit, '三倍満'); assert.deepEqual(r.payments, { dealer: 12000, child: 6000 });
  const k = score({ ...b, dora: ['4m'] });
  assert.equal(k.han, 15); assert.equal(k.limit, '数え役満'); assert.deepEqual(k.payments, { dealer: 16000, child: 8000 });
  const off = score({ ...b, dora: ['4m'] }, { ...DEFAULT_RULES, kazoeYakuman: false });
  assert.equal(off.limit, '三倍満');
});

test('切り上げ満貫(設定)', () => {
  const b = { hand: '23m406p789s234s55p', win: '4m', riichi: 1, dora: ['1m'] }; // 4翻30符
  assert.deepEqual(score(b).payments, { ron: 7700 });
  assert.deepEqual(score(b, { ...DEFAULT_RULES, kiriageMangan: true }).payments, { ron: 8000 });
});

test('役満', () => {
  const kokushi = score({ hand: '119m19p19s123456z', win: '7z' });
  same(kokushi, ['国士無双']); assert.deepEqual(kokushi.payments, { ron: 32000 });
  const k13 = score({ hand: '19m19p19s1234567z', win: '1m' });
  same(k13, ['国士無双十三面']); assert.deepEqual(k13.payments, { ron: 32000 });
  assert.deepEqual(score({ hand: '19m19p19s1234567z', win: '1m' }, { ...DEFAULT_RULES, doubleYakuman: true }).payments, { ron: 64000 });

  const dsg = score({ hand: '555z666z77z123m44m', win: '7z', seatWind: 0 });
  same(dsg, ['大三元']); assert.deepEqual(dsg.payments, { ron: 48000 });

  const suuankou = score({ hand: '111m333p555s77z99s', win: '9s', tsumo: true });
  same(suuankou, ['四暗刻']); assert.deepEqual(suuankou.payments, { dealer: 16000, child: 8000 });
  // 同じ形でもロンなら 9s の刻子は明刻 → 三暗刻・対々和。符は 20+10+8+4+4+4+中の雀頭2 = 52 → 60
  const ron = score({ hand: '111m333p555s77z99s', win: '9s' });
  same(ron, ['三暗刻', '対々和']); assert.equal(ron.fu, 60); assert.equal(ron.limit, '満貫');

  same(score({ hand: '111m333p555s999s7z', win: '7z' }), ['四暗刻単騎']);
  same(score({ hand: '1112345678999m', win: '5m' }), ['純正九蓮宝燈']);
  same(score({ hand: '1112345678899m', win: '9m' }), ['九蓮宝燈']);
  same(score({ hand: '111z222z333z55z66z', win: '6z' }), ['字一色']);

  const daisuushi = score({ hand: '111z222z333z444z5z', win: '5z' });
  same(daisuushi, ['四暗刻単騎', '大四喜', '字一色']); // 役満の複合
  assert.equal(daisuushi.yakuman, 3); assert.deepEqual(daisuushi.payments, { ron: 96000 });

  same(score({ hand: '234s234s666s88s66z', win: '6z' }), ['緑一色']);
  same(score({ hand: '111m999m111p99p99s', win: '9s' }), ['清老頭']);
  same(score({ hand: '123m3z', win: '3z', melds: ['p111z', 'p222z', 'p444z'] }), ['小四喜']);
  same(score({ hand: '5p', win: '5p', melds: ['k1111m', 'k2222m', 'a3333p', 'k4444s'] }), ['四槓子']);

  const tenhou = score({ hand: '23m456m789p234s55p', win: '4m', tsumo: true, seatWind: 0, tenhou: true });
  same(tenhou, ['天和']); assert.deepEqual(tenhou.payments, { dealer: null, child: 16000 });
  same(score({ hand: '23m456m789p234s55p', win: '4m', tsumo: true, chiihou: true }), ['地和']);
});

test('ランダムな和了形 2000通りで矛盾がない', () => {
  for (let n = 0; n < 2000; n++) {
    // 面子4つ + 雀頭を、同じ牌が5枚にならないように作る
    const left = new Array(34).fill(4);
    const tiles = [];
    const takeAll = (ks) => { if (ks.some((k) => left[k] < ks.filter((x) => x === k).length)) return false; for (const k of ks) left[k]--; tiles.push(...ks); return true; };
    while (tiles.length < 12) {
      const k = randomInt(34);
      if (randomInt(2) && k < 27 && k % 9 <= 6) takeAll([k, k + 1, k + 2]); else takeAll([k, k, k]);
    }
    while (!takeAll(Array(2).fill(randomInt(34)))) { /* 雀頭が取れるまで */ }
    const win = tiles.splice(randomInt(14), 1)[0];
    const c = toCounts(tiles);
    assert.ok(waits(c).includes(win), '和了牌は待ちに入る');
    assert.equal(shanten(c), 0, '13枚は聴牌');
    for (const tsumo of [false, true]) {
      const r = scoreHand({ concealed: tiles, winTile: win, melds: [], tsumo, seatWind: randomInt(4), roundWind: randomInt(2), riichi: 1 });
      assert.ok(r, '立直があるので必ず和了できる');
      for (const v of Object.values(r.payments)) if (v !== null) assert.ok(v > 0 && v % 100 === 0);
      if (r.fu !== null) assert.ok(r.fu === 25 || (r.fu >= 20 && r.fu % 10 === 0));
    }
  }
});
