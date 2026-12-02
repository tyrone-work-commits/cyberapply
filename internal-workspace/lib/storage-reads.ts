import {storageReadRetryable} from './storage-failure';

/** Retry only simple reads. Never share pending I/O across Worker requests. */
export function resilientDatabase(database:D1Database):D1Database{
 const statement=(target:D1PreparedStatement,sql:string,bindings:unknown[]=[]):D1PreparedStatement=>new Proxy(target,{
  get(item,property){
   const value=Reflect.get(item,property,item);
   if(property==='bind')return(...args:unknown[])=>statement(item.bind(...args),sql,args);
   if(typeof value!=='function')return value;
   if(!['first','all','raw'].includes(String(property))||!/^\s*(SELECT|EXPLAIN)\b/i.test(sql)||/;/.test(sql))return value.bind(item);
   return async(...args:unknown[])=>{
    for(let attempt=0;;attempt++){
     try{return structuredClone(await value.apply(item,args));}
     catch(error){if(attempt>=2||!storageReadRetryable(error))throw error;await new Promise(resolve=>setTimeout(resolve,200*2**attempt+Math.floor(Math.random()*150)));}
    }
   };
  }
 });
 const wrapped=new Proxy(database,{get(target,property){if(property==='prepare')return(sql:string)=>statement(target.prepare(sql),sql);const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;}});
 return wrapped;
}
