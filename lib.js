const fs=require('fs'),{execFile}=require('child_process'),m=require('mongoose'),ffmpeg=require('ffmpeg-static');
const path=require('path'),DIR=path.join(__dirname,'media');
const E=process.env,S=m.Schema,T={timestamps:true};
const User=m.model('User',new S({name:String,email:{type:String,unique:true,lowercase:true,trim:true},password:String,role:{type:String,default:'user'}},T));
const Video=m.model('Video',new S({title:String,description:String,vip:Boolean,price:Number,key:String,preview:String,thumb:String,previewSec:Number},T));
const Payment=m.model('Payment',new S({user:{type:S.Types.ObjectId,ref:'User'},video:{type:S.Types.ObjectId,ref:'Video'},amount:Number,phone:String,pid:String,status:{type:String,default:'processing'},note:String},T));
const Note=m.model('Note',new S({title:String,body:String},T));
const file=n=>path.join(DIR,n);
const del=n=>n&&!/^https?:/.test(n)&&fs.promises.rm(file(n),{force:true});
const run=a=>new Promise((ok,no)=>execFile(ffmpeg,a,{maxBuffer:1e7},(e,o,err)=>e&&a.length>2?no(new Error(err.slice(-300))):ok(err)));
async function duration(f){const d=/Duration: (\d+):(\d+):([\d.]+)/.exec(await run(['-i',f]));if(!d)throw new Error('Faili si video sahihi');return d[1]*3600+d[2]*60+ +d[3];}
// Kipande cha preview hukatwa server: mtumiaji hapati kamwe video kamili kabla ya kulipa
const cut=(src,out,sec)=>run(['-y','-i',src,...(sec?['-t',String(sec)]:[]),'-c','copy','-movflags','+faststart',out]);
async function dvary(path,body,idem){
 const h={Authorization:`Bearer ${E.DVARY_API_SECRET}`,'Content-Type':'application/json'};
 if(E.DVARY_API_KEY)h['X-Api-Key']=E.DVARY_API_KEY;if(idem)h['Idempotency-Key']=idem;
 const r=await fetch('https://dvarytech.online/api/pay/v1'+path,{method:body?'POST':'GET',headers:h,body:body&&JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error?.message||'Malipo yameshindikana ('+r.status+')');return j;}
async function sync(p){
 if(p.status==='paid'||!p.pid)return p;const d=await dvary('/payments/'+p.pid);
 if(d.status==='paid'&&Number(d.amount)===p.amount&&d.order_id===String(p._id))p.status='paid';
 else if(['cancelled','expired'].includes(d.status)||(d.status==='pending'&&d.failure_message)){p.status='failed';p.note=d.failure_message||d.status;}
 return p.save();}
module.exports={User,Video,Payment,Note,DIR,file,del,cut,duration,dvary,sync};
