// 纯启发式：快速场景判断与轻重模型路由（不进网络，替代关键路径上的 lite 分类调用）

export function quickFlags(text) {
  const t = String(text || '');
  return {
    wantVoice: /发.{0,4}语音|语音|说给我听|听听.{0,3}声音|念给我|用声音|唱.{0,4}给我/i.test(t),
    wantMail: /邮件|邮箱|e-?mail/i.test(t),
    readLog: /日志|log|报错|出错|你怎么了|运行情况/i.test(t),
    wantImage: /(帮我|给我|替我|请你?)(画|生成|改|修|做)|(画|绘)(一张|一幅|一只|一个|张|幅|只|个)|生图|文生图|图生图|改图|配图|(把|将).{0,10}(图|图片|照片|画面).{0,10}(改|变|换|修|重绘|生成)|给.{0,10}(图|图片|照片|图中|图里|猫娘|角色|画面).{0,10}(换|改|变|戴|加|修)/i.test(t),
  };
}

export function classifyFast({ text, hasImage = false }) {
  const t = String(text || '');
  const flags = quickFlags(t);
  let scene = '闲聊';
  let emotion = '平静';
  let intensity = 0.3;

  if (flags.wantImage) {
    scene = '要画图';
  } else if (hasImage) {
    scene = '发图';
  } else if (flags.wantMail) {
    scene = '要邮件';
  } else if (flags.wantVoice) {
    scene = '要语音';
  } else if (flags.readLog) {
    scene = '看日志';
  } else if (/傻[逼比]|滚开|滚|你蠢|蠢货|垃圾|弱智|闭嘴|有病|废物|死开/.test(t)) {
    scene = '被骂';
    emotion = '委屈';
    intensity = 0.8;
  } else if (/挑衅|不服|来打|怎么不敢|就这/.test(t)) {
    scene = '挑衅';
    emotion = '生气';
    intensity = 0.65;
  } else if (/可爱|厉害|真棒|聪明|好看|喜欢你|爱你|夸夸/.test(t)) {
    scene = '被夸';
    emotion = '开心';
    intensity = 0.55;
  } else if (/难过|想哭|哭了|委屈|伤心|失恋|崩溃|好累|撑不住/.test(t)) {
    scene = '难过';
    emotion = '难过';
    intensity = 0.7;
  } else if (/[?？]|怎么|为什么|如何|帮我|请问|是什么|推荐|教程|翻译/.test(t)) {
    scene = '求助';
  }
  if (/[!！]{2,}|气死|烦死/.test(t)) intensity = Math.min(1, intensity + 0.15);

  return {
    scene,
    emotion,
    intensity,
    want_voice: flags.wantVoice,
    read_log: flags.readLog,
  };
}

/** 轻量模型优先；长消息/情绪冲突/求助/图片/邮件才升到重模型 */
export function shouldUseHeavy({ text, scene, hasImage = false, mode = 'auto' }) {
  if (mode === 'lite') return false;
  if (mode === 'heavy') return true;
  if (hasImage) return true;
  const t = String(text || '');
  if (t.length >= 50) return true;
  if (['求助', '被骂', '挑衅', '难过', '要邮件', '要画图'].includes(scene)) return true;
  return /帮|怎么|为什么|如何|分析|写|总结|计划|代码|翻译|邮件|难过|哭|委屈/.test(t);
}

/** 群聊没 @ 时是否插话 */
export function shouldChime(rate, rand = Math.random()) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return false;
  return rand < Math.min(r, 1);
}
