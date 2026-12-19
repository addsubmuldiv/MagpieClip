// 对话、摘录和批处理共用。只剥离回答外的说明，不修补字段、不采信多个候选中的任意一个。
// 扫描完整的顶层值，字符串中的括号、转义引号以及嵌套引用数组都不能作为结果边界。
export function parseAiJson(raw,kind="array"){
  const invalid=()=>{throw new Error("模型返回的格式不符合要求");};
  if(typeof raw!=="string"||!raw.trim()||raw.length>1_000_000)invalid();
  const stack=[];
  let start=0,quoted=false,escaped=false,result;
  for(let i=0;i<raw.length;i++){
    const ch=raw[i];
    if(!stack.length){
      if(ch!=="{"&&ch!=="[")continue;
      start=i;
    }
    if(quoted){
      if(escaped)escaped=false;
      else if(ch==="\\")escaped=true;
      else if(ch==='"')quoted=false;
    }else if(ch==='"')quoted=true;
    else if(ch==="{"||ch==="["){
      if(stack.length>=64)invalid();
      stack.push(ch==="{"?"}":"]");
    }else if(ch==="}"||ch==="]"){
      if(stack.pop()!==ch)invalid();
      if(stack.length)continue;
      if(result!==undefined)invalid();
      try{result=JSON.parse(raw.slice(start,i+1));}catch{invalid();}
    }
  }
  if(stack.length||result===undefined||Array.isArray(result)!==(kind==="array"))invalid();
  return result;
}

// 原始错误可能包含服务地址、密钥或资料内容。对外只返回可显示、可持久化的固定文案。
const failures=[
  ["cancelled",/abort|cancel|已停止|已取消/i,"已停止本次请求。","none"],
  ["auth",/401|403|unauthorized|forbidden|密钥|鉴权|认证失败/i,"模型服务拒绝访问，请检查密钥和使用权限。","settings"],
  ["rate",/429|rate.limit|限流|过于频繁/i,"请求过于频繁或额度不足，请稍后再试或检查余额。","retry"],
  ["quota",/insufficient_quota|额度不足|余额不足|欠费|配额用尽/i,"模型服务额度不足，请检查余额或更换服务。","settings"],
  ["timeout",/超时|timed? ?out|408|504/i,"等待模型响应超时，请稍后再试。","retry"],
  ["stale",/已变化|已更改|已更新|版本|冲突|409|412|授权|原文有变|重新读取/,"资料、模型或授权有变化，请刷新并核对后再操作。","refresh"],
  ["network",/网络|中断|连接|断开|发送失败|network|fetch|connect|HTTP 5\d\d|服务暂时不可用/i,"无法完成模型请求，请检查网络或稍后再试。","retry"],
  ["refused",/模型拒绝回答|模型服务拦截|content_filter/i,"模型未接受这次请求，请核对输入后再发送。","review"],
  ["length",/长度限制|输入过长|413/,"内容超出限制，请减少选中的资料或缩短问题。","review"],
  ["settings",/模型已|模型服务|未配置|配置.*模型|服务已删除|404|模型不可用|请先设置|选择模型/i,"请检查为此任务选择的服务和模型。","settings"],
  ["format",/格式|解析|引文|引用|JSON|未返回|太长|过长|不完整|无效|不符合/i,"返回结果未通过校验，请先核对内容。","review"],
  ["write",/写入|写回|保存失败|只读|磁盘|存储空间/,"未能保存结果，请检查存储位置和写入权限。","refresh"]
];
export function aiFailure(error){
  const text=String(error?.message??error??"");
  const [code,,message,action]=failures.find(([,pattern])=>pattern.test(text))||
    ["unknown",null,"本次请求未完成，请检查模型设置和网络。","retry"];
  return {code,message,action};
}
