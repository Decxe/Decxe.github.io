/* ==========================================================================
   絮帧 · AI 分镜自动生图引擎
   支持：絮帧云端托管生图（省额度 0.5K）、Google Gemini Nano Banana 2 (0.5K/1K)、
   硅基流动 (Kolors)、智谱清言 (CogView)、OpenAI 及免 Key 公益兜底
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const IMAGE_PROVIDERS = {
    cloud: {
      name: '絮帧云端托管（服务端安全代理 · 免填 Key）',
      needsKey: false,
      prefersEnglish: false,
      endpoint: '',
      model: 'qwen-image-2.0'
    },
    antdigital: {
      name: '蚂蚁数科 Token Plan（国内直连 · Qwen-Image 2.0 / MiniMax H3）',
      needsKey: true,
      prefersEnglish: false,
      endpoint: 'https://maas-api.antdigital.com/v1/images/generations',
      model: 'qwen-image-2.0'
    },
    gemini: {
      name: 'Google Gemini · Nano Banana 2（省额度 0.5K 推荐）',
      needsKey: true,
      prefersEnglish: false,
      endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/',
      model: 'gemini-3.1-flash-image-preview'
    },
    siliconflow: {
      name: '硅基流动 SiliconFlow（国内直连 · 中文原画）',
      needsKey: true,
      prefersEnglish: false,
      endpoint: 'https://api.siliconflow.cn/v1/images/generations',
      model: 'Kwai-Kolors/Kolors'
    },
    zhipu: {
      name: '智谱清言 CogView（国内直连 · 中文原画）',
      needsKey: true,
      prefersEnglish: false,
      endpoint: 'https://open.bigmodel.cn/api/paas/v4/images/generations',
      model: 'cogview-3-flash'
    },
    openai: {
      name: 'OpenAI / 兼容生图接口',
      needsKey: true,
      prefersEnglish: true,
      endpoint: 'https://api.openai.com/v1/images/generations',
      model: 'dall-e-3'
    },
    pollinations: {
      name: '公益免费生图（免 Key 兜底 · 自动中译英）',
      needsKey: false,
      prefersEnglish: true,
      endpoint: 'https://image.pollinations.ai/prompt/',
      model: ''
    }
  };

  /** 常见中文影视角色/潮流服饰/热门镜头视觉术语预校正表，大幅提升翻译准确度 */
  const VISUAL_GLOSSARY = [
    ['火箭浣熊', 'Rocket Raccoon'],
    ['灭霸', 'Thanos'],
    ['雷神', 'Thor'],
    ['托尼', 'Tony Stark Iron Man'],
    ['钢铁侠', 'Iron Man'],
    ['绿巨人', 'Hulk'],
    ['蜘蛛侠', 'Spider-Man'],
    ['美国队长', 'Captain America'],
    ['孙悟空', 'Sun Wukong Monkey King'],
    ['哪吒', 'Nezha'],
    ['九号电动车', 'Ninebot electric scooter'],
    ['电动车', 'electric scooter'],
    ['锅盖头', 'bowl cut hairstyle'],
    ['棕黄色', 'golden brown'],
    ['紧身纯色短袖', 'tight solid-color t-shirt'],
    ['紧身短袖', 'tight t-shirt'],
    ['修身小脚牛仔裤', 'slim-fit skinny jeans'],
    ['小脚牛仔裤', 'skinny jeans'],
    ['豆豆鞋', 'driving loafer shoes'],
    ['社会摇', 'viral humorous street swagger dance'],
    ['吐舌头', 'sticking out tongue playfully'],
    ['比双拇指点赞', 'giving double thumbs-up'],
    ['比耶', 'making a V peace sign gesture'],
    ['搓手', 'rubbing hands excitedly'],
    ['甩头耍帅', 'tossing hair coolly sideways'],
    ['特写镜头', 'cinematic close-up portrait shot'],
    ['露营', 'scenic mountain camping'],
    ['手冲咖啡', 'pour-over artisan coffee'],
    ['咖啡探店', 'aesthetic specialty coffee shop interior'],
    ['屏幕挂灯', 'modern monitor light bar on minimal desk'],
    ['人体工学支架', 'ergonomic laptop stand on clean desk'],
    ['深夜电台', 'cozy late night window city lights atmosphere'],
    ['晚霞', 'glowing warm sunset sky']
  ];

  const translationCache = new Map();

  function applyGlossaryPreHint(zhText) {
    let out = String(zhText || '').replace(/\*/g, '').trim();
    // 把已知专有名词保留为精准英文，防止机器翻译把“火箭”误译为 missile 或把“灭霸”误译为其他词
    VISUAL_GLOSSARY.forEach(([zh, en]) => {
      if (out.includes(zh)) {
        out = out.split(zh).join(` ${en} `);
      }
    });
    // 如果句中单独出现“火箭”且上下文有灭霸/雷神/绿巨人/浣熊，也修正为 Rocket Raccoon
    if (/Thanos|Thor|Hulk|Rocket Raccoon/i.test(out) && out.includes('火箭')) {
      out = out.split('火箭').join(' Rocket Raccoon ');
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  /** 免费 CORS 跨域中译英（MyMemory API + 本地缓存），让英文优先的生图模型真正看懂中文文案 */
  async function translateZhToEnFree(text) {
    const pre = applyGlossaryPreHint(text);
    // 如果已经几乎全是英文，直接返回
    const zhCount = (pre.match(/[\u4e00-\u9fa5]/g) || []).length;
    if (zhCount === 0) return pre;

    if (translationCache.has(pre)) return translationCache.get(pre);

    try {
      const q = pre.slice(0, 380);
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(q)}&langpair=zh-CN|en`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        const translated = data && data.responseData && data.responseData.translatedText;
        if (translated && typeof translated === 'string' && !/MYMEMORY WARNING/i.test(translated)) {
          const cleanEn = translated
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/\s+/g, ' ')
            .trim();
          translationCache.set(pre, cleanEn);
          return cleanEn;
        }
      }
    } catch (e) {
      console.warn('Free translation fallback:', e);
    }
    return pre;
  }

  /** 将视频画幅比例映射为对应生图服务商支持的最佳尺寸 */
  function mapRatioToImageSize(ratio, provider) {
    if (provider === 'pollinations') {
      if (ratio === '9:16') return '512x896';
      if (ratio === '16:9') return '896x512';
      if (ratio === '3:4') return '640x832';
      if (ratio === '4:3') return '832x640';
      return '768x768';
    }
    if (provider === 'openai') {
      if (ratio === '9:16' || ratio === '3:4') return '1024x1792';
      if (ratio === '16:9' || ratio === '4:3') return '1792x1024';
      return '1024x1024';
    }
    if (provider === 'zhipu') {
      if (ratio === '9:16') return '768x1344';
      if (ratio === '16:9') return '1344x768';
      if (ratio === '3:4') return '864x1152';
      if (ratio === '4:3') return '1152x864';
      return '1024x1024';
    }
    if (provider === 'antdigital') {
      if (ratio === '9:16') return '768x1344';
      if (ratio === '16:9') return '1344x768';
      if (ratio === '3:4') return '864x1152';
      if (ratio === '4:3') return '1152x864';
      return '1024x1024';
    }
    // siliconflow
    if (ratio === '9:16') return '768x1344';
    if (ratio === '16:9') return '1344x768';
    if (ratio === '3:4') return '768x1024';
    if (ratio === '4:3') return '1024x768';
    return '1024x1024';
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  /** 将远程图片安全转为同源 Blob URL + Image（支持对 402/429 瞬时限流自动退避重试一次） */
  async function loadSafeImageFromUrl(url, retryOnRateLimit = true) {
    const attempt = async () => {
      const res = await fetch(url, { mode: 'cors' });
      if ((res.status === 402 || res.status === 429 || res.status === 503) && retryOnRateLimit) {
        return { rateLimited: true, status: res.status };
      }
      if (!res.ok) {
        throw new Error(`生图服务返回 HTTP ${res.status}`);
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (ctype && !ctype.startsWith('image/')) {
        throw new Error('生图服务未返回有效图片格式');
      }
      const blob = await res.blob();
      if (blob.size < 1500) {
        throw new Error('生成的图片数据异常');
      }
      const objectUrl = URL.createObjectURL(blob);
      const decoded = await decodeImageElement(objectUrl);
      return { rateLimited: false, ...decoded };
    };

    try {
      const first = await attempt();
      if (first.rateLimited) {
        await sleep(4500);
        const second = await attempt();
        if (second.rateLimited) {
          throw new Error('公益免费生图当前排队限流（HTTP ' + second.status + '），请稍等几秒重试，或在「AI 引擎」切换硅基流动/智谱生图接口');
        }
        return second;
      }
      return first;
    } catch (err) {
      // 仅对网络 CORS 失败回退 crossOrigin img，不对明确 HTTP 限流错误吞错
      if (err && /HTTP|限流|图片/.test(err.message)) throw err;
      return await decodeImageElement(url, true);
    }
  }

  function decodeImageElement(src, useCors = false) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      img.onload = () => resolve({ img, url: src });
      img.onerror = () => reject(new Error('图片加载失败（可能受网络或限流影响）'));
      img.src = src;
    });
  }

  function base64ToBlobUrl(b64) {
    const clean = b64.replace(/^data:image\/\w+;base64,/, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'image/png' });
    return URL.createObjectURL(blob);
  }

  class AIImageEngine {
    /** 构造原生中文提示词（用于硅基流动 Kolors、智谱 CogView 等中文原生生图模型） */
    buildChinesePrompt(sceneText, styleObj, consistencyAnchor, ratio) {
      const cleanScene = (sceneText || '').replace(/\*/g, '').trim();
      const stylePrompt = (styleObj && styleObj.promptSuffix) || '电影级写实摄影，细节丰富，光影层次分明，无文字水印';
      const anchor = (consistencyAnchor || '').trim();
      const orient = (ratio === '9:16' || ratio === '3:4') ? '竖屏构图' : (ratio === '1:1' ? '居中方形构图' : '宽银幕横屏构图');

      const parts = [cleanScene];
      if (anchor) parts.push(anchor);
      parts.push(`${stylePrompt}，${orient}，画面纯净无多余字幕和水印`);
      return parts.filter(Boolean).join('，');
    }

    /** 构造高质量英文视觉提示词（用于 Pollinations / FLUX / OpenAI 等英文优先模型） */
    async buildEnglishVisualPrompt(sceneText, styleObj, consistencyAnchor, ratio, apiConfig) {
      const cleanScene = (sceneText || '').replace(/\*/g, '').trim();
      const anchor = (consistencyAnchor || '').trim();
      const enStyle = (styleObj && styleObj.enPromptSuffix) || 'photorealistic cinematic film still, 8k, dramatic lighting, no text';
      const orient = (ratio === '9:16' || ratio === '3:4') ? 'vertical portrait framing' : (ratio === '1:1' ? 'square centered framing' : 'wide cinematic 16:9 framing');

      // 优先使用已配置的大模型把中文剧本改写成电影分镜英文 Prompt
      const llmPrompt = await this.optimizePromptWithLLM(
        anchor ? `${cleanScene} (Character & outfit consistency: ${anchor})` : cleanScene,
        apiConfig,
        true
      );
      if (llmPrompt) {
        return `${llmPrompt}, ${enStyle}, ${orient}`.slice(0, 480);
      }

      // 零 Key 模式：用术语预校正 + MyMemory 免费翻译自动转为精准英文视觉描述
      const enScene = await translateZhToEnFree(cleanScene);
      const enAnchor = anchor ? await translateZhToEnFree(anchor) : '';
      const parts = [enScene];
      if (enAnchor) parts.push(enAnchor);
      parts.push(enStyle);
      parts.push(orient);
      return parts.filter(Boolean).join(', ').slice(0, 480);
    }

    /** 可选：若用户配置了 LLM，将中文分镜智能改写为精准画面描述 */
    async optimizePromptWithLLM(rawPrompt, apiConfig, isEnglishPreferred) {
      const llmKey = apiConfig && (apiConfig.llmKey || apiConfig.ttsKey || apiConfig.imgKey);
      if (!llmKey || !apiConfig.llmEndpoint) return null;
      try {
        const res = await fetch(apiConfig.llmEndpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${llmKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: apiConfig.llmModel || 'Qwen/Qwen2.5-7B-Instruct',
            messages: [
              {
                role: 'system',
                content: isEnglishPreferred
                  ? 'You are a movie storyboard prompt engineer. Turn the Chinese scene narration into one concrete, vivid English visual scene prompt describing visible characters, actions, costumes, camera shot, and setting (under 55 words, zero text/watermarks). Return only the English prompt.'
                  : '你是电影分镜绘图提示词专家。把用户的口播文案改写为一条画面具体、人物造型清晰、光影和镜头感强的中文生图提示词，不要出现字幕或水印。只返回提示词本身。'
              },
              { role: 'user', content: rawPrompt }
            ],
            temperature: 0.55
          })
        });
        if (!res.ok) return null;
        const data = await res.json();
        const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        return (text && text.trim()) || null;
      } catch (e) {
        return null;
      }
    }

    /** 为单条分镜生成 AI 画面，返回可直接挂载到 scene.media 的对象 */
    async generateSceneImage(opts) {
      const {
        sceneText,
        customPrompt,
        styleObj,
        consistencyAnchor,
        ratio,
        imageResolution = '0.5K',
        apiConfig,
        seed
      } = opts;

      const provider = (apiConfig && apiConfig.imgProvider) ||
        (ns.Cloud && ns.Cloud.enabled ? 'cloud' : (apiConfig && apiConfig.geminiKey ? 'gemini' : 'pollinations'));
      const provMeta = IMAGE_PROVIDERS[provider] || IMAGE_PROVIDERS.pollinations;
      const sizeStr = mapRatioToImageSize(ratio, provider);
      const [wStr, hStr] = sizeStr.split('x');
      const sourceText = (customPrompt && customPrompt.trim()) ? customPrompt.trim() : sceneText;

      let finalPrompt;
      if (provMeta.prefersEnglish) {
        finalPrompt = await this.buildEnglishVisualPrompt(sourceText, styleObj, consistencyAnchor, ratio, apiConfig);
      } else {
        const zhRaw = this.buildChinesePrompt(sourceText, styleObj, consistencyAnchor, ratio);
        finalPrompt = (await this.optimizePromptWithLLM(zhRaw, apiConfig, false)) || zhRaw;
      }

      // 1. 絮帧云端托管生图（Supabase Edge Function -> Nano Banana 2 0.5K 省额度档）
      if (provider === 'cloud') {
        if (!ns.Cloud || !ns.Cloud.enabled) {
          throw new Error('云端 AI 服务尚未绑定 Supabase，请先在「接口配置」填入 Gemini Key 或切换其他生图引擎');
        }
        const safeRes = imageResolution === '1K' ? '1K' : '0.5K';
        const data = await ns.Cloud.invokeAI({
          action: 'image',
          prompt: finalPrompt,
          aspectRatio: ratio || '9:16',
          imageSize: safeRes
        });
        if (!data.imageBase64) throw new Error('云端生图未返回有效图片');
        const blobUrl = base64ToBlobUrl(data.imageBase64);
        const decoded = await decodeImageElement(blobUrl);
        return {
          type: 'image',
          url: decoded.url,
          thumbUrl: decoded.url,
          name: '云端生图 · ' + (sceneText || '').replace(/\*/g, '').slice(0, 8),
          el: decoded.img,
          aiPrompt: finalPrompt,
          quotaRemaining: data.quotaRemaining
        };
      }

      // 2. 直连 Google Gemini Nano Banana 2（默认 0.5K 512px 省额度档，中文原生理解极强）
      if (provider === 'gemini') {
        const key = (apiConfig && (apiConfig.geminiKey || apiConfig.imgKey || '').trim()) || '';
        if (!key) {
          throw new Error('请先点击顶部「接口配置」填写 Google Gemini API Key');
        }
        const primaryModel = (apiConfig && apiConfig.imgModel && apiConfig.imgModel.trim()) || 'gemini-3.1-flash-image-preview';
        const candidates = Array.from(new Set([primaryModel, 'gemini-2.5-flash-image']));
        const safeRatio = ['9:16', '16:9', '3:4', '4:3', '1:1'].includes(ratio) ? ratio : '9:16';
        const safeSize = imageResolution === '1K' ? '1K' : '0.5K';

        let lastErr = '';
        for (const model of candidates) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
          const imageConfig = { aspectRatio: safeRatio };
          if (/3\.1|nano-banana/i.test(model)) {
            imageConfig.imageSize = safeSize;
          }
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
            body: JSON.stringify({
              contents: [{ parts: [{ text: finalPrompt }] }],
              generationConfig: {
                responseModalities: ['IMAGE'],
                imageConfig
              }
            })
          });
          if (res.status === 404) {
            lastErr = `生图模型 ${model} 暂不可用`;
            continue;
          }
          if (!res.ok) {
            let errTxt = '';
            try { errTxt = await res.text(); } catch (e) { /* ignore */ }
            throw new Error(`Gemini 生图报错 (${res.status}): ${errTxt.slice(0, 160)}`);
          }
          const data = await res.json();
          const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
          const imgPart = parts.find(p => p && p.inlineData && p.inlineData.data);
          if (!imgPart) throw new Error('Gemini 未返回有效图片（可能触发内容审核，请微调画面词）');
          const blobUrl = base64ToBlobUrl(imgPart.inlineData.data);
          const decoded = await decodeImageElement(blobUrl);
          return {
            type: 'image',
            url: decoded.url,
            thumbUrl: decoded.url,
            name: `NanoBanana · ${(sceneText || '').replace(/\*/g, '').slice(0, 8)}`,
            el: decoded.img,
            aiPrompt: finalPrompt
          };
        }
        throw new Error(lastErr || '没有可用的 Gemini 生图模型');
      }

      if (provider === 'pollinations') {
        const rawModel = (apiConfig && apiConfig.imgModel && apiConfig.imgModel.trim()) || '';
        const model = rawModel.toLowerCase() === 'flux' || rawModel.toLowerCase() === 'default' ? '' : rawModel;
        const usedSeed = seed || Math.floor(Math.random() * 999999);
        let url = `https://image.pollinations.ai/prompt/${encodeURIComponent(finalPrompt)}?width=${wStr}&height=${hStr}&seed=${usedSeed}&nologo=true`;
        if (model) {
          url += `&model=${encodeURIComponent(model)}`;
        }
        const { img, url: safeUrl } = await loadSafeImageFromUrl(url, true);
        return {
          type: 'image',
          url: safeUrl,
          thumbUrl: safeUrl,
          name: 'AI生图 · ' + (sceneText || '').replace(/\*/g, '').slice(0, 8),
          el: img,
          aiPrompt: finalPrompt
        };
      }

      // 专业中文/多语生图 API（硅基流动 / 智谱 / OpenAI 兼容）
      const key = apiConfig && (apiConfig.imgKey || apiConfig.ttsKey);
      if (!key) {
        throw new Error('请先点击顶部「接口配置」填写生图 API Key，或切换为免 Key 引擎');
      }

      const endpoint = (apiConfig && apiConfig.imgEndpoint && apiConfig.imgEndpoint.trim()) || provMeta.endpoint;
      const model = (apiConfig && apiConfig.imgModel && apiConfig.imgModel.trim()) || provMeta.model;

      const payload = {
        model,
        prompt: finalPrompt
      };

      if (provider === 'siliconflow') {
        payload.image_size = sizeStr;
        payload.batch_size = 1;
        payload.num_inference_steps = 20;
        if (seed) payload.seed = seed;
      } else if (provider === 'antdigital') {
        payload.size = imageResolution === '0.5K'
          ? (ratio === '9:16' ? '576x1024' : ratio === '16:9' ? '1024x576' : ratio === '3:4' ? '672x896' : ratio === '4:3' ? '896x672' : '768x768')
          : sizeStr;
        payload.n = 1;
        payload.response_format = 'url';
      } else if (provider === 'zhipu') {
        payload.size = sizeStr;
      } else {
        payload.size = sizeStr;
        payload.n = 1;
        payload.response_format = 'b64_json';
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        let errTxt = '';
        try { errTxt = await res.text(); } catch (e) { /* ignore */ }
        throw new Error(`AI 生图接口报错 (${res.status}): ${errTxt.slice(0, 150)}`);
      }

      const data = await res.json();
      const first = (data.images && data.images[0]) || (data.data && data.data[0]);
      if (!first) throw new Error('接口未返回有效图片数据');

      let safeUrl;
      let img;
      if (first.b64_json) {
        const blobUrl = base64ToBlobUrl(first.b64_json);
        const decoded = await decodeImageElement(blobUrl);
        safeUrl = decoded.url;
        img = decoded.img;
      } else if (first.url) {
        const decoded = await loadSafeImageFromUrl(first.url, false);
        safeUrl = decoded.url;
        img = decoded.img;
      } else {
        throw new Error('返回结果缺少图片 URL 或 Base64');
      }

      return {
        type: 'image',
        url: safeUrl,
        thumbUrl: safeUrl,
        name: 'AI生图 · ' + (sceneText || '').replace(/\*/g, '').slice(0, 8),
        el: img,
        aiPrompt: finalPrompt
      };
    }
  }

  ns.IMAGE_PROVIDERS = IMAGE_PROVIDERS;
  ns.AIImageEngine = AIImageEngine;
})(window.MCP);
