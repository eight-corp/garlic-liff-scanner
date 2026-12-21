import nodemailer from 'npm:nodemailer@10.6.8'
import { Webhook } from 'npm:standardwebhooks@1.0.0'
import { authMessages } from './messages.mjs'

Deno.serve(async request => {
  if(request.method!=='POST')return Response.json({error:'Method not allowed'},{status:405})
  const secret=Deno.env.get('BUSINESS_AUTH_MAIL_HOOK_SECRET')
  const user=Deno.env.get('BUSINESS_OTP_SMTP_USER')||Deno.env.get('BUSINESS_OTP_USER')
  const pass=Deno.env.get('BUSINESS_OTP_SMTP_PASSWORD')
  const from=Deno.env.get('BUSINESS_OTP_SMTP_FROM')
  const url=Deno.env.get('SUPABASE_URL')
  if(!secret||!user||!pass||!from||!url)return Response.json({error:'Email delivery is not configured'},{status:503})
  let payload
  try {
    const webhook=new Webhook(secret.replace(/^v1,whsec_/,''))
    payload=webhook.verify(await request.text(),Object.fromEntries(request.headers))
  } catch {
    return Response.json({error:'Invalid webhook signature'},{status:401})
  }
  try {
    const messages=authMessages(payload,url)
    const transport=nodemailer.createTransport({host:'mail.asahi-net.or.jp',port:465,secure:true,auth:{user,pass},connectionTimeout:4000,greetingTimeout:4000,socketTimeout:4000})
    try {
      for(const message of messages){
        await transport.sendMail({...message,from:{name:'株式会社エイト',address:from},disableFileAccess:true,disableUrlAccess:true})
      }
      console.log('Authentication email sent in text/plain format',payload.email_data.email_action_type)
    } finally {transport.close()}
    return Response.json({})
  } catch {
    return Response.json({error:{http_code:502,message:'認証メールを送信できませんでした。'}},{status:502})
  }
})
