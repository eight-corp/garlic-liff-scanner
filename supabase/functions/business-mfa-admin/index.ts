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
    const { action, workerId, expectedEmail } = await request.json() as { action?: unknown; workerId?: unknown; expectedEmail?: unknown }
    if ((action !== 'invite' && action !== 'email_change' && action !== 'reset') || typeof workerId !== 'string' || !workerId || workerId.length > 120) {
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
    let mailType: 'invite' | 'recovery' | null = null
    if (action !== 'reset') {
      const email: string = target.data.email
      if (typeof expectedEmail !== 'string' || expectedEmail.trim().toLowerCase() !== email) {
        return respond({ error: '宛先が変更されました。再読み込みしてメールアドレスを確認してください。' }, 409)
      }
      const lookup = authUserId ? await admin.auth.admin.getUserById(authUserId) : null
      if (lookup && (lookup.error || lookup.data.user?.email?.toLowerCase() !== email)) {
        return respond({ error: '登録メールアドレスと認証アカウントが一致しません。' }, 409)
      }
      if (lookup?.data.user?.email_confirmed_at) {
        const recovery = await admin.auth.resetPasswordForEmail(email, { redirectTo })
        if (recovery.error) return respond({ error: '再設定メールを送信できませんでした。配信設定を確認し、時間をおいて再試行してください。' }, 502)
        mailType = 'recovery'
      } else {
        const invite = await admin.auth.admin.inviteUserByEmail(email, { redirectTo })
        if (invite.error || !invite.data.user) {
          if (invite.error?.code === 'email_exists') {
            return respond({ error: 'このメールアドレスはすでに別の認証アカウントで確認されています。' }, 409)
          }
          return respond({ error: '招待メールを送信できませんでした。登録メールアドレスと配信設定を確認し、時間をおいて再試行してください。' }, 502)
        }
        if (authUserId && authUserId !== invite.data.user.id) {
          return respond({ error: '認証アカウントが変更されました。再読み込みしてください。' }, 409)
        }
        authUserId = invite.data.user.id
        mailType = 'invite'
      }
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
    return respond({ ok: true, mailType })
  } catch {
    return respond({ error: '認証操作を完了できませんでした。' }, 500)
  }
})
