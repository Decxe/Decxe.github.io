/* ==========================================================================
   絮帧 · 预设模板、画幅规格、视觉主题、音色库、动态信息图结构提取与文案生成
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

  /** 8大精选独立真人感音色库（每个音色绑定独立 Gemini / CosyVoice / 微软声优与专属语气风格） */
  const VOICE_PROFILES = [
    {
      id: 'xiaoxiao',
      name: '清禾',
      tag: '温柔知性',
      desc: '自然亲切女声 · 口播/干货/故事',
      gender: '女',
      color: 'linear-gradient(135deg,#0f766e,#14b8a6)',
      lang: 'zh-CN',
      defaultRate: 1.02,
      defaultPitch: 1.0,
      matchKeywords: ['xiaoxiao', '晓晓', 'tingting', 'ting-ting', 'huihui', 'google 普通话'],
      geminiVoice: 'Aoede',
      qwenVoice: 'Cherry',
      geminiStyle: '温和知性的年轻女性，吐字清晰、节奏松弛自然，像面对面聊天',
      kokoroVoice: 'zf_001',
      cloudVoices: {
        antdigital: 'Cherry',
        gemini: 'Aoede',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:anna',
        openai: 'nova',
        azure: 'zh-CN-XiaoxiaoNeural'
      },
      sample: '你好，我是清禾。把想说的话写下来，剩下的声音与画面交给絮帧。'
    },
    {
      id: 'yunxi',
      name: '景行',
      tag: '阳光青年',
      desc: '清爽自然男声 · 科普/测评/Vlog',
      gender: '男',
      color: 'linear-gradient(135deg,#2563eb,#4f46e5)',
      lang: 'zh-CN',
      defaultRate: 1.05,
      defaultPitch: 0.96,
      matchKeywords: ['yunxi', '云希', 'kangkang', '康康', 'yunxia', 'male'],
      geminiVoice: 'Puck',
      qwenVoice: 'Ethan',
      geminiStyle: '阳光有活力的年轻男性，语速轻快干净，像知识区博主在分享干货',
      kokoroVoice: 'zm_009',
      cloudVoices: {
        antdigital: 'Ethan',
        gemini: 'Puck',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:alex',
        openai: 'echo',
        azure: 'zh-CN-YunxiNeural'
      },
      sample: '大家好，我是景行。今天用一分钟，带你把复杂观点讲得清清楚楚。'
    },
    {
      id: 'yunjian',
      name: '沉舟',
      tag: '磁性解说',
      desc: '浑厚有力男声 · 影视/纪录/深度',
      gender: '男',
      color: 'linear-gradient(135deg,#b45309,#dc2626)',
      lang: 'zh-CN',
      defaultRate: 0.98,
      defaultPitch: 0.86,
      matchKeywords: ['yunjian', '云健', 'yunze', '云泽', 'kangkang', 'male'],
      geminiVoice: 'Charon',
      qwenVoice: 'Nofish',
      geminiStyle: '低沉有磁性的成熟男性解说员，咬字沉稳有画面张力，带电影旁白质感',
      kokoroVoice: 'zm_010',
      cloudVoices: {
        antdigital: 'Nofish',
        gemini: 'Charon',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:benjamin',
        openai: 'onyx',
        azure: 'zh-CN-YunjianNeural'
      },
      sample: '注意看这个细节，往往决定整段叙事走向的，就藏在这三秒钟里。'
    },
    {
      id: 'xiaoyi',
      name: '林汐',
      tag: '元气明快',
      desc: '灵动甜美女声 · 探店/种草/日常',
      gender: '女',
      color: 'linear-gradient(135deg,#db2777,#f43f5e)',
      lang: 'zh-CN',
      defaultRate: 1.08,
      defaultPitch: 1.12,
      matchKeywords: ['xiaoyi', '晓伊', 'yaoyao', '瑶瑶', 'xiaobei', 'meijia'],
      geminiVoice: 'Leda',
      qwenVoice: 'Chelsie',
      geminiStyle: '元气开朗的年轻女生，尾音上扬俏皮，像好朋友热情安利好物',
      kokoroVoice: 'zf_002',
      cloudVoices: {
        antdigital: 'Chelsie',
        gemini: 'Leda',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:bella',
        openai: 'shimmer',
        azure: 'zh-CN-XiaoyiNeural'
      },
      sample: '这个小方法真的太好用了，强烈建议你先收藏起来，待会儿就能用上！'
    },
    {
      id: 'yunyang',
      name: '闻声',
      tag: '新闻播音',
      desc: '专业沉着男声 · 商业/财经/资讯',
      gender: '男',
      color: 'linear-gradient(135deg,#0284c7,#0f766e)',
      lang: 'zh-CN',
      defaultRate: 1.02,
      defaultPitch: 0.92,
      matchKeywords: ['yunyang', '云扬', 'yunjian', 'kangkang', 'male'],
      geminiVoice: 'Orus',
      qwenVoice: 'Dylan',
      geminiStyle: '专业克制的新闻与商业评论男主播，吐字归音扎实，逻辑重音分明',
      kokoroVoice: 'zm_011',
      cloudVoices: {
        antdigital: 'Dylan',
        gemini: 'Orus',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:charles',
        openai: 'ash',
        azure: 'zh-CN-YunyangNeural'
      },
      sample: '欢迎收看今日观察，接下来我们从三个核心维度拆解最新趋势。'
    },
    {
      id: 'uncle',
      name: '南山',
      tag: '深夜电台',
      desc: '低沉治愈大叔 · 书单/哲理/独白',
      gender: '男',
      color: 'linear-gradient(135deg,#4338ca,#6d28d9)',
      lang: 'zh-CN',
      defaultRate: 0.90,
      defaultPitch: 0.80,
      matchKeywords: ['yunze', '云泽', 'yunjian', 'yunyang', 'kangkang', 'male'],
      geminiVoice: 'Algenib',
      qwenVoice: 'Eric',
      geminiStyle: '略带沙哑磁性的中年大叔深夜电台嗓音，语速舒缓，温柔而有阅历感',
      kokoroVoice: 'zm_015',
      cloudVoices: {
        antdigital: 'Eric',
        gemini: 'Algenib',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:david',
        openai: 'fable',
        azure: 'zh-CN-YunzeNeural'
      },
      sample: '夜深了，不必急着赶路，那些慢慢沉淀下来的，才最经得起时间。'
    },
    {
      id: 'cute',
      name: '语棠',
      tag: '暖愈讲述',
      desc: '温润叙事女声 · 散文/旅行/情感',
      gender: '女',
      color: 'linear-gradient(135deg,#9333ea,#db2777)',
      lang: 'zh-CN',
      defaultRate: 0.96,
      defaultPitch: 1.04,
      matchKeywords: ['xiaochen', '晓辰', 'xiaohan', '晓涵', 'xiaomeng', 'sinji', 'yaoyao'],
      geminiVoice: 'Sulafat',
      qwenVoice: 'Serena',
      geminiStyle: '温暖柔软的治愈系叙事女声，轻柔细腻有呼吸感，像在读一封手写信',
      kokoroVoice: 'zf_003',
      cloudVoices: {
        antdigital: 'Serena',
        gemini: 'Sulafat',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:claire',
        openai: 'coral',
        azure: 'zh-CN-XiaochenNeural'
      },
      sample: '把生活里值得记住的片刻留下来，让每一帧画面都带着当时的微风。'
    },
    {
      id: 'bilingual',
      name: 'Aria',
      tag: '国际双语',
      desc: '清晰英语/双语 · 出海/双语金句',
      gender: '女',
      color: 'linear-gradient(135deg,#059669,#2563eb)',
      lang: 'en-US',
      defaultRate: 1.0,
      defaultPitch: 1.0,
      matchKeywords: ['aria', 'jenny', 'samantha', 'ava', 'google us english', 'en-us'],
      geminiVoice: 'Zephyr',
      qwenVoice: 'Jada',
      geminiStyle: 'Bright, natural bilingual narrator fluent in English and Mandarin with crisp articulation',
      kokoroVoice: 'af_maple',
      cloudVoices: {
        antdigital: 'Jada',
        gemini: 'Zephyr',
        siliconflow: 'FunAudioLLM/CosyVoice2-0.5B:diana',
        openai: 'alloy',
        azure: 'en-US-AriaNeural'
      },
      sample: 'Turn every thought into a polished visual story in seconds with Xuzhen.'
    }
  ];

  /** 10套视觉主题背景（首推清透白昼导图板 + 经典墨绿导图板，浅色高级感优先） */
  const VISUAL_THEMES = [
    {
      id: 'ivory-board',
      name: '清透白昼板',
      sub: '高级浅色画布 · 杂志级导图',
      swatch: 'linear-gradient(135deg,#faf9f6,#eff2f5,#0f766e)',
      isLight: true,
      bg: ['#faf9f6', '#f4f5f7', '#eceff3'],
      blobs: ['rgba(15,118,110,0.08)', 'rgba(217,119,6,0.06)', 'rgba(100,116,139,0.07)'],
      accent: '#0f766e',
      highlight: '#0f766e',
      textColor: '#14171f'
    },
    {
      id: 'emerald-board',
      name: '经典墨绿板',
      sub: '经典墨绿 · 思维导图专用',
      swatch: 'linear-gradient(135deg,#0c3c2d,#114c3a,#facc15)',
      isLight: false,
      bg: ['#0d3b2c', '#0e4232', '#092c21'],
      blobs: ['rgba(16,185,129,0.16)', 'rgba(250,204,21,0.08)', 'rgba(20,184,166,0.14)'],
      accent: '#facc15',
      highlight: '#fde047',
      textColor: '#ffffff'
    },
    {
      id: 'minimal',
      name: '暖纸书单',
      sub: '高级米白留白 · 干货口播',
      swatch: 'linear-gradient(135deg,#f8f5ef,#e7e0d2,#d6cfc2)',
      isLight: true,
      bg: ['#f8f5ef', '#f1ece2', '#e8e0d2'],
      blobs: ['rgba(15,118,110,0.09)', 'rgba(217,119,6,0.10)', 'rgba(120,113,108,0.08)'],
      accent: '#0f766e',
      highlight: '#b45309',
      textColor: '#18181b'
    },
    {
      id: 'guofeng',
      name: '国风水墨',
      sub: '宣纸晕染印章 · 诗意文化',
      swatch: 'linear-gradient(135deg,#ebe5d8,#78716c,#991b1b)',
      isLight: true,
      bg: ['#efeae0', '#e4ddd0', '#dbd2c3'],
      blobs: ['rgba(68,64,60,0.16)', 'rgba(120,113,108,0.14)', 'rgba(185,28,28,0.09)'],
      accent: '#b91c1c',
      highlight: '#991b1b',
      textColor: '#1c1917'
    },
    {
      id: 'slate-board',
      name: '静谧石板',
      sub: '低饱和灰蓝 · 商务科技',
      swatch: 'linear-gradient(135deg,#1e2430,#2a3342,#38bdf8)',
      isLight: false,
      bg: ['#181d27', '#212836', '#141922'],
      blobs: ['rgba(56,189,248,0.18)', 'rgba(20,184,166,0.14)', 'rgba(148,163,184,0.12)'],
      accent: '#38bdf8',
      highlight: '#fde68a',
      textColor: '#f8fafc'
    },
    {
      id: 'aurora',
      name: '极光流动',
      sub: '深空流体光晕 · 通用短片',
      swatch: 'linear-gradient(135deg,#091926,#07c160,#4f46e5)',
      isLight: false,
      bg: ['#070d17', '#0a1f2e', '#13112b'],
      blobs: ['rgba(7,193,96,0.36)', 'rgba(6,182,212,0.32)', 'rgba(99,102,241,0.34)'],
      accent: '#4ade80',
      highlight: '#fde047',
      textColor: '#ffffff'
    },
    {
      id: 'sunset',
      name: '治愈晨光',
      sub: '暖调光斑 · 情感/记录',
      swatch: 'linear-gradient(135deg,#2d1224,#f97316,#fbbf24)',
      isLight: false,
      bg: ['#1d0f1d', '#431a2c', '#261428'],
      blobs: ['rgba(251,146,60,0.42)', 'rgba(244,114,182,0.34)', 'rgba(250,204,21,0.26)'],
      accent: '#fbbf24',
      highlight: '#fef08a',
      textColor: '#fffbeb'
    },
    {
      id: 'cinema',
      name: '暗夜电影',
      sub: '黑金胶片感 · 解说/影评',
      swatch: 'linear-gradient(135deg,#09090b,#27272a,#b45309)',
      isLight: false,
      bg: ['#09090b', '#181512', '#0c0a09'],
      blobs: ['rgba(217,119,6,0.26)', 'rgba(245,158,11,0.20)', 'rgba(120,113,108,0.18)'],
      accent: '#f59e0b',
      highlight: '#fde68a',
      textColor: '#fafaf9'
    },
    {
      id: 'cosmos',
      name: '科技星云',
      sub: '星空连线 · 商业/科普',
      swatch: 'linear-gradient(135deg,#030712,#1d4ed8,#0ea5e9)',
      isLight: false,
      bg: ['#030712', '#0b1936', '#040a1a'],
      blobs: ['rgba(59,130,246,0.32)', 'rgba(14,165,233,0.28)', 'rgba(129,140,248,0.24)'],
      accent: '#38bdf8',
      highlight: '#fde047',
      textColor: '#f8fafc'
    },
    {
      id: 'cyber',
      name: '赛博霓虹',
      sub: '透视网格 · 数码潮玩',
      swatch: 'linear-gradient(135deg,#0a051c,#9333ea,#06b6d4)',
      isLight: false,
      bg: ['#070415', '#170a33', '#091833'],
      blobs: ['rgba(217,70,239,0.32)', 'rgba(6,182,212,0.34)', 'rgba(99,102,241,0.28)'],
      accent: '#22d3ee',
      highlight: '#f472b6',
      textColor: '#f8fafc'
    }
  ];

  /** AI 分镜生图 6 大风格预设（中英双语提示词，自动适配中文原生模型与英文生图模型） */
  const IMAGE_STYLES = [
    {
      id: 'cinematic',
      name: '写实电影',
      promptSuffix: '电影级实拍写实摄影，35mm电影镜头，自然真实光影，超清8K细节，人物鲜明不混淆',
      enPromptSuffix: 'photorealistic cinematic live-action movie still, 35mm film lens, realistic lighting, ultra detailed 8k, crisp clear subjects, no text, no watermark'
    },
    {
      id: '3d-render',
      name: '3D 动画大片',
      promptSuffix: '3D电影渲染质感，虚幻引擎5，体积光影，精致材质，电影级景深',
      enPromptSuffix: '3D cinematic animation render, Unreal Engine 5, Pixar movie quality, volumetric lighting, rich textures, shallow depth of field, no text'
    },
    {
      id: 'anime',
      name: '精致动漫',
      promptSuffix: '新海诚风格高质量剧场版动漫插画，绚丽通透光影，细腻线条，鲜明色彩',
      enPromptSuffix: 'high-detail theatrical anime film illustration, Makoto Shinkai aesthetic, luminous lighting, vibrant colors, crisp linework, no text'
    },
    {
      id: 'guofeng-art',
      name: '国风厚涂',
      promptSuffix: '东方美学国风插画，工笔重彩与水墨意境结合，电影构图，唯美大气',
      enPromptSuffix: 'traditional Chinese guofeng digital painting, ink wash and rich mineral colors, atmospheric eastern aesthetics, poetic cinematic composition, no text'
    },
    {
      id: 'cyber-art',
      name: '赛博朋克',
      promptSuffix: '赛博朋克科幻视觉，霓虹光晕，雨夜反光，高对比电影质感',
      enPromptSuffix: 'cyberpunk sci-fi cinema still, glowing neon lights, wet street reflections, futuristic atmosphere, dramatic contrast, 8k, no text'
    },
    {
      id: 'editorial',
      name: '扁平杂志',
      promptSuffix: '现代极简扁平矢量插画，高级杂志配色，干净构图，视觉冲击力强',
      enPromptSuffix: 'modern minimalist editorial vector illustration, clean bold colors, magazine cover composition, crisp geometric shapes, no text'
    }
  ];

  /** 4 种动态信息图/思维导图版式 */
  const INFOGRAPHIC_LAYOUTS = [
    { id: 'grid-flow', name: '2×2 流程连线图' },
    { id: 'checklist', name: '图标清单勾选卡' },
    { id: 'steps', name: '横向步骤卡片' },
    { id: 'mindmap', name: '中心发散思维导图' }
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
        [261.63, 329.63, 392.00, 493.88],
        [220.00, 261.63, 329.63, 392.00],
        [174.61, 220.00, 261.63, 329.63],
        [196.00, 246.94, 293.66, 392.00]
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
        [220.00, 261.63, 329.63, 440.00],
        [174.61, 220.00, 261.63, 349.23],
        [196.00, 246.94, 293.66, 392.00],
        [164.81, 196.00, 246.94, 329.63]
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
        [293.66, 329.63, 440.00, 587.33],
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
        [146.83, 220.00, 293.66, 349.23],
        [116.54, 174.61, 233.08, 293.66],
        [130.81, 196.00, 261.63, 329.63],
        [146.83, 220.00, 293.66, 329.63]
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
        [233.08, 293.66, 349.23, 440.00],
        [220.00, 261.63, 329.63, 392.00],
        [196.00, 233.08, 293.66, 349.23],
        [261.63, 329.63, 392.00, 466.16]
      ],
      melody: [587.33, 523.25, 440.00, 392.00, 440.00, 523.25, 587.33, 440.00],
      wave: 'sine',
      beat: 'lofi'
    }
  ];

  /** 6大开箱即用爆款模板（首推清透浅色高级感导图讲解） */
  const SCRIPT_TEMPLATES = {
    'infographic-demo': {
      renderMode: 'infographic',
      headline: '字落成帧 · 高效结构化讲解',
      subheadline: '絮帧创作工作台',
      ratio: '9:16',
      theme: 'ivory-board',
      voiceId: 'xiaoxiao',
      bgmId: 'lofi',
      subtitleStyle: 'classic-outline',
      transition: 'fade',
      consistencyAnchor: '',
      script:
        '文案秒变短片：粘贴脚本文案，自动智能拆镜，生成结构化导图，产出*高清讲解短片*。\n' +
        '四大动态版式：流程连线图，图标清单勾选卡，横向步骤卡片，中心发散思维导图。\n' +
        '真声节奏同步：内置中文神经配音，逐镜自然朗读，聚焦框随声流转，告别切镜吞字。\n' +
        '全画幅一键导出：竖屏横屏随心切换，支持*AI 分镜配图*，导出高清封面，MP4 直出保存。'
    },
    'viral-hook': {
      renderMode: 'theme',
      headline: '文案一粘贴，轻松出成片',
      subheadline: '絮帧 · 轻量剪辑工作台',
      ratio: '9:16',
      theme: 'minimal',
      voiceId: 'xiaoxiao',
      bgmId: 'upbeat',
      subtitleStyle: 'karaoke',
      transition: 'zoom',
      consistencyAnchor: '现代明亮极简工作室，自然柔光，电影级写实画面',
      script:
        '还在花几个小时反复对齐字幕和配音吗？\n' +
        '现在只要输入你的*核心文案*，就能一键自动拆解分镜。\n' +
        '自由切换*多种声音风格*，竖屏或横屏画幅随心调整。\n' +
        '自动叠加动态导图、分镜配图与轻柔配乐，点击右上角即可*一键导出成片*。'
    },
    healing: {
      renderMode: 'theme',
      headline: '给忙碌生活的温柔暂停键',
      subheadline: '深夜电台 · 治愈语录',
      ratio: '9:16',
      theme: 'sunset',
      voiceId: 'uncle',
      bgmId: 'healing',
      subtitleStyle: 'cinema-clean',
      transition: 'fade',
      consistencyAnchor: '黄昏治愈日落氛围，温暖电影胶片色调，柔软光斑',
      script:
        '你不必时刻都表现得*无懈可击*。\n' +
        '偶尔允许自己慢下来，去看看傍晚的晚霞和温柔的微风。\n' +
        '那些你以为跨不过去的山坡，回头看都成了*最美的风景*。\n' +
        '愿你在这个夜晚，被世界温柔以待，明天继续闪闪发光。'
    },
    science: {
      renderMode: 'infographic',
      headline: '为什么时间越长大过得越快？',
      subheadline: '30秒涨知识 · 脑科学导图',
      ratio: '16:9',
      theme: 'emerald-board',
      voiceId: 'yunxi',
      bgmId: 'tech',
      subtitleStyle: 'classic-outline',
      transition: 'fade',
      consistencyAnchor: '科幻神经科学可视化，蓝金光效，高清晰度科普插画',
      script:
        '你有没有觉得，小时候一个暑假漫长无比，长大后一年却*转瞬即逝*？\n' +
        '神经科学发现，大脑并不是靠时钟感知时间，而是靠*新记忆的密度*。\n' +
        '童年每天都在经历新鲜事物，大脑记录了海量细节，回忆起来就显得格外漫长。\n' +
        '想要拉长人生的体验感，秘诀只有一个：持续去探索*未知的新鲜事*！'
    },
    product: {
      renderMode: 'ai-image',
      headline: '桌面必备的三件效率好物',
      subheadline: '真实测评 · 精选清单',
      ratio: '3:4',
      theme: 'ivory-board',
      voiceId: 'xiaoyi',
      bgmId: 'upbeat',
      subtitleStyle: 'glass-card',
      transition: 'zoom',
      consistencyAnchor: '极简美学现代原木书桌，自然日光摄影，高级数码产品质感',
      script:
        '每天面对电脑八小时，这三件*桌面好物*真的把效率与舒适度拉满了！\n' +
        '第一件是屏幕挂灯，柔和不刺眼，深夜工作眼睛也能*轻松不干涩*。\n' +
        '第二件是人体工学支架，自然抬高视线，彻底告别低头酸痛。\n' +
        '评论区告诉我，你桌面上最离不开的宝藏单品是什么？'
    },
    vlog: {
      renderMode: 'theme',
      headline: '逃离城市48小时 · 山野露营记',
      subheadline: '周末去哪儿 · 治愈记录',
      ratio: '16:9',
      theme: 'guofeng',
      voiceId: 'xiaoxiao',
      bgmId: 'guofeng',
      subtitleStyle: 'classic-outline',
      transition: 'wipe',
      consistencyAnchor: '清晨云雾缭绕的青山露营地，帐篷与手冲咖啡，清新自然实拍摄影',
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
      if (line.replace(/\*/g, '').length > 30) {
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
      media: null
    }));
  }

  /** 根据字数、标点停顿和语速精准估算单镜最佳展示时长（秒），防止切镜吞字 */
  function estimateSceneDuration(text, rate) {
    const pure = (text || '').replace(/\*/g, '').trim();
    const chineseChars = (pure.match(/[\u4e00-\u9fa5]/g) || []).length;
    const latinWords = (pure.replace(/[\u4e00-\u9fa5]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
    const minorPunct = (pure.match(/[，,、；;：:+＋]/g) || []).length;
    const majorPunct = (pure.match(/[。！？!?]/g) || []).length;

    // 真实中文神经配音约 3.45 字/秒、英文 2.2 词/秒，计入标点停顿 + 起播延迟与句尾换气留白
    const speakSec = chineseChars / 3.45 + latinWords / 2.2 + minorPunct * 0.22 + majorPunct * 0.30;
    const adjusted = speakSec / Math.max(0.7, Number(rate) || 1.0) + 0.95;
    return Math.round(Math.max(2.4, Math.min(28, adjusted)) * 10) / 10;
  }

  /* ========================================================================
     样片同款 · 智能动态信息图结构自动提炼引擎（纯前端零 Key 即可工作）
     ======================================================================== */
  function cleanPure(str) {
    return String(str || '').replace(/\*/g, '').trim();
  }

  function stripEdgePunct(str) {
    return String(str || '').replace(/^[，,、。！？!?;；:："'“”《》\s]+|[，,、。！？!?;；:："'“”《》\s]+$/g, '').trim();
  }

  /** 从一句短语中智能提炼 3~7 字精炼标题 + 简短说明 */
  function extractCardTitleAndDesc(phrase, fallbackIdx) {
    const clean = stripEdgePunct(cleanPure(phrase));
    if (!clean) {
      return { title: `要点 ${fallbackIdx + 1}`, desc: '' };
    }
    const starMatch = String(phrase || '').match(/\*([^*]{2,10})\*/);
    if (starMatch) {
      return {
        title: stripEdgePunct(starMatch[1]).slice(0, 8),
        desc: clean.length > 22 ? clean.slice(0, 21) + '…' : clean
      };
    }

    const colonParts = clean.split(/[：:——\-]+/).map(s => stripEdgePunct(s)).filter(Boolean);
    if (colonParts.length >= 2 && colonParts[0].length <= 10) {
      return {
        title: colonParts[0].slice(0, 8),
        desc: colonParts.slice(1).join(' ').slice(0, 22)
      };
    }

    const stripped = stripEdgePunct(
      clean.replace(/^(然后|接着|并且|同时|而且|另外|首先|其次|最后|此外|但是|因此|所以|如果|现在|系统|所有人都?|在此基础上?)/, '')
    ) || clean;

    if (stripped.length <= 8) {
      return { title: stripped, desc: clean !== stripped ? clean.slice(0, 22) : '' };
    }
    const firstClause = stripEdgePunct(stripped.split(/[，,、\s]/)[0]);
    const niceTitle = firstClause.length >= 2 && firstClause.length <= 10
      ? firstClause
      : stripEdgePunct(stripped.slice(0, 8));
    return {
      title: niceTitle || stripped.slice(0, 8),
      desc: stripped.length > 22 ? stripped.slice(0, 21) + '…' : stripped
    };
  }

  /** 检测并提取行首「短标题：正文要点...」结构 */
  function extractPrefixHeading(rawText) {
    const clean = cleanPure(rawText);
    const m = clean.match(/^([^，,。！？!?;；：:]{2,9})[：:]\s*(.+)$/);
    if (!m) return { prefixHeading: '', body: rawText };
    const rest = m[2].trim();
    // 只有当冒号后面包含至少两个子句或足够长时，才将冒号前作为独立页标题
    const subCount = rest.split(/[，,、；;+＋。！？!?]+/).map(s => s.trim()).filter(s => s.length >= 2).length;
    if (subCount >= 2) {
      const rawIdx = String(rawText || '').search(/[：:]/);
      const bodyRaw = rawIdx >= 0 ? String(rawText).slice(rawIdx + 1).trim() : rest;
      return { prefixHeading: stripEdgePunct(m[1]), body: bodyRaw };
    }
    return { prefixHeading: '', body: rawText };
  }

  /** 将分镜子句切分为 3~5 个清晰信息节点 */
  function splitToInfographicNodes(sceneText) {
    const { body } = extractPrefixHeading(sceneText);
    const raw = String(body || '').trim();
    const clean = cleanPure(raw);
    if (!clean) return [{ title: '核心要点', desc: '' }];

    // 按逗号/顿号/加号/分号拆分出子要点
    const subParts = clean
      .split(/[，,、；;+＋。！？!?]+/)
      .map(s => s.trim())
      .filter(s => s.length >= 2);

    if (subParts.length >= 2 && subParts.length <= 5) {
      return subParts.map((p, idx) => extractCardTitleAndDesc(p, idx));
    }
    if (subParts.length > 5) {
      // 合并多余碎片到 5 项以内，视觉最平衡
      const merged = [];
      const chunkSz = Math.ceil(subParts.length / 5);
      for (let i = 0; i < subParts.length; i += chunkSz) {
        merged.push(subParts.slice(i, i + chunkSz).join('，'));
      }
      return merged.slice(0, 5).map((p, idx) => extractCardTitleAndDesc(p, idx));
    }

    // 单句较短，按语义分成 2~3 个展示节点
    const base = extractCardTitleAndDesc(raw, 0);
    return [base];
  }

  /**
   * 根据当前全部 scenes 自动构建动态信息图 Deck：
   * 返回 { chapters: [{ label, startSec, endSec }], slides: [{ sceneIndices, layout, heading, items: [{ title, desc }] }] }
   */
  function buildInfographicDeck(scenes, existingSlides) {
    const list = scenes || [];
    if (!list.length) return { chapters: [], slides: [] };

    const layoutCycle = ['grid-flow', 'checklist', 'steps', 'mindmap'];
    const slides = [];

    // 智能决定分镜如何归页：
    // 若单镜内部就能拆出 >=3 个子要点（如用户长文案按段切镜），该镜独立成一页精美导图；
    // 若连续多条是简短单句（每句 1 个要点），则每 2~3 镜合并成一页导图，切换高亮！
    let i = 0;
    let slideNum = 0;

    while (i < list.length) {
      const sc = list[i];
      const { prefixHeading } = extractPrefixHeading(sc.text);
      const nodes = splitToInfographicNodes(sc.text);
      const prevOverride = existingSlides && existingSlides[slideNum];

      if (nodes.length >= 3) {
        // 长句/多要点分镜：本镜独占一页导图，镜头播放期间聚焦框依次滑过本镜所有节点
        const autoLayout = layoutCycle[slideNum % layoutCycle.length];
        const headingRaw = stripEdgePunct(
          cleanPure(sc.text).replace(/^(然后|接着|并且|同时|所有人都?|在此基础上?)/, '')
        );
        const firstPhrase = stripEdgePunct(headingRaw.split(/[，,、。！？!?;；：:]/)[0]);
        const headingSeed = prefixHeading ||
          (firstPhrase.length >= 2 && firstPhrase.length <= 10
            ? firstPhrase
            : stripEdgePunct(headingRaw.slice(0, 8)));
        const heading = (prevOverride && prevOverride.customHeading) ||
          headingSeed ||
          `核心拆解 ${slideNum + 1}`;

        slides.push({
          id: 'slide_' + slideNum,
          sceneIndices: [i],
          mode: 'intra-scene',
          layout: (prevOverride && prevOverride.layout) || autoLayout,
          heading,
          items: nodes
        });
        i += 1;
        slideNum += 1;
      } else {
        // 短句分镜：合并 2~4 个相邻短句为一页完整导图，每切一镜聚焦框切到对应卡片
        const groupIndices = [];
        const groupItems = [];
        while (i < list.length && groupItems.length < 4) {
          const curNodes = splitToInfographicNodes(list[i].text);
          if (curNodes.length >= 3 && groupIndices.length > 0) break;
          groupIndices.push(i);
          if (curNodes.length === 2 && groupItems.length <= 2) {
            groupItems.push({ ...curNodes[0], sceneIdx: i, subSlot: 0, subTotal: 2 });
            groupItems.push({ ...curNodes[1], sceneIdx: i, subSlot: 1, subTotal: 2 });
          } else {
            groupItems.push({ ...extractCardTitleAndDesc(list[i].text, groupItems.length), sceneIdx: i, subSlot: 0, subTotal: 1 });
          }
          i += 1;
        }
        const autoLayout = layoutCycle[slideNum % layoutCycle.length];
        const firstInfo = extractPrefixHeading(list[groupIndices[0]].text);
        const firstClause = stripEdgePunct(cleanPure(list[groupIndices[0]].text).split(/[，,、。！？!?;；：:]/)[0]);
        const firstClean = firstInfo.prefixHeading || (firstClause.length <= 10 ? firstClause : firstClause.slice(0, 8));
        const heading = (prevOverride && prevOverride.customHeading) || firstClean || `核心要点 ${slideNum + 1}`;
        slides.push({
          id: 'slide_' + slideNum,
          sceneIndices: groupIndices,
          mode: 'multi-scene',
          layout: (prevOverride && prevOverride.layout) || autoLayout,
          heading,
          items: groupItems
        });
        slideNum += 1;
      }
    }

    // 计算时间轴上的章节进度条（自动聚合为 2~4 个大章，同样片底部双/多章节进度条）
    let totalDur = 0;
    const sceneTimes = list.map(s => {
      const start = totalDur;
      const dur = Math.max(0.5, Number(s.duration) || 3);
      totalDur += dur;
      return { start, end: totalDur };
    });

    const chapters = [];
    if (slides.length <= 3) {
      slides.forEach((sl, idx) => {
        const s0 = sl.sceneIndices[0];
        const sLast = sl.sceneIndices[sl.sceneIndices.length - 1];
        chapters.push({
          label: sl.heading.slice(0, 8) || `第${idx + 1}部分`,
          startSec: sceneTimes[s0].start,
          endSec: sceneTimes[sLast].end
        });
      });
    } else {
      // 超过 3 页时合并为 2~3 个精炼大章节（就像样片的「出场与造型 | 动作与特写」）
      const half = Math.ceil(slides.length / 2);
      const groups = [slides.slice(0, half), slides.slice(half)];
      groups.forEach((g, idx) => {
        if (!g.length) return;
        const firstIdx = g[0].sceneIndices[0];
        const lastSl = g[g.length - 1];
        const lastIdx = lastSl.sceneIndices[lastSl.sceneIndices.length - 1];
        const cleanNoPunct = s => String(s || '').replace(/[，,、。！？!?;；:："'“”\s]/g, '');
        const fullA = cleanNoPunct(g[0].heading);
        const fullB = g.length > 1 ? cleanNoPunct(g[g.length - 1].heading) : '';
        const label = fullB && fullB !== fullA && (fullA.length + fullB.length <= 12)
          ? `${fullA} · ${fullB}`
          : (fullA.length <= 8 ? fullA : fullA.slice(0, 7)) || `章节 ${idx + 1}`;
        chapters.push({
          label,
          startSec: sceneTimes[firstIdx].start,
          endSec: sceneTimes[lastIdx].end
        });
      });
    }

    return { chapters, slides, totalDuration: totalDur };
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
      theme: 'emerald-board',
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
    IMAGE_STYLES,
    INFOGRAPHIC_LAYOUTS,
    SUBTITLE_STYLES,
    BGM_PRESETS,
    SCRIPT_TEMPLATES,
    smartSplitScript,
    estimateSceneDuration,
    buildInfographicDeck,
    generateLocalScript
  };
})(window.MCP);
