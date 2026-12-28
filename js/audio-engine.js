/* ==========================================================================
   絮帧 · 音频与配音引擎
   支持：云端多音色真人配音（Gemini 3.8 Flash TTS / 硅基流动 CosyVoice2 / 微软 Azure / OpenAI）、
   浏览器分性别多声线预览、内置离线中文神经模型、麦克风自录/上传与 6 种免版权实时 BGM
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  class AudioEngine {
    constructor() {
      this.systemVoices = [];
      this.liveCtx = null;
      this.bgmPreviewNodes = [];
      this.bgmPreviewTimer = null;
      this.isPreviewingBgm = false;

      // 缓存云端合成的 AudioBuffer，避免重复扣费
      this.cloudCache = new Map();

      // 浏览器端免费中文神经网络配音 (Kokoro-82M 中文 ONNX，永久本地缓存)
      this.localNeuralTTS = null;
      this.localNeuralPromise = null;
      this.localNeuralCache = new Map();

      // 用户自定义配音 / BGM
      this.customVoiceBuffer = null;
      this.customVoiceUrl = null;
      this.customBgmBuffer = null;
      this.customBgmName = '';

      // 麦克风录音状态
      this.micRecorder = null;
      this.micStream = null;
      this.micChunks = [];

      // 浏览器语音实时播报状态追踪（用于防切镜吞字）
      this.speechToken = 0;
      this.activeSpeech = null; // { token, startedAt, finishedAt, isDone, maxHoldUntil, utterance }

      this._initSystemVoices();
    }

    _initSystemVoices() {
      if (!('speechSynthesis' in window)) return;
      const load = () => {
        const list = window.speechSynthesis.getVoices() || [];
        if (list.length) {
          this.systemVoices = list;
          if (typeof this.onVoicesLoaded === 'function') {
            this.onVoicesLoaded(list);
          }
        }
      };
      load();
      window.speechSynthesis.onvoiceschanged = load;
    }

    getAudioContext() {
      if (!this.liveCtx || this.liveCtx.state === 'closed') {
        const AC = window.AudioContext || window.webkitAudioContext;
        this.liveCtx = new AC();
      }
      if (this.liveCtx.state === 'suspended') {
        this.liveCtx.resume().catch(() => {});
      }
      return this.liveCtx;
    }

    /** 根据音色卡片智能匹配浏览器本地语音（严格区分男/女声并分散声线，避免多个音色全撞同一个声音） */
    matchSystemVoice(profile, overrideName) {
      if (!this.systemVoices.length) {
        if ('speechSynthesis' in window) {
          this.systemVoices = window.speechSynthesis.getVoices() || [];
        }
      }
      if (!this.systemVoices.length) return null;

      if (overrideName && overrideName !== 'auto') {
        const exact = this.systemVoices.find(v => v.name === overrideName);
        if (exact) return exact;
      }

      const targetLang = ((profile && profile.lang) || 'zh-CN').toLowerCase();
      const langPrefix = targetLang.slice(0, 2);
      const langVoices = this.systemVoices.filter(v => (v.lang || '').toLowerCase().startsWith(langPrefix));
      const pool = langVoices.length ? langVoices : this.systemVoices;

      // 优先选择 Natural / Online / Neural 高品质语音
      const sortedPool = [...pool].sort((a, b) => {
        const na = /natural|online|neural/i.test(a.name) ? 0 : 1;
        const nb = /natural|online|neural/i.test(b.name) ? 0 : 1;
        return na - nb;
      });

      const keywords = (profile && profile.matchKeywords) || [];
      for (const kw of keywords) {
        const low = kw.toLowerCase();
        const hit = sortedPool.find(v => v.name.toLowerCase().includes(low));
        if (hit) return hit;
      }

      // 严格按性别筛选，尽量避免男声落到女声上
      const maleRe = /kangkang|康康|yunxi|云希|yunjian|云健|yunyang|云扬|yunze|云泽|yunxia|云夏|male|man|daniel|alex|george|david|男/i;
      const isMale = profile && profile.gender === '男';
      const genderMatched = sortedPool.filter(v => (isMale ? maleRe.test(v.name) : !maleRe.test(v.name)));
      const finalPool = genderMatched.length ? genderMatched : sortedPool;

      // 在同性别多个可用语音之间按音色序号错开分配
      const idxMap = { xiaoxiao: 0, yunxi: 0, yunjian: 1, xiaoyi: 1, yunyang: 2, uncle: 3, cute: 2, bilingual: 0 };
      const slot = idxMap[(profile && profile.id) || 'xiaoxiao'] || 0;
      return finalPool[slot % finalPool.length] || sortedPool[0];
    }

    /** 诊断当前浏览器可用中文音色数量，帮助前端给出诚实清晰的音色提示 */
    getBrowserVoiceDiversityInfo() {
      const voices = this.systemVoices.length
        ? this.systemVoices
        : (('speechSynthesis' in window) ? (window.speechSynthesis.getVoices() || []) : []);
      const zh = voices.filter(v => /^zh/i.test(v.lang || ''));
      const naturalZh = zh.filter(v => /natural|online|neural/i.test(v.name || ''));
      return {
        totalZh: zh.length,
        naturalZh: naturalZh.length,
        isLimited: naturalZh.length < 2 && zh.length <= 2
      };
    }

    /** 浏览器原生语音朗读单句（带完成态追踪，防止切镜时掐断最后几个字） */
    speakBrowser(text, profile, opts = {}) {
      if (!('speechSynthesis' in window)) return null;
      const clean = (text || '').replace(/\*/g, '').trim();
      if (!clean) return null;
      try {
        const forceCancel = opts.forceCancel !== false;
        if (forceCancel) {
          window.speechSynthesis.cancel();
        }
        const token = ++this.speechToken;
        const rate = opts.rate || (profile && profile.defaultRate) || 1.05;
        const utt = new SpeechSynthesisUtterance(clean);
        const voice = this.matchSystemVoice(profile, opts.sysVoiceOverride);
        if (voice) {
          utt.voice = voice;
          utt.lang = voice.lang;
        } else {
          utt.lang = (profile && profile.lang) || 'zh-CN';
        }
        utt.rate = rate;
        utt.pitch = opts.pitch || (profile && profile.defaultPitch) || 1.0;
        utt.volume = typeof opts.volume === 'number' ? opts.volume : 1.0;

        const now = performance.now();
        const estMs = Math.max(5000, ((clean.length / 2.2) / Math.max(0.7, rate)) * 1000 + 3500);
        const tracker = {
          token,
          started: false,
          startedAt: now,
          finishedAt: 0,
          isDone: false,
          maxHoldUntil: now + estMs,
          utterance: utt
        };
        this.activeSpeech = tracker;

        utt.onstart = () => {
          tracker.started = true;
        };

        const markDone = () => {
          if (tracker.isDone) return;
          tracker.isDone = true;
          tracker.finishedAt = performance.now();
          if (typeof opts.onEnd === 'function' && this.speechToken === token) {
            opts.onEnd(tracker);
          }
        };

        utt.onend = markDone;
        utt.onerror = markDone;

        window.speechSynthesis.speak(utt);
        return tracker;
      } catch (e) {
        console.warn('Browser TTS error:', e);
        return null;
      }
    }

    /** 检查当前分镜的浏览器语音是否仍在朗读或尚在句尾换气缓冲中 */
    isBrowserSpeechHolding(tailPadMs = 260) {
      const sp = this.activeSpeech;
      if (!sp) return false;
      const now = performance.now();
      if (now > sp.maxHoldUntil) {
        sp.isDone = true;
        return false;
      }
      if (!sp.isDone) {
        const synth = window.speechSynthesis;
        const synthBusy = !!(synth && (synth.speaking || synth.pending));
        // 若超过 1.2 秒既未触发 onstart 且浏览器语音队列也未在播报（如无声库/被拦截），直接放行避免卡顿
        if (!sp.started && !synthBusy && (now - sp.startedAt) > 1200) {
          sp.isDone = true;
          return false;
        }
        return true;
      }
      return (now - sp.finishedAt) < tailPadMs;
    }

    stopBrowserSpeech() {
      this.speechToken++;
      this.activeSpeech = null;
      if ('speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch (e) { /* ignore */ }
      }
    }

    /* ======================================================================
       浏览器端免费 AI 中文神经网络语音引擎 (Piper zh_CN-huayan-x_low · 19.67MB)
       同源直连极速加载 + 永久本地缓存 + 免 API Key / 免弹窗，直接输出 AudioBuffer 写入 MP4
       ====================================================================== */
    isLocalNeuralReady() {
      return !!(this.localNeuralTTS && this.localNeuralTTS.session);
    }

    async _fetchWithCacheAndProgress(urls, cacheName, onProgress, label) {
      let cache = null;
      if (typeof caches !== 'undefined') {
        try { cache = await caches.open(cacheName); } catch (e) { cache = null; }
      }

      for (let uIdx = 0; uIdx < urls.length; uIdx++) {
        const url = urls[uIdx];
        try {
          if (cache) {
            const hit = await cache.match(url);
            if (hit && hit.ok) {
              if (onProgress) onProgress(100, `${label}已从本地缓存秒级加载`);
              return await hit.arrayBuffer();
            }
          }

          const res = await fetch(url);
          if (!res.ok) continue;

          const total = Number(res.headers.get('Content-Length') || 0);
          if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            const chunks = [];
            let loaded = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              chunks.push(value);
              loaded += value.length;
              if (onProgress && total > 0) {
                const pct = Math.min(99, Math.round((loaded / total) * 100));
                onProgress(pct, `正在加载免费中文语音模型 ${pct}%（仅首次加载约 19MB，后续秒出声）...`);
              }
            }
            const blob = new Blob(chunks);
            const buf = await blob.arrayBuffer();
            if (cache) {
              try {
                await cache.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
              } catch (e) { /* ignore quota */ }
            }
            return buf;
          } else {
            const buf = await res.arrayBuffer();
            if (cache) {
              try {
                await cache.put(url, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
              } catch (e) { /* ignore */ }
            }
            return buf;
          }
        } catch (err) {
          console.warn('Model fetch fallback from', url, err);
        }
      }
      throw new Error(`无法加载${label}，请检查网络连接`);
    }

    async loadLocalNeuralTTS(onProgress) {
      if (this.localNeuralTTS && this.localNeuralTTS.session) return this.localNeuralTTS;
      if (this.localNeuralPromise) return this.localNeuralPromise;

      const report = (pct, text) => {
        if (typeof onProgress === 'function') onProgress(pct, text);
      };

      this.localNeuralPromise = (async () => {
        try {
          report(4, '正在加载浏览器端中文音素与推理引擎...');
          const [piperMod, ort] = await Promise.all([
            import('https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js/+esm'),
            import('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/+esm')
          ]);

          // 单线程 WASM，无需 COOP/COEP 响应头，100% 兼容 GitHub Pages
          ort.env.wasm.numThreads = 1;
          ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';

          report(12, '正在加载中文语音配置文件...');
          const cfgBuf = await this._fetchWithCacheAndProgress(
            [
              './models/zh_CN-huayan-x_low.onnx.json',
              'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/zh/zh_CN/huayan/x_low/zh_CN-huayan-x_low.onnx.json'
            ],
            'mcp-piper-zh-v1',
            null,
            '中文语音配置'
          );
          const config = JSON.parse(new TextDecoder('utf-8').decode(cfgBuf));

          const onnxBuf = await this._fetchWithCacheAndProgress(
            [
              './models/zh_CN-huayan-x_low.onnx',
              'https://huggingface.co/diffusionstudio/piper-voices/resolve/main/zh/zh_CN/huayan/x_low/zh_CN-huayan-x_low.onnx'
            ],
            'mcp-piper-zh-v1',
            (p, msg) => report(15 + Math.round(p * 0.72), msg),
            '免费中文语音模型'
          );

          report(90, '正在初始化中文神经网络配音会话...');
          const session = await ort.InferenceSession.create(onnxBuf, {
            executionProviders: ['wasm']
          });

          const engine = {
            piperMod,
            ort,
            config,
            session,
            wasmBase: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize'
          };
          this.localNeuralTTS = engine;
          report(100, '免费中文神经网络配音已就绪！');
          return engine;
        } catch (err) {
          this.localNeuralPromise = null;
          throw new Error(
            '免费中文语音模型初始化失败：' + (err && err.message ? err.message : err)
          );
        }
      })();

      return this.localNeuralPromise;
    }

    /** 将文本经 espeak-ng WASM 转为符合当前模型 phoneme_id_map 的合法音素 ID 序列 */
    async _phonemizePiper(engine, text) {
      const { piperMod, config, wasmBase } = engine;
      const numSymbols = config.num_symbols || 130;
      const idMap = config.phoneme_id_map || {};
      const bosIds = idMap['^'] || [1];
      const eosIds = idMap['$'] || [2];
      const padIds = idMap['_'] || [0];

      const mapPhonemesToIds = phonemes => {
        const out = [...bosIds, ...padIds];
        const list = Array.isArray(phonemes) ? phonemes : Array.from(String(phonemes || ''));
        for (let i = 0; i < list.length; i++) {
          const ch = list[i];
          const mapped = idMap[ch];
          if (Array.isArray(mapped) && mapped.length) {
            mapped.forEach(id => {
              if (id >= 0 && id < numSymbols) out.push(id);
            });
            padIds.forEach(p => out.push(p));
          }
        }
        eosIds.forEach(e => out.push(e));
        return out;
      };

      const sanitizeRawIds = rawIds => {
        const out = [];
        let prevZero = false;
        for (let i = 0; i < rawIds.length; i++) {
          const id = Number(rawIds[i]);
          if (!Number.isFinite(id) || id < 0 || id >= numSymbols) continue;
          if (id === 0) {
            if (prevZero) continue;
            prevZero = true;
          } else {
            prevZero = false;
          }
          out.push(id);
        }
        return out;
      };

      const inputJson = JSON.stringify([{ text: text.trim() }]);
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = ids => {
          if (settled) return;
          settled = true;
          resolve(ids);
        };
        piperMod
          .createPiperPhonemize({
            print: line => {
              try {
                const parsed = JSON.parse(line);
                if (parsed) {
                  if (parsed.phonemes && Object.keys(idMap).length > 0) {
                    const mapped = mapPhonemesToIds(parsed.phonemes);
                    if (mapped.length > 3) {
                      done(mapped);
                      return;
                    }
                  }
                  if (Array.isArray(parsed.phoneme_ids)) {
                    done(sanitizeRawIds(parsed.phoneme_ids));
                  }
                }
              } catch (e) { /* ignore non-json stdout */ }
            },
            printErr: msg => {
              if (!settled && /error|fatal/i.test(String(msg))) {
                settled = true;
                reject(new Error(String(msg)));
              }
            },
            locateFile: f => (f.endsWith('.wasm') ? `${wasmBase}.wasm` : f.endsWith('.data') ? `${wasmBase}.data` : f)
          })
          .then(mod => {
            mod.callMain([
              '-l',
              (config.espeak && config.espeak.voice) || 'cmn',
              '--input',
              inputJson,
              '--espeak_data',
              '/espeak-ng-data'
            ]);
          })
          .catch(err => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          });
      });
    }

    /** 对原始 PCM 做峰值归一化，确保人声清晰洪亮不被 BGM 盖住 */
    _normalizePcm(pcmFloat32, targetPeak = 0.90) {
      let maxAbs = 0;
      for (let i = 0; i < pcmFloat32.length; i++) {
        const a = Math.abs(pcmFloat32[i]);
        if (a > maxAbs) maxAbs = a;
      }
      if (maxAbs < 0.0005) return pcmFloat32;
      const gain = Math.min(4.0, targetPeak / maxAbs);
      const out = new Float32Array(pcmFloat32.length);
      for (let i = 0; i < pcmFloat32.length; i++) {
        out[i] = Math.max(-0.98, Math.min(0.98, pcmFloat32[i] * gain));
      }
      return out;
    }

    /** 使用 OfflineAudioContext 对离线神经人声施加多频段共振峰 EQ 塑形，拉开不同音色听感 */
    async _sculptVoiceBuffer(pcmFloat32, sampleRate, timbre) {
      const normalized = this._normalizePcm(pcmFloat32, 0.90);
      const p = Math.max(0.74, Math.min(1.18, Number(timbre.effectivePitch) || 1.0));
      const ctx = this.getAudioContext();
      if (Math.abs(p - 1.0) < 0.015 && !timbre.warmth && !timbre.presence && !timbre.air) {
        const buf = ctx.createBuffer(1, normalized.length, sampleRate);
        buf.copyToChannel(normalized, 0);
        return buf;
      }

      const outRate = 24000;
      const outLen = Math.max(1, Math.ceil((normalized.length / sampleRate / p) * outRate));
      const offCtx = new OfflineAudioContext(1, outLen, outRate);
      const srcBuf = offCtx.createBuffer(1, normalized.length, sampleRate);
      srcBuf.copyToChannel(normalized, 0);

      const src = offCtx.createBufferSource();
      src.buffer = srcBuf;
      src.playbackRate.value = p;

      let tailNode = src;
      if (timbre.warmth) {
        const low = offCtx.createBiquadFilter();
        low.type = 'lowshelf';
        low.frequency.value = 280;
        low.gain.value = timbre.warmth;
        tailNode.connect(low);
        tailNode = low;
      }
      if (timbre.presence) {
        const mid = offCtx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = timbre.presenceFreq || 2200;
        mid.Q.value = 1.1;
        mid.gain.value = timbre.presence;
        tailNode.connect(mid);
        tailNode = mid;
      }
      if (timbre.air) {
        const hi = offCtx.createBiquadFilter();
        hi.type = 'highshelf';
        hi.frequency.value = 4600;
        hi.gain.value = timbre.air;
        tailNode.connect(hi);
        tailNode = hi;
      }
      tailNode.connect(offCtx.destination);
      src.start(0);
      const rendered = await offCtx.startRendering();
      const ch0 = this._normalizePcm(rendered.getChannelData(0), 0.90);
      const finalBuf = ctx.createBuffer(1, ch0.length, rendered.sampleRate);
      finalBuf.copyToChannel(ch0, 0);
      return finalBuf;
    }

    /** 使用浏览器端 Piper 中文神经网络合成单句真实 AudioBuffer（免 Key 离线兜底） */
    async synthesizeLocalNeuralTTS(text, profile, rate = 1.05, onProgress, customPitch = 1.0) {
      const clean = (text || '')
        .replace(/\*/g, '')
        .replace(/\+/g, '加')
        .replace(/[“”"'《》【】（）()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!clean) return null;

      // 多频段声线差异化塑形（低频胸腔 / 中频质感 / 高频通透度 + 语调起伏度）
      const timbreMap = {
        xiaoxiao: { pitch: 1.00, warmth: 0.5, presence: 1.5, presenceFreq: 2600, air: 1.0, noise: 0.667, noiseW: 0.8 },
        xiaoyi: { pitch: 1.07, warmth: -2.0, presence: 2.5, presenceFreq: 3100, air: 3.0, noise: 0.72, noiseW: 0.88 },
        cute: { pitch: 0.97, warmth: 2.5, presence: -1.5, presenceFreq: 2400, air: -1.5, noise: 0.62, noiseW: 0.75 },
        yunxi: { pitch: 0.85, warmth: 4.5, presence: 2.0, presenceFreq: 1800, air: 0.5, noise: 0.68, noiseW: 0.82 },
        yunyang: { pitch: 0.82, warmth: 5.5, presence: 3.0, presenceFreq: 2100, air: 1.5, noise: 0.58, noiseW: 0.72 },
        yunjian: { pitch: 0.78, warmth: 7.0, presence: 1.5, presenceFreq: 1450, air: -2.0, noise: 0.64, noiseW: 0.78 },
        uncle: { pitch: 0.75, warmth: 8.5, presence: -1.0, presenceFreq: 1300, air: -3.5, noise: 0.60, noiseW: 0.74 },
        bilingual: { pitch: 1.03, warmth: 0, presence: 2.0, presenceFreq: 2900, air: 2.0, noise: 0.667, noiseW: 0.8 }
      };
      const timbre = timbreMap[(profile && profile.id) || 'xiaoxiao'] || timbreMap.xiaoxiao;
      const effectivePitch = Math.max(0.74, Math.min(1.18, timbre.pitch * (Number(customPitch) || 1.0)));
      const speed = Math.max(0.7, Math.min(1.5, Number(rate) || 1.05));

      const cacheKey = `${(profile && profile.id) || 'xiaoxiao'}|${effectivePitch.toFixed(2)}|${speed.toFixed(2)}|${clean}`;
      if (this.localNeuralCache.has(cacheKey)) {
        return this.localNeuralCache.get(cacheKey);
      }

      const engine = await this.loadLocalNeuralTTS(onProgress);
      const { ort, config, session } = engine;
      const sampleRate = (config.audio && config.audio.sample_rate) || 16000;
      const noiseScale = timbre.noise || (config.inference && config.inference.noise_scale) || 0.667;
      const baseLenScale = (config.inference && config.inference.length_scale) || 1.0;
      const noiseW = timbre.noiseW || (config.inference && config.inference.noise_w) || 0.8;

      const lengthScale = (baseLenScale / speed) * effectivePitch;

      const chunks = clean.length > 55
        ? (clean.match(/[^。！？!?；;，,]+[。！？!?；;，,]?/g) || [clean]).map(s => s.trim()).filter(Boolean)
        : [clean];

      const pcmList = [];
      let totalLen = 0;

      for (let i = 0; i < chunks.length; i++) {
        const phonemeIds = await this._phonemizePiper(engine, chunks[i]);
        if (!phonemeIds || !phonemeIds.length) continue;

        const bigIds = BigInt64Array.from(phonemeIds.map(id => BigInt(id)));
        const feeds = {
          input: new ort.Tensor('int64', bigIds, [1, bigIds.length]),
          input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(bigIds.length)]), [1]),
          scales: new ort.Tensor('float32', Float32Array.from([noiseScale, lengthScale, noiseW]), [3])
        };
        if (config.speaker_id_map && Object.keys(config.speaker_id_map).length > 0) {
          feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
        }

        const results = await session.run(feeds);
        const outTensor = results.output || results[Object.keys(results)[0]];
        const data = outTensor && outTensor.data ? new Float32Array(outTensor.data) : null;
        if (!data || !data.length) continue;

        pcmList.push(data);
        totalLen += data.length;

        if (i < chunks.length - 1) {
          const pad = new Float32Array(Math.floor(sampleRate * 0.16));
          pcmList.push(pad);
          totalLen += pad.length;
        }
      }

      if (!totalLen) return null;

      const merged = new Float32Array(totalLen);
      let offset = 0;
      pcmList.forEach(arr => {
        merged.set(arr, offset);
        offset += arr.length;
      });

      const audioBuffer = await this._sculptVoiceBuffer(merged, sampleRate, { ...timbre, effectivePitch });
      this.localNeuralCache.set(cacheKey, audioBuffer);
      return audioBuffer;
    }

    /** 将 16-bit Signed Linear PCM Base64 直接转为 AudioBuffer（用于 Gemini 原生 TTS） */
    _pcm16Base64ToAudioBuffer(b64, sampleRate = 24000) {
      const bin = atob(b64);
      const sampleCount = Math.floor(bin.length / 2);
      const float32 = new Float32Array(sampleCount);
      for (let i = 0; i < sampleCount; i++) {
        const lo = bin.charCodeAt(i * 2);
        const hi = bin.charCodeAt(i * 2 + 1);
        let val = (hi << 8) | lo;
        if (val >= 0x8000) val -= 0x10000;
        float32[i] = val / 32768;
      }
      const norm = this._normalizePcm(float32, 0.90);
      const ctx = this.getAudioContext();
      const buf = ctx.createBuffer(1, norm.length, sampleRate);
      buf.copyToChannel(norm, 0);
      return buf;
    }

    /** 将 Base64 WAV/MP3 解码为 AudioBuffer */
    async _base64ToAudioBuffer(b64, mimeType) {
      const mime = String(mimeType || '');
      if (/pcm|l16/i.test(mime)) {
        const m = mime.match(/rate=(\d+)/i);
        return this._pcm16Base64ToAudioBuffer(b64, m ? Number(m[1]) : 24000);
      }
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const ctx = this.getAudioContext();
      return ctx.decodeAudioData(bytes.buffer.slice(0));
    }

    /** 通过絮帧云端后台（Supabase Edge Function）调用真人多音色配音，免填 API Key */
    async synthesizeCloudProxyTTS(text, profile, rate = 1.02) {
      const clean = (text || '').replace(/\*/g, '').trim();
      if (!clean) return null;
      if (!ns.Cloud || !ns.Cloud.enabled) {
        throw new Error('云端配音服务尚未配置，可在「接口配置」填写 Gemini 或硅基流动 Key 直接使用真人配音');
      }
      const voiceName = (profile && profile.geminiVoice) || 'Aoede';
      const qwenVoice = (profile && profile.qwenVoice) || 'Cherry';
      const sfVoice = (profile && profile.cloudVoices && profile.cloudVoices.siliconflow) || '';
      const stylePrompt = (profile && profile.geminiStyle) || '';
      const cacheKey = `proxy|${voiceName}|${qwenVoice}|${clean}`;
      if (this.cloudCache.has(cacheKey)) return this.cloudCache.get(cacheKey);

      const data = await ns.Cloud.invokeAI({
        action: 'tts',
        text: clean,
        voiceName,
        qwenVoice,
        sfVoice,
        stylePrompt,
        rate
      });
      if (!data.audioBase64) throw new Error('云端配音未返回有效音频');
      const decoded = await this._base64ToAudioBuffer(data.audioBase64, data.mimeType || 'audio/wav');
      this.cloudCache.set(cacheKey, decoded);
      return decoded;
    }

    /** 直连 Google Gemini TTS（8 个独立真人声优 + 自然口语语气，彻底去 AI 机械味） */
    async synthesizeGeminiTTS(text, profile, rate, apiConfig) {
      const clean = (text || '').replace(/\*/g, '').trim();
      if (!clean) return null;
      const key = (apiConfig && (apiConfig.geminiKey || apiConfig.ttsKey || '').trim()) || '';
      if (!key) {
        throw new Error('请先点击顶部「接口配置」填写 Google Gemini API Key');
      }

      const voiceName = (apiConfig && apiConfig.ttsVoiceOverride && apiConfig.ttsVoiceOverride.trim()) ||
        (profile && profile.geminiVoice) ||
        'Aoede';
      const stylePrompt = (profile && profile.geminiStyle) || '';
      const primaryModel = (apiConfig && apiConfig.geminiTtsModel && apiConfig.geminiTtsModel.trim()) || 'gemini-3.8-flash-lite-tts';
      const models = Array.from(new Set([primaryModel, 'gemini-3.8-flash-tts', 'gemini-2.5-flash-preview-tts']));

      const cacheKey = `gemini|${primaryModel}|${voiceName}|${clean}`;
      if (this.cloudCache.has(cacheKey)) return this.cloudCache.get(cacheKey);

      const promptText = stylePrompt
        ? `请按以下声音气质，用自然松弛、像真人说话一样的中文直接朗读引号内的正文，不要额外添加任何字词（${stylePrompt}）：\n「${clean}」`
        : clean;

      let lastErr = '';
      for (const model of models) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            contents: [{ parts: [{ text: promptText }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName }
                }
              }
            }
          })
        });
        if (res.status === 404) {
          lastErr = `模型 ${model} 暂不可用`;
          continue;
        }
        if (!res.ok) {
          let errText = '';
          try { errText = await res.text(); } catch (e) { /* ignore */ }
          throw new Error(`Gemini 配音请求失败 (${res.status}): ${errText.slice(0, 150)}`);
        }
        const data = await res.json();
        const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
        const audioPart = parts.find(p => p && p.inlineData && p.inlineData.data);
        if (!audioPart) throw new Error('Gemini 未返回有效音频数据');
        const mime = audioPart.inlineData.mimeType || 'audio/L16;rate=24000';
        const decoded = await this._base64ToAudioBuffer(audioPart.inlineData.data, mime);
        this.cloudCache.set(cacheKey, decoded);
        return decoded;
      }
      throw new Error(lastErr || '没有可用的 Gemini 配音模型');
    }

    /** 云端 AI TTS 合成，返回 AudioBuffer（支持云端托管 / Gemini 真人声 / 硅基流动 CosyVoice2 / 微软 Azure / OpenAI） */
    async synthesizeCloudTTS(text, profile, rate, apiConfig) {
      const clean = (text || '').replace(/\*/g, '').trim();
      if (!clean) return null;

      const provider = (apiConfig && apiConfig.ttsProvider) || 'gemini';
      if (provider === 'cloud-proxy' || (!apiConfig?.ttsKey && !apiConfig?.geminiKey && ns.Cloud && ns.Cloud.enabled)) {
        return this.synthesizeCloudProxyTTS(clean, profile, rate);
      }
      if (provider === 'gemini') {
        return this.synthesizeGeminiTTS(clean, profile, rate, apiConfig);
      }
      if (!apiConfig || !apiConfig.ttsKey) {
        throw new Error('请先点击顶部「接口配置」填写云端配音 API Key');
      }

      const endpoint = (apiConfig.ttsEndpoint || '').trim();
      const model = (apiConfig.ttsModel || '').trim();
      const voiceId = (apiConfig.ttsVoiceOverride || '').trim() ||
        (profile && profile.cloudVoices && profile.cloudVoices[provider]) ||
        'alloy';

      const cacheKey = JSON.stringify([provider, endpoint, model, voiceId, rate, clean]);
      if (this.cloudCache.has(cacheKey)) {
        return this.cloudCache.get(cacheKey);
      }

      let arrayBuf;
      if (provider === 'azure') {
        const region = model || 'eastasia';
        const url = endpoint || `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`;
        const ratePct = Math.round((rate - 1) * 100);
        const rateStr = (ratePct >= 0 ? '+' : '') + ratePct + '%';
        const escaped = clean
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
        const ssml =
          `<speak version='1.0' xml:lang='${(profile && profile.lang) || 'zh-CN'}'>` +
          `<voice name='${voiceId}'><prosody rate='${rateStr}'>${escaped}</prosody></voice></speak>`;

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Ocp-Apim-Subscription-Key': apiConfig.ttsKey,
            'Content-Type': 'application/ssml+xml',
            'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3'
          },
          body: ssml
        });
        if (!res.ok) {
          throw new Error(`Azure TTS 请求失败 (${res.status}): ${await res.text()}`);
        }
        arrayBuf = await res.arrayBuffer();
      } else {
        const defaultUrl = provider === 'openai'
          ? 'https://api.openai.com/v1/audio/speech'
          : provider === 'antdigital'
            ? 'https://maas-api.antdigital.com/v1/audio/speech'
            : 'https://api.siliconflow.cn/v1/audio/speech';
        const defaultModel = provider === 'openai'
          ? 'tts-1'
          : provider === 'antdigital'
            ? 'qwen-audio-3.1-tts-next'
            : 'FunAudioLLM/CosyVoice2-0.5B';

        const url = endpoint || defaultUrl;
        const payload = {
          model: model || defaultModel,
          input: clean,
          voice: voiceId,
          speed: Math.max(0.5, Math.min(2.0, rate || 1.0)),
          response_format: 'mp3'
        };

        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${apiConfig.ttsKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          let errText = '';
          try { errText = await res.text(); } catch (e) { /* ignore */ }
          throw new Error(`云端 TTS 请求失败 (${res.status}): ${errText.slice(0, 140)}`);
        }
        arrayBuf = await res.arrayBuffer();
      }

      const ctx = this.getAudioContext();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      this.cloudCache.set(cacheKey, decoded);
      return decoded;
    }

    /** 播放单个 AudioBuffer（用于试听云端音色或单镜预览） */
    playBuffer(buffer, volume = 1.0) {
      if (!buffer) return null;
      const ctx = this.getAudioContext();
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buffer;
      gain.gain.value = volume;
      src.connect(gain);
      gain.connect(ctx.destination);
      src.start();
      return src;
    }

    /** 解析用户上传的音频文件（人声或 BGM） */
    async decodeAudioFile(file) {
      const arr = await file.arrayBuffer();
      const ctx = this.getAudioContext();
      return ctx.decodeAudioData(arr);
    }

    async loadCustomVoiceFile(file) {
      const buf = await this.decodeAudioFile(file);
      if (this.customVoiceUrl) URL.revokeObjectURL(this.customVoiceUrl);
      this.customVoiceBuffer = buf;
      this.customVoiceUrl = URL.createObjectURL(file);
      return { buffer: buf, url: this.customVoiceUrl, duration: buf.duration };
    }

    async loadCustomBgmFile(file) {
      const buf = await this.decodeAudioFile(file);
      this.customBgmBuffer = buf;
      this.customBgmName = file.name;
      return { buffer: buf, name: file.name, duration: buf.duration };
    }

    clearCustomVoice() {
      if (this.customVoiceUrl) URL.revokeObjectURL(this.customVoiceUrl);
      this.customVoiceBuffer = null;
      this.customVoiceUrl = null;
    }

    /** 麦克风录音控制 */
    async startMicRecording() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('当前浏览器不支持麦克风录音');
      }
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.micChunks = [];
      this.micRecorder = new MediaRecorder(this.micStream);
      this.micRecorder.ondataavailable = e => {
        if (e.data && e.data.size > 0) this.micChunks.push(e.data);
      };
      this.micRecorder.start();
    }

    stopMicRecording() {
      return new Promise((resolve, reject) => {
        if (!this.micRecorder) return reject(new Error('未在录音'));
        this.micRecorder.onstop = async () => {
          try {
            const blob = new Blob(this.micChunks, { type: this.micRecorder.mimeType || 'audio/webm' });
            if (this.micStream) {
              this.micStream.getTracks().forEach(t => t.stop());
              this.micStream = null;
            }
            const arr = await blob.arrayBuffer();
            const ctx = this.getAudioContext();
            const buf = await ctx.decodeAudioData(arr);
            if (this.customVoiceUrl) URL.revokeObjectURL(this.customVoiceUrl);
            this.customVoiceBuffer = buf;
            this.customVoiceUrl = URL.createObjectURL(blob);
            this.micRecorder = null;
            resolve({ buffer: buf, url: this.customVoiceUrl, duration: buf.duration });
          } catch (err) {
            reject(err);
          }
        };
        this.micRecorder.stop();
      });
    }

    /* ======================================================================
       纯 Web Audio API 免版权专业 BGM 合成引擎（零外链，100% 可写入导出视频）
       ====================================================================== */

    /**
     * 在指定 AudioContext 上调度 BGM 到目标节点
     * 返回 stop() 清理句柄
     */
    scheduleBGM(ctx, destNode, presetId, startTime, durationSec, volume = 0.35, ducking = true, hasVoice = false) {
      const activeNodes = [];
      const stopAll = () => {
        activeNodes.forEach(n => {
          try { if (typeof n.stop === 'function') n.stop(); } catch (e) { /* ignore */ }
          try { if (typeof n.disconnect === 'function') n.disconnect(); } catch (e) { /* ignore */ }
        });
        activeNodes.length = 0;
      };

      if (presetId === 'none' || volume <= 0.001 || durationSec <= 0) {
        return { stop: stopAll };
      }

      const masterGain = ctx.createGain();
      const targetVol = volume * (ducking && hasVoice ? 0.22 : 0.85);

      // 淡入 & 淡出
      const fadeIn = Math.min(0.6, durationSec * 0.15);
      const fadeOut = Math.min(1.0, durationSec * 0.2);
      masterGain.gain.setValueAtTime(0.0001, startTime);
      masterGain.gain.linearRampToValueAtTime(targetVol, startTime + fadeIn);
      masterGain.gain.setValueAtTime(targetVol, Math.max(startTime + fadeIn, startTime + durationSec - fadeOut));
      masterGain.gain.linearRampToValueAtTime(0.0001, startTime + durationSec);
      masterGain.connect(destNode);
      activeNodes.push(masterGain);

      // 如果用户上传了自定义本地 BGM 且选中了 'custom-bgm'
      if (presetId === 'custom-bgm' && this.customBgmBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = this.customBgmBuffer;
        src.loop = true;
        src.connect(masterGain);
        src.start(startTime);
        src.stop(startTime + durationSec + 0.05);
        activeNodes.push(src);
        return { stop: stopAll };
      }

      const preset = ns.TEMPLATES.BGM_PRESETS.find(b => b.id === presetId);
      if (!preset || !preset.chords) return { stop: stopAll };

      // 主低通滤波器让合成器听感温暖柔和
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = preset.beat === 'pulse' || preset.beat === 'epic' ? 1900 : 1450;
      filter.Q.value = 0.8;
      filter.connect(masterGain);
      activeNodes.push(filter);

      const beatSec = 60 / preset.bpm;
      const barSec = beatSec * 4;
      const totalBars = Math.ceil(durationSec / barSec);

      // 预生成轻柔噪声缓冲（用于柔和沙锤/踩镲）
      const noiseLen = Math.floor(ctx.sampleRate * 0.06);
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const nd = noiseBuf.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        nd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (noiseLen * 0.35));
      }

      for (let bar = 0; bar < totalBars; bar++) {
        const barStart = startTime + bar * barSec;
        if (barStart >= startTime + durationSec) break;
        const chord = preset.chords[bar % preset.chords.length];
        const barEnd = Math.min(barStart + barSec, startTime + durationSec);

        // 1. 温暖和弦垫音 (Pad / Electric Piano)
        chord.forEach((freq, noteIdx) => {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = preset.wave === 'sawtooth' && noteIdx > 0 ? 'triangle' : preset.wave;
          osc.frequency.setValueAtTime(freq, barStart);

          const noteGain = preset.wave === 'sawtooth' ? 0.065 : 0.11;
          g.gain.setValueAtTime(0.0001, barStart);
          g.gain.linearRampToValueAtTime(noteGain, barStart + 0.08);
          g.gain.exponentialRampToValueAtTime(noteGain * 0.45, Math.max(barStart + 0.12, barEnd - 0.06));
          g.gain.linearRampToValueAtTime(0.0001, barEnd);

          osc.connect(g);
          g.connect(filter);
          osc.start(barStart);
          osc.stop(barEnd + 0.02);
          activeNodes.push(osc, g);
        });

        // 2. 低音根音 Bass
        const bassOsc = ctx.createOscillator();
        const bassGain = ctx.createGain();
        bassOsc.type = 'sine';
        bassOsc.frequency.setValueAtTime(chord[0] / 2, barStart);
        bassGain.gain.setValueAtTime(0.0001, barStart);
        bassGain.gain.linearRampToValueAtTime(0.22, barStart + 0.05);
        bassGain.gain.exponentialRampToValueAtTime(0.08, Math.max(barStart + 0.1, barEnd - 0.05));
        bassGain.gain.linearRampToValueAtTime(0.0001, barEnd);
        bassOsc.connect(bassGain);
        bassGain.connect(masterGain);
        bassOsc.start(barStart);
        bassOsc.stop(barEnd + 0.02);
        activeNodes.push(bassOsc, bassGain);

        // 3. 旋律分解音色 (Arp / Pluck)
        const stepCount = preset.beat === 'soft' || preset.beat === 'zen' ? 4 : 8;
        const stepSec = barSec / stepCount;
        for (let s = 0; s < stepCount; s++) {
          const t = barStart + s * stepSec;
          if (t >= startTime + durationSec) break;
          // 留白呼吸感
          if ((preset.beat === 'lofi' || preset.beat === 'zen') && s % 3 === 2) continue;

          const melFreq = preset.melody[(bar * stepCount + s) % preset.melody.length];
          const mOsc = ctx.createOscillator();
          const mGain = ctx.createGain();
          mOsc.type = preset.beat === 'zen' ? 'sine' : 'triangle';
          mOsc.frequency.setValueAtTime(melFreq, t);
          const dur = Math.min(stepSec * 0.85, startTime + durationSec - t);
          mGain.gain.setValueAtTime(0.0001, t);
          mGain.gain.linearRampToValueAtTime(0.085, t + 0.018);
          mGain.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(0.06, dur));

          mOsc.connect(mGain);
          mGain.connect(filter);
          mOsc.start(t);
          mOsc.stop(t + dur + 0.02);
          activeNodes.push(mOsc, mGain);
        }

        // 4. 轻柔节奏打击乐 (Pop / Pulse / Epic / Lo-Fi)
        if (preset.beat !== 'soft' && preset.beat !== 'zen') {
          for (let b = 0; b < 4; b++) {
            const bt = barStart + b * beatSec;
            if (bt >= startTime + durationSec) break;

            // 底鼓 Kick (第 1, 3 拍)
            if (b === 0 || b === 2 || (preset.beat === 'epic' && b === 3)) {
              const kOsc = ctx.createOscillator();
              const kGain = ctx.createGain();
              kOsc.type = 'sine';
              kOsc.frequency.setValueAtTime(125, bt);
              kOsc.frequency.exponentialRampToValueAtTime(42, bt + 0.11);
              kGain.gain.setValueAtTime(preset.beat === 'epic' ? 0.28 : 0.2, bt);
              kGain.gain.exponentialRampToValueAtTime(0.0001, bt + 0.14);
              kOsc.connect(kGain);
              kGain.connect(masterGain);
              kOsc.start(bt);
              kOsc.stop(bt + 0.15);
              activeNodes.push(kOsc, kGain);
            }

            // 柔和踩镲/拍手 (第 2, 4 拍及半拍)
            if (b === 1 || b === 3 || preset.beat === 'pop' || preset.beat === 'pulse') {
              const nSrc = ctx.createBufferSource();
              const hp = ctx.createBiquadFilter();
              const nGain = ctx.createGain();
              nSrc.buffer = noiseBuf;
              hp.type = 'highpass';
              hp.frequency.value = b === 1 || b === 3 ? 2800 : 6200;
              nGain.gain.value = b === 1 || b === 3 ? 0.085 : 0.04;
              nSrc.connect(hp);
              hp.connect(nGain);
              nGain.connect(masterGain);
              nSrc.start(bt);
              activeNodes.push(nSrc, hp, nGain);
            }
          }
        }
      }

      return { stop: stopAll };
    }

    /** 试听 BGM（10秒预览） */
    togglePreviewBGM(presetId, volume, onStateChange) {
      if (this.isPreviewingBgm) {
        this.stopPreviewBGM();
        if (onStateChange) onStateChange(false);
        return;
      }
      if (presetId === 'none') return;

      const ctx = this.getAudioContext();
      this.isPreviewingBgm = true;
      const handle = this.scheduleBGM(ctx, ctx.destination, presetId, ctx.currentTime + 0.05, 10, volume, false, false);
      this.bgmPreviewNodes = [handle];
      if (onStateChange) onStateChange(true);

      this.bgmPreviewTimer = setTimeout(() => {
        this.stopPreviewBGM();
        if (onStateChange) onStateChange(false);
      }, 10200);
    }

    stopPreviewBGM() {
      if (this.bgmPreviewTimer) {
        clearTimeout(this.bgmPreviewTimer);
        this.bgmPreviewTimer = null;
      }
      this.bgmPreviewNodes.forEach(h => {
        try { h.stop(); } catch (e) { /* ignore */ }
      });
      this.bgmPreviewNodes = [];
      this.isPreviewingBgm = false;
    }
  }

  ns.AudioEngine = AudioEngine;
})(window.MCP);
