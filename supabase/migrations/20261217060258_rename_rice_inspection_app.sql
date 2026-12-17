update business_private.apps
set app_name = '米穀検査管理'
where app_id = 'rice_shipping' and app_name is distinct from '米穀検査管理';
