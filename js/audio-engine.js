/* ==========================================================================
   秒成片 · 音频与配音引擎
   支持：浏览器原生中文神经网络语音、云端 AI TTS API、麦克风自录/上传人声、
   6种 Web Audio 免版权实时合成 BGM + 自定义本地音乐 + 智能人声闪避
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

    /** 根据音色卡片自动匹配最合适的浏览器本地语音 */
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

      const keywords = (profile && profile.matchKeywords) || ['zh-cn'];
      for (const kw of keywords) {
        const low = kw.toLowerCase();
        // 优先匹配 Online / Natural 神经网络音色
        const natural = this.systemVoices.find(
          v => (v.name.toLowerCase().includes(low) || v.lang.toLowerCase().includes(low)) &&
               /natural|online|neural/i.test(v.name)
        );
        if (natural) return natural;

        const normal = this.systemVoices.find(
          v => v.name.toLowerCase().includes(low) || v.lang.toLowerCase().includes(low)
        );
        if (normal) return normal;
      }

      const targetLang = (profile && profile.lang) || 'zh-CN';
      const byLang = this.systemVoices.find(v => v.lang.toLowerCase().startsWith(targetLang.slice(0, 2).toLowerCase()));
      return byLang || this.systemVoices[0];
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

    /** 云端 AI TTS 合成，返回 AudioBuffer */
    async synthesizeCloudTTS(text, profile, rate, apiConfig) {
      const clean = (text || '').replace(/\*/g, '').trim();
      if (!clean) return null;
      if (!apiConfig || !apiConfig.ttsKey) {
        throw new Error('请先点击顶部「AI 引擎」填写云端 TTS API Key');
      }

      const provider = apiConfig.ttsProvider || 'siliconflow';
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
          : 'https://api.siliconflow.cn/v1/audio/speech';
        const defaultModel = provider === 'openai'
          ? 'tts-1'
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
      const targetVol = volume * (ducking && hasVoice ? 0.55 : 0.9);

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
