/* ==========================================================================
   絮帧 · 云端后台配置（Supabase 新加坡节点）
   url / anonKey 为官方设计的可公开前端标识（数据由行级安全策略 RLS 严格保护），
   蚂蚁数科 / Gemini 等私密 API Key 只保存在 Supabase Edge Function Secrets 中，绝不出现在前端。
   ========================================================================== */
window.XUZHEN_CLOUD = {
  url: 'https://eojimltsafidlgoplwuy.supabase.co',
  anonKey: 'sb_publishable_5GRgfi5xPeJexOgpK3apUA_veGaMx8w',
  // Edge Function 名称
  aiFunction: 'xuzhen-ai',
  // 实时访问统计与可视化大屏 Edge Function
  analyticsFunction: 'xuzhen-analytics',
  // 在新加坡节点就近执行，兼顾中国大陆延迟与海外多模型访问
  functionRegion: 'ap-southeast-1',
  // 用户名注册时映射的内部邮箱域（已关闭邮箱验证，无需收邮件）
  accountEmailDomain: 'users.xuzhen.app',
  // 是否开放新用户注册（false 时仅允许已注册账号登录，配合 Supabase 服务端同步关闭注册）
  allowSignup: false
};
