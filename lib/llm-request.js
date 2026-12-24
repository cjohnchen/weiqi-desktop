/*
 * LLM 请求构造（主进程用，也可在 Node 里单独校验）。
 * 默认对接 DeepSeek 最新 Flash（deepseek-flash @ https://api.deepseek.com）。
 */
'use strict';

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';

function normalizeChatUrl(base) {
  let b = String(base || '').trim();
  if (!b) b = DEFAULT_BASE_URL;
  b = b.replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(b)) return b;
  return b + '/chat/completions';
}

function isDeepSeekHost(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'api.deepseek.com' || host.endsWith('.deepseek.com');
  } catch (e) {
    return false;
  }
}

/**
 * 构造 /chat/completions 请求体。
 * DeepSeek 官方 API 默认开启思考模式（thinking），讲棋需要直接、快速出正文，所以对 deepseek.com 域名
 * 显式传 thinking:{type:'disabled'}；其他 OpenAI 兼容服务不加这个字段，避免不认识的参数导致 400。
 */
function buildChatBody(args) {
  const { url, baseUrl, model, messages, temperature, maxTokens, stream } = args || {};
  const body = {
    model: String(model || '').trim() || DEFAULT_MODEL,
    messages: messages || [],
    temperature: temperature != null ? temperature : 0.4,
    stream: !!stream
  };
  if (maxTokens) body.max_tokens = maxTokens;
  const chatUrl = url || normalizeChatUrl(baseUrl);
  if (isDeepSeekHost(chatUrl)) {
    body.thinking = { type: 'disabled' };
  }
  return body;
}

module.exports = { DEFAULT_BASE_URL, DEFAULT_MODEL, normalizeChatUrl, isDeepSeekHost, buildChatBody };
