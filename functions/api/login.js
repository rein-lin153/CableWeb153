import { signAuthToken } from './_lib/crud.js';

/**
 * B·W CABLE — Admin Login API
 * Cloudflare Pages Function: POST /api/login
 * Validates password against env.ADMIN_PASSWORD and issues an HMAC-signed token
 */
export async function onRequestPost(context) {
  const { request, env } = context;

  try {
    const rawEnvPw = env.ADMIN_PASSWORD;
    const adminPassword = (typeof rawEnvPw === 'string') ? rawEnvPw.trim() : '';

    if (!adminPassword) {
      return new Response(JSON.stringify({
        success: false,
        message: '服务器未配置 ADMIN_PASSWORD 环境变量，请在 Cloudflare Pages 控制台设置'
      }), {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      });
    }

    const body = await request.json();
    const { password } = body || {};

    if (!password) {
      return new Response(JSON.stringify({ success: false, message: '请输入管理员密码 (Password required)' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      });
    }

    if (password !== adminPassword) {
      return new Response(JSON.stringify({ success: false, message: '密码错误，请重试 (Invalid password)' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
      });
    }

    const token = await signAuthToken(env);
    return new Response(JSON.stringify({
      success: true,
      token
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, message: '请求格式无效 (Invalid request format)' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}