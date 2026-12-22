// 任务只引用服务 ID。指定的服务找不到时保持未配置，避免静默发送给默认服务。
export function taskProvider(settings,task){
  const id=settings.aiTaskProviders?.[task];
  return id?settings.providers.find(p=>p.id===id):
    settings.providers.find(p=>p.id===settings.defaultProviderId)??settings.providers[0];
}

export function changedRecipients(previous,next){
  if(!previous)return [];
  return ["organize","research"].filter(task=>{
    const before=taskProvider(previous,task),after=taskProvider(next,task);
    return before?.id!==after?.id||before?.model!==after?.model||before?.form!==after?.form||before?.baseUrl.replace(/\/+$/,"")!==after?.baseUrl.replace(/\/+$/,"");
  });
}
