import { createClient } from 'npm:@supabase/supabase-js@2.112.4'

const siteOrigin = 'https://eight-corp.github.io'
const redirectTo = `${siteOrigin}/garlic-liff-scanner/menu.html`

Deno.serve(async request => {
  const headers = {
    'Access-Control-Allow-Origin': siteOrigin,
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-business-session',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  }
  const respond = (body: object, status = 200) => Response.json(body, { status, headers })
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST' || request.headers.get('origin') !== siteOrigin) return respond({ error: 'この操作はユーザー管理から行ってください。' }, 403)
  const session = request.headers.get('x-business-session') ?? ''
  if (!/^[a-f0-9]{64}$/i.test(session)) return respond({ error: '全体管理者としてログインしてください。' }, 401)
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) return respond({ error: '認証サービスの設定を確認してください。' }, 503)

  try {
    const { action, workerId } = await request.json() as { action?: unknown; workerId?: unknown }
    if ((action !== 'invite' && action !== 'reset') || typeof workerId !== 'string' || !workerId || workerId.length > 120) {
      return respond({ error: '操作または対象ユーザーが不正です。' }, 400)
    }
    const admin = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'x-business-session': session } },
    })
    const target = await admin.rpc('business_mfa_admin_target', { p_worker_id: workerId, p_action: action })
    if (target.error) {
      return respond({ error: target.error.message }, target.error.code === '42501' ? 403 : 400)
    }
    let authUserId: string = target.data.authUserId
    if (action === 'invite') {
      const invite = await admin.auth.admin.inviteUserByEmail(target.data.email, { redirectTo })
      if (invite.error || !invite.data.user) return respond({ error: '招待メールを送信できませんでした。登録メールアドレスと配信設定を確認してください。' }, 502)
      authUserId = invite.data.user.id
    } else {
      const factors = await admin.auth.admin.mfa.listFactors({ userId: authUserId })
      if (factors.error) return respond({ error: '認証アプリを取得できませんでした。リセットを再試行してください。' }, 502)
      for (const factor of factors.data.factors.filter(factor => factor.factor_type === 'totp')) {
        const removed = await admin.auth.admin.mfa.deleteFactor({ userId: authUserId, id: factor.id })
        if (removed.error) return respond({ error: '認証アプリを削除できませんでした。リセットを再試行してください。' }, 502)
      }
    }
    const result = await admin.rpc('business_mfa_admin_complete', {
      p_worker_id: workerId, p_action: action, p_auth_user_id: authUserId,
    })
    if (result.error) return respond({ error: result.error.message }, 409)
    return respond({ ok: true })
  } catch {
    return respond({ error: '認証操作を完了できませんでした。' }, 500)
  }
})
