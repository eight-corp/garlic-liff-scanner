import { createClient } from 'npm:@supabase/supabase-js@2.112.4'
import nodemailer from 'npm:nodemailer@10.6.8'

const siteOrigin = 'https://eight-corp.github.io'

Deno.serve(async request => {
  const headers = {
    'Access-Control-Allow-Origin': siteOrigin,
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-business-session',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
  }
  const respond = (body: object, status = 200) => Response.json(body, { status, headers })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST' || request.headers.get('origin') !== siteOrigin) return respond({ error: '業務メニューから認証してください。' }, 403)
  const url = Deno.env.get('SUPABASE_URL')
  const publicKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !publicKey || !serviceKey) return respond({ error: '認証サービスの設定を確認してください。' }, 503)
  try {
    const { action, challenge, code, app } = await request.json()
    if (typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) {
      return respond({ error: '認証コードを確認してください。' }, 400)
    }
    const authClient = createClient(url, publicKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'x-business-session': request.headers.get('x-business-session') ?? '' } },
    })
    if (action === 'send') {
      const user = Deno.env.get('BUSINESS_OTP_SMTP_USER') || Deno.env.get('BUSINESS_OTP_USER')
      const pass = Deno.env.get('BUSINESS_OTP_SMTP_PASSWORD')
      const from = Deno.env.get('BUSINESS_OTP_SMTP_FROM')
      if (!user || !pass || !from) return respond({ error: '認証メールの送信設定を確認してください。' }, 503)
      const authorization = request.headers.get('authorization') || ''
      if (!authorization.startsWith('Bearer ')) return respond({ error: 'ログインし直してください。' }, 403)
      const claims = await authClient.auth.getClaims(authorization.slice(7))
      const authUserId = claims.data?.claims.sub
      const passwordSession = claims.data?.claims.session_id
      if (claims.error || typeof authUserId !== 'string' || typeof passwordSession !== 'string') {
        return respond({ error: 'ログインし直してください。' }, 403)
      }
      const target = await admin.rpc('business_email_mfa_send_target', {
        p_challenge: challenge, p_auth_user: authUserId, p_password_session: passwordSession,
      })
      if (target.error) return respond({ error: target.error.message }, 403)
      const generated = await admin.auth.admin.generateLink({ type: 'magiclink', email: target.data.email })
      const otp = generated.data.properties?.email_otp
      if (generated.error || generated.data.user?.id !== target.data.authUserId || typeof otp !== 'string' || !/^\d{6,8}$/.test(otp)) {
        return respond({ error: '認証コードを発行できませんでした。' }, 502)
      }
      const transport = nodemailer.createTransport({
        host: 'mail.asahi-net.or.jp', port: 465, secure: true,
        auth: { user, pass }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000,
      })
      try {
        await transport.sendMail({
          from: { name: '株式会社エイト', address: from }, to: target.data.email,
          subject: '業務メニューの認証コード',
          text: `業務メニューの認証コードは「${otp}」です。\n\n5分以内にログイン画面へ入力してください。\n認証コードを他の方に知らせないでください。\nログインを行っていない場合は、このメールを破棄してください。`,
          disableFileAccess: true, disableUrlAccess: true,
        })
      } finally {
        transport.close()
      }
      return respond({ ok: true })
    }
    if (action !== undefined || typeof code !== 'string' || !/^\d{6,8}$/.test(code) || (app !== 'menu' && app !== 'management')) {
      return respond({ error: '認証コードを確認してください。' }, 400)
    }
    const target = await admin.rpc('business_email_mfa_target', { p_challenge: challenge })
    if (target.error) return respond({ error: target.error.message }, 403)
    const result = await authClient.auth.verifyOtp({ email: target.data.email, token: code, type: 'email' })
    if (result.error || !result.data.session || result.data.user?.id !== target.data.authUserId) return respond({ error: 'メールの認証コードを確認してください。' }, 400)
    const claims = await authClient.auth.getClaims(result.data.session.access_token)
    const sessionId = claims.data?.claims.session_id
    if (claims.error || typeof sessionId !== 'string' || claims.data?.claims.sub !== target.data.authUserId) return respond({ error: 'メール認証を確認できませんでした。' }, 403)
    const exchange = await admin.rpc('business_email_mfa_exchange', {
      p_challenge: challenge, p_auth_user: target.data.authUserId, p_email_session: sessionId, p_app_id: app,
    })
    if (exchange.error) return respond({ error: exchange.error.message }, 403)
    return respond(exchange.data)
  } catch {
    return respond({ error: 'メール認証を完了できませんでした。' }, 500)
  }
})
