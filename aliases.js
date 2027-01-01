'use strict';

// Suggestions only. Keep the original trigger (including author-written stems)
// intact and let the editor decide which aliases to append to each entry.
(() => {
  const words = new Map(Object.entries({
    kitten:'小猫', 'cat food':'猫粮', pouch:'软袋猫粮', 'wet food':'湿粮', canned:'猫罐头',
    kibble:'干粮', wicker:'藤编', 'cat bed':'猫窝', litterbox:'猫砂盆', 'litter box':'猫砂盆',
    purr:'呼噜', knead:'踩奶', scratch:'抓挠', cuddl:'依偎', nuzzl:'蹭了蹭',
    'knock off':'碰掉', 'bat at':'用爪子拨弄', broth:'肉汤', 'roasted fish':'烤鱼', butter:'黄油',
    music:'音乐', guitar:'吉他', piano:'钢琴', song:'歌声', singing:'唱歌', sings:'唱歌',
    sang:'唱歌', television:'电视', movie:'电影', 'glowing screen':'发光的屏幕',
    documentary:'纪录片', cook:['做饭','烹饪'], label:'标签', letter:'字母', writ:'写字',
    reading:'阅读', danc:'跳舞', humming:'哼歌', acoustic:'原声', melody:'旋律', chord:'和弦', tv:'电视',
    naked:'赤裸', nude:'裸露', nudity:'裸体', undress:'脱衣', cloth:'衣服', bath:'洗澡',
    shower:'淋浴', wash:'清洗', mirror:'镜子', reflect:'倒影', 'no fur':'没有毛',
    'her fur':'她的皮毛', 'old fur':'以前的皮毛', 'without fur':'没有皮毛', 'missing fur':'失去皮毛',
    furry:'毛茸茸', hairless:'没有毛', ugly:'难看', scars:['伤疤','疤痕'], 'smooth skin':'光滑的皮肤',
    'pale skin':'苍白的皮肤', 'bare skin':'裸露的皮肤', 'human skin':'人类的皮肤',
    'her body':'她的身体', 'bare body':'赤裸的身体',
    lab:'实验室', 'the lab':'实验室', 'research lab':'研究室', 'underground lab':'地下实验室',
    laboratory:'实验室', experiment:'实验', facility:'研究所', needle:'针头', syringe:'注射器',
    sterile:'无菌', chemical:['化学品','消毒药水'], doctor:'医生', scientist:'科学家', hospital:'医院',
    'white light':'白光', 'bright light':'强光', fluorescent:'日光灯', shelter:'收容所',
    'animal control':'动物管理', police:'警察', streetlife:'街头生活', 'street life':['街头生活','街头求生'],
    dumpster:'垃圾箱',
    cat:'猫咪', tail:'尾巴', ears:'耳朵', 'cat ears':'猫耳', collar:'项圈', owner:'主人',
    home:'家里', family:'家人', friend:'朋友', friends:'朋友', school:'学校', student:'学生',
    teacher:'老师', classroom:'教室', library:'图书馆', dormitory:'宿舍', academy:'学院',
    city:'城市', village:'村庄', forest:'森林', castle:'城堡', palace:'宫殿', capital:'首都',
    kingdom:'王国', empire:'帝国', faction:'阵营', guild:'公会', tavern:'酒馆', temple:'神殿',
    dungeon:'地下城', magic:'魔法', mana:'魔力', spell:'法术', curse:'诅咒', ritual:'仪式',
    dragon:'巨龙', elf:'精灵', elves:'精灵', vampire:'吸血鬼', werewolf:'狼人', demon:'恶魔',
    angel:'天使', knight:'骑士', mage:'法师', wizard:'巫师', witch:'女巫', princess:'公主',
    king:'国王', queen:'女王', prince:'王子', adventurer:'冒险者', weapon:'武器', armor:'护甲',
    spaceship:'宇宙飞船', 'space station':'空间站', android:'仿生人', robot:'机器人',
    'artificial intelligence':'人工智能', cyberpunk:'赛博朋克', corporation:'公司'
  }));

  const broad = new Set('这个 那个 什么 怎么 这样 那样 我们 你们 他们 她们 它们 自己 大家 所有 一切 东西 时候 因为 所以 如果 但是 可以 应该 已经 然后 这里 那里 一个 有人'.split(' '));
  function valid(target, force = false) {
    // Only an explicit opt-in may relax the glossary rules. Array.filter
    // passes a numeric index as its second argument.
    if (force === true) {
      return typeof target === 'string' && target.length <= 48 &&
        /\p{Script=Han}/u.test(target) && [...target].length <= 24 &&
        /^[\p{Script=Han}\p{N}A-Za-z]+(?:[· -][\p{Script=Han}\p{N}A-Za-z]+)*$/u.test(target);
    }
    return typeof target === 'string' && target.length <= 48 &&
      /^\p{Script=Han}+(?:·\p{Script=Han}+)*$/u.test(target) &&
      [...target].length <= 24 && [...target].length >= 2 && !broad.has(target);
  }
  const normalize = s => s.normalize('NFKC').trim().replace(/ +/g,' ').toLowerCase();
  function eligible(source, force = false) {
    if (typeof source !== 'string' || source.length > 120 || /[\p{C}\p{Zl}\p{Zp}]/u.test(source)) return false;
    const key = normalize(source);
    if (force === true) {
      // Han alone cannot distinguish Chinese from Japanese. Let the model
      // translate literal names, but keep patterns, macros and markup intact.
      return /\p{L}/u.test(key) && !/^[\/]|[\\^$|*{}<>\[\]⟦⟧]|\(\?/u.test(key);
    }
    return [...key].length >= 2 && /\p{L}/u.test(key) && !/\p{Script=Han}/u.test(key) &&
      /^[\p{L}\p{N}][\p{L}\p{M}\p{N} '’·-]*$/u.test(key);
  }

  function suggest(entries, termsArray = []) {
    const terms = new Map(), result = [];
    for (const term of termsArray) {
      if (!eligible(term?.source) || !valid(term.target)) continue;
      const key = normalize(term.source);
      // A conflicting glossary needs a human choice, not a dictionary fallback.
      terms.set(key, terms.has(key) && terms.get(key) !== term.target ? null : term.target);
    }
    for (const entry of entries) {
      if (!entry || entry.disabled || entry.constant || !Array.isArray(entry.keys)) continue;
      const seen = new Set(entry.keys.filter(s => typeof s === 'string').map(normalize));
      const keys = entry.keys.filter(eligible);
      // A glossary match wins even when a dictionary synonym appears earlier.
      for (const glossary of [true, false]) {
        for (const source of keys) {
          const key = normalize(source);
          if (terms.has(key) !== glossary) continue;
          const value = glossary ? terms.get(key) : words.get(key);
          if (!value) continue;
          for (const target of Array.isArray(value) ? value : [value]) {
            const token = normalize(target);
            if (!valid(target) || seen.has(token)) continue;
            seen.add(token);
            result.push({id:entry.id, source, target, reason:glossary ? '项目术语' : '内置词典'});
          }
        }
      }
    }
    return result;
  }

  // Short matches can occur inside an unrelated Chinese sentence. Include
  // existing keywords when checking which entries could fire together.
  function risks(entries, candidates) {
    const owners = new Map();
    function register(id, word) {
      if (!word) return;
      if (!owners.has(word)) owners.set(word, new Set());
      owners.get(word).add(id);
    }
    for (const e of entries) {
      if (e.disabled || e.constant) continue;
      for (const word of e.keys) register(e.id,word);
    }
    for (const x of candidates) register(x.id,x.target);
    return candidates.map(x => {
      if (!x.target) return '';
      if (owners.get(x.target).size > 1) return '跨条目重复';
      return [...x.target].length <= 2 ? '短词' : '';
    });
  }

  const api = {suggest, valid, eligible, risks};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.InkAliases = api;
})();
