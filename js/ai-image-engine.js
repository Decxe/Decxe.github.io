/* ==========================================================================
   秒成片 · AI 分镜自动生图引擎
   支持：免 Key 公益生图试玩 (Pollinations)、硅基流动 (Kolors/FLUX)、
   智谱清言 (CogView)、OpenAI 及任意兼容 /images/generations 接口
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const IMAGE_PROVIDERS = {
    pollinations: {
      name: '公益免费 AI 生图（免 Key 试玩）',
      needsKey: false,
      endpoint: 'https://image.pollinations.ai/prompt/',
      model: 'flux'
    },
    siliconflow: {
      name: '硅基流动 SiliconFlow（国内直连推荐）',
      needsKey: true,
      endpoint: 'https://api.siliconflow.cn/v1/images/generations',
      model: 'Kwai-Kolors/Kolors'
    },
    zhipu: {
      name: '智谱清言 CogView（国内直连）',
      needsKey: true,
      endpoint: 'https://open.bigmodel.cn/api/paas/v4/images/generations',
      model: 'cogview-3-flash'
    },
    openai: {
      name: 'OpenAI / 兼容生图接口',
      needsKey: true,
      endpoint: 'https://api.openai.com/v1/images/generations',
      model: 'dall-e-3'
    }
  };

  /** 将视频画幅比例映射为对应生图服务商支持的最佳尺寸 */
  function mapRatioToImageSize(ratio, provider) {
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
    // siliconflow / pollinations
    if (ratio === '9:16') return '768x1344';
    if (ratio === '16:9') return '1344x768';
    if (ratio === '3:4') return '768x1024';
    if (ratio === '4:3') return '1024x768';
    return '1024x1024';
  }

  /** 将任意远程图片安全转为同源 Blob URL + Image，防止 Canvas 导出污染 */
  async function loadSafeImageFromUrl(url) {
    // 优先通过 fetch -> Blob 转同源对象，确保 canvas.captureStream 100% 不报错
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        return await decodeImageElement(objectUrl);
      }
    } catch (e) {
      // 回退到 crossOrigin anonymous
    }
    return await decodeImageElement(url, true);
  }

  function decodeImageElement(src, useCors = false) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      img.onload = () => resolve({ img, url: src });
      img.onerror = () => reject(new Error('图片加载失败（可能受网络或跨域限制）'));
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
    /**
     * 组合分镜提示词（融合当前分镜文案 + 视觉画风 + 全局角色一致性锚点）
     */
    buildPrompt(sceneText, styleObj, consistencyAnchor, ratio) {
      const cleanScene = (sceneText || '').replace(/\*/g, '').trim();
      const stylePrompt = (styleObj && styleObj.promptSuffix) || '电影级写实摄影，细节丰富，光影层次分明，无文字水印';
      const anchor = (consistencyAnchor || '').trim();
      const orient = (ratio === '9:16' || ratio === '3:4') ? '竖屏构图' : (ratio === '1:1' ? '居中方形构图' : '宽银幕横屏构图');

      const parts = [];
      if (anchor) parts.push(`主体与造型设定：${anchor}`);
      parts.push(`画面内容：${cleanScene}`);
      parts.push(`画面风格：${stylePrompt}，${orient}，画面纯净无多余字幕和水印`);
      return parts.join('。');
    }

    /** 可选：若用户配置了 LLM，将中文分镜智能润色为高质量绘图 Prompt */
    async optimizePromptWithLLM(rawPrompt, apiConfig, isEnglishPreferred) {
      const llmKey = apiConfig && (apiConfig.llmKey || apiConfig.ttsKey || apiConfig.imgKey);
      if (!llmKey || !apiConfig.llmEndpoint) return rawPrompt;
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
                  ? 'Convert the user scene description into one concise, vivid English text-to-image prompt with camera framing, lighting, character consistency, and zero text/watermarks. Return only the prompt.'
                  : '将用户的分镜描述改写为一条画面感极强、主体明确、构图与光影清晰的中文 AI 绘图提示词，避免出现水印或乱码文字。只返回提示词本身。'
              },
              { role: 'user', content: rawPrompt }
            ],
            temperature: 0.6
          })
        });
        if (!res.ok) return rawPrompt;
        const data = await res.json();
        const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        return (text && text.trim()) || rawPrompt;
      } catch (e) {
        return rawPrompt;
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
        apiConfig,
        seed
      } = opts;

      const provider = (apiConfig && apiConfig.imgProvider) || 'pollinations';
      const sizeStr = mapRatioToImageSize(ratio, provider);
      const [wStr, hStr] = sizeStr.split('x');
      const basePrompt = (customPrompt && customPrompt.trim())
        ? customPrompt.trim()
        : this.buildPrompt(sceneText, styleObj, consistencyAnchor, ratio);

      // Pollinations 对英文/简洁提示词兼容性更佳，如配了 LLM 自动优化
      const finalPrompt = await this.optimizePromptWithLLM(basePrompt, apiConfig, provider === 'pollinations');

      if (provider === 'pollinations') {
        const model = (apiConfig && apiConfig.imgModel) || 'flux';
        const usedSeed = seed || Math.floor(Math.random() * 999999);
        const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(finalPrompt)}?width=${wStr}&height=${hStr}&model=${encodeURIComponent(model)}&seed=${usedSeed}&nologo=true&enhance=true`;
        const { img, url: safeUrl } = await loadSafeImageFromUrl(url);
        return {
          type: 'image',
          url: safeUrl,
          thumbUrl: safeUrl,
          name: 'AI生图 · ' + (sceneText || '').replace(/\*/g, '').slice(0, 8),
          el: img,
          aiPrompt: finalPrompt
        };
      }

      // 需 API Key 的专业生图接口（硅基流动 / 智谱 / OpenAI 兼容）
      const key = apiConfig && (apiConfig.imgKey || apiConfig.ttsKey);
      if (!key) {
        throw new Error('请先点击顶部「AI 引擎」填写 AI 生图 API Key，或切换为「公益免费 AI 生图（免 Key）」');
      }

      const def = IMAGE_PROVIDERS[provider] || IMAGE_PROVIDERS.siliconflow;
      const endpoint = (apiConfig && apiConfig.imgEndpoint && apiConfig.imgEndpoint.trim()) || def.endpoint;
      const model = (apiConfig && apiConfig.imgModel && apiConfig.imgModel.trim()) || def.model;

      const payload = {
        model,
        prompt: finalPrompt
      };

      if (provider === 'siliconflow') {
        payload.image_size = sizeStr;
        payload.batch_size = 1;
        payload.num_inference_steps = 20;
        if (seed) payload.seed = seed;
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
      if (!first) {
        throw new Error('接口未返回有效图片数据');
      }

      let safeUrl;
      let img;
      if (first.b64_json) {
        const blobUrl = base64ToBlobUrl(first.b64_json);
        const decoded = await decodeImageElement(blobUrl);
        safeUrl = decoded.url;
        img = decoded.img;
      } else if (first.url) {
        const decoded = await loadSafeImageFromUrl(first.url);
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
