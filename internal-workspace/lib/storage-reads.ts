import {storageReadRetryable} from './storage-failure';

const databases=new WeakMap<object,D1Database>();
/** Retry/coalesce only simple reads. Writes, batches and sessions pass through once. */
export function resilientDatabase(database:D1Database):D1Database{
 const known=databases.get(database);if(known)return known;
 const pending=new Map<string,Promise<unknown>>();
 const statement=(target:D1PreparedStatement,sql:string,bindings:unknown[]=[]):D1PreparedStatement=>new Proxy(target,{
  get(item,property){
   const value=Reflect.get(item,property,item);
   if(property==='bind')return(...args:unknown[])=>statement(item.bind(...args),sql,args);
   if(typeof value!=='function')return value;
   if(!['first','all','raw'].includes(String(property))||!/^\s*(SELECT|EXPLAIN)\b/i.test(sql)||/;/.test(sql))return value.bind(item);
   return async(...args:unknown[])=>{
    const key=JSON.stringify([sql,bindings,property,args]);let result=pending.get(key);
    if(!result){
     result=(async()=>{for(let attempt=0;;attempt++){try{return await value.apply(item,args);}catch(error){if(attempt>=2||!storageReadRetryable(error))throw error;await new Promise(resolve=>setTimeout(resolve,200*2**attempt+Math.floor(Math.random()*150)));}}})();
     if(pending.size<128){pending.set(key,result);void result.finally(()=>{if(pending.get(key)===result)pending.delete(key);}).catch(()=>{});}
    }
    // Each caller owns its result. There is no cross-request snapshot cache.
    return structuredClone(await result);
   };
  }
 });
 const wrapped=new Proxy(database,{get(target,property){if(property==='prepare')return(sql:string)=>statement(target.prepare(sql),sql);const value=Reflect.get(target,property,target);return typeof value==='function'?value.bind(target):value;}});
 databases.set(database,wrapped);databases.set(wrapped,wrapped);return wrapped;
}
