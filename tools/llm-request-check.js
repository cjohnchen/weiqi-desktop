/* 校验 LLM 请求构造：node tools/llm-request-check.js */
'use strict';
const assert = require('assert');
const r = require('../lib/llm-request');

// 默认地址/模型
assert.strictEqual(r.DEFAULT_BASE_URL, 'https://api.deepseek.com');
assert.strictEqual(r.DEFAULT_MODEL, 'deepseek-flash');
assert.strictEqual(r.normalizeChatUrl(''), 'https://api.deepseek.com/chat/completions');
assert.strictEqual(r.normalizeChatUrl('https://api.deepseek.com/'), 'https://api.deepseek.com/chat/completions');
assert.strictEqual(r.normalizeChatUrl('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
assert.strictEqual(r.normalizeChatUrl('https://api.deepseek.com/chat/completions'), 'https://api.deepseek.com/chat/completions');

// DeepSeek：默认模型 + 关闭思考模式；温度与流式保留
const ds = r.buildChatBody({ baseUrl: 'https://api.deepseek.com', messages: [{ role: 'user', content: 'hi' }], stream: true, maxTokens: 900 });
assert.strictEqual(ds.model, 'deepseek-flash');
assert.deepStrictEqual(ds.thinking, { type: 'disabled' });
assert.strictEqual(ds.stream, true);
assert.strictEqual(ds.max_tokens, 900);
assert.strictEqual(ds.messages.length, 1);

// 自定义模型仍关闭思考（同一域名）
const ds2 = r.buildChatBody({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', messages: [] });
assert.strictEqual(ds2.model, 'deepseek-v4-pro');
assert.deepStrictEqual(ds2.thinking, { type: 'disabled' });

// 其他 OpenAI 兼容服务不加 thinking 字段
const other = r.buildChatBody({ baseUrl: 'https://example.com/v1', model: 'gpt-4o-mini', messages: [] });
assert.strictEqual(other.thinking, undefined);
assert.strictEqual(other.model, 'gpt-4o-mini');

// 测试连接用非流式小请求
const testBody = r.buildChatBody({ baseUrl: 'https://api.deepseek.com', messages: [{ role: 'user', content: 'ping' }], stream: false, temperature: 0, maxTokens: 16 });
assert.strictEqual(testBody.stream, false);
assert.strictEqual(testBody.temperature, 0);
assert.strictEqual(testBody.max_tokens, 16);
assert.deepStrictEqual(testBody.thinking, { type: 'disabled' });

console.log('llm-request-check PASS: 默认 deepseek-flash @ https://api.deepseek.com，DeepSeek 请求带 thinking.disabled，其他服务不带');
