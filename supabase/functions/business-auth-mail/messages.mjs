const notificationLabels = {
  password_changed_notification: 'パスワードが変更されました',
  email_changed_notification: 'メールアドレスが変更されました',
  phone_changed_notification: '電話番号が変更されました',
  identity_linked_notification: 'ログイン方法が追加されました',
  identity_unlinked_notification: 'ログイン方法が解除されました',
  mfa_factor_enrolled_notification: '二次認証が登録されました',
  mfa_factor_unenrolled_notification: '二次認証が解除されました',
};

export function authMessages({user,email_data:data},supabaseUrl) {
  const type=data.email_action_type;
  const codeMessage=token=>{
    if(!/^\d{6,8}$/.test(token)) throw new Error('Invalid authentication code');
    return {to:user.email,subject:'業務メニューの認証コード',text:`業務メニューの認証コードは「${token}」です。\n\n5分以内にログイン画面へ入力してください。\n認証コードを他の方に知らせないでください。\nログインを行っていない場合は、このメールを破棄してください。`};
  };
  const link=tokenHash=>{
    if(!tokenHash)throw new Error('Missing confirmation token');
    const url=new URL('/auth/v1/verify',supabaseUrl);
    url.searchParams.set('token',tokenHash);
    url.searchParams.set('type',type);
    url.searchParams.set('redirect_to',data.redirect_to||data.site_url);
    return url.toString();
  };
  const linkMessage=(to,subject,description,tokenHash)=>({to,subject,text:`${description}\n\n${link(tokenHash)}\n\n心当たりがない場合は、このメールを破棄してください。`});
  if(type==='magiclink'||type==='email'||type==='reauthentication')return [codeMessage(data.token)];
  if(type==='invite')return [linkMessage(user.email,"You've been invited",'業務メニューへの招待です。次のURL（Accept invitation）からパスワードを設定してください。',data.token_hash)];
  if(type==='recovery')return [linkMessage(user.email,'Reset your password','業務メニューのパスワードを再設定するには、次のURLを開いてください。',data.token_hash)];
  if(type==='signup')return [linkMessage(user.email,'Confirm your email address','登録するメールアドレスを確認するため、次のURLを開いてください。',data.token_hash)];
  if(type==='email_change'){
    const messages=[];
    if(data.token_hash_new)messages.push(linkMessage(user.email,'Confirm your new email address','現在のメールアドレスでメール変更を確認するには、次のURLを開いてください。',data.token_hash_new));
    if(!user.new_email)throw new Error('Missing new email address');
    messages.push(linkMessage(user.new_email,'Confirm your new email address','新しいメールアドレスでメール変更を確認するには、次のURLを開いてください。',data.token_hash));
    return messages;
  }
  if(Object.hasOwn(notificationLabels,type))return [{to:user.email,subject:'業務メニューのアカウント通知',text:`${notificationLabels[type]}。心当たりがない場合は全体管理者にご連絡ください。`}];
  throw new Error('Unsupported authentication email');
}
