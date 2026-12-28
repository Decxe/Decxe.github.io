/* ==========================================================================
   絮帧 · 云端后台配置（Supabase）
   url / anonKey 属于可公开的前端标识（数据由行级安全策略 RLS 保护），
   Gemini 等 AI 密钥只保存在 Supabase Edge Function 的服务端环境变量里，绝不出现在前端。
   留空时网站自动退回「本机账号」模式。
   ========================================================================== */
window.XUZHEN_CLOUD = {
  url: '',
  anonKey: '',
  // Edge Function 名称
  aiFunction: 'xuzhen-ai',
  // 强制 Edge Function 在新加坡执行（Gemini 支持该地区，且中国大陆访问较快）
  functionRegion: 'ap-southeast-1',
  // 用户名注册时映射的内部邮箱域（仅作账号标识，不会发送邮件）
  accountEmailDomain: 'users.xuzhen.app'
};
