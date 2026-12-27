/* ==========================================================================
   秒成片 · 预设模板、画幅规格、视觉主题、音色库与智能文案生成器
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  /** 5大主流画幅比例（保证宽高均为偶数以兼容 H.264 / VP9 编码） */
  const ASPECT_RATIOS = [
    {
      id: '9:16',
      label: '9:16',
      sub: '视频号/抖音',
      boxW: 15,
      boxH: 26,
      dims: { 720: [720, 1280], 1080: [1080, 1920] }
    },
    {
      id: '16:9',
      label: '16:9',
      sub: 'B站/横屏',
      boxW: 26,
      boxH: 15,
      dims: { 720: [1280, 720], 1080: [1920, 1080] }
    },
    {
      id: '3:4',
      label: '3:4',
      sub: '小红书',
      boxW: 18,
      boxH: 24,
      dims: { 720: [720, 960], 1080: [1080, 1440] }
    },
    {
      id: '1:1',
      label: '1:1',
      sub: '朋友圈方图',
      boxW: 21,
      boxH: 21,
      dims: { 720: [720, 720], 1080: [1080, 1080] }
    },
    {
      id: '4:3',
      label: '4:3',
      sub: '经典演示',
      boxW: 24,
      boxH: 18,
      dims: { 720: [960, 720], 1080: [1440, 1080] }
    }
  ];

  /** 8大精选场景音色库 */
  const VOICE_PROFILES = [
    {
      id: 'xiaoxiao',
      name: '晓晓',
      tag: '温柔知性',
      desc: '自然亲切女声 · 适合口播/情感/故事',
      gender: '女',
      color: 'linear-gradient(135deg,#07c160,#06b6d4)',
      lang: 'zh-CN',
      defaultRate: 1.05,
      defaultPitch: 1.02,
      matchKeywords: ['xiaoxiao', '晓晓', 'tingting', 'ting-ting', 'huihui', 'google 普通话', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:anna',
        openai: 'nova',
        azure: 'zh-CN-XiaoxiaoNeural'
      },
      sample: '你好，我是晓晓。用温柔清晰的声音，让你的每一句文案都更有温度。'
    },
    {
      id: 'yunxi',
      name: '云希',
      tag: '阳光青年',
      desc: '清爽自然男声 · 适合科普/种草/Vlog',
      gender: '男',
      color: 'linear-gradient(135deg,#3b82f6,#6366f1)',
      lang: 'zh-CN',
      defaultRate: 1.08,
      defaultPitch: 0.96,
      matchKeywords: ['yunxi', '云希', 'kangkang', 'yunjian', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:alex',
        openai: 'echo',
        azure: 'zh-CN-YunxiNeural'
      },
      sample: '哈喽大家好，我是云希！今天带你用三步轻松做出爆款短视频。'
    },
    {
      id: 'yunjian',
      name: '云健',
      tag: '磁性解说',
      desc: '浑厚有力男声 · 适合影视解说/燃情大片',
      gender: '男',
      color: 'linear-gradient(135deg,#f59e0b,#ef4444)',
      lang: 'zh-CN',
      defaultRate: 1.02,
      defaultPitch: 0.86,
      matchKeywords: ['yunjian', '云健', 'yunyang', 'kangkang', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:benjamin',
        openai: 'onyx',
        azure: 'zh-CN-YunjianNeural'
      },
      sample: '注意看，在这个瞬间，一个足以改变格局的创意诞生了。'
    },
    {
      id: 'xiaoyi',
      name: '晓伊',
      tag: '元气少女',
      desc: '甜美轻快女声 · 适合探店/好物/趣味',
      gender: '女',
      color: 'linear-gradient(135deg,#ec4899,#f43f5e)',
      lang: 'zh-CN',
      defaultRate: 1.12,
      defaultPitch: 1.14,
      matchKeywords: ['xiaoyi', '晓伊', 'yaoyao', 'xiaoxiao', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:bella',
        openai: 'shimmer',
        azure: 'zh-CN-XiaoyiNeural'
      },
      sample: '哇塞！这个宝藏小技巧真的太绝了，快点赞收藏起来吧！'
    },
    {
      id: 'yunyang',
      name: '云扬',
      tag: '新闻播音',
      desc: '专业标准播报 · 适合资讯/商业/干货',
      gender: '男',
      color: 'linear-gradient(135deg,#0ea5e9,#14b8a6)',
      lang: 'zh-CN',
      defaultRate: 1.05,
      defaultPitch: 0.94,
      matchKeywords: ['yunyang', '云扬', 'kangkang', 'yunxi', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:charles',
        openai: 'ash',
        azure: 'zh-CN-YunyangNeural'
      },
      sample: '欢迎收看今日科技速递，下面为你拆解行业最新趋势与核心数据。'
    },
    {
      id: 'uncle',
      name: '深夜电台',
      tag: '沉稳大叔',
      desc: '低沉治愈嗓音 · 适合哲理/语录/书单',
      gender: '男',
      color: 'linear-gradient(135deg,#6366f1,#8b5cf6)',
      lang: 'zh-CN',
      defaultRate: 0.92,
      defaultPitch: 0.82,
      matchKeywords: ['yunjian', 'yunyang', 'kangkang', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:david',
        openai: 'fable',
        azure: 'zh-CN-YunzeNeural'
      },
      sample: '夜深了，请把节奏放慢一点，所有温柔的好事都在向你奔赴而来。'
    },
    {
      id: 'cute',
      name: '灵动萌音',
      tag: '轻快动漫',
      desc: '俏皮活泼声线 · 适合创意/日常/盘点',
      gender: '女',
      color: 'linear-gradient(135deg,#a855f7,#ec4899)',
      lang: 'zh-CN',
      defaultRate: 1.15,
      defaultPitch: 1.24,
      matchKeywords: ['xiaoyi', 'xiaoshuang', 'yaoyao', 'xiaoxiao', 'zh-cn'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:claire',
        openai: 'coral',
        azure: 'zh-CN-XiaoshuangNeural'
      },
      sample: '叮咚！你的专属创意短视频已就绪，三二一，精彩马上开始！'
    },
    {
      id: 'bilingual',
      name: 'Aria 双语',
      tag: '国际播音',
      desc: '清晰英语/双语 · 适合出海/双语金句',
      gender: '女',
      color: 'linear-gradient(135deg,#10b981,#3b82f6)',
      lang: 'en-US',
      defaultRate: 1.0,
      defaultPitch: 1.0,
      matchKeywords: ['aria', 'jenny', 'samantha', 'google us english', 'en-us'],
      cloudVoices: {
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:diana',
        openai: 'alloy',
        azure: 'en-US-AriaNeural'
      },
      sample: 'Create stunning videos from your script in seconds with instant studio polish.'
    }
  ];

  /** 8套动态视觉主题背景 */
  const VISUAL_THEMES = [
    {
      id: 'aurora',
      name: '极光流动',
      sub: '深空流体光晕 · 爆款通用',
      swatch: 'linear-gradient(135deg,#091926,#07c160,#4f46e5)',
      isLight: false,
      bg: ['#070d17', '#0a1f2e', '#13112b'],
      blobs: ['rgba(7,193,96,0.42)', 'rgba(6,182,212,0.38)', 'rgba(99,102,241,0.40)'],
      accent: '#4ade80',
      highlight: '#fde047',
      textColor: '#ffffff'
    },
    {
      id: 'cyber',
      name: '赛博霓虹',
      sub: '科技感网格 · 数码科普',
      swatch: 'linear-gradient(135deg,#0a051c,#9333ea,#06b6d4)',
      isLight: false,
      bg: ['#070415', '#170a33', '#091833'],
      blobs: ['rgba(217,70,239,0.35)', 'rgba(6,182,212,0.38)', 'rgba(99,102,241,0.32)'],
      accent: '#22d3ee',
      highlight: '#f472b6',
      textColor: '#f8fafc'
    },
    {
      id: 'sunset',
      name: '治愈晨光',
      sub: '暖调光斑 · 情感/Vlog',
      swatch: 'linear-gradient(135deg,#2d1224,#f97316,#fbbf24)',
      isLight: false,
      bg: ['#1d0f1d', '#431a2c', '#261428'],
      blobs: ['rgba(251,146,60,0.45)', 'rgba(244,114,182,0.38)', 'rgba(250,204,21,0.30)'],
      accent: '#fbbf24',
      highlight: '#fef08a',
      textColor: '#fffbeb'
    },
    {
      id: 'minimal',
      name: '极简杂志',
      sub: '高级米白留白 · 干货书单',
      swatch: 'linear-gradient(135deg,#f8f5ef,#e7e0d2,#d6cfc2)',
      isLight: true,
      bg: ['#f7f4ee', '#efe9de', '#e8e0d2'],
      blobs: ['rgba(16,185,129,0.14)', 'rgba(245,158,11,0.15)', 'rgba(99,102,241,0.12)'],
      accent: '#059669',
      highlight: '#dc2626',
      textColor: '#18181b'
    },
    {
      id: 'cinema',
      name: '暗夜电影',
      sub: '黑金胶片感 · 解说/影评',
      swatch: 'linear-gradient(135deg,#09090b,#27272a,#b45309)',
      isLight: false,
      bg: ['#09090b', '#181512', '#0c0a09'],
      blobs: ['rgba(217,119,6,0.28)', 'rgba(245,158,11,0.22)', 'rgba(120,113,108,0.20)'],
      accent: '#f59e0b',
      highlight: '#fde68a',
      textColor: '#fafaf9'
    },
    {
      id: 'guofeng',
      name: '国风水墨',
      sub: '宣纸晕染印章 · 诗意文化',
      swatch: 'linear-gradient(135deg,#ebe5d8,#78716c,#991b1b)',
      isLight: true,
      bg: ['#efeae0', '#e4ddd0', '#dbd2c3'],
      blobs: ['rgba(68,64,60,0.18)', 'rgba(120,113,108,0.16)', 'rgba(185,28,28,0.10)'],
      accent: '#b91c1c',
      highlight: '#991b1b',
      textColor: '#1c1917'
    },
    {
      id: 'cosmos',
      name: '科技星云',
      sub: '星空连线 · 商业/AI',
      swatch: 'linear-gradient(135deg,#030712,#1d4ed8,#0ea5e9)',
      isLight: false,
      bg: ['#030712', '#0b1936', '#040a1a'],
      blobs: ['rgba(59,130,246,0.36)', 'rgba(14,165,233,0.32)', 'rgba(129,140,248,0.28)'],
      accent: '#38bdf8',
      highlight: '#fde047',
      textColor: '#f8fafc'
    },
    {
      id: 'dopamine',
      name: '活力多巴胺',
      sub: '潮流撞色 · 种草/探店',
      swatch: 'linear-gradient(135deg,#ec4899,#8b5cf6,#06b6d4)',
      isLight: false,
      bg: ['#1e1038', '#331144', '#102446'],
      blobs: ['rgba(244,63,94,0.48)', 'rgba(168,85,247,0.45)', 'rgba(14,165,233,0.42)'],
      accent: '#fb7185',
      highlight: '#fef08a',
      textColor: '#ffffff'
    }
  ];

  /** 5种爆款字幕样式 */
  const SUBTITLE_STYLES = [
    { id: 'karaoke', name: '卡拉OK高亮' },
    { id: 'viral-yellow', name: '爆款黄字黑边' },
    { id: 'glass-card', name: '毛玻璃卡片' },
    { id: 'classic-outline', name: '经典描边白字' },
    { id: 'cinema-clean', name: '电影极简字幕' }
  ];

  /** 6种纯 Web Audio 实时合成免版权 BGM 预设 */
  const BGM_PRESETS = [
    { id: 'none', name: '无背景音乐', sub: '纯人声' },
    {
      id: 'upbeat',
      name: '轻快卡点',
      sub: '活力 Vlog',
      bpm: 114,
      chords: [
        [261.63, 329.63, 392.00, 493.88], // Cmaj7
        [220.00, 261.63, 329.63, 392.00], // Am7
        [174.61, 220.00, 261.63, 329.63], // Fmaj7
        [196.00, 246.94, 293.66, 392.00]  // G6
      ],
      melody: [523.25, 659.25, 587.33, 783.99, 659.25, 523.25, 587.33, 659.25],
      wave: 'triangle',
      beat: 'pop'
    },
    {
      id: 'healing',
      name: '治愈钢琴',
      sub: '情感语录',
      bpm: 76,
      chords: [
        [261.63, 329.63, 392.00, 493.88],
        [196.00, 246.94, 293.66, 392.00],
        [220.00, 261.63, 329.63, 392.00],
        [174.61, 220.00, 261.63, 329.63]
      ],
      melody: [659.25, 587.33, 523.25, 493.88, 523.25, 659.25, 783.99, 659.25],
      wave: 'sine',
      beat: 'soft'
    },
    {
      id: 'tech',
      name: '科技律动',
      sub: '科普干货',
      bpm: 118,
      chords: [
        [220.00, 261.63, 329.63, 440.00], // Am
        [174.61, 220.00, 261.63, 349.23], // F
        [196.00, 246.94, 293.66, 392.00], // G
        [164.81, 196.00, 246.94, 329.63]  // Em
      ],
      melody: [440.00, 523.25, 659.25, 523.25, 587.33, 659.25, 783.99, 659.25],
      wave: 'sawtooth',
      beat: 'pulse'
    },
    {
      id: 'guofeng',
      name: '国风古韵',
      sub: '诗意美学',
      bpm: 82,
      chords: [
        [293.66, 329.63, 440.00, 587.33], // D pentatonic
        [246.94, 293.66, 392.00, 493.88],
        [220.00, 293.66, 329.63, 440.00],
        [196.00, 246.94, 293.66, 392.00]
      ],
      melody: [587.33, 659.25, 783.99, 880.00, 783.99, 659.25, 587.33, 440.00],
      wave: 'triangle',
      beat: 'zen'
    },
    {
      id: 'epic',
      name: '燃情大片',
      sub: '励志解说',
      bpm: 102,
      chords: [
        [146.83, 220.00, 293.66, 349.23], // Dm
        [116.54, 174.61, 233.08, 293.66], // Bb
        [130.81, 196.00, 261.63, 329.63], // C
        [146.83, 220.00, 293.66, 329.63]  // Dm9
      ],
      melody: [440.00, 523.25, 587.33, 659.25, 587.33, 523.25, 440.00, 587.33],
      wave: 'sawtooth',
      beat: 'epic'
    },
    {
      id: 'lofi',
      name: '舒缓 Lo-Fi',
      sub: '深夜电台',
      bpm: 84,
      chords: [
        [233.08, 293.66, 349.23, 440.00], // Bbmaj7
        [220.00, 261.63, 329.63, 392.00], // Am7
        [196.00, 233.08, 293.66, 349.23], // Gm7
        [261.63, 329.63, 392.00, 466.16]  // C7
      ],
      melody: [587.33, 523.25, 440.00, 392.00, 440.00, 523.25, 587.33, 440.00],
      wave: 'sine',
      beat: 'lofi'
    }
  ];

  /** 5大开箱即用爆款模板 */
  const SCRIPT_TEMPLATES = {
    'viral-hook': {
      headline: '文案一粘贴，十秒出大片',
      subheadline: '秒成片 AI 工坊 · 效率神器',
      ratio: '9:16',
      theme: 'aurora',
      voiceId: 'xiaoxiao',
      bgmId: 'upbeat',
      subtitleStyle: 'karaoke',
      transition: 'zoom',
      script:
        '还在花几个小时剪一条短视频吗？\n' +
        '现在只要输入你的*核心文案*，就能一键自动拆解分镜。\n' +
        '自由切换*多种AI音色*，九比十六竖屏或十六比九横屏随心调整。\n' +
        '自动叠加电影级运镜、卡拉OK花字字幕与免版权动感配乐。\n' +
        '点击右上角*一键秒成片*，立刻导出你的专属高清视频！'
    },
    healing: {
      headline: '给忙碌生活的温柔暂停键',
      subheadline: '深夜电台 · 治愈语录',
      ratio: '9:16',
      theme: 'sunset',
      voiceId: 'uncle',
      bgmId: 'healing',
      subtitleStyle: 'cinema-clean',
      transition: 'fade',
      script:
        '你不必时刻都表现得*无懈可击*。\n' +
        '偶尔允许自己慢下来，去看看傍晚的晚霞和温柔的微风。\n' +
        '那些你以为跨不过去的山坡，回头看都成了*最美的风景*。\n' +
        '愿你在这个夜晚，被世界温柔以待，明天继续闪闪发光。'
    },
    science: {
      headline: '为什么时间越长大过得越快？',
      subheadline: '30秒涨知识 · 硬核科普',
      ratio: '16:9',
      theme: 'cosmos',
      voiceId: 'yunxi',
      bgmId: 'tech',
      subtitleStyle: 'viral-yellow',
      transition: 'slide',
      script:
        '你有没有觉得，小时候一个暑假漫长无比，长大后一年却*转瞬即逝*？\n' +
        '神经科学发现，大脑并不是靠时钟感知时间，而是靠*新记忆的密度*。\n' +
        '童年每天都在经历新鲜事物，大脑记录了海量细节，回忆起来就显得格外漫长。\n' +
        '想要拉长人生的体验感，秘诀只有一个：持续去探索*未知的新鲜事*！'
    },
    product: {
      headline: '打工人桌面必备的效率好物',
      subheadline: '真实测评 · 闭眼入清单',
      ratio: '3:4',
      theme: 'dopamine',
      voiceId: 'xiaoyi',
      bgmId: 'upbeat',
      subtitleStyle: 'glass-card',
      transition: 'zoom',
      script:
        '每天面对电脑八小时，这三件*神仙好物*真的把幸福感拉满了！\n' +
        '第一件是屏幕挂灯，柔和不刺眼，深夜加班眼睛也能*轻松不干涩*。\n' +
        '第二件是人体工学支架，一秒抬高视线，彻底告别低头酸痛。\n' +
        '评论区告诉我，你桌面上最离不开的宝藏单品是什么？'
    },
    vlog: {
      headline: '逃离城市48小时 · 山野露营记',
      subheadline: '周末去哪儿 · 治愈Vlog',
      ratio: '16:9',
      theme: 'guofeng',
      voiceId: 'xiaoxiao',
      bgmId: 'guofeng',
      subtitleStyle: 'classic-outline',
      transition: 'wipe',
      script:
        '周五下班关掉电脑，一路向西开进*清风与星海*之中。\n' +
        '清晨被鸟鸣叫醒，拉开帐篷就是云雾缭绕的远山。\n' +
        '手冲一杯热咖啡，把所有的焦虑都留在*山风里吹散*。\n' +
        '原来生活不需要很远，一次说走就走的出发就足够治愈。'
    }
  };

  /** 智能本地文案拆镜工具 */
  function smartSplitScript(rawText, speechRate) {
    const rate = Math.max(0.7, Math.min(1.5, Number(speechRate) || 1.05));
    const cleaned = (rawText || '').replace(/\r\n/g, '\n').trim();
    if (!cleaned) return [];

    const chunks = [];
    const lines = cleaned.split('\n').map(s => s.trim()).filter(Boolean);

    lines.forEach(line => {
      // 若单行过长（>28字），按中文/英文句读再细分
      if (line.replace(/\*/g, '').length > 28) {
        const parts = line.match(/[^。！？!?;；]+[。！？!?;；]?/g) || [line];
        parts.forEach(p => {
          const t = p.trim();
          if (t) chunks.push(t);
        });
      } else {
        chunks.push(line);
      }
    });

    return chunks.map((text, idx) => ({
      id: 'sc_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 6),
      text,
      duration: estimateSceneDuration(text, rate),
      media: null // { type: 'image'|'video', url, name, el }
    }));
  }

  /** 根据字数和语速估算单镜最佳展示时长（秒） */
  function estimateSceneDuration(text, rate) {
    const pure = (text || '').replace(/\*/g, '').trim();
    const chineseChars = (pure.match(/[\u4e00-\u9fa5]/g) || []).length;
    const latinWords = (pure.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    // 约每秒 4.2 个汉字或 2.6 个英文词 + 0.65 秒视觉留白
    const baseSec = chineseChars / 4.2 + latinWords / 2.6 + 0.65;
    const adjusted = baseSec / (rate || 1.0);
    return Math.round(Math.max(1.8, Math.min(12, adjusted)) * 10) / 10;
  }

  /** 本地智能一句话灵感生成结构化脚本（无 API Key 也能用） */
  function generateLocalScript(topic) {
    const t = (topic || '').trim();
    if (!t) return null;

    const isTech = /AI|人工智能|效率|科技|代码|软件|手机|数码|工具|学习|方法/i.test(t);
    const isFoodOrShop = /咖啡|美食|探店|好物|测评|推荐|护肤|穿搭|零食|茶/i.test(t);
    const isTravel = /旅行|露营|海边|风景|城市|周末|出发|登山|春天|秋天/i.test(t);

    if (isTech) {
      return {
        headline: `30秒彻底掌握 · ${t}`,
        subheadline: '效率干货 · 建议点赞收藏',
        theme: 'cosmos',
        bgmId: 'tech',
        script:
          `你真的了解*${t}*背后最核心的提效秘诀吗？\n` +
          `很多人每天都在重复低效劳动，其实只要换一种*全新思路*。\n` +
          `第一步，聚焦真正高价值的*关键目标*，把繁琐步骤交给工具自动化。\n` +
          `第二步，用结构化模板沉淀经验，让每一次产出都又快又稳。\n` +
          `关于*${t}*，你最想先尝试哪一步？评论区一起聊聊！`
      };
    }

    if (isFoodOrShop) {
      return {
        headline: `实测种草 · ${t}值不值得冲？`,
        subheadline: '真实分享 · 闭眼入参考',
        theme: 'dopamine',
        bgmId: 'upbeat',
        script:
          `最近全网刷屏的*${t}*，今天终于帮大家亲自体验了一波！\n` +
          `第一眼就被它的*高颜值质感*惊艳到，细节做工完全超出预期。\n` +
          `实际用下来的体验更是*直接封神*，日常幸福感瞬间翻倍。\n` +
          `如果你最近也在纠结*${t}*，这条视频一定要先收藏起来！`
      };
    }

    if (isTravel) {
      return {
        headline: `出发吧！去赴一场${t}之约`,
        subheadline: '生活记录 · 治愈瞬间',
        theme: 'sunset',
        bgmId: 'healing',
        script:
          `如果生活偶尔让你感到疲惫，不妨给自己安排一场*${t}*。\n` +
          `远离喧嚣与消息提示音，让微风和阳光重新填满*内心能量*。\n` +
          `用镜头定格沿途的每一帧浪漫，把平凡的日子过成*电影画面*。\n` +
          `快约上最重要的人，一起开启属于你们的*${t}*吧！`
      };
    }

    return {
      headline: `深度聊聊 · ${t}`,
      subheadline: '精选观点 · 一分钟看懂',
      theme: 'aurora',
      bgmId: 'upbeat',
      script:
        `最近越来越多人开始关注*${t}*，这背后其实藏着一个关键信号。\n` +
        `真正拉开差距的，往往不是盲目跟风，而是看懂*底层逻辑*。\n` +
        `把握住*${t}*的核心节奏，普通人也能轻松跑出自己的加速度。\n` +
        `把这条视频收藏起来，欢迎在评论区留下你对*${t}*的看法！`
    };
  }

  ns.TEMPLATES = {
    ASPECT_RATIOS,
    VOICE_PROFILES,
    VISUAL_THEMES,
    SUBTITLE_STYLES,
    BGM_PRESETS,
    SCRIPT_TEMPLATES,
    smartSplitScript,
    estimateSceneDuration,
    generateLocalScript
  };
})(window.MCP);
