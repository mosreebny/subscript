'use strict';
function normalizeActivity(items,kind,author,after,before){
 return items.filter(d=>d&&typeof d.id==='string'&&typeof d.author==='string'&&d.author.toLowerCase()===author.toLowerCase()&&Number.isFinite(d.created_utc)&&d.created_utc>=after&&d.created_utc<before&&!d.removed_by_category&&!d.banned_by&&!['[removed]','[deleted]'].includes(d.body)&&!['[removed]','[deleted]'].includes(d.selftext)).map(d=>({id:d.id,kind,createdUtc:d.created_utc,subreddit:typeof d.subreddit==='string'?d.subreddit:null,score:Number.isFinite(d.score)?d.score:null,linkId:kind==='comment'?d.link_id||null:null,parentId:kind==='comment'?d.parent_id||null:null}));
}
function cancellableWait(ms,signal,onTick=()=>{}){
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(Error('Stopped'));return;}
  const end=Date.now()+ms;let timer;
  const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
  const abort=()=>{cleanup();reject(Error('Stopped'));};
  const tick=()=>{const left=end-Date.now();if(left<=0){cleanup();resolve();return;}onTick(left);timer=setTimeout(tick,Math.min(1000,left));};
  signal.addEventListener('abort',abort,{once:true});tick();
 });
}
function retryDelay(header){if(!header)return 0;const n=Number(header);return Math.max(0,Number.isFinite(n)?n*1000:(Date.parse(header)-Date.now())||0);}
function providerRestriction(provider,e){
 if(e.status===401||e.status===403)return 'Access denied (HTTP '+e.status+')';
 if(provider==='pullpush'&&e.status===429&&/paid scraping|does not provide free scraping|contact the administrator/i.test(e.message))return 'Provider access restricted (HTTP 429)';
 return null;
}
async function recoverPage({limit,signal,request,wait,onRetry,onRecovered=()=>{},onExhausted=()=>{},onExecuted=()=>{},onCancelled=()=>{},restriction=()=>null}){
 const delays=[5000,10000,20000,30000],sizes=[100,50,25,10];let size=limit;
 for(let attempt=0;;attempt++){
  if(signal.aborted)throw Error('Stopped');
  try{const items=await request(size);if(attempt)onRecovered();return {items,limit:size};}
  catch(e){if(signal.aborted)throw e;
   const denied=restriction(e);if(denied){e.providerRestriction=denied;onExhausted();throw e;}
   const retryable=[408,429,500,502,503,504].includes(e.status)||(e.status===422&&/timeout|slow down/i.test(e.message))||e instanceof TypeError;
   const delay=Math.max(delays[attempt]||0,retryDelay(e.retryAfter));
   if(!retryable||attempt>=delays.length||delay>120000){onExhausted();throw e;}
   size=Math.min(size,sizes[attempt]);onRetry();try{await wait(delay,attempt+1);}catch(e){onCancelled();throw e;}if(signal.aborted){onCancelled();throw Error('Stopped');}onExecuted();
  }
 }
}
